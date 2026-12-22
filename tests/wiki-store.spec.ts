/**
 * The v1 Wiki file store: validate a proposed batch, then publish it through a
 * recoverable transaction. Every write test runs against a temporary library.
 */
import { readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  type ChangeBatchRecord,
  type KnowledgePageRecord,
  type SourceManifestRecord,
  type SourceSummaryRecord,
  type TagCatalogRecord,
} from '../src/host/data-model'
import {
  WikiStoreValidationError,
  commitWikiBatch,
  readWikiSnapshot,
  recoverPendingBatchCommits,
  revisionIdFor,
} from '../src/host/wiki-store'
import { currentSchemaSnapshot, fileSha256 } from '../src/host/record-runtime'

const fixtureRoot = process.cwd()
const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(async root => rm(root, { recursive: true, force: true })))
})

function fixture<T>(name: string): T {
  return parseYaml(readFileSync(join(fixtureRoot, 'tests/fixtures/data-model', name), 'utf8')) as T
}

function document(metadata: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(metadata)}---\n${body}`
}

function page(id = 'kp_01JABC'): KnowledgePageRecord {
  const value = fixture<KnowledgePageRecord>('knowledge-page.yaml')
  value.id = id
  value.relations = []
  value.tags = value.id === 'kp_01JABC' ? ['tg_creative'] : []
  return value
}

interface ExistingPage {
  record: KnowledgePageRecord
  content: string
}

const RAW_ASSET = 'sample judgment asset\n'
const RAW_EXTRACTED_TEXT = [
  '确定最接近的现有技术后，应当依据区别特征在要求保护的发明中所能达到的技术效果，重新确定发明实际解决的技术问题。',
  '判断要求保护的技术方案是否显而易见，需要把要求保护的技术方案与最接近的现有技术进行比较。',
].join('\n')

async function setupWiki(): Promise<{ root: string; page: ExistingPage }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-v1-'))
  temporaryRoots.push(root)
  const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
  const summary = fixture<SourceSummaryRecord>('source-summary.yaml') as unknown as Record<string, unknown>
  const catalog = fixture<TagCatalogRecord>('tag-catalog.yaml')
  const existing = page()
  const existingText = document(existing as unknown as Record<string, unknown>, '\n# 创造性判断\n\n当前正文。\n')
  await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
  await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
  await write(root, 'Raw/sources/src_01JABC/extracted/page-text.txt', RAW_EXTRACTED_TEXT)
  await write(root, 'Wiki/tags.yaml', stringifyYaml(catalog))
  await write(root, 'Wiki/sources/ss_01JABC.md', document(summary, '\n# 来源摘要\n'))
  await write(root, 'Wiki/pages/kp_01JABC.md', existingText)
  await write(root, 'Wiki/pages/kp_01JXYZ.md', document(page('kp_01JXYZ') as unknown as Record<string, unknown>, '\n# 另一页\n'))
  return { root, page: { record: existing, content: existingText } }
}

async function write(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

function changedPage(record: KnowledgePageRecord, title: string): KnowledgePageRecord {
  return { ...record, title, updated_at: '2026-12-22T17:00:00+08:00' } as KnowledgePageRecord
}

function batch(changes: ChangeBatchRecord['changes'], decisions?: ChangeBatchRecord['decisions'], id = 'bt_01JTEST'): ChangeBatchRecord {
  return {
    schema_version: 1,
    id,
    status: 'committed',
    kind: 'ingest',
    source_ids: ['src_01JABC'],
    schema_snapshot: currentSchemaSnapshot(),
    confidentiality: 'public',
    created_at: '2026-12-22T16:45:00+08:00',
    confirmed_at: '2026-12-22T16:50:00+08:00',
    changes,
    ...(decisions === undefined ? {} : { decisions }),
  }
}

async function tree(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  async function visit(relative: string): Promise<void> {
    const entries = await readdir(join(root, relative), { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) await visit(child)
      else if (entry.isFile()) result[child] = fileSha256(await readFile(join(root, child)))
    }
  }
  await visit('')
  return result
}

async function failedIssues(promise: Promise<unknown>) {
  let failure: unknown
  try {
    await promise
  } catch (error) {
    failure = error
  }
  expect(failure).toBeInstanceOf(WikiStoreValidationError)
  return (failure as WikiStoreValidationError).issues
}

describe('reading a v1 Wiki snapshot', () => {
  it('reads Raw, Wiki pages, summaries and tags from disk', async () => {
    const { root } = await setupWiki()
    await write(root, 'Wiki/pages/notes.txt', 'ignored')
    await write(root, 'Wiki/pages/nested/note.md', 'ignored')
    await write(root, 'Raw/sources/readme.txt', 'ignored')
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.sourceManifests.map(item => item.id)).toEqual(['src_01JABC'])
    expect(snapshot.knowledgePages.map(item => item.id).sort()).toEqual(['kp_01JABC', 'kp_01JXYZ'])
    expect(snapshot.sourceSummaries.map(item => item.id)).toEqual(['ss_01JABC'])
    expect(snapshot.tagCatalog.tags).toHaveLength(2)
  })

  it('treats absent Wiki collections as an empty snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-v1-empty-'))
    temporaryRoots.push(root)
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot).toEqual({
      sourceManifests: [],
      sourceSummaries: [],
      knowledgePages: [],
      tagCatalog: { schema_version: 1, tags: [] },
    })
  })

  it('refuses a current file that fails its single-record schema', async () => {
    const { root } = await setupWiki()
    const bad = page() as unknown as Record<string, unknown>
    bad['evidence'] = []
    await write(root, 'Wiki/pages/kp_01JABC.md', document(bad, '\n# 无依据\n'))
    await expect(readWikiSnapshot(root)).rejects.toThrow(/evidence/u)
  })

  it('degrades pages whose source manifest is unreadable on read and still reports malformed tag records', async () => {
    const { root } = await setupWiki()
    await write(root, 'Raw/sources/src_01JABC/source.yaml', 'id: [unclosed')
    const degraded = await readWikiSnapshot(root)
    expect(degraded.sourceManifests).toEqual([])
    expect(degraded.knowledgePages.map(page => page.status)).toEqual(['needs_review', 'needs_review'])
    expect(degraded.sourceSummaries.map(summary => summary.status)).toEqual(['needs_review'])
    await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(fixture('source-manifest.yaml')))
    expect((await readWikiSnapshot(root)).knowledgePages.map(page => page.status)).toEqual(['available', 'available'])
    await write(root, 'Wiki/tags.yaml', 'schema_version: 1\ntags: [bad]')
    const issues = await failedIssues(readWikiSnapshot(root))
    expect(issues).toContainEqual(expect.objectContaining({ code: 'schema-invalid', file: 'Wiki/tags.yaml' }))
  })

  it('does not mistake a non-missing filesystem error for an absent Wiki', async () => {
    const { root } = await setupWiki()
    const tagsPath = join(root, 'Wiki/tags.yaml')
    await rm(tagsPath)
    await mkdir(tagsPath)
    await expect(readWikiSnapshot(root)).rejects.toMatchObject({ code: 'EISDIR' })

    const other = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-v1-broken-'))
    temporaryRoots.push(other)
    await write(other, 'Wiki', 'not a directory')
    await expect(readWikiSnapshot(other)).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('runs cross-file checks after every record is shape-valid', async () => {
    const { root } = await setupWiki()
    const bad = page()
    if (bad.evidence[0] !== undefined) bad.evidence[0].quote_sha256 = `sha256:${'0'.repeat(64)}`
    await write(root, 'Wiki/pages/kp_01JABC.md', document(bad as unknown as Record<string, unknown>, '\n# 坏引文\n'))
    await expect(readWikiSnapshot(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'quote-hash-mismatch', recordId: 'kp_01JABC' })],
    })
  })

  it('derives needs_review on read when Raw assets disappear or change', async () => {
    const { root } = await setupWiki()
    const archived = { ...page('kp_01JARCHIVED'), status: 'archived' as const }
    await write(root, 'Wiki/pages/kp_01JARCHIVED.md', document(archived as unknown as Record<string, unknown>, '\n# 归档\n'))
    const available = await readWikiSnapshot(root)
    expect(available.knowledgePages.find(item => item.id === 'kp_01JABC')?.status).toBe('available')
    expect(available.knowledgePages.find(item => item.id === 'kp_01JARCHIVED')?.status).toBe('archived')
    expect(available.sourceSummaries.find(item => item.id === 'ss_01JABC')?.status).toBe('available')

    const assetPath = join(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf')
    await writeFile(assetPath, 'tampered asset\n')
    const degraded = await readWikiSnapshot(root)
    expect(degraded.knowledgePages.find(item => item.id === 'kp_01JABC')?.status).toBe('needs_review')
    expect(degraded.knowledgePages.find(item => item.id === 'kp_01JXYZ')?.status).toBe('needs_review')
    expect(degraded.knowledgePages.find(item => item.id === 'kp_01JARCHIVED')?.status).toBe('archived')
    expect(degraded.sourceSummaries.find(item => item.id === 'ss_01JABC')?.status).toBe('needs_review')
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toContain('status: available')

    await writeFile(assetPath, RAW_ASSET)
    const repaired = await readWikiSnapshot(root)
    expect(repaired.knowledgePages.find(item => item.id === 'kp_01JABC')?.status).toBe('available')
    expect(repaired.sourceSummaries.find(item => item.id === 'ss_01JABC')?.status).toBe('available')
  })

  it('derives needs_review independently per page when a quote leaves extracted text', async () => {
    const { root } = await setupWiki()
    const [firstQuote, secondQuote] = RAW_EXTRACTED_TEXT.split('\n')
    const extractedPath = join(root, 'Raw/sources/src_01JABC/extracted/page-text.txt')
    await writeFile(extractedPath, firstQuote ?? '')
    const summaryDegraded = await readWikiSnapshot(root)
    expect(summaryDegraded.knowledgePages.every(item => item.status === 'available')).toBe(true)
    expect(summaryDegraded.sourceSummaries.find(item => item.id === 'ss_01JABC')?.status).toBe('needs_review')

    await writeFile(extractedPath, secondQuote ?? '')
    const pagesDegraded = await readWikiSnapshot(root)
    expect(pagesDegraded.knowledgePages.find(item => item.id === 'kp_01JABC')?.status).toBe('needs_review')
    expect(pagesDegraded.sourceSummaries.find(item => item.id === 'ss_01JABC')?.status).toBe('available')
  })
})

describe('committing a Wiki change batch', () => {
  it('publishes accepted pages together and writes exact immutable versions', async () => {
    const { root, page: existing } = await setupWiki()
    const updated = changedPage(existing.record, '创造性判断（更新）')
    const created: KnowledgePageRecord = { ...page('kp_01JNEW'), title: '新的主题页' }
    const updatedText = document(updated as unknown as Record<string, unknown>, '\n# 更新后的正文\n')
    const createdText = document(created as unknown as Record<string, unknown>, '\n# 新正文\n')
    const value = batch([
      {
        id: 'chg_UPDATE',
        action: 'update',
        target_id: updated.id,
        risk: 'key',
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256(updatedText),
        reason: '更新标题和正文',
      },
      {
        id: 'chg_CREATE',
        action: 'create',
        target_id: created.id,
        risk: 'key',
        before_sha256: null,
        after_sha256: fileSha256(createdText),
        reason: '补充独立主题',
      },
    ], [
      { change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' },
      { change_id: 'chg_CREATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' },
    ])

    const result = await commitWikiBatch(root, { batch: value, documents: [
      { target_id: updated.id, content: updatedText },
      { target_id: created.id, content: createdText },
    ] })

    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(updatedText)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JNEW.md'), 'utf8')).toBe(createdText)
    expect(JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JTEST.json'), 'utf8'))).toEqual(value)
    expect(await readFile(join(root, '.dsh-ip-wiki/versions/kp_01JABC', `${revisionIdFor('kp_01JABC', fileSha256(existing.content))}.md`), 'utf8'))
      .toBe(existing.content)
    expect(await readFile(join(root, '.dsh-ip-wiki/versions/kp_01JABC', `${revisionIdFor('kp_01JABC', fileSha256(updatedText))}.md`), 'utf8'))
      .toBe(updatedText)
    expect(result.documents.map(item => item.target_id)).toEqual(['kp_01JABC', 'kp_01JNEW'])
    expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).toEqual([])
    expect((await readWikiSnapshot(root)).knowledgePages.map(item => item.title)).toContain('新的主题页')
  })

  it('rejects a cross-file break before touching any durable file', async () => {
    const { root, page: existing } = await setupWiki()
    const before = await tree(root)
    const broken: KnowledgePageRecord = {
      ...page('kp_01JBAD'),
      relations: [{ id: 'rel_missing', type: 'related', target_id: 'kp_01JMISSING' }],
    }
    const content = document(broken as unknown as Record<string, unknown>, '\n# 断链\n')
    const value = batch([{
      id: 'chg_BAD', action: 'create', target_id: broken.id, risk: 'key', before_sha256: null,
      after_sha256: fileSha256(content), reason: '测试整批校验',
    }], [{ change_id: 'chg_BAD', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }])
    await expect(commitWikiBatch(root, { batch: value, documents: [{ target_id: broken.id, content }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'unknown-relation-target' })] })
    expect(existing.record.id).toBe('kp_01JABC')
    expect(await tree(root)).toEqual(before)
  })

  it('rejects a key change with no individual decision', async () => {
    const { root, page: existing } = await setupWiki()
    const before = await tree(root)
    const text = changedPageText(existing, '更新')
    const value = batch([{
      id: 'chg_KEY', action: 'retitle', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '关键更新',
    }])
    await expect(commitWikiBatch(root, { batch: value, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'key-change-not-decided' })] })
    expect(await tree(root)).toEqual(before)
  })

  it('rejects a stale before-image instead of overwriting a concurrent edit', async () => {
    const { root, page: existing } = await setupWiki()
    const external = `${existing.content}\n外部补充\n`
    const text = changedPageText(existing, '更新')
    await write(root, 'Wiki/pages/kp_01JABC.md', external)
    const before = await tree(root)
    const value = batch([{
      id: 'chg_STALE', action: 'retitle', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '并发更新',
    }], [{ change_id: 'chg_STALE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }])
    await expect(commitWikiBatch(root, { batch: value, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'before-hash-mismatch' })] })
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(external)
    expect(await tree(root)).toEqual(before)
  })

  it('rejects unknown, duplicate and rejected decisions before writing', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '更新')
    const base = batch([{
      id: 'chg_ONE', action: 'retitle', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '更新',
    }])
    const withUnknown = { ...base, decisions: [{ change_id: 'chg_UNKNOWN', decision: 'accepted' as const, decided_at: '2026-12-22T16:50:00+08:00' }] }
    const unknownIssues = await failedIssues(commitWikiBatch(root, { batch: withUnknown, documents: [{ target_id: existing.record.id, content: text }] }))
    expect(unknownIssues.map(item => item.code)).toContain('unknown-decision-target')

    const withRejected = { ...base, decisions: [{ change_id: 'chg_ONE', decision: 'rejected' as const, decided_at: '2026-12-22T16:50:00+08:00' }] }
    const rejectedIssues = await failedIssues(commitWikiBatch(root, { batch: withRejected, documents: [{ target_id: existing.record.id, content: text }] }))
    expect(rejectedIssues.map(item => item.code)).toContain('empty-batch')
  })

  it('accepts low-risk changes under the whole-batch confirmation', async () => {
    const { root, page: existing } = await setupWiki()
    const retitled = changedPage(existing.record, '低风险更新')
    const text = document(retitled as unknown as Record<string, unknown>, '\n# 创造性判断\n\n当前正文。\n')
    const value = batch([{
      id: 'chg_LOW', action: 'retitle', target_id: existing.record.id, risk: 'low',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '集中确认',
    }])
    delete value.source_ids
    await commitWikiBatch(root, { batch: value, documents: [{ target_id: existing.record.id, content: text }] })
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(text)
  })

  it('rejects a low-risk declaration when the server finds a key change', async () => {
    const { root, page: existing } = await setupWiki()
    const before = await tree(root)
    const bodyText = changedPageText(existing, '伪装成低风险')
    const bodyBatch = batch([{
      id: 'chg_UNDERSTATEDBODY', action: 'update', target_id: existing.record.id, risk: 'low',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(bodyText), reason: '正文实质变化',
    }])
    expect(await failedIssues(commitWikiBatch(root, { batch: bodyBatch, documents: [{ target_id: existing.record.id, content: bodyText }] })))
      .toContainEqual(expect.objectContaining({ code: 'risk-understated', recordId: existing.record.id }))

    const statusPage = { ...existing.record, status: 'needs_review' as const }
    const statusText = document(statusPage as unknown as Record<string, unknown>, '\n# 创造性判断\n\n当前正文。\n')
    const statusBatch = batch([{
      id: 'chg_UNDERSTATEDSTATUS', action: 'update', target_id: existing.record.id, risk: 'low',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(statusText), reason: '状态变化',
    }])
    expect(await failedIssues(commitWikiBatch(root, { batch: statusBatch, documents: [{ target_id: existing.record.id, content: statusText }] })))
      .toContainEqual(expect.objectContaining({ code: 'risk-understated', recordId: existing.record.id }))
    expect(await tree(root)).toEqual(before)
  })

  it('rejects actions whose declared intent does not match the actual diff', async () => {
    const { root, page: existing } = await setupWiki()
    const body = '\n# 创造性判断\n\n当前正文。\n'
    const keyDecision = (id: string) => [{ change_id: id, decision: 'accepted' as const, decided_at: '2026-12-22T16:50:00+08:00' }]
    const attempt = async (
      id: string,
      action: ChangeBatchRecord['changes'][number]['action'],
      record: KnowledgePageRecord | Record<string, unknown>,
      risk: 'key' | 'low',
      bodyText = body,
    ) => {
      const text = document(record as unknown as Record<string, unknown>, bodyText)
      const value = batch([{
        id,
        action,
        target_id: existing.record.id,
        risk,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256(text),
        reason: '动作语义测试',
      }], risk === 'key' ? keyDecision(id) : undefined)
      return failedIssues(commitWikiBatch(root, { batch: value, documents: [{ target_id: existing.record.id, content: text }] }))
    }
    const same = existing.record as unknown as Record<string, unknown>

    expect((await attempt('chg_RETITLENOOP', 'retitle', { ...same, updated_at: '2026-12-22T17:00:00+08:00' }, 'key'))
      .map(item => item.code)).toContain('action-mismatch')
    expect((await attempt('chg_RETITLEBODY', 'retitle', changedPage(existing.record, '改名'), 'key', '\n# 改名\n'))
      .map(item => item.message).join()).toContain('retitle 变更只能修改标题、别名和时间')
    expect((await attempt('chg_TAGNOOP', 'tag_change', changedPage(existing.record, '改名'), 'low'))
      .map(item => item.message).join()).toContain('tag_change 变更必须修改标签')
    expect((await attempt('chg_TAGEXTRA', 'tag_change', { ...changedPage(existing.record, '改名'), tags: [] }, 'low'))
      .map(item => item.message).join()).toContain('tag_change 变更只能修改标签和时间')
    expect((await attempt('chg_RELNOOP', 'relation_change', changedPage(existing.record, '改名'), 'low'))
      .map(item => item.message).join()).toContain('relation_change 变更必须修改关系')
    const addedRelation = [{ id: 'rel_ADD', type: 'related', target_id: 'kp_01JXYZ' }]
    expect((await attempt('chg_RELEXTRA', 'relation_change', { ...changedPage(existing.record, '改名'), relations: addedRelation }, 'low'))
      .map(item => item.message).join()).toContain('relation_change 变更只能修改关系和时间')
    expect((await attempt('chg_ARCHIVENOOP', 'archive', changedPage(existing.record, '改名'), 'low'))
      .map(item => item.message).join()).toContain('archive 变更必须把状态改为 archived')
  })

  it('commits tag_change, relation_change and archive actions when the diff matches', async () => {
    const body = '\n# 创造性判断\n\n当前正文。\n'
    const commit = async (
      id: string,
      action: ChangeBatchRecord['changes'][number]['action'],
      record: KnowledgePageRecord,
      risk: 'key' | 'low',
    ): Promise<string> => {
      const { root, page: existing } = await setupWiki()
      const text = document(record as unknown as Record<string, unknown>, body)
      const value = batch([{
        id,
        action,
        target_id: existing.record.id,
        risk,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256(text),
        reason: '动作语义成功用例',
      }], risk === 'key' ? [{ change_id: id, decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }] : undefined)
      await commitWikiBatch(root, { batch: value, documents: [{ target_id: existing.record.id, content: text }] })
      return readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')
    }
    const base = page()
    const tagsText = await commit('chg_TAGVALID', 'tag_change', { ...base, tags: [] }, 'low')
    expect(tagsText).toContain('tags: []')
    const relationText = await commit('chg_RELVALID', 'relation_change', {
      ...base,
      relations: [{ id: 'rel_ADD', type: 'related', target_id: 'kp_01JXYZ' }],
    }, 'low')
    expect(relationText).toContain('rel_ADD')
    const archiveText = await commit('chg_ARCHIVEVALID', 'archive', { ...base, status: 'archived' }, 'key')
    expect(archiveText).toContain('status: archived')
  })

  it('requires available evidence to match Raw asset bytes and extracted text', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '证据核对')
    const value = batch([{
      id: 'chg_TRACE', action: 'update', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '核对证据',
    }], [{ change_id: 'chg_TRACE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }])
    const request = { batch: value, documents: [{ target_id: existing.record.id, content: text }] }
    const assetPath = join(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf')
    const extractedPath = join(root, 'Raw/sources/src_01JABC/extracted/page-text.txt')
    const asset = await readFile(assetPath)
    const extracted = await readFile(extractedPath)

    await rm(assetPath)
    expect(await failedIssues(commitWikiBatch(root, request)))
      .toContainEqual(expect.objectContaining({ code: 'evidence-unverified', recordId: existing.record.id }))
    await writeFile(assetPath, asset)
    await writeFile(assetPath, `${asset.toString('utf8')}!`)
    expect(await failedIssues(commitWikiBatch(root, request)))
      .toContainEqual(expect.objectContaining({ code: 'evidence-unverified', recordId: existing.record.id }))
    await writeFile(assetPath, asset)
    await writeFile(extractedPath, '不含引文')
    expect(await failedIssues(commitWikiBatch(root, request)))
      .toContainEqual(expect.objectContaining({ code: 'evidence-unverified', recordId: existing.record.id }))
    await writeFile(extractedPath, extracted)

    await commitWikiBatch(root, request)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(text)
  })

  it('requires a web_anchor locator to resolve against the saved HTML snapshot', async () => {
    const { root, page: existing } = await setupWiki()
    const firstEvidence = existing.record.evidence[0]
    if (firstEvidence === undefined) throw new Error('fixture evidence missing')
    const record: KnowledgePageRecord = {
      ...existing.record,
      updated_at: '2026-12-22T17:00:00+08:00',
      evidence: existing.record.evidence.map((item, index) => index === 0
        ? { ...item, locator: { web_anchor: '#claim-1' } }
        : item),
    }
    const text = document(record as unknown as Record<string, unknown>, '\n# 锚点证据\n')
    const value = batch([{
      id: 'chg_ANCHOR', action: 'update', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '核对网页锚点',
    }], [{ change_id: 'chg_ANCHOR', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }])
    const request = { batch: value, documents: [{ target_id: existing.record.id, content: text }] }
    const manifest = fixture<SourceManifestRecord>('source-manifest.yaml')
    const withHtml = async (html: string): Promise<void> => {
      await write(root, 'Raw/sources/src_01JABC/assets/page.html', html)
      await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml({
        ...manifest,
        files: [
          ...manifest.files.filter(file => file.asset_id !== 'as_PAGE'),
          {
            asset_id: 'as_PAGE',
            path: 'sources/src_01JABC/assets/page.html',
            media_type: 'text/html',
            bytes: Buffer.byteLength(html),
            sha256: fileSha256(html),
          },
        ],
      }))
    }

    await withHtml(`<div id="outside">${firstEvidence.quote}</div>`)
    expect(await failedIssues(commitWikiBatch(root, request)))
      .toContainEqual(expect.objectContaining({ code: 'evidence-unverified', recordId: existing.record.id }))
    await withHtml(`<div id="claim-1">${firstEvidence.quote}</div>`)
    await commitWikiBatch(root, request)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(text)
  })

  it('refuses to overwrite an already committed batch id', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '一次提交')
    const value = batch([{
      id: 'chg_ONCE', action: 'update', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '提交',
    }], [{ change_id: 'chg_ONCE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }])
    const request = { batch: value, documents: [{ target_id: existing.record.id, content: text }] }
    await commitWikiBatch(root, request)
    await expect(commitWikiBatch(root, request)).rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'batch-exists' })] })
  })

  it('requires a committed batch bound to the current Schema version', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '校验批次')
    const valid = batch([{
      id: 'chg_SHAPE', action: 'update', target_id: existing.record.id, risk: 'low',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '校验',
    }])
    const pending = { ...valid, status: 'pending' as const }
    const request = { batch: pending, documents: [{ target_id: existing.record.id, content: text }] }
    expect((await failedIssues(commitWikiBatch(root, request))).map(item => item.code)).toContain('batch-not-committed')

    const staleSchema = { ...valid, schema_snapshot: `sha256:${'0'.repeat(64)}` }
    expect((await failedIssues(commitWikiBatch(root, { batch: staleSchema, documents: request.documents }))).map(item => item.code))
      .toContain('schema-snapshot-mismatch')

    const incomplete = { ...valid } as Partial<ChangeBatchRecord>
    delete incomplete.confirmed_at
    expect((await failedIssues(commitWikiBatch(root, { batch: incomplete as ChangeBatchRecord, documents: request.documents }))).map(item => item.code))
      .toContain('schema-invalid')
  })

  it('rejects duplicate change identities, duplicate targets and duplicate decisions', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '重复变更')
    const duplicate = batch([
      {
        id: 'chg_SAME', action: 'update', target_id: existing.record.id, risk: 'low',
        before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '第一次',
      },
      {
        id: 'chg_SAME', action: 'update', target_id: existing.record.id, risk: 'low',
        before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '第二次',
      },
    ])
    const duplicateCodes = (await failedIssues(commitWikiBatch(root, { batch: duplicate, documents: [{ target_id: existing.record.id, content: text }] })))
      .map(item => item.code)
    expect(duplicateCodes).toContain('duplicate-change-id')
    expect(duplicateCodes).toContain('duplicate-change-target')

    const twoDecisions = batch([{
      id: 'chg_DECIDED', action: 'update', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '决定',
    }], [
      { change_id: 'chg_DECIDED', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' },
      { change_id: 'chg_DECIDED', decision: 'modified', decided_at: '2026-12-22T16:51:00+08:00' },
    ])
    expect((await failedIssues(commitWikiBatch(root, { batch: twoDecisions, documents: [{ target_id: existing.record.id, content: text }] })))
      .map(item => item.code)).toContain('duplicate-decision')
  })

  it('requires exactly one supplied document for every effective change', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '文档匹配')
    const value = batch([{
      id: 'chg_DOC', action: 'update', target_id: existing.record.id, risk: 'low',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '文档',
    }])
    await expect(commitWikiBatch(root, { batch: value, documents: [
      { target_id: existing.record.id, content: text },
      { target_id: existing.record.id, content: text },
    ] })).rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'duplicate-document' })] })

    const matchingCodes = (await failedIssues(commitWikiBatch(root, { batch: value, documents: [{ target_id: 'kp_01JOTHER', content: text }] })))
      .map(item => item.code)
    expect(matchingCodes).toContain('unexpected-document')
    expect(matchingCodes).toContain('document-missing')
  })

  it('checks source references, document shape, identity, hash, privacy and before-image consistency', async () => {
    const { root, page: existing } = await setupWiki()
    const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
    const text = changedPageText(existing, '逐项校验')
    const validChange = {
      id: 'chg_CHECK', action: 'update' as const, target_id: existing.record.id, risk: 'low' as const,
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '校验',
    }
    const unknownSource = { ...batch([validChange]), source_ids: ['src_MISSING'] }
    await expect(commitWikiBatch(root, { batch: unknownSource, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'unknown-batch-source' })] })

    const malformed = '# missing frontmatter\n'
    const malformedBatch = batch([{ ...validChange, after_sha256: fileSha256(malformed) }])
    const malformedIssues = await failedIssues(commitWikiBatch(root, {
      batch: malformedBatch,
      documents: [{ target_id: existing.record.id, content: malformed }],
    }))
    expect(malformedIssues).toContainEqual(expect.objectContaining({
      code: 'frontmatter-invalid',
      file: `documents/${existing.record.id}`,
      recordId: existing.record.id,
    }))

    const wrongId = changedPage(page('kp_01JWRONG'), '错身份')
    const wrongIdText = document(wrongId as unknown as Record<string, unknown>, '\n# 错身份\n')
    const wrongIdBatch = batch([{ ...validChange, after_sha256: fileSha256(wrongIdText) }])
    await expect(commitWikiBatch(root, { batch: wrongIdBatch, documents: [{ target_id: existing.record.id, content: wrongIdText }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'document-id-mismatch' })] })

    const badHash = batch([{ ...validChange, after_sha256: `sha256:${'0'.repeat(64)}` }])
    await expect(commitWikiBatch(root, { batch: badHash, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'after-hash-mismatch' })] })

    const privatePage = { ...changedPage(existing.record, '内部页'), confidentiality: 'confidential' as const }
    const privateText = document(privatePage as unknown as Record<string, unknown>, '\n# 内部页\n')
    const publicBatch = batch([{ ...validChange, after_sha256: fileSha256(privateText) }])
    await expect(commitWikiBatch(root, { batch: publicBatch, documents: [{ target_id: existing.record.id, content: privateText }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'batch-confidentiality-insufficient' })] })

    const secretManifest = { ...manifest, id: 'src_SECRET', title: '保密来源', confidentiality: 'confidential' }
    await write(root, 'Raw/sources/src_SECRET/source.yaml', stringifyYaml(secretManifest))
    const updating = changedPage(existing.record, '标题更新')
    const updatingText = document(updating as unknown as Record<string, unknown>, '\n# 更新\n')
    const leakyBatch = { ...batch([{
      id: 'chg_LEAK',
      action: 'update' as const,
      target_id: existing.record.id,
      risk: 'key' as const,
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(updatingText),
      reason: '引用敏感来源的公开批次',
    }], [{ change_id: 'chg_LEAK', decision: 'accepted' as const, decided_at: '2026-12-22T16:50:00+08:00' }]), source_ids: ['src_SECRET'] }
    await expect(commitWikiBatch(root, { batch: leakyBatch, documents: [{ target_id: existing.record.id, content: updatingText }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'batch-confidentiality-insufficient', recordId: 'src_SECRET' })] })

    const nullBefore = batch([{ ...validChange, before_sha256: null }])
    await expect(commitWikiBatch(root, { batch: nullBefore, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'invalid-before-image' })] })

    const createExisting = batch([{ ...validChange, action: 'create', before_sha256: null }])
    await expect(commitWikiBatch(root, { batch: createExisting, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'current-file-conflict' })] })

    const createWithBefore = batch([{ ...validChange, action: 'create' }])
    await expect(commitWikiBatch(root, { batch: createWithBefore, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'before-hash-mismatch' })] })

    const newText = document(page('kp_01JNEW') as unknown as Record<string, unknown>, '\n# 新页\n')
    const missingBefore = batch([{
      ...validChange,
      target_id: 'kp_01JNEW',
      before_sha256: fileSha256('none'),
      after_sha256: fileSha256(newText),
    }])
    await expect(commitWikiBatch(root, { batch: missingBefore, documents: [{ target_id: 'kp_01JNEW', content: newText }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'before-hash-mismatch' })] })

    const noOp = batch([{ ...validChange, after_sha256: fileSha256(existing.content) }])
    await expect(commitWikiBatch(root, { batch: noOp, documents: [{ target_id: existing.record.id, content: existing.content }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'no-op-change' })] })
  })

  it('derives needs_review for uncertain or expired scope and tolerates a summary without scope', async () => {
    const { root } = await setupWiki()
    const writePage = async (id: string, scope: Record<string, unknown>): Promise<void> => {
      const record = { ...page(id), scope }
      await write(root, `Wiki/pages/${id}.md`, document(record as unknown as Record<string, unknown>, `\n# ${id}\n`))
    }
    await writePage('kp_01JUNC', { jurisdictions: ['CN'], procedures: [], uncertainty: '范围待确认' })
    await writePage('kp_01JPAST', { jurisdictions: [], procedures: [], effective_to: '2020-01-01' })
    await writePage('kp_01JFUTURE', { jurisdictions: [], procedures: [], effective_to: '2099-12-31' })
    await writePage('kp_01JOMIT', { jurisdictions: [], procedures: [] })
    const summary = fixture<SourceSummaryRecord>('source-summary.yaml') as unknown as Record<string, unknown>
    Reflect.deleteProperty(summary, 'scope')
    await write(root, 'Wiki/sources/ss_01JABC.md', document(summary, '\n# 来源摘要\n'))
    const snapshot = await readWikiSnapshot(root)
    const statusOf = (id: string) => snapshot.knowledgePages.find(item => item.id === id)?.status
    expect(statusOf('kp_01JUNC')).toBe('needs_review')
    expect(statusOf('kp_01JPAST')).toBe('needs_review')
    expect(statusOf('kp_01JFUTURE')).toBe('available')
    expect(statusOf('kp_01JOMIT')).toBe('available')
    expect(snapshot.sourceSummaries.find(item => item.id === 'ss_01JABC')?.status).toBe('available')
  })

  it('compares records structurally across key order, empty optionals and reordered evidence', async () => {
    const { root, page: existing } = await setupWiki()
    const record = existing.record
    const frontmatterMatch = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(existing.content) as RegExpExecArray
    const existingBody = existing.content.slice(frontmatterMatch[0].length)
    const after = {
      updated_at: '2026-12-22T17:00:00+08:00',
      created_at: record.created_at,
      evidence: record.evidence,
      scope: { procedures: ['invalidation', 'examination', 'reexamination'], jurisdictions: ['CN'] },
      confidentiality: record.confidentiality,
      status: record.status,
      record_type: record.record_type,
      title: '重排标题',
      id: record.id,
      schema_version: 1,
      aliases: [],
      tags: record.tags,
    }
    const afterText = document(after as unknown as Record<string, unknown>, existingBody)
    const migrationAfter = {
      ...after,
      migration: {
        system: 'patent-workbench',
        source_batch: 'mig_test',
        imported_at: '2026-12-22T10:00:00Z',
        original_records: [{ database: 'wb', kind: 'note', tags: ['旧标签'] }],
      },
    }
    const migrationText = document(migrationAfter as unknown as Record<string, unknown>, existingBody)
    const migrationBatch = batch([{
      id: 'chg_MIGFIELD', action: 'retitle', target_id: record.id, risk: 'low',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(migrationText), reason: '夹带审计字段',
    }], undefined, 'bt_MIGFIELD')
    expect((await failedIssues(commitWikiBatch(root, {
      batch: migrationBatch,
      documents: [{ target_id: record.id, content: migrationText }],
    }))).map(item => item.code)).toContain('action-mismatch')

    const normalizedBatch = batch([{
      id: 'chg_NORM', action: 'retitle', target_id: record.id, risk: 'low',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(afterText), reason: '重排键顺序',
    }], undefined, 'bt_NORMALIZED')
    await commitWikiBatch(root, {
      batch: normalizedBatch,
      documents: [{ target_id: record.id, content: afterText }],
    })
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.knowledgePages.find(item => item.id === record.id)?.title).toBe('重排标题')
  })

  it('commits an updated summary that has no optional scope', async () => {
    const { root } = await setupWiki()
    const summary = fixture<SourceSummaryRecord>('source-summary.yaml') as unknown as Record<string, unknown>
    Reflect.deleteProperty(summary, 'scope')
    const beforeText = document(summary, '\n# 来源摘要\n')
    await write(root, 'Wiki/sources/ss_01JABC.md', beforeText)
    const after = { ...summary, title: '无范围摘要更新', updated_at: '2026-12-22T17:00:00+08:00' }
    const afterText = document(after, '\n# 无范围摘要更新\n')
    const value = batch([{
      id: 'chg_NOSCOPE', action: 'update', target_id: 'ss_01JABC', risk: 'key',
      before_sha256: fileSha256(beforeText), after_sha256: fileSha256(afterText), reason: '更新无范围摘要',
    }], [{ change_id: 'chg_NOSCOPE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }], 'bt_NOSCOPE')
    await commitWikiBatch(root, { batch: value, documents: [{ target_id: 'ss_01JABC', content: afterText }] })
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.sourceSummaries.find(item => item.id === 'ss_01JABC')?.title).toBe('无范围摘要更新')
  })

  it('refuses reviving a merged tag while pages still point at the merge target', async () => {
    const { root } = await setupWiki()
    const before = fixture<TagCatalogRecord>('tag-catalog.yaml')
    const after: TagCatalogRecord = {
      schema_version: 1,
      tags: before.tags.map(tag => tag.id === 'tg_oldcreative'
        ? { id: tag.id, label: tag.label, status: 'active' as const, created_at: '2026-12-22T10:10:00+08:00' }
        : tag),
    }
    const currentBytes = await readFile(join(root, 'Wiki/tags.yaml'))
    const afterText = stringifyYaml(after)
    const value = batch([{
      id: 'chg_REVIVE', action: 'tag_catalog_change', target_id: 'tags', risk: 'low',
      before_sha256: fileSha256(currentBytes), after_sha256: fileSha256(afterText), reason: '直接恢复',
    }], undefined, 'bt_REVIVE')
    const issues = await failedIssues(commitWikiBatch(root, {
      batch: value,
      documents: [{ target_id: 'tags', content: afterText }],
    }))
    expect(issues).toContainEqual(expect.objectContaining({ code: 'tag-catalog-invalid' }))
    expect(issues.map(item => item.message).join()).toContain('已合并标签仍有页面指向合并目标')
  })

  it('commits source summaries through the same gate and paths', async () => {
    const { root } = await setupWiki()
    const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
    const secondManifest = { ...manifest, id: 'src_02JNEW', title: '第二份来源' }
    await write(root, 'Raw/sources/src_02JNEW/source.yaml', stringifyYaml(secondManifest))
    const summary = fixture<SourceSummaryRecord>('source-summary.yaml')
    const newSummary = {
      ...summary,
      id: 'ss_02JNEW',
      source_id: 'src_02JNEW',
      title: '第二份摘要',
      evidence: summary.evidence.map(item => ({ ...item, source_id: 'src_02JNEW' })),
    }
    const newText = document(newSummary as unknown as Record<string, unknown>, '\n# 第二份摘要\n')
    const createBatch = batch([{
      id: 'chg_SUMMARY', action: 'create', target_id: 'ss_02JNEW', risk: 'key', before_sha256: null,
      after_sha256: fileSha256(newText), reason: '建立来源摘要',
    }], [{ change_id: 'chg_SUMMARY', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }], 'bt_SUMMARY1')
    await commitWikiBatch(root, { batch: createBatch, documents: [{ target_id: 'ss_02JNEW', content: newText }] })

    const existingText = await readFile(join(root, 'Wiki/sources/ss_01JABC.md'), 'utf8')
    const existing = parseYaml(/^---\n([\s\S]*?)\n---/u.exec(existingText)?.[1] ?? '') as Record<string, unknown>
    const rewritten = document({ ...existing, title: '来源摘要更新' }, '\n# 更新摘要\n')
    const updateBatch = batch([{
      id: 'chg_SUMMARY2', action: 'update', target_id: 'ss_01JABC', risk: 'key',
      before_sha256: fileSha256(existingText), after_sha256: fileSha256(rewritten), reason: '更新摘要',
    }], [{ change_id: 'chg_SUMMARY2', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }], 'bt_SUMMARY2')
    await commitWikiBatch(root, { batch: updateBatch, documents: [{ target_id: 'ss_01JABC', content: rewritten }] })
    expect((await readWikiSnapshot(root)).sourceSummaries.map(item => item.title)).toContain('来源摘要更新')
  })

  it('refuses to replace a damaged immutable version', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '版本冲突')
    const afterSha = fileSha256(text)
    const versionPath = `.dsh-ip-wiki/versions/${existing.record.id}/${revisionIdFor(existing.record.id, afterSha)}.md`
    await write(root, versionPath, 'damaged')
    const value = batch([{
      id: 'chg_VERSION', action: 'update', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: afterSha, reason: '版本',
    }], [{ change_id: 'chg_VERSION', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }])
    await expect(commitWikiBatch(root, { batch: value, documents: [{ target_id: existing.record.id, content: text }] }))
      .rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'version-conflict' })] })
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)
  })

  it('rolls page writes back when publishing the batch marker fails', async () => {
    if (process.getuid?.() === 0) return
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '失败回滚')
    const batches = join(root, '.dsh-ip-wiki/batches')
    await mkdir(batches, { recursive: true })
    await chmod(batches, 0o555)
    const value = batch([{
      id: 'chg_ROLLBACK', action: 'update', target_id: existing.record.id, risk: 'key',
      before_sha256: fileSha256(existing.content), after_sha256: fileSha256(text), reason: '验证失败回滚',
    }], [{ change_id: 'chg_ROLLBACK', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }])
    try {
      await expect(commitWikiBatch(root, { batch: value, documents: [{ target_id: existing.record.id, content: text }] }))
        .rejects.toThrow()
      expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)
      expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).toEqual([])
    } finally {
      await chmod(batches, 0o755)
    }
  })
})

function changedPageText(existing: ExistingPage, title: string): string {
  return document(changedPage(existing.record, title) as unknown as Record<string, unknown>, `\n# ${title}\n`)
}

describe('recovering interrupted Wiki commits', () => {
  it('restores the before-image when the batch marker was never written', async () => {
    const { root, page: existing } = await setupWiki()
    const after = changedPageText(existing, '恢复后的标题')
    const target = 'Wiki/pages/kp_01JABC.md'
    const stagedBefore = '.dsh-ip-wiki/transactions/bt_RECOVER/staged/before.md'
    await write(root, target, after)
    await write(root, stagedBefore, existing.content)
    await write(root, '.dsh-ip-wiki/transactions/bt_RECOVER/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_RECOVER',
      status: 'applying',
      operations: [{
        relative_path: target,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256(after),
        staged_path: '.dsh-ip-wiki/transactions/bt_RECOVER/staged/after.md',
        before_staged_path: stagedBefore,
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_RECOVER.json',
        after_sha256: fileSha256('never written'),
        staged_path: '.dsh-ip-wiki/transactions/bt_RECOVER/staged/batch.json',
      },
    }))
    expect(await recoverPendingBatchCommits(root)).toBe(1)
    expect(await readFile(join(root, target), 'utf8')).toBe(existing.content)
    await expect(readFile(join(root, '.dsh-ip-wiki/batches/bt_RECOVER.json'))).rejects.toThrow()
    expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).toEqual([])
  })

  it('finishes a journal only after its durable batch marker exists', async () => {
    const { root, page: existing } = await setupWiki()
    const second = page('kp_01JXYZ')
    const secondBefore = await readFile(join(root, 'Wiki/pages/kp_01JXYZ.md'), 'utf8')
    const firstAfter = changedPageText(existing, '先写入')
    const secondAfter = document(changedPage(second, '后写入') as unknown as Record<string, unknown>, '\n# 后写入\n')
    const target1 = 'Wiki/pages/kp_01JABC.md'
    const target2 = 'Wiki/pages/kp_01JXYZ.md'
    const staged2 = '.dsh-ip-wiki/transactions/bt_PARTIAL/staged/2.md'
    const marker = '.dsh-ip-wiki/batches/bt_PARTIAL.json'
    await write(root, target1, firstAfter)
    await write(root, staged2, secondAfter)
    await write(root, marker, 'committed marker')
    await write(root, '.dsh-ip-wiki/transactions/bt_PARTIAL/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_PARTIAL',
      status: 'applying',
      operations: [
        { relative_path: target1, before_sha256: fileSha256(existing.content), after_sha256: fileSha256(firstAfter), staged_path: '.dsh-ip-wiki/transactions/bt_PARTIAL/staged/1.md', before_staged_path: null },
        { relative_path: target2, before_sha256: fileSha256(secondBefore), after_sha256: fileSha256(secondAfter), staged_path: staged2, before_staged_path: null },
      ],
      commit: { relative_path: marker, after_sha256: fileSha256('committed marker'), staged_path: '.dsh-ip-wiki/transactions/bt_PARTIAL/staged/batch.json' },
    }))
    expect(await recoverPendingBatchCommits(root)).toBe(1)
    expect(await readFile(join(root, target1), 'utf8')).toBe(firstAfter)
    expect(await readFile(join(root, target2), 'utf8')).toBe(secondAfter)
    expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).toEqual([])
  })

  it('removes a newly created page when rolling back before the marker', async () => {
    const { root } = await setupWiki()
    const target = 'Wiki/pages/kp_01JROLLBACK.md'
    const after = document(page('kp_01JROLLBACK') as unknown as Record<string, unknown>, '\n# 新页\n')
    await write(root, target, after)
    await write(root, '.dsh-ip-wiki/transactions/bt_CREATE/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_CREATE',
      status: 'applying',
      operations: [{
        relative_path: target,
        before_sha256: null,
        after_sha256: fileSha256(after),
        staged_path: '.dsh-ip-wiki/transactions/bt_CREATE/staged/after.md',
        before_staged_path: null,
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_CREATE.json',
        after_sha256: fileSha256('never written'),
        staged_path: '.dsh-ip-wiki/transactions/bt_CREATE/staged/batch.json',
      },
    }))
    expect(await recoverPendingBatchCommits(root)).toBe(1)
    await expect(readFile(join(root, target))).rejects.toThrow()
  })

  it('leaves an already-before page untouched and ignores unrelated transaction entries', async () => {
    const { root, page: existing } = await setupWiki()
    const target = 'Wiki/pages/kp_01JABC.md'
    await write(root, '.dsh-ip-wiki/transactions/readme.txt', 'not a transaction')
    await write(root, '.dsh-ip-wiki/transactions/bt_UNCHANGED/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_UNCHANGED',
      status: 'applying',
      operations: [{
        relative_path: target,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256('other content'),
        staged_path: '.dsh-ip-wiki/transactions/bt_UNCHANGED/staged/after.md',
        before_staged_path: null,
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_UNCHANGED.json',
        after_sha256: fileSha256('never written'),
        staged_path: '.dsh-ip-wiki/transactions/bt_UNCHANGED/staged/batch.json',
      },
    }))
    expect(await recoverPendingBatchCommits(root)).toBe(1)
    expect(await readFile(join(root, target), 'utf8')).toBe(existing.content)
    expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).toEqual(['readme.txt'])
  })

  it('finishes rollback when an interrupted create never reached the canonical path', async () => {
    const { root } = await setupWiki()
    await write(root, '.dsh-ip-wiki/transactions/bt_NOT_CREATED/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_NOT_CREATED',
      status: 'applying',
      operations: [{
        relative_path: 'Wiki/pages/kp_01JNOTCREATED.md',
        before_sha256: null,
        after_sha256: fileSha256('new'),
        staged_path: '.dsh-ip-wiki/transactions/bt_NOT_CREATED/staged/after.md',
        before_staged_path: null,
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_NOT_CREATED.json',
        after_sha256: fileSha256('never written'),
        staged_path: '.dsh-ip-wiki/transactions/bt_NOT_CREATED/staged/batch.json',
      },
    }))
    expect(await recoverPendingBatchCommits(root)).toBe(1)
    expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).toEqual([])
  })

  it('blocks rollback when a required pre-commit page disappeared', async () => {
    const { root, page: existing } = await setupWiki()
    const target = 'Wiki/pages/kp_01JABC.md'
    await rm(join(root, target))
    await write(root, '.dsh-ip-wiki/transactions/bt_MISSING/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_MISSING',
      status: 'applying',
      operations: [{
        relative_path: target,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256('new'),
        staged_path: '.dsh-ip-wiki/transactions/bt_MISSING/staged/after.md',
        before_staged_path: '.dsh-ip-wiki/transactions/bt_MISSING/staged/before.md',
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_MISSING.json',
        after_sha256: fileSha256('never written'),
        staged_path: '.dsh-ip-wiki/transactions/bt_MISSING/staged/batch.json',
      },
    }))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })
  })

  it('blocks rollback when its before-image backup is absent or damaged', async () => {
    const { root, page: existing } = await setupWiki()
    const target = 'Wiki/pages/kp_01JABC.md'
    const after = changedPageText(existing, '待回滚')
    await write(root, target, after)
    const journalPath = '.dsh-ip-wiki/transactions/bt_BACKUP/journal.json'
    const journal = {
      schema_version: 1,
      batch_id: 'bt_BACKUP',
      status: 'applying',
      operations: [{
        relative_path: target,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256(after),
        staged_path: '.dsh-ip-wiki/transactions/bt_BACKUP/staged/after.md',
        before_staged_path: '.dsh-ip-wiki/transactions/bt_BACKUP/staged/before.md',
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_BACKUP.json',
        after_sha256: fileSha256('never written'),
        staged_path: '.dsh-ip-wiki/transactions/bt_BACKUP/staged/batch.json',
      },
    }
    await write(root, journalPath, JSON.stringify(journal))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })
    await write(root, journalPath, JSON.stringify({
      ...journal,
      operations: [{ ...journal.operations[0], before_staged_path: null }],
    }))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })
    await write(root, journalPath, JSON.stringify(journal))
    await write(root, '.dsh-ip-wiki/transactions/bt_BACKUP/staged/before.md', 'damaged')
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })
  })

  it('blocks forward recovery when the page or staged replacement is missing or foreign', async () => {
    const { root, page: existing } = await setupWiki()
    const target = 'Wiki/pages/kp_01JABC.md'
    const after = changedPageText(existing, '待完成')
    const marker = '.dsh-ip-wiki/batches/bt_FORWARD.json'
    const journalPath = '.dsh-ip-wiki/transactions/bt_FORWARD/journal.json'
    const journal = {
      schema_version: 1,
      batch_id: 'bt_FORWARD',
      status: 'applying',
      operations: [{
        relative_path: target,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256(after),
        staged_path: '.dsh-ip-wiki/transactions/bt_FORWARD/staged/after.md',
        before_staged_path: '.dsh-ip-wiki/transactions/bt_FORWARD/staged/before.md',
      }],
      commit: { relative_path: marker, after_sha256: fileSha256('marker'), staged_path: '.dsh-ip-wiki/transactions/bt_FORWARD/staged/batch.json' },
    }
    await write(root, marker, 'marker')
    await write(root, target, 'foreign')
    await write(root, journalPath, JSON.stringify(journal))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })

    await write(root, target, existing.content)
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })

    await rm(join(root, target))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })
  })

  it('rejects a batch marker whose bytes differ from the applying journal', async () => {
    const { root } = await setupWiki()
    const marker = '.dsh-ip-wiki/batches/bt_MISMATCH.json'
    await write(root, marker, 'someone else')
    await write(root, '.dsh-ip-wiki/transactions/bt_MISMATCH/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_MISMATCH',
      status: 'applying',
      operations: [],
      commit: { relative_path: marker, after_sha256: fileSha256('confirmed batch'), staged_path: '.dsh-ip-wiki/transactions/bt_MISMATCH/staged/batch.json' },
    }))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })
  })

  it('stops rather than overwrite an unrecognized external edit during rollback', async () => {
    const { root, page: existing } = await setupWiki()
    const target = 'Wiki/pages/kp_01JABC.md'
    const after = changedPageText(existing, '待恢复')
    const external = `${existing.content}\n后来手工修改\n`
    await write(root, target, external)
    await write(root, '.dsh-ip-wiki/transactions/bt_CONFLICT/journal.json', JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_CONFLICT',
      status: 'applying',
      operations: [{
        relative_path: target,
        before_sha256: fileSha256(existing.content),
        after_sha256: fileSha256(after),
        staged_path: '.dsh-ip-wiki/transactions/bt_CONFLICT/staged/1.md',
        before_staged_path: '.dsh-ip-wiki/transactions/bt_CONFLICT/staged/before.md',
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_CONFLICT.json',
        after_sha256: fileSha256('never written'),
        staged_path: '.dsh-ip-wiki/transactions/bt_CONFLICT/staged/batch.json',
      },
    }))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'recovery-conflict' })],
    })
    expect(await readFile(join(root, target), 'utf8')).toBe(external)
  })

  it('removes a staged directory that never reached the durable journal', async () => {
    const { root } = await setupWiki()
    await write(root, '.dsh-ip-wiki/transactions/bt_ORPHAN/staged/page.md', 'never visible')
    expect(await recoverPendingBatchCommits(root)).toBe(0)
    expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).toEqual([])
  })

  it('rejects a corrupt journal instead of guessing how to recover', async () => {
    const { root } = await setupWiki()
    await write(root, '.dsh-ip-wiki/transactions/bt_BROKEN/journal.json', '{not-json')
    await expect(recoverPendingBatchCommits(root)).rejects.toThrow(/journal/u)
  })

  it('rejects a structurally incomplete journal without touching files', async () => {
    const { root } = await setupWiki()
    const path = '.dsh-ip-wiki/transactions/bt_BROKEN/journal.json'
    await write(root, path, JSON.stringify({ operations: [] }))
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'invalid-journal' })],
    })
    await write(root, path, 'null')
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'invalid-journal' })],
    })
    await write(root, path, '[]')
    await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: 'invalid-journal' })],
    })
    for (const commit of [null, [], 'text']) {
      await write(root, path, JSON.stringify({
        schema_version: 1,
        status: 'applying',
        batch_id: 'bt_BROKEN',
        commit,
        operations: [],
      }))
      await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
        issues: [expect.objectContaining({ code: 'invalid-journal' })],
      })
    }
  })

  it('rejects journal paths that leave or alias the library root', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-journal-path-'))
    temporaryRoots.push(base)
    const root = join(base, 'library')
    const victim = join(base, 'victim.txt')
    await writeFile(victim, 'outside')
    const journalPath = '.dsh-ip-wiki/transactions/bt_BAD/journal.json'
    const journal = (relativePath: string) => JSON.stringify({
      schema_version: 1,
      batch_id: 'bt_BAD',
      status: 'applying',
      operations: [{
        relative_path: relativePath,
        before_sha256: null,
        after_sha256: fileSha256('outside'),
        staged_path: '.dsh-ip-wiki/transactions/bt_BAD/staged/after.md',
        before_staged_path: null,
      }],
      commit: {
        relative_path: '.dsh-ip-wiki/batches/bt_BAD.json',
        after_sha256: fileSha256('never'),
        staged_path: '.dsh-ip-wiki/transactions/bt_BAD/staged/batch.json',
      },
    })
    for (const relativePath of [
      '../victim.txt',
      '/etc/passwd',
      'Wiki/pages/./kp_01JABC.md',
      'Wiki\\pages\\kp_01JABC.md',
      '',
    ]) {
      await write(root, journalPath, journal(relativePath))
      await expect(recoverPendingBatchCommits(root)).rejects.toMatchObject({
        issues: [expect.objectContaining({ code: 'invalid-journal' })],
      })
      expect(await readFile(victim, 'utf8')).toBe('outside')
    }
  })
})
