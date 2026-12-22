/** Evidence traceability against Raw asset bytes and extracted text. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EvidenceRecord, KnowledgePageRecord, SourceManifestRecord } from '../src/host/data-model'
import { fileSha256 } from '../src/host/record-runtime'
import { findUnverifiedEvidence } from '../src/host/traceability'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

const TEXT_FILE = {
  asset_id: 'as_ONE',
  path: 'sources/src_ONE/assets/a.txt',
  media_type: 'text/plain',
  bytes: 5,
  sha256: fileSha256('hello'),
}

function manifest(overrides: Partial<SourceManifestRecord> = {}): SourceManifestRecord {
  return {
    schema_version: 1,
    id: 'src_ONE',
    source_type: 'other',
    title: '测试来源',
    captured_at: '2026-12-22T00:00:00Z',
    confidentiality: 'public',
    origin: { kind: 'file', supplied_name: 'a.txt' },
    files: [TEXT_FILE],
    extracted_text: [{ path: 'sources/src_ONE/extracted/a.txt', extractor: 'text', extractor_version: '1' }],
    ...overrides,
  }
}

function evidence(quote = 'hello', sourceId = 'src_ONE'): EvidenceRecord {
  return {
    id: 'ev_ONE',
    source_id: sourceId,
    role: 'supports',
    quote,
    quote_sha256: fileSha256(quote),
    locator: { page: 1 },
  }
}

function page(value: EvidenceRecord): KnowledgePageRecord {
  return { id: 'kp_ONE', evidence: [value] } as unknown as KnowledgePageRecord
}

async function setup(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-trace-'))
  roots.push(root)
  await write(root, 'Raw/sources/src_ONE/assets/a.txt', 'hello')
  await write(root, 'Raw/sources/src_ONE/extracted/a.txt', '前文 hello 后文')
  return root
}

describe('evidence traceability', () => {
  it('accepts evidence whose asset hash and extracted quote match', async () => {
    const root = await setup()
    const manifests = new Map([['src_ONE', manifest()]])
    await expect(findUnverifiedEvidence(root, manifests, page(evidence()))).resolves.toEqual([])
  })

  it('reports a missing source manifest and asset containment or presence failures', async () => {
    const root = await setup()
    const result = await findUnverifiedEvidence(root, new Map(), page(evidence()))
    expect(result.map(item => item.message)).toEqual(['证据指向的来源不存在'])

    const escaping = new Map([['src_ONE', manifest({
      files: [{ asset_id: 'as_ONE', path: '../outside.txt', media_type: 'text/plain', bytes: 5, sha256: fileSha256('hello') }],
    })]])
    expect((await findUnverifiedEvidence(root, escaping, page(evidence()))).map(item => item.message))
      .toEqual(['原始资产缺失或不可读：../outside.txt'])

    const missing = new Map([['src_ONE', manifest({
      files: [{ asset_id: 'as_ONE', path: 'sources/src_ONE/assets/missing.txt', media_type: 'text/plain', bytes: 5, sha256: fileSha256('hello') }],
    })]])
    expect((await findUnverifiedEvidence(root, missing, page(evidence()))).map(item => item.message))
      .toEqual(['原始资产缺失或不可读：sources/src_ONE/assets/missing.txt'])
  })

  it('reports asset size and hash mismatches', async () => {
    const root = await setup()
    const wrongSize = new Map([['src_ONE', manifest({
      files: [{ asset_id: 'as_ONE', path: 'sources/src_ONE/assets/a.txt', media_type: 'text/plain', bytes: 4, sha256: fileSha256('hello') }],
    })]])
    expect((await findUnverifiedEvidence(root, wrongSize, page(evidence()))).map(item => item.message))
      .toEqual(['原始资产字节数与清单不一致：sources/src_ONE/assets/a.txt'])

    const wrongHash = new Map([['src_ONE', manifest({
      files: [{ asset_id: 'as_ONE', path: 'sources/src_ONE/assets/a.txt', media_type: 'text/plain', bytes: 5, sha256: fileSha256('other') }],
    })]])
    expect((await findUnverifiedEvidence(root, wrongHash, page(evidence()))).map(item => item.message))
      .toEqual(['原始资产哈希与清单不一致：sources/src_ONE/assets/a.txt'])
  })

  it('reports absent, unreadable and quote-mismatched extracted text', async () => {
    const root = await setup()
    const withoutExtracted = manifest()
    delete withoutExtracted.extracted_text
    const noExtracted = new Map([['src_ONE', withoutExtracted]])
    expect((await findUnverifiedEvidence(root, noExtracted, page(evidence()))).map(item => item.message))
      .toEqual(['引文未在抽取文本中逐字找到'])

    const missingFile = new Map([['src_ONE', manifest({
      extracted_text: [{ path: 'sources/src_ONE/extracted/missing.txt', extractor: 'text', extractor_version: '1' }],
    })]])
    expect((await findUnverifiedEvidence(root, missingFile, page(evidence()))).map(item => item.message))
      .toEqual(['引文未在抽取文本中逐字找到'])

    const wrongQuote = new Map([['src_ONE', manifest()]])
    expect((await findUnverifiedEvidence(root, wrongQuote, page(evidence('不在文本里')))).map(item => item.message))
      .toEqual(['引文未在抽取文本中逐字找到'])
  })

  it('checks page, section, paragraph and character-range locators against extracted text', async () => {
    const root = await setup()
    const extracted = [
      '# 第一章',
      '',
      '第一页第一段 hello。',
      '',
      '第一页第二段。',
      '\f',
      '# 第二章',
      '',
      '第二页第一段 world。',
    ].join('\n')
    await write(root, 'Raw/sources/src_ONE/extracted/a.txt', extracted)
    const manifests = new Map([['src_ONE', manifest()]])
    const start = Array.from(extracted).findIndex((char, index) => extracted.slice(index).startsWith('hello'))
    const end = start + 'hello'.length
    const located = (locator: EvidenceRecord['locator'], quote = 'hello'): EvidenceRecord => ({
      ...evidence(quote),
      locator,
    })

    await expect(findUnverifiedEvidence(root, manifests, page(located({
      page: 1,
      section: '第一章',
      paragraph: 2,
      start_char: start,
      end_char: end,
    })))).resolves.toEqual([])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ page: 2 }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ section: '第二章' }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ section: '不存在' }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ paragraph: 3 }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ paragraph: 99 }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ page: 99 }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ start_char: start, end_char: end - 1 }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ page: 1, start_char: start }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ start_char: 0, end_char: 9999 }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ start_char: 4, end_char: 4 }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ web_anchor: '#missing' }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '网页锚点未在 HTML 快照中找到：#missing' }])
  })

  it('checks web_anchor locators against saved HTML snapshots', async () => {
    const root = await setup()
    const html = [
      '<div id="outside">hello</div>',
      '<section id="claim-1"><p>前文 <strong>hello</strong> 后文</p></section>',
      '<p name="claim-2">hello</p>',
      '<div id="no-quote">其他内容</div>',
      '<div id="empty"></div>',
    ].join('')
    await write(root, 'Raw/sources/src_ONE/assets/page.html', html)
    const htmlFile = {
      asset_id: 'as_HTML',
      path: 'sources/src_ONE/assets/page.html',
      media_type: 'text/html; charset=utf-8',
      bytes: Buffer.byteLength(html),
      sha256: fileSha256(html),
    }
    const manifests = new Map([['src_ONE', manifest({ files: [TEXT_FILE, htmlFile] })]])
    const located = (locator: EvidenceRecord['locator'], quote = 'hello'): EvidenceRecord => ({
      ...evidence(quote),
      locator,
    })

    await expect(findUnverifiedEvidence(root, manifests, page(located({ web_anchor: '#claim-1' }))))
      .resolves.toEqual([])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ web_anchor: 'claim-1' }))))
      .resolves.toEqual([])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ web_anchor: '#claim-2' }))))
      .resolves.toEqual([])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ page: 1, web_anchor: '#claim-1' }))))
      .resolves.toEqual([])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ page: 2, web_anchor: '#claim-1' }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ web_anchor: '#no-quote' }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与网页锚点不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ web_anchor: '#empty' }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与网页锚点不一致' }])
    await expect(findUnverifiedEvidence(root, manifests, page(located({ web_anchor: '#missing' }))))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '网页锚点未在 HTML 快照中找到：#missing' }])

    const xhtml = '<div id="xhtml">hello</div>'
    await write(root, 'Raw/sources/src_ONE/assets/page.xhtml', xhtml)
    const xhtmlFile = {
      asset_id: 'as_XHTML',
      path: 'sources/src_ONE/assets/page.xhtml',
      media_type: 'application/xhtml+xml',
      bytes: Buffer.byteLength(xhtml),
      sha256: fileSha256(xhtml),
    }
    const xhtmlManifests = new Map([['src_ONE', manifest({ files: [TEXT_FILE, xhtmlFile] })]])
    await expect(findUnverifiedEvidence(root, xhtmlManifests, page(located({ web_anchor: '#xhtml' }))))
      .resolves.toEqual([])
  })

  it('checks nested sections only until the next same-or-higher heading', async () => {
    const root = await setup()
    await write(root, 'Raw/sources/src_ONE/extracted/a.txt', [
      '# 第一章',
      '## 第一节',
      'hello',
      '## 第二节',
      '其他内容',
      '# 第二章',
      '末尾',
    ].join('\n'))
    const manifests = new Map([['src_ONE', manifest()]])
    await expect(findUnverifiedEvidence(root, manifests, page({ ...evidence(), locator: { section: '第一章' } })))
      .resolves.toEqual([])
    await expect(findUnverifiedEvidence(root, manifests, page({ ...evidence(), locator: { section: '第一节' } })))
      .resolves.toEqual([])
    await expect(findUnverifiedEvidence(root, manifests, page({ ...evidence(), locator: { section: '第二节' } })))
      .resolves.toEqual([{ evidenceId: 'ev_ONE', sourceId: 'src_ONE', message: '引文与 locator 定位不一致' }])
  })
})
