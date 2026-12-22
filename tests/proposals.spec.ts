/**
 * Pending Wiki proposals: store proposed batches and their full after-images
 * under `.dsh-ip-wiki/proposals/` without touching Wiki until a person confirms.
 */
import { readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  ChangeBatchRecord,
  KnowledgePageRecord,
  SourceManifestRecord,
  SourceSummaryRecord,
  TagCatalogRecord,
} from '../src/host/data-model'
import { currentSchemaSnapshot, fileSha256 } from '../src/host/record-runtime'
import {
  WikiStoreValidationError,
  confirmWikiProposal,
  createWikiProposal,
  listWikiProposals,
  readWikiProposal,
  readWikiSnapshot,
  rejectWikiProposal,
  revisionIdFor,
  type BatchDocument,
  type WikiProposal,
} from '../src/index'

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
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-proposal-'))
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

function changedPageText(existing: ExistingPage, title: string): string {
  return document(changedPage(existing.record, title) as unknown as Record<string, unknown>, `\n# ${title}\n`)
}

function pendingBatch(
  changes: ChangeBatchRecord['changes'],
  id = 'bt_01JTEST',
  createdAt = '2026-12-22T16:45:00+08:00',
  extra: Partial<ChangeBatchRecord> = {},
): ChangeBatchRecord {
  return {
    schema_version: 1,
    id,
    status: 'pending',
    kind: 'ingest',
    source_ids: ['src_01JABC'],
    schema_snapshot: currentSchemaSnapshot(),
    confidentiality: 'public',
    created_at: createdAt,
    changes,
    ...extra,
  }
}

function updateChange(existing: ExistingPage, text: string, risk: 'key' | 'low' = 'key'): ChangeBatchRecord['changes'][number] {
  return {
    id: 'chg_UPDATE',
    action: 'update',
    target_id: existing.record.id,
    risk,
    before_sha256: fileSha256(existing.content),
    after_sha256: fileSha256(text),
    reason: '更新页面',
  }
}

function retitleText(record: KnowledgePageRecord, title: string): string {
  return document({ ...record, title, updated_at: '2026-12-22T17:00:00+08:00' }, '\n# 创造性判断\n\n当前正文。\n')
}

async function tree(root: string, skipPrefix?: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  async function visit(relative: string): Promise<void> {
    const entries = await readdir(join(root, relative), { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (skipPrefix !== undefined && (child === skipPrefix || child.startsWith(`${skipPrefix}/`))) continue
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

describe('pending Wiki proposals', () => {
  it('stores a pending batch and its after-images without touching Wiki or Raw', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '创造性判断（提案）')
    const batch = pendingBatch([updateChange(existing, text)])
    const documents: readonly BatchDocument[] = [{ target_id: existing.record.id, content: text }]
    const durableBefore = await tree(root, '.dsh-ip-wiki/proposals')

    const created = await createWikiProposal(root, { batch, documents })

    expect(created).toEqual({ batch, documents })
    expect(JSON.parse(await readFile(join(root, '.dsh-ip-wiki/proposals/bt_01JTEST/batch.json'), 'utf8'))).toEqual(batch)
    expect(await readFile(join(root, '.dsh-ip-wiki/proposals/bt_01JTEST/documents/kp_01JABC.md'), 'utf8')).toBe(text)
    expect(await tree(root, '.dsh-ip-wiki/proposals')).toEqual(durableBefore)
    expect((await readWikiSnapshot(root)).knowledgePages.find(item => item.id === 'kp_01JABC')?.title).toBe('创造性判断')
    expect(await readWikiProposal(root, 'bt_01JTEST')).toEqual({ batch, documents })
    expect(await listWikiProposals(root)).toEqual([{ batch, documents }])
  })

  it('lists pending proposals in creation order and ignores unrelated or finalized entries', async () => {
    const { root, page: existing } = await setupWiki()
    const lowText = retitleText(existing.record, '低风险改名')
    const lowBatch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(lowText),
      reason: '改名',
    }], 'bt_01JA', '2026-12-22T16:40:00+08:00')
    const tiedBatch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(lowText),
      reason: '改名',
    }], 'bt_01JB', '2026-12-22T16:40:00+08:00')
    const laterText = retitleText(existing.record, '更晚的改名')
    const laterBatch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(laterText),
      reason: '改名',
    }], 'bt_01JC', '2026-12-22T16:50:00+08:00')
    const finalizedBatch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(lowText),
      reason: '已确认',
    }], 'bt_01JZ', '2026-12-22T16:45:00+08:00')

    for (const [batch, content] of [[laterBatch, laterText], [tiedBatch, lowText], [lowBatch, lowText], [finalizedBatch, lowText]] as const) {
      await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content }] })
    }
    await write(root, '.dsh-ip-wiki/batches/bt_01JZ.json', '{}')
    await write(root, '.dsh-ip-wiki/proposals/notes.txt', 'ignored')
    await mkdir(join(root, '.dsh-ip-wiki/proposals/not-a-batch'), { recursive: true })
    await mkdir(join(root, '.dsh-ip-wiki/proposals/bt_EMPTY'), { recursive: true })

    const listed = await listWikiProposals(root)
    expect(listed.map(proposal => proposal.batch.id)).toEqual(['bt_01JA', 'bt_01JB', 'bt_01JC'])
    expect(await readWikiProposal(root, 'bt_01JZ')).toBeUndefined()
    expect(await readWikiProposal(root, '../escape')).toBeUndefined()
  })

  it('refuses malformed pending batches, stale before-images and dishonest risk labels', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '提案')
    const valid = pendingBatch([updateChange(existing, text)])
    const documents = [{ target_id: existing.record.id, content: text }]
    const before = await tree(root)

    const committed = { ...valid, status: 'committed' as const, confirmed_at: '2026-12-22T16:50:00+08:00' }
    expect((await failedIssues(createWikiProposal(root, { batch: committed, documents }))).map(item => item.code))
      .toContain('proposal-not-pending')

    const decided = pendingBatch([updateChange(existing, text)], 'bt_01JTEST', '2026-12-22T16:45:00+08:00', {
      decisions: [{ change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }],
    })
    expect((await failedIssues(createWikiProposal(root, { batch: decided, documents }))).map(item => item.code))
      .toContain('proposal-decisions-present')

    const staleSchema = { ...valid, schema_snapshot: `sha256:${'0'.repeat(64)}` }
    expect((await failedIssues(createWikiProposal(root, { batch: staleSchema, documents }))).map(item => item.code))
      .toContain('schema-snapshot-mismatch')

    const staleBefore = pendingBatch([{ ...updateChange(existing, text), before_sha256: fileSha256('old') }])
    expect((await failedIssues(createWikiProposal(root, { batch: staleBefore, documents }))).map(item => item.code))
      .toContain('before-hash-mismatch')

    const understated = pendingBatch([updateChange(existing, text, 'low')])
    expect((await failedIssues(createWikiProposal(root, { batch: understated, documents }))).map(item => item.code))
      .toContain('risk-understated')

    expect(await tree(root)).toEqual(before)
  })

  it('refuses reused ids and replaces an incomplete proposal directory', async () => {
    const { root, page: existing } = await setupWiki()
    const text = retitleText(existing.record, '重名提案')
    const batch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(text),
      reason: '改名',
    }])
    const request = { batch, documents: [{ target_id: existing.record.id, content: text }] }

    await write(root, '.dsh-ip-wiki/proposals/bt_01JTEST/documents/junk.md', 'partial')
    await createWikiProposal(root, request)
    expect(await readdir(join(root, '.dsh-ip-wiki/proposals/bt_01JTEST/documents'))).toEqual(['kp_01JABC.md'])

    expect((await failedIssues(createWikiProposal(root, request))).map(item => item.code))
      .toContain('proposal-exists')

    await rm(join(root, '.dsh-ip-wiki/proposals'), { recursive: true, force: true })
    await write(root, '.dsh-ip-wiki/batches/bt_01JTEST.json', '{}')
    expect((await failedIssues(createWikiProposal(root, request))).map(item => item.code))
      .toContain('batch-exists')
  })

  it('reports corrupt stored proposal files with their paths', async () => {
    const { root, page: existing } = await setupWiki()
    const text = retitleText(existing.record, '损坏提案')
    const batch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(text),
      reason: '改名',
    }])
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: text }] })
    const batchPath = join(root, '.dsh-ip-wiki/proposals/bt_01JTEST/batch.json')
    const docPath = join(root, '.dsh-ip-wiki/proposals/bt_01JTEST/documents/kp_01JABC.md')

    await writeFile(batchPath, '{')
    expect(await failedIssues(readWikiProposal(root, 'bt_01JTEST')))
      .toContainEqual(expect.objectContaining({ code: 'proposal-corrupt' }))

    await writeFile(batchPath, JSON.stringify({ id: 'bt_01JTEST' }))
    expect(await failedIssues(readWikiProposal(root, 'bt_01JTEST')))
      .toContainEqual(expect.objectContaining({ code: 'schema-invalid', file: '.dsh-ip-wiki/proposals/bt_01JTEST/batch.json' }))

    await writeFile(batchPath, JSON.stringify({ ...batch, id: 'bt_OTHER' }))
    expect(await failedIssues(readWikiProposal(root, 'bt_01JTEST')))
      .toContainEqual(expect.objectContaining({ code: 'proposal-corrupt' }))

    await writeFile(batchPath, JSON.stringify({ ...batch, status: 'rejected' }))
    expect(await failedIssues(readWikiProposal(root, 'bt_01JTEST')))
      .toContainEqual(expect.objectContaining({ code: 'proposal-corrupt' }))

    await writeFile(batchPath, JSON.stringify(batch))
    await rm(docPath)
    expect(await failedIssues(readWikiProposal(root, 'bt_01JTEST')))
      .toContainEqual(expect.objectContaining({ code: 'proposal-corrupt' }))

    await writeFile(docPath, 'tampered')
    expect(await failedIssues(readWikiProposal(root, 'bt_01JTEST')))
      .toContainEqual(expect.objectContaining({ code: 'proposal-corrupt' }))
  })
})

describe('proposal ordering, cleanup and pending-commit recovery', () => {
  it('orders proposals by instant rather than raw offset text and breaks ties by id', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '排序')
    for (const [id, changedId, createdAt] of [
      ['bt_OLD', 'chg_OLD', '2026-12-22T10:00:00+08:00'],
      ['bt_NEW', 'chg_NEW', '2026-12-22T05:00:00Z'],
      ['bt_B', 'chg_B', '2026-12-22T06:00:00Z'],
      ['bt_A', 'chg_A', '2026-12-22T06:00:00Z'],
    ] as const) {
      await createWikiProposal(root, {
        batch: pendingBatch([{ ...updateChange(existing, text), id: changedId }], id, createdAt),
        documents: [{ target_id: existing.record.id, content: text }],
      })
    }
    const proposals = await listWikiProposals(root)
    expect(proposals.map(item => item.batch.id)).toEqual(['bt_OLD', 'bt_NEW', 'bt_A', 'bt_B'])
  })

  it('recovers an unfinished transaction before creating a proposal', async () => {
    const { root, page: existing } = await setupWiki()
    await write(root, '.dsh-ip-wiki/transactions/bt_ORPHAN/staged/old.md', 'stale')
    const text = changedPageText(existing, '恢复后提案')
    await createWikiProposal(root, {
      batch: pendingBatch([{ ...updateChange(existing, text), id: 'chg_RECOVER' }], 'bt_RECOVER'),
      documents: [{ target_id: existing.record.id, content: text }],
    })
    expect(await readdir(join(root, '.dsh-ip-wiki/transactions'))).not.toContain('bt_ORPHAN')
  })

  it('reports success and hides the proposal when cleanup fails after commit', async () => {
    if (process.getuid?.() === 0) return
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '清理失败')
    await createWikiProposal(root, {
      batch: pendingBatch([updateChange(existing, text)], 'bt_CLEANUP'),
      documents: [{ target_id: existing.record.id, content: text }],
    })
    const proposalDir = join(root, '.dsh-ip-wiki/proposals/bt_CLEANUP')
    await chmod(proposalDir, 0o555)
    try {
      const result = await confirmWikiProposal(root, 'bt_CLEANUP', {
        confirmed_at: '2026-12-22T16:50:00+08:00',
        decisions: [{ change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }],
      })
      expect(result.batch_id).toBe('bt_CLEANUP')
      expect(await readWikiProposal(root, 'bt_CLEANUP')).toBeUndefined()
      expect(await listWikiProposals(root)).toEqual([])
      expect((await readWikiSnapshot(root)).knowledgePages.find(item => item.id === existing.record.id)?.title).toBe('清理失败')
    } finally {
      await chmod(proposalDir, 0o755)
    }
  })
})

describe('confirming and rejecting proposals', () => {
  it('confirms a key-change proposal with per-change decisions and publishes versions', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '确认后的标题')
    const batch = pendingBatch([updateChange(existing, text)])
    const proposal: WikiProposal = { batch, documents: [{ target_id: existing.record.id, content: text }] }
    await createWikiProposal(root, proposal)
    const decisions = [{ change_id: 'chg_UPDATE', decision: 'accepted' as const, decided_at: '2026-12-22T16:50:00+08:00' }]

    const result = await confirmWikiProposal(root, 'bt_01JTEST', {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions,
    })

    expect(result.batch_id).toBe('bt_01JTEST')
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(text)
    const stored = JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JTEST.json'), 'utf8')) as ChangeBatchRecord
    expect(stored).toEqual({ ...batch, status: 'committed', confirmed_at: '2026-12-22T16:50:00+08:00', decisions })
    expect(await readFile(join(root, '.dsh-ip-wiki/versions/kp_01JABC', `${revisionIdFor('kp_01JABC', fileSha256(text))}.md`), 'utf8'))
      .toBe(text)
    expect(await readWikiProposal(root, 'bt_01JTEST')).toBeUndefined()
    expect(await listWikiProposals(root)).toEqual([])
  })

  it('confirms low-risk changes without decisions and accepts identical overrides', async () => {
    const { root, page: existing } = await setupWiki()
    const text = retitleText(existing.record, '低风险改名')
    const batch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(text),
      reason: '集中确认',
    }])
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: text }] })

    await confirmWikiProposal(root, 'bt_01JTEST', {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      documents: [{ target_id: existing.record.id, content: text }],
    })

    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(text)
    const stored = JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JTEST.json'), 'utf8')) as ChangeBatchRecord
    expect(stored.status).toBe('committed')
    expect(stored.decisions).toBeUndefined()
  })

  it('stores and confirms a tag catalog proposal under documents/tags.yaml', async () => {
    const { root } = await setupWiki()
    const before = await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')
    const existingCatalog = fixture<TagCatalogRecord>('tag-catalog.yaml')
    const after = stringifyYaml({
      ...existingCatalog,
      tags: [
        ...existingCatalog.tags,
        { id: 'tg_novelty', label: '新颖性', status: 'active', created_at: '2026-12-22T10:05:00+08:00' },
      ],
    })
    const batch = pendingBatch([{
      id: 'chg_TAGS',
      action: 'tag_catalog_change',
      target_id: 'tags',
      risk: 'low',
      before_sha256: fileSha256(before),
      after_sha256: fileSha256(after),
      reason: '新增标签',
    }], 'bt_01JTAGPROP')
    const documents = [{ target_id: 'tags', content: after }]

    await createWikiProposal(root, { batch, documents })
    expect(await readFile(join(root, '.dsh-ip-wiki/proposals/bt_01JTAGPROP/documents/tags.yaml'), 'utf8')).toBe(after)
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(before)
    expect(await readWikiProposal(root, 'bt_01JTAGPROP')).toEqual({ batch, documents })

    await confirmWikiProposal(root, 'bt_01JTAGPROP', { confirmed_at: '2026-12-22T16:50:00+08:00' })

    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(after)
    expect((await readWikiSnapshot(root)).tagCatalog.tags.map(tag => tag.id)).toContain('tg_novelty')
    expect(await readWikiProposal(root, 'bt_01JTAGPROP')).toBeUndefined()
  })

  it('supports modified wording and requires a modified decision for changed bytes', async () => {
    const { root, page: existing } = await setupWiki()
    const proposedText = changedPageText(existing, '智能体提案标题')
    const revisedText = changedPageText(existing, '人修改后的标题')
    const batch = pendingBatch([updateChange(existing, proposedText)])
    const batchId = 'bt_01JTEST'
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: proposedText }] })

    const acceptedIssues = await failedIssues(confirmWikiProposal(root, batchId, {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions: [{ change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }],
      documents: [{ target_id: existing.record.id, content: revisedText }],
    }))
    expect(acceptedIssues.map(item => item.code)).toContain('modified-decision-required')
    expect(await readWikiProposal(root, batchId)).toBeDefined()

    await confirmWikiProposal(root, batchId, {
      confirmed_at: '2026-12-22T16:51:00+08:00',
      decisions: [{ change_id: 'chg_UPDATE', decision: 'modified', decided_at: '2026-12-22T16:51:00+08:00', note: '调整措辞' }],
      documents: [{ target_id: existing.record.id, content: revisedText }],
    })
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(revisedText)
    const stored = JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JTEST.json'), 'utf8')) as ChangeBatchRecord
    expect(stored.changes[0]?.after_sha256).toBe(fileSha256(revisedText))
  })

  it('rejects duplicate or unexpected override documents before publishing', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '覆盖文档')
    const batch = pendingBatch([updateChange(existing, text)])
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: text }] })
    const decision = [{ change_id: 'chg_UPDATE', decision: 'accepted' as const, decided_at: '2026-12-22T16:50:00+08:00' }]

    const duplicate = await failedIssues(confirmWikiProposal(root, 'bt_01JTEST', {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions: decision,
      documents: [
        { target_id: existing.record.id, content: text },
        { target_id: existing.record.id, content: text },
      ],
    }))
    expect(duplicate.map(item => item.code)).toContain('duplicate-document')

    const unexpected = await failedIssues(confirmWikiProposal(root, 'bt_01JTEST', {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions: decision,
      documents: [{ target_id: 'kp_01JOTHER', content: text }],
    }))
    expect(unexpected.map(item => item.code)).toContain('unexpected-document')
    expect(await readWikiProposal(root, 'bt_01JTEST')).toBeDefined()
  })

  it('refuses a replacement document for a rejected change', async () => {
    const { root, page: existing } = await setupWiki()
    const firstText = changedPageText(existing, '保留更新')
    const secondRecord = page('kp_01JXYZ')
    const secondText = document(
      { ...secondRecord, title: '被拒绝的改名', updated_at: '2026-12-22T17:00:00+08:00' },
      '\n# 另一页\n',
    )
    const batch = pendingBatch([
      updateChange(existing, firstText),
      {
        id: 'chg_SECOND',
        action: 'retitle',
        target_id: 'kp_01JXYZ',
        risk: 'low',
        before_sha256: fileSha256(await readFile(join(root, 'Wiki/pages/kp_01JXYZ.md'), 'utf8')),
        after_sha256: fileSha256(secondText),
        reason: '改名',
      },
    ])
    await createWikiProposal(root, {
      batch,
      documents: [
        { target_id: 'kp_01JABC', content: firstText },
        { target_id: 'kp_01JXYZ', content: secondText },
      ],
    })

    const issues = await failedIssues(confirmWikiProposal(root, 'bt_01JTEST', {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions: [
        { change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' },
        { change_id: 'chg_SECOND', decision: 'rejected', decided_at: '2026-12-22T16:50:00+08:00' },
      ],
      documents: [{ target_id: 'kp_01JXYZ', content: secondText }],
    }))
    expect(issues.map(item => item.code)).toContain('unexpected-document')
    expect(await readWikiProposal(root, 'bt_01JTEST')).toBeDefined()
  })

  it('commits accepted changes while rejected changes leave Wiki untouched', async () => {
    const { root, page: existing } = await setupWiki()
    const secondBefore = await readFile(join(root, 'Wiki/pages/kp_01JXYZ.md'), 'utf8')
    const secondRecord = page('kp_01JXYZ')
    const firstText = changedPageText(existing, '保留的更新')
    const secondText = document(
      { ...secondRecord, title: '被拒绝的改名', updated_at: '2026-12-22T17:00:00+08:00' },
      '\n# 另一页\n',
    )
    const batch = pendingBatch([
      updateChange(existing, firstText),
      {
        id: 'chg_SECOND',
        action: 'retitle',
        target_id: 'kp_01JXYZ',
        risk: 'low',
        before_sha256: fileSha256(secondBefore),
        after_sha256: fileSha256(secondText),
        reason: '改名',
      },
    ])
    await createWikiProposal(root, {
      batch,
      documents: [
        { target_id: 'kp_01JABC', content: firstText },
        { target_id: 'kp_01JXYZ', content: secondText },
      ],
    })

    await confirmWikiProposal(root, 'bt_01JTEST', {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions: [
        { change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' },
        { change_id: 'chg_SECOND', decision: 'rejected', decided_at: '2026-12-22T16:50:00+08:00', note: '不改' },
      ],
    })

    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(firstText)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JXYZ.md'), 'utf8')).toBe(secondBefore)
  })

  it('keeps a proposal pending when confirmation fails on missing decisions or stale state', async () => {
    const { root, page: existing } = await setupWiki()
    const text = changedPageText(existing, '等待决定')
    const batch = pendingBatch([updateChange(existing, text)])
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: text }] })

    expect((await failedIssues(confirmWikiProposal(root, 'bt_01JTEST', { confirmed_at: '2026-12-22T16:50:00+08:00' })))
      .map(item => item.code)).toContain('key-change-not-decided')
    expect(await readWikiProposal(root, 'bt_01JTEST')).toBeDefined()

    const external = `${existing.content}\n外部修改\n`
    await write(root, 'Wiki/pages/kp_01JABC.md', external)
    expect((await failedIssues(confirmWikiProposal(root, 'bt_01JTEST', {
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions: [{ change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }],
    }))).map(item => item.code)).toContain('before-hash-mismatch')
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(external)
    expect(await readWikiProposal(root, 'bt_01JTEST')).toBeDefined()
    expect((await failedIssues(confirmWikiProposal(root, 'bt_MISSING', { confirmed_at: '2026-12-22T16:50:00+08:00' })))
      .map(item => item.code)).toContain('proposal-not-found')
  })

  it('records a rejected proposal as a durable batch and removes the pending copy', async () => {
    const { root, page: existing } = await setupWiki()
    const text = retitleText(existing.record, '被退回的提案')
    const batch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(text),
      reason: '退回测试',
    }])
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: text }] })
    const worldBefore = await tree(root, '.dsh-ip-wiki')

    const decisions = [{ change_id: 'chg_RETITLE', decision: 'rejected' as const, decided_at: '2026-12-22T16:50:00+08:00', note: '方向不对' }]
    const rejected = await rejectWikiProposal(root, 'bt_01JTEST', { decisions })

    expect(rejected).toEqual({ ...batch, status: 'rejected', decisions })
    expect(JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JTEST.json'), 'utf8'))).toEqual(rejected)
    expect(await readWikiProposal(root, 'bt_01JTEST')).toBeUndefined()
    expect(await tree(root, '.dsh-ip-wiki')).toEqual(worldBefore)
    expect(await readdir(join(root, '.dsh-ip-wiki/proposals'))).toEqual([])

    const secondText = retitleText(existing.record, '另一份提案')
    const secondBatch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(secondText),
      reason: '无决定退回',
    }], 'bt_01JSECOND')
    await createWikiProposal(root, { batch: secondBatch, documents: [{ target_id: existing.record.id, content: secondText }] })
    const plainRejected = await rejectWikiProposal(root, 'bt_01JSECOND')
    expect(plainRejected.decisions).toBeUndefined()
    expect(plainRejected.status).toBe('rejected')

    expect((await failedIssues(rejectWikiProposal(root, 'bt_01JTEST'))).map(item => item.code))
      .toContain('proposal-not-found')
  })

  it('validates decisions recorded with a rejected proposal', async () => {
    const { root, page: existing } = await setupWiki()
    const text = retitleText(existing.record, '无效决定')
    const batch = pendingBatch([{
      id: 'chg_RETITLE',
      action: 'retitle',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(text),
      reason: '无效决定',
    }])
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: text }] })

    const issues = await failedIssues(rejectWikiProposal(root, 'bt_01JTEST', {
      decisions: [{ change_id: 'chg_UNKNOWN', decision: 'rejected', decided_at: '2026-12-22T16:50:00+08:00' }],
    }))
    expect(issues.map(item => item.code)).toContain('unknown-decision-target')
    expect(await readWikiProposal(root, 'bt_01JTEST')).toBeDefined()
  })
})
