/** Material Inbox: immutable Raw writes, content-hash deduplication and runtime items. */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  INBOX_ORIGIN_KINDS,
  INBOX_STAGES,
  MAX_INBOX_MATERIAL_BYTES,
  WikiInboxError,
  importWikiInboxMaterial,
  listWikiInboxItems,
  readWikiInboxItem,
  removeWikiInboxItem,
  setWikiInboxStage,
  type InboxStage,
  type WikiInboxMaterialRequest,
} from '../src/host/wiki-inbox'
import type { SourceManifestRecord } from '../src/host/data-model'
import { fileSha256 } from '../src/host/record-runtime'
import { readWikiSnapshot } from '../src/host/wiki-store'

const BASE: WikiInboxMaterialRequest = {
  title: '判决示例',
  source_type: 'judgment',
  confidentiality: 'internal',
  text: '第一段正文。\n\n第二段正文。',
  origin: { kind: 'clip' },
  captured_at: '2026-12-22T16:00:00+08:00',
}

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-inbox-'))
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

function sourceIdFor(text: string): string {
  const hash = fileSha256(text).slice('sha256:'.length)
  return `src_inb${hash.slice(0, 24)}`
}

async function readSourceYaml(targetRoot: string, sourceId: string): Promise<Record<string, unknown>> {
  const text = await readFile(join(targetRoot, 'Raw', 'sources', sourceId, 'source.yaml'), 'utf8')
  return parseYaml(text) as Record<string, unknown>
}

async function writeRaw(targetRoot: string, relativePath: string, content: string): Promise<void> {
  const path = join(targetRoot, ...relativePath.split('/'))
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

async function expectInboxError(promise: Promise<unknown>, message: string | RegExp): Promise<void> {
  await expect(promise).rejects.toThrow(WikiInboxError)
  await expect(promise).rejects.toThrow(message)
}

function manifestFor(sourceId: string, text: string, overrides: Partial<SourceManifestRecord> = {}): SourceManifestRecord {
  return {
    schema_version: 1,
    id: sourceId,
    source_type: 'judgment',
    title: '已有来源',
    captured_at: '2026-12-22T08:00:00.000Z',
    confidentiality: 'internal',
    origin: { kind: 'clip' },
    files: [{
      asset_id: `as_${sourceId.slice('src_'.length)}`,
      path: `sources/${sourceId}/assets/original.txt`,
      media_type: 'text/plain',
      bytes: Buffer.byteLength(text, 'utf8'),
      sha256: fileSha256(text),
    }],
    extracted_text: [{
      path: `sources/${sourceId}/extracted/content.txt`,
      extractor: 'raw-text',
      extractor_version: '1',
    }],
    ...overrides,
  }
}

describe('the material inbox', () => {
  it('writes one immutable Raw source and a runtime item for pasted text', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const sourceId = sourceIdFor(BASE.text)
    expect(item).toMatchObject({
      schema_version: 1,
      source_id: sourceId,
      stage: 'received',
      duplicate: false,
      title: '判决示例',
      source_type: 'judgment',
      confidentiality: 'internal',
      content_sha256: fileSha256(BASE.text),
      captured_at: '2026-12-22T08:00:00.000Z',
      media_type: 'text/plain',
      bytes: Buffer.byteLength(BASE.text, 'utf8'),
      origin: { kind: 'clip' },
    })
    expect(item.id).toMatch(/^inb_[0-9a-f]{32}$/u)
    expect(item.imported_at).toMatch(/^\d{4}-\d{2}-\d{2}T/u)

    const manifest = await readSourceYaml(root, sourceId)
    expect(manifest).toMatchObject({
      schema_version: 1,
      id: sourceId,
      source_type: 'judgment',
      title: '判决示例',
      confidentiality: 'internal',
      origin: { kind: 'clip' },
      files: [{
        asset_id: `as_inb${fileSha256(BASE.text).slice('sha256:'.length).slice(0, 24)}`,
        path: `sources/${sourceId}/assets/original.txt`,
        media_type: 'text/plain',
        bytes: Buffer.byteLength(BASE.text, 'utf8'),
        sha256: fileSha256(BASE.text),
      }],
      extracted_text: [{
        path: `sources/${sourceId}/extracted/content.txt`,
        extractor: 'raw-text',
        extractor_version: '1',
      }],
    })
    expect((await readFile(join(root, 'Raw', 'sources', sourceId, 'assets', 'original.txt'), 'utf8'))).toBe(BASE.text)
    expect((await readFile(join(root, 'Raw', 'sources', sourceId, 'extracted', 'content.txt'), 'utf8'))).toBe(BASE.text)

    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.sourceManifests.map(entry => entry.id)).toEqual([sourceId])
    const listed = await listWikiInboxItems(root)
    expect(listed).toEqual([item])
    const detail = await readWikiInboxItem(root, item.id)
    expect(detail).toMatchObject({ item, content: BASE.text })
    expect(detail?.source.id).toBe(sourceId)

    const staged = await setWikiInboxStage(root, { id: item.id, stage: 'discussing' })
    expect(staged.stage).toBe('discussing')
    expect((await listWikiInboxItems(root))[0]?.stage).toBe('discussing')
  })

  it('reuses the Raw source for the same body and appends only a source record', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T16:01:00.000Z'))
    const first = await importWikiInboxMaterial(root, BASE)
    vi.setSystemTime(new Date('2026-12-22T16:02:00.000Z'))
    const second = await importWikiInboxMaterial(root, {
      ...BASE,
      title: '另一个标题',
      text: BASE.text,
      origin: { kind: 'clip', url: 'https://example.com/a' },
    })
    expect(second.duplicate).toBe(true)
    expect(second.source_id).toBe(first.source_id)
    expect(second.id).not.toBe(first.id)
    expect(second.title).toBe('判决示例')
    expect(second.origin).toEqual({ kind: 'clip', url: 'https://example.com/a' })
    const items = await listWikiInboxItems(root)
    expect(items.map(item => item.id)).toEqual([second.id, first.id])
    expect(items.map(item => item.duplicate)).toEqual([true, false])
    expect(await readdir(join(root, 'Raw', 'sources'))).toEqual([first.source_id])
  })

  it('sorts items with the same import time by id', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T16:01:00.000Z'))
    const first = await importWikiInboxMaterial(root, BASE)
    const second = await importWikiInboxMaterial(root, { ...BASE, text: '另一份材料。' })
    const items = await listWikiInboxItems(root)
    expect(items.map(item => item.id)).toEqual([first.id, second.id].sort())
  })

  it('serializes concurrent imports and stage updates for the same body', async () => {
    const results = await Promise.all([
      importWikiInboxMaterial(root, BASE),
      importWikiInboxMaterial(root, BASE),
      importWikiInboxMaterial(root, BASE),
    ])
    expect(results.filter(item => !item.duplicate)).toHaveLength(1)
    expect(results.filter(item => item.duplicate)).toHaveLength(2)
    expect(new Set(results.map(item => item.source_id)).size).toBe(1)
    expect(new Set(results.map(item => item.id)).size).toBe(3)
    expect(await readdir(join(root, 'Raw', 'sources'))).toHaveLength(1)
    expect(await listWikiInboxItems(root)).toHaveLength(3)

    const first = results[0]
    if (first === undefined) throw new Error('expected a concurrent import result')
    const stages = await Promise.all([
      setWikiInboxStage(root, { id: first.id, stage: 'discussing' }),
      setWikiInboxStage(root, { id: first.id, stage: 'received' }),
      setWikiInboxStage(root, { id: first.id, stage: 'discussing' }),
    ])
    expect(stages.map(item => item.stage)).toEqual(['discussing', 'received', 'discussing'])
    expect((await listWikiInboxItems(root)).find(item => item.id === first.id)?.stage).toBe('discussing')
  })

  it('deduplicates against an existing Raw source with the same asset hash', async () => {
    const text = '迁入来源正文。'
    const sourceId = `src_mig${fileSha256(text).slice('sha256:'.length, 'sha256:'.length + 24)}`
    await writeRaw(root, 'Raw/sources/not-a-dir.txt', 'stray file')
    await mkdir(join(root, 'Raw', 'sources', 'src_empty'), { recursive: true })
    await writeRaw(root, 'Raw/sources/src_broken/source.yaml', 'schema_version: 1\nid: [broken')
    await writeRaw(root, 'Raw/sources/src_aaa/source.yaml', stringifyYaml(manifestFor('src_aaa', '其他正文。')))
    await writeRaw(root, `Raw/sources/${sourceId}/assets/original.txt`, text)
    await writeRaw(root, `Raw/sources/${sourceId}/extracted/content.txt`, text)
    await writeRaw(root, `Raw/sources/${sourceId}/source.yaml`, stringifyYaml(manifestFor(sourceId, text, {
      origin: { kind: 'review_export' },
      title: '已有迁入来源',
    })))

    const item = await importWikiInboxMaterial(root, { ...BASE, title: '收件箱重复', text })
    expect(item.duplicate).toBe(true)
    expect(item.source_id).toBe(sourceId)
    expect(item.title).toBe('已有迁入来源')
    expect(item.origin).toEqual({ kind: 'clip' })
    expect(await readdir(join(root, 'Raw', 'sources'))).not.toContain(sourceIdFor(text))
    const detail = await readWikiInboxItem(root, item.id)
    expect(detail?.content).toBe(text)
    expect(detail?.source.origin).toEqual({ kind: 'review_export' })
  })

  it('reuses an existing Raw source that declares no extracted text', async () => {
    const text = '无抽取文本的已有来源。'
    const sourceId = 'src_noextract'
    const manifest = manifestFor(sourceId, text)
    Reflect.deleteProperty(manifest, 'extracted_text')
    await writeRaw(root, `Raw/sources/${sourceId}/assets/original.txt`, text)
    await writeRaw(root, `Raw/sources/${sourceId}/source.yaml`, stringifyYaml(manifest))
    const item = await importWikiInboxMaterial(root, { ...BASE, text })
    expect(item.duplicate).toBe(true)
    expect(item.source_id).toBe(sourceId)
    expect((await readWikiInboxItem(root, item.id))?.content).toBe(text)
  })

  it('repairs missing Raw files and rejects tampered files on duplicate import', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const assetPath = join(root, 'Raw', 'sources', item.source_id, 'assets', 'original.txt')
    const extractedPath = join(root, 'Raw', 'sources', item.source_id, 'extracted', 'content.txt')
    await rm(assetPath)
    await rm(extractedPath)
    const repaired = await importWikiInboxMaterial(root, { ...BASE, title: '再次导入' })
    expect(repaired.duplicate).toBe(true)
    expect(await readFile(assetPath, 'utf8')).toBe(BASE.text)
    expect(await readFile(extractedPath, 'utf8')).toBe(BASE.text)
    expect((await readWikiInboxItem(root, repaired.id))?.content).toBe(BASE.text)

    await writeFile(assetPath, '篡改后的资产')
    await expectInboxError(importWikiInboxMaterial(root, BASE), 'Raw 来源文件已存在且内容不同')
    await writeFile(assetPath, BASE.text)
    await writeFile(extractedPath, '篡改后的抽取文本')
    await expectInboxError(importWikiInboxMaterial(root, BASE), '来源抽取文本与正文不一致')
    expect(await listWikiInboxItems(root)).toHaveLength(2)
  })

  it('rejects a duplicate match whose non-raw extracted text is missing', async () => {
    const text = '外部抽取来源正文。'
    const sourceId = 'src_extract'
    const manifest = manifestFor(sourceId, text, {
      extracted_text: [{
        path: `sources/${sourceId}/extracted/other.txt`,
        extractor: 'custom-extractor',
        extractor_version: '1',
      }],
    })
    await writeRaw(root, `Raw/sources/${sourceId}/source.yaml`, stringifyYaml(manifest))
    await expectInboxError(importWikiInboxMaterial(root, { ...BASE, text }), '来源抽取文本缺失')
    expect(await listWikiInboxItems(root)).toEqual([])
  })

  it('accepts Markdown, text files and URL origins with media types', async () => {
    const md = await importWikiInboxMaterial(root, {
      ...BASE,
      title: 'Markdown 文件',
      text: '# 标题\n\n正文。',
      origin: { kind: 'file', supplied_name: 'note.MD' },
    })
    expect(md.media_type).toBe('text/markdown')
    expect(md.origin).toEqual({ kind: 'file', supplied_name: 'note.MD' })
    expect(await readFile(join(root, 'Raw', 'sources', md.source_id, 'assets', 'original.md'), 'utf8')).toBe('# 标题\n\n正文。')

    const markdown = await importWikiInboxMaterial(root, {
      ...BASE,
      title: 'Markdown 长后缀',
      text: '另一份 Markdown。',
      origin: { kind: 'file', supplied_name: ' long.markdown ' },
    })
    expect(markdown.origin).toEqual({ kind: 'file', supplied_name: 'long.markdown' })
    expect(markdown.media_type).toBe('text/markdown')

    const txt = await importWikiInboxMaterial(root, {
      ...BASE,
      title: '文本文件',
      text: '文本正文。',
      origin: { kind: 'file', supplied_name: 'a.txt' },
    })
    expect(txt.media_type).toBe('text/plain')

    const link = await importWikiInboxMaterial(root, {
      ...BASE,
      title: '网页材料',
      text: '网页原文快照。',
      origin: { kind: 'url', url: ' https://example.com/a ' },
    })
    expect(link.origin).toEqual({ kind: 'url', url: 'https://example.com/a' })
    expect(link.media_type).toBe('text/plain')

    const httpLink = await importWikiInboxMaterial(root, {
      ...BASE,
      title: 'HTTP 网页材料',
      text: '另一份网页原文快照。',
      origin: { kind: 'clip', url: 'http://example.com/b' },
    })
    expect(httpLink.origin).toEqual({ kind: 'clip', url: 'http://example.com/b' })
  })

  it('rejects invalid material input with named errors', async () => {
    await expectInboxError(importWikiInboxMaterial(root, { ...BASE, title: '   ' }), '材料标题不能为空')
    await expectInboxError(importWikiInboxMaterial(root, { ...BASE, text: ' \n\t ' }), '材料正文不能为空')
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, text: 'x'.repeat(MAX_INBOX_MATERIAL_BYTES + 1) }),
      `材料正文超过 ${String(MAX_INBOX_MATERIAL_BYTES)} 字节上限`,
    )
    await expectInboxError(importWikiInboxMaterial(root, { ...BASE, captured_at: 'not-a-time' }), 'captured_at 不是有效时间')

    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'file' } }),
      '文件来源必须提供文件名',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'file', supplied_name: 'dir/a.txt' } }),
      '文件名不能包含路径',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'file', supplied_name: 'dir\\a.txt' } }),
      '文件名不能包含路径',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'file', supplied_name: 'a.pdf' } }),
      '只支持文本或 Markdown 材料',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'url' } }),
      '链接不能为空',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'url', url: '   ' } }),
      '链接不能为空',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'url', url: 'http//bad' } }),
      '链接无效',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'url', url: 'mailto:a@example.com' } }),
      '只支持 http 或 https 链接',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'clip', url: 'ftp://example.com/a' } }),
      '只支持 http 或 https 链接',
    )
    await expectInboxError(
      importWikiInboxMaterial(root, { ...BASE, origin: { kind: 'review_export' } }),
      '收件箱不接受该来源类型',
    )
    await expectInboxError(
      setWikiInboxStage(root, { id: 'inb_0123456789abcdef0123456789abcdef', stage: 'done' as InboxStage }),
      '收件箱阶段无效',
    )
    expect(INBOX_STAGES).toEqual(['received', 'discussing'])
    expect(INBOX_ORIGIN_KINDS).toEqual(['file', 'url', 'clip'])
  })

  it('rejects a conflicting or invalid existing Raw source', async () => {
    const sourceId = sourceIdFor(BASE.text)
    const base = `Raw/sources/${sourceId}`
    const validManifest = {
      schema_version: 1,
      id: sourceId,
      source_type: 'judgment',
      title: '已有来源',
      captured_at: '2026-12-22T08:00:00.000Z',
      confidentiality: 'internal',
      origin: { kind: 'clip' },
      files: [{
        asset_id: `as_inb${fileSha256(BASE.text).slice('sha256:'.length).slice(0, 24)}`,
        path: `sources/${sourceId}/assets/original.txt`,
        media_type: 'text/plain',
        bytes: Buffer.byteLength(BASE.text, 'utf8'),
        sha256: fileSha256(BASE.text),
      }],
      extracted_text: [{
        path: `sources/${sourceId}/extracted/content.txt`,
        extractor: 'raw-text',
        extractor_version: '1',
      }],
    }

    await writeRaw(root, `${base}/source.yaml`, 'schema_version: 1\nid: [broken\n')
    await expectInboxError(importWikiInboxMaterial(root, BASE), '来源清单无效')

    await writeRaw(root, `${base}/source.yaml`, stringifyYaml({ ...validManifest, id: 'src_OTHER' }))
    await expectInboxError(importWikiInboxMaterial(root, BASE), '来源清单标识与目录不一致')

    await writeRaw(root, `${base}/source.yaml`, stringifyYaml({
      ...validManifest,
      files: [{ ...validManifest.files[0], sha256: fileSha256('其他内容'), bytes: 4 }],
    }))
    await expectInboxError(importWikiInboxMaterial(root, BASE), 'Raw 来源已存在但与正文不一致')

    await writeRaw(root, `${base}/source.yaml`, stringifyYaml({
      ...validManifest,
      files: [{ ...validManifest.files[0], bytes: Buffer.byteLength(BASE.text, 'utf8') + 1 }],
    }))
    await expectInboxError(importWikiInboxMaterial(root, BASE), 'Raw 来源已存在但与正文不一致')

    await rm(join(root, base), { recursive: true, force: true })
    await writeRaw(root, `${base}/assets/original.txt`, '不同内容')
    await expectInboxError(importWikiInboxMaterial(root, BASE), 'Raw 来源文件已存在且内容不同')

    await writeRaw(root, `${base}/assets/original.txt`, BASE.text)
    const repaired = await importWikiInboxMaterial(root, BASE)
    expect(repaired.duplicate).toBe(false)
    expect(await readSourceYaml(root, sourceId)).toMatchObject({ id: sourceId })
  })

  it('reports missing or tampered Raw files when reading an item', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const sourceId = sourceIdFor(BASE.text)
    const asset = join(root, 'Raw', 'sources', sourceId, 'assets', 'original.txt')
    const content = await readFile(asset, 'utf8')

    await writeFile(asset, content.slice(0, -1))
    await expectInboxError(readWikiInboxItem(root, item.id) as Promise<unknown>, '来源文件与清单不一致')
    await writeFile(asset, '修改后的相同长度正文')
    await expectInboxError(readWikiInboxItem(root, item.id) as Promise<unknown>, '来源文件与清单不一致')
    await rm(asset)
    await expectInboxError(readWikiInboxItem(root, item.id) as Promise<unknown>, '来源文件缺失或不可读')

    await writeFile(asset, content)
    await rm(join(root, 'Raw', 'sources', sourceId, 'source.yaml'))
    await expectInboxError(readWikiInboxItem(root, item.id) as Promise<unknown>, '来源清单缺失')
    await expectInboxError(listWikiInboxItems(root), '来源清单缺失')
  })

  it('returns undefined for an invalid or absent inbox id', async () => {
    expect(await readWikiInboxItem(root, '../outside')).toBeUndefined()
    expect(await readWikiInboxItem(root, 'inb_0123456789abcdef0123456789abcdef')).toBeUndefined()
    expect(await listWikiInboxItems(root)).toEqual([])
  })

  it('validates stored inbox records and ignores stray files', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const inboxDir = join(root, '.dsh-ip-wiki', 'inbox')
    await writeFile(join(inboxDir, 'notes.txt'), 'not an inbox item')
    expect((await listWikiInboxItems(root)).map(entry => entry.id)).toEqual([item.id])

    await writeFile(join(inboxDir, 'bad.json'), '{}')
    await expectInboxError(listWikiInboxItems(root), '收件箱条目 ID 无效')
    await rm(join(inboxDir, 'bad.json'))

    const itemPath = join(inboxDir, `${item.id}.json`)
    const stored = JSON.parse(await readFile(itemPath, 'utf8')) as Record<string, unknown>

    await writeFile(itemPath, 'not json')
    await expectInboxError(listWikiInboxItems(root), '收件箱记录不是有效 JSON')

    await writeFile(itemPath, '[]')
    await expectInboxError(listWikiInboxItems(root), '收件箱记录损坏')

    const broken: Record<string, unknown>[] = [
      { ...stored, schema_version: 2 },
      { ...stored, id: 'inb_other' },
      { ...stored, source_id: 42 },
      { ...stored, source_id: 'bad id' },
      { ...stored, stage: 'done' },
      { ...stored, duplicate: 'yes' },
      { ...stored, imported_at: 42 },
      { ...stored, imported_at: 'not-a-time' },
      { ...stored, origin: null },
      { ...stored, origin: { kind: 'review_export' } },
      { ...stored, origin: { kind: 'clip', supplied_name: 42 } },
      { ...stored, origin: { kind: 'clip', url: 42 } },
    ]
    for (const value of broken) {
      await writeFile(itemPath, JSON.stringify(value))
      await expectInboxError(listWikiInboxItems(root), '收件箱记录')
    }

    await writeFile(itemPath, JSON.stringify({ ...stored, source_id: 'src_OTHER' }))
    await expectInboxError(listWikiInboxItems(root), '来源清单缺失：src_OTHER')
    await writeFile(itemPath, JSON.stringify(stored))

    await writeFile(itemPath, JSON.stringify({
      ...stored,
      origin: { kind: 'file', supplied_name: 'a.txt' },
    }))
    const withFileOrigin = await listWikiInboxItems(root)
    expect(withFileOrigin[0]?.origin).toEqual({ kind: 'file', supplied_name: 'a.txt' })
    await writeFile(itemPath, JSON.stringify({
      ...stored,
      origin: { kind: 'clip', url: 'https://example.com/a' },
    }))
    expect((await listWikiInboxItems(root))[0]?.origin).toEqual({ kind: 'clip', url: 'https://example.com/a' })
  })

  it('fails loudly when the inbox directory or records cannot be read', async () => {
    await mkdir(join(root, '.dsh-ip-wiki'), { recursive: true })
    await writeFile(join(root, '.dsh-ip-wiki', 'inbox'), 'not a directory')
    await expect(listWikiInboxItems(root)).rejects.toThrow(/ENOTDIR/u)
    await rm(join(root, '.dsh-ip-wiki', 'inbox'))
    await mkdir(join(root, '.dsh-ip-wiki', 'inbox'), { recursive: true })
    const item = await importWikiInboxMaterial(root, BASE)
    const itemPath = join(root, '.dsh-ip-wiki', 'inbox', `${item.id}.json`)
    await rm(itemPath)
    await mkdir(itemPath, { recursive: true })
    await expect(readWikiInboxItem(root, item.id)).rejects.toThrow(/EISDIR/u)
  })

  it('rejects a stage update for a missing item', async () => {
    await expectInboxError(
      setWikiInboxStage(root, { id: 'inb_0123456789abcdef0123456789abcdef', stage: 'discussing' }),
      '收件箱条目不存在',
    )
    await expectInboxError(
      setWikiInboxStage(root, { id: 'not-an-id', stage: 'discussing' }),
      '收件箱条目 ID 无效',
    )
  })

  it('validates the source manifest before persisting a stage change', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    await rm(join(root, 'Raw', 'sources', item.source_id, 'source.yaml'))
    await expectInboxError(setWikiInboxStage(root, { id: item.id, stage: 'discussing' }), '来源清单缺失')
    const stored = JSON.parse(
      await readFile(join(root, '.dsh-ip-wiki', 'inbox', `${item.id}.json`), 'utf8'),
    ) as { readonly stage: string }
    expect(stored.stage).toBe('received')
  })

  it('removes one runtime record while keeping its Raw source and sibling records', async () => {
    const first = await importWikiInboxMaterial(root, BASE)
    const second = await importWikiInboxMaterial(root, { ...BASE, title: '重复记录' })
    expect(second).toMatchObject({ source_id: first.source_id, duplicate: true })

    await expect(removeWikiInboxItem(root, { id: first.id }))
      .resolves.toEqual({ id: first.id, source_id: first.source_id })
    expect(await readWikiInboxItem(root, first.id)).toBeUndefined()
    expect((await listWikiInboxItems(root)).map(item => item.id)).toEqual([second.id])
    expect(await readFile(join(root, 'Raw', 'sources', first.source_id, 'assets', 'original.txt'), 'utf8'))
      .toBe(BASE.text)
    expect(await readSourceYaml(root, first.source_id)).toMatchObject({ id: first.source_id })

    const again = await importWikiInboxMaterial(root, BASE)
    expect(again).toMatchObject({ source_id: first.source_id, duplicate: true })
    expect(await removeWikiInboxItem(root, { id: 'not-an-id' })).toBeUndefined()
    expect(await removeWikiInboxItem(root, { id: 'inb_0123456789abcdef0123456789abcdef' })).toBeUndefined()

    const itemPath = join(root, '.dsh-ip-wiki', 'inbox', `${second.id}.json`)
    await writeFile(itemPath, 'not json')
    await expectInboxError(removeWikiInboxItem(root, { id: second.id }) as Promise<unknown>, '收件箱记录不是有效 JSON')
    expect(await readFile(itemPath, 'utf8')).toBe('not json')

    const restored = await importWikiInboxMaterial(root, { ...BASE, text: '另一份正文。' })
    const results = await Promise.all([
      removeWikiInboxItem(root, { id: again.id }),
      removeWikiInboxItem(root, { id: restored.id }),
    ])
    expect(results).toEqual([
      { id: again.id, source_id: again.source_id },
      { id: restored.id, source_id: restored.source_id },
    ])
  })
})
