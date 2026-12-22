/**
 * Tag unmerge proposals: reverse a committed merge batch from immutable
 * history, skipping pages changed after the merge or missing usable history.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  TagRecord,
} from '../src/host/data-model'
import { currentSchemaSnapshot, fileSha256, parseMarkdownRecord } from '../src/host/record-runtime'
import {
  WikiStoreValidationError,
  commitWikiBatch,
  confirmWikiProposal,
  createTagMergeProposal,
  createTagUnmergeProposal,
  readWikiSnapshot,
  revisionIdFor,
  type WikiProposal,
} from '../src/host/wiki-store'

const fixtureRoot = process.cwd()
const temporaryRoots: string[] = []
const CREATED = '2026-12-22T18:20:00+08:00'
const UNMERGED = '2026-12-22T19:00:00+08:00'

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function fixture<T>(name: string): T {
  return parseYaml(readFileSync(join(fixtureRoot, 'tests/fixtures/data-model', name), 'utf8')) as T
}

function document(metadata: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(metadata)}---\n${body}`
}

async function write(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

const RAW_ASSET = 'sample judgment asset\n'
const RAW_EXTRACTED_TEXT = [
  '确定最接近的现有技术后，应当依据区别特征在要求保护的发明中所能达到的技术效果，重新确定发明实际解决的技术问题。',
  '判断要求保护的技术方案是否显而易见，需要把要求保护的技术方案与最接近的现有技术进行比较。',
].join('\n')

const CATALOG: TagCatalogRecord = {
  schema_version: 1,
  tags: [
    { id: 'tg_a', label: '创造性', aliases: ['旧创造', '创造性判断'], status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
    { id: 'tg_b', label: '创造性判断', aliases: ['判断', '创造性'], status: 'active', created_at: '2026-12-22T10:05:00+08:00' },
    { id: 'tg_c', label: '新颖性', status: 'active', created_at: '2026-12-22T10:10:00+08:00' },
    { id: 'tg_unused', label: '未使用', status: 'active', created_at: '2026-12-22T10:15:00+08:00' },
    { id: 'tg_old', label: '历史创造性', status: 'merged', merged_into: 'tg_a', merged_at: '2026-12-22T09:00:00+08:00' },
  ],
}

const ACTIVE_KEEP: TagRecord = {
  id: 'tg_a',
  label: '创造性',
  aliases: ['旧创造'],
  status: 'active',
  created_at: '2026-12-22T10:00:00+08:00',
}

const MERGED_NOW: TagCatalogRecord = {
  schema_version: 1,
  tags: [
    ACTIVE_KEEP,
    {
      id: 'tg_b',
      label: '创造性判断',
      status: 'merged',
      merged_into: 'tg_a',
      merged_at: CREATED,
    },
  ],
}

function page(id: string, overrides: Partial<KnowledgePageRecord>): KnowledgePageRecord {
  return {
    ...fixture<KnowledgePageRecord>('knowledge-page.yaml'),
    id,
    title: `页面 ${id}`,
    relations: [],
    tags: [],
    ...overrides,
  }
}

function versionPath(root: string, targetId: string, sha256: string): string {
  const extension = targetId === 'tags' ? '.yaml' : '.md'
  return join(root, '.dsh-ip-wiki/versions', targetId, `${revisionIdFor(targetId, sha256)}${extension}`)
}

async function setupWiki(): Promise<{
  readonly root: string
  readonly tagsText: string
  readonly texts: ReadonlyMap<string, string>
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-unmerge-'))
  temporaryRoots.push(root)
  const manifest = fixture<SourceManifestRecord>('source-manifest.yaml')
  const summary = {
    ...fixture<SourceSummaryRecord>('source-summary.yaml'),
    tags: ['tg_b'],
  }
  const tagsText = stringifyYaml(CATALOG)
  await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
  await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
  await write(root, 'Raw/sources/src_01JABC/extracted/page-text.txt', RAW_EXTRACTED_TEXT)
  await write(root, 'Wiki/tags.yaml', tagsText)
  const summaryText = document(summary as unknown as Record<string, unknown>, '\n# 来源摘要\n')
  await write(root, 'Wiki/sources/ss_01JABC.md', summaryText)

  const tagless = page('kp_01JNOTAG', { title: '无标签页', updated_at: '2026-12-22T16:20:00+08:00' })
  delete tagless.tags
  const pages: KnowledgePageRecord[] = [
    page('kp_01JABC', { tags: ['tg_a', 'tg_b'], confidentiality: 'public', updated_at: '2026-12-22T16:50:00+08:00' }),
    page('kp_01JCONF', { title: '保密页', tags: ['tg_b'], confidentiality: 'confidential' }),
    page('kp_01JINTERNAL', { title: '内部页', tags: ['tg_b'], confidentiality: 'internal' }),
    page('kp_01JOTHER', { title: '其他页', tags: ['tg_c'], updated_at: '2026-12-22T16:30:00+08:00' }),
    tagless,
    page('kp_01JXYZ', { title: '同标签页', tags: ['tg_b'], updated_at: '2026-12-22T16:10:00+08:00' }),
  ]
  const texts = new Map<string, string>([['ss_01JABC', summaryText]])
  for (const item of pages) {
    const text = document(item as unknown as Record<string, unknown>, `\n# ${item.title}\n\n正文 ${item.id}。\n`)
    texts.set(item.id, text)
    await write(root, `Wiki/pages/${item.id}.md`, text)
  }
  return { root, tagsText, texts }
}

async function mergedWiki(): Promise<{
  readonly root: string
  readonly tagsText: string
  readonly texts: ReadonlyMap<string, string>
  readonly merge: WikiProposal
}> {
  const setup = await setupWiki()
  const merge = await createTagMergeProposal(setup.root, {
    keep_tag_id: 'tg_a',
    merge_tag_id: 'tg_b',
    created_at: CREATED,
  })
  await confirmWikiProposal(setup.root, merge.batch.id, { confirmed_at: CREATED })
  return { ...setup, merge }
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

async function catalogRoot(before: TagCatalogRecord): Promise<{ readonly root: string; readonly beforeText: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-unmerge-'))
  temporaryRoots.push(root)
  const beforeText = stringifyYaml(before)
  await write(root, 'Wiki/tags.yaml', beforeText)
  return { root, beforeText }
}

async function commitCatalogChange(
  root: string,
  before: TagCatalogRecord,
  after: TagCatalogRecord,
  id: string,
  createdAt = CREATED,
): Promise<void> {
  const beforeText = stringifyYaml(before)
  const afterText = stringifyYaml(after)
  await commitWikiBatch(root, {
    batch: {
      schema_version: 1,
      id,
      status: 'committed',
      kind: 'manual',
      schema_snapshot: currentSchemaSnapshot(),
      confidentiality: 'public',
      created_at: createdAt,
      confirmed_at: createdAt,
      changes: [{
        id: `chg_${id.replace(/[^0-9A-Za-z]/gu, '').slice(3)}`,
        action: 'tag_catalog_change',
        target_id: 'tags',
        risk: 'low',
        before_sha256: fileSha256(beforeText),
        after_sha256: fileSha256(afterText),
        reason: '手工目录变更',
      }],
    },
    documents: [{ target_id: 'tags', content: afterText }],
  })
}

async function writeHistoryEntry(
  root: string,
  id: string,
  createdAt: string,
  before: TagCatalogRecord | undefined,
  after: TagCatalogRecord,
  status: ChangeBatchRecord['status'] = 'committed',
): Promise<void> {
  const beforeText = before === undefined ? undefined : stringifyYaml(before)
  const afterText = stringifyYaml(after)
  const beforeSha = beforeText === undefined ? null : fileSha256(beforeText)
  const afterSha = fileSha256(afterText)
  if (beforeText !== undefined) {
    await write(root, `.dsh-ip-wiki/versions/tags/${revisionIdFor('tags', fileSha256(beforeText))}.yaml`, beforeText)
  }
  await write(root, `.dsh-ip-wiki/versions/tags/${revisionIdFor('tags', afterSha)}.yaml`, afterText)
  const batch: ChangeBatchRecord = {
    schema_version: 1,
    id,
    status,
    kind: 'manual',
    schema_snapshot: currentSchemaSnapshot(),
    confidentiality: 'public',
    created_at: createdAt,
    ...(status === 'committed' ? { confirmed_at: createdAt } : {}),
    changes: [{
      id: `chg_${id.replace(/[^0-9A-Za-z]/gu, '').slice(3)}`,
      action: 'tag_catalog_change',
      target_id: 'tags',
      risk: 'low',
      before_sha256: beforeSha,
      after_sha256: afterSha,
      reason: '测试历史',
    }],
  }
  await write(root, `.dsh-ip-wiki/batches/${id}.json`, `${JSON.stringify(batch, null, 2)}\n`)
}

describe('tag unmerge proposals', () => {
  it('restores the catalog and unchanged page tags in one pending reverse batch', async () => {
    const { root, merge } = await mergedWiki()
    const mergedTags = await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')
    const mergedPage = await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')

    const result = await createTagUnmergeProposal(root, {
      merge_tag_id: 'tg_b',
      created_at: UNMERGED,
    })
    expect(result.skipped).toEqual([])
    const { proposal } = result
    expect(proposal.batch).toMatchObject({
      status: 'pending',
      kind: 'rollback',
      confidentiality: 'confidential',
      created_at: UNMERGED,
    })
    expect(proposal.batch.schema_snapshot).toEqual(expect.any(String))
    expect(proposal.batch.changes.map(change => [change.action, change.target_id, change.risk])).toEqual([
      ['tag_catalog_change', 'tags', 'low'],
      ['tag_change', 'ss_01JABC', 'low'],
      ['tag_change', 'kp_01JABC', 'low'],
      ['tag_change', 'kp_01JCONF', 'low'],
      ['tag_change', 'kp_01JINTERNAL', 'low'],
      ['tag_change', 'kp_01JXYZ', 'low'],
    ])
    expect(proposal.batch.changes.every(change => change.reason === '撤销合并标签「创造性判断」到「创造性」')).toBe(true)
    expect(proposal.documents.map(item => item.target_id)).toEqual([
      'tags', 'ss_01JABC', 'kp_01JABC', 'kp_01JCONF', 'kp_01JINTERNAL', 'kp_01JXYZ',
    ])

    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(mergedTags)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(mergedPage)

    const catalog = parseYaml(proposal.documents[0]?.content ?? '') as TagCatalogRecord
    expect(catalog).toEqual(CATALOG)

    const restoredPage = parseMarkdownRecord(
      proposal.documents.find(item => item.target_id === 'kp_01JABC')?.content ?? '',
    )
    const pageRecord = restoredPage.metadata as KnowledgePageRecord
    expect(pageRecord.tags).toEqual(['tg_a', 'tg_b'])
    expect(pageRecord.updated_at).toBe(UNMERGED)
    expect(restoredPage.body).toBe('\n# 页面 kp_01JABC\n\n正文 kp_01JABC。\n')

    const restoredSummary = parseMarkdownRecord(
      proposal.documents.find(item => item.target_id === 'ss_01JABC')?.content ?? '',
    )
    expect((restoredSummary.metadata as SourceSummaryRecord).tags).toEqual(['tg_b'])
    expect((restoredSummary.metadata as SourceSummaryRecord).updated_at).toBe(UNMERGED)
    expect(restoredSummary.body).toBe('\n# 来源摘要\n')

    const committed = await confirmWikiProposal(root, proposal.batch.id, { confirmed_at: UNMERGED })
    expect(committed.batch_id).toBe(proposal.batch.id)
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.tagCatalog).toEqual(CATALOG)
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.tags).toEqual(['tg_a', 'tg_b'])
    expect(snapshot.sourceSummaries.find(item => item.id === 'ss_01JABC')?.tags).toEqual(['tg_b'])
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JOTHER')?.tags).toEqual(['tg_c'])
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toContain('# 页面 kp_01JABC')
    const batchRecord = JSON.parse(
      await readFile(join(root, `.dsh-ip-wiki/batches/${proposal.batch.id}.json`), 'utf8'),
    ) as ChangeBatchRecord
    expect(batchRecord.kind).toBe('rollback')
    expect(batchRecord.status).toBe('committed')
    expect(merge.batch.changes[0]?.after_sha256).not.toBe(proposal.batch.changes[0]?.after_sha256)
  })

  it('skips pages changed after merge or missing usable history and reports them', async () => {
    const { root, tagsText, texts } = await mergedWiki()
    const mergedPage = await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')
    const modifiedPage = `${mergedPage}\n外部补充。\n`
    await write(root, 'Wiki/pages/kp_01JABC.md', modifiedPage)
    await rm(versionPath(root, 'kp_01JCONF', fileSha256(texts.get('kp_01JCONF') ?? '')))
    await rm(join(root, 'Wiki/pages/kp_01JINTERNAL.md'))

    const result = await createTagUnmergeProposal(root, {
      merge_tag_id: 'tg_b',
      created_at: UNMERGED,
    })
    expect(result.skipped).toEqual([
      { target_id: 'kp_01JABC', reason: 'modified_after_merge' },
      { target_id: 'kp_01JCONF', reason: 'missing_before_version' },
      { target_id: 'kp_01JINTERNAL', reason: 'missing_current' },
    ])
    const { proposal } = result
    expect(proposal.batch.changes.map(change => change.target_id)).toEqual(['tags', 'ss_01JABC', 'kp_01JXYZ'])
    expect(proposal.batch.confidentiality).toBe('public')
    expect(proposal.batch.changes[0]?.reason).toBe(
      '撤销合并标签「创造性判断」到「创造性」；跳过 3 个冲突页面：kp_01JABC、kp_01JCONF、kp_01JINTERNAL',
    )
    expect(proposal.batch.changes.slice(1).every(change => change.reason === '撤销合并标签「创造性判断」到「创造性」')).toBe(true)

    await confirmWikiProposal(root, proposal.batch.id, { confirmed_at: UNMERGED })
    const snapshot = await readWikiSnapshot(root)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(modifiedPage)
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.tags).toEqual(['tg_a'])
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JCONF')?.tags).toEqual(['tg_a'])
    expect(snapshot.knowledgePages.some(item => item.id === 'kp_01JINTERNAL')).toBe(false)
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JXYZ')?.tags).toEqual(['tg_b'])
    expect(snapshot.sourceSummaries.find(item => item.id === 'ss_01JABC')?.tags).toEqual(['tg_b'])
    expect(snapshot.tagCatalog.tags.find(tag => tag.id === 'tg_b')).toEqual(CATALOG.tags[1])
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsText)
  })

  it('keeps aliases added by later merges and leaves other merged tags alone', async () => {
    const { root } = await mergedWiki()
    const second = await createTagMergeProposal(root, {
      keep_tag_id: 'tg_a',
      merge_tag_id: 'tg_unused',
      created_at: '2026-12-22T18:30:00+08:00',
    })
    await confirmWikiProposal(root, second.batch.id, { confirmed_at: '2026-12-22T18:30:00+08:00' })

    const result = await createTagUnmergeProposal(root, {
      merge_tag_id: 'tg_b',
      created_at: UNMERGED,
    })
    expect(result.skipped).toEqual([])
    const catalog = parseYaml(result.proposal.documents[0]?.content ?? '') as TagCatalogRecord
    expect(catalog.tags).toEqual([
      {
        id: 'tg_a',
        label: '创造性',
        aliases: ['旧创造', '创造性判断', '未使用'],
        status: 'active',
        created_at: '2026-12-22T10:00:00+08:00',
      },
      CATALOG.tags[1],
      CATALOG.tags[2],
      {
        id: 'tg_unused',
        label: '未使用',
        status: 'merged',
        merged_into: 'tg_a',
        merged_at: '2026-12-22T18:30:00+08:00',
      },
      CATALOG.tags[4],
    ])
  })

  it('rejects missing, active and unrecorded tags, and history gaps', async () => {
    {
      const { root, tagsText } = await setupWiki()
      const missing = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_missing' }))
      expect(missing).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' }))
      expect(missing.map(item => item.message).join()).toContain('标签不存在')

      const active = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_a' }))
      expect(active).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' }))
      expect(active.map(item => item.message).join()).toContain('不是已合并状态')

      const unrecorded = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_old' }))
      expect(unrecorded).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' }))
      expect(unrecorded.map(item => item.message).join()).toContain('找不到生成已合并标签')
      expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsText)
    }

    {
      const { root, tagsText } = await mergedWiki()
      await rm(versionPath(root, 'tags', fileSha256(tagsText)))
      const missingBefore = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(missingBefore).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-conflict', path: 'merge_tag_id' }))
      expect(missingBefore.map(item => item.message).join()).toContain('缺少合并前的标签目录版本')
    }

    {
      const { root, tagsText } = await mergedWiki()
      await writeFile(versionPath(root, 'tags', fileSha256(tagsText)), 'corrupt')
      const corruptBefore = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(corruptBefore).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-conflict', path: 'merge_tag_id' }))
    }

    {
      const { root, merge } = await mergedWiki()
      const afterSha = merge.batch.changes[0]?.after_sha256 ?? ''
      await rm(versionPath(root, 'tags', afterSha))
      const missingAfter = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(missingAfter).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' }))
    }

    {
      const before: TagCatalogRecord = {
        schema_version: 1,
        tags: [{ id: 'tg_b', label: '旧', status: 'active', created_at: '2026-12-22T10:00:00+08:00' }],
      }
      const after: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          ACTIVE_KEEP,
          { id: 'tg_b', label: '旧', status: 'merged', merged_into: 'tg_a', merged_at: CREATED },
        ],
      }
      const { root } = await catalogRoot(before)
      await commitCatalogChange(root, before, after, 'bt_CREATEKEEP')
      const keepMissing = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(keepMissing).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-conflict', path: 'keep_tag_id' }))
    }

    {
      const before: TagCatalogRecord = { schema_version: 1, tags: [ACTIVE_KEEP] }
      const after: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          ACTIVE_KEEP,
          { id: 'tg_new', label: '新合并', status: 'merged', merged_into: 'tg_a', merged_at: CREATED },
        ],
      }
      const { root } = await catalogRoot(before)
      await commitCatalogChange(root, before, after, 'bt_CREATEMERGED')
      const tagMissing = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_new' }))
      expect(tagMissing).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-conflict', path: 'merge_tag_id' }))
      expect(tagMissing.map(item => item.message).join()).toContain('合并前的标签不存在或不是活动标签')
    }

    {
      const before: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          { id: 'tg_other', label: '其他', status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
          { id: 'tg_new', label: '新合并', status: 'merged', merged_into: 'tg_other', merged_at: CREATED },
          { id: 'tg_b', label: '旧', status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
        ],
      }
      const after: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          { id: 'tg_other', label: '其他', status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
          { id: 'tg_new', label: '新合并', status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
          { id: 'tg_b', label: '旧', status: 'merged', merged_into: 'tg_new', merged_at: CREATED },
        ],
      }
      const { root } = await catalogRoot(before)
      await commitCatalogChange(root, before, after, 'bt_KEEPMERGED')
      const keepInactive = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(keepInactive).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-conflict', path: 'keep_tag_id' }))
    }
  })

  it('reports a corrupt catalog version file while locating the merge batch', async () => {
    const { root } = await catalogRoot(MERGED_NOW)
    const badText = 'schema_version: 1\ntags: [bad]\n'
    const badSha = fileSha256(badText)
    const badVersion = versionPath(root, 'tags', badSha)
    await mkdir(dirname(badVersion), { recursive: true })
    await writeFile(badVersion, badText, 'utf8')
    const batch: ChangeBatchRecord = {
      schema_version: 1,
      id: 'bt_BADVERSION',
      status: 'committed',
      kind: 'manual',
      schema_snapshot: currentSchemaSnapshot(),
      confidentiality: 'public',
      created_at: CREATED,
      confirmed_at: CREATED,
      changes: [{
        id: 'chg_BADVER',
        action: 'tag_catalog_change',
        target_id: 'tags',
        risk: 'low',
        before_sha256: null,
        after_sha256: badSha,
        reason: '损坏版本',
      }],
    }
    await write(root, '.dsh-ip-wiki/batches/bt_BADVERSION.json', JSON.stringify(batch))
    await write(root, '.dsh-ip-wiki/batches/bt_BADVERSION2.json', JSON.stringify({ ...batch, id: 'bt_BADVERSION2' }))
    const issues = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
    expect(issues).toContainEqual(expect.objectContaining({ code: 'schema-invalid' }))
  })

  it('searches committed batch history conservatively through unusual catalog transitions', async () => {
    {
      const keepNoAlias: TagRecord = {
        id: 'tg_a',
        label: '创造性',
        status: 'active',
        created_at: '2026-12-22T10:00:00+08:00',
      }
      const current: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          keepNoAlias,
          { id: 'tg_b', label: '创造性判断', status: 'merged', merged_into: 'tg_a', merged_at: CREATED },
        ],
      }
      const before: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          keepNoAlias,
          { id: 'tg_b', label: '创造性判断', status: 'active', created_at: '2026-12-22T10:05:00+08:00' },
        ],
      }
      const { root, beforeText } = await catalogRoot(current)
      await writeHistoryEntry(root, 'bt_MERGE', CREATED, before, current)
      const pageBatch: ChangeBatchRecord = {
        schema_version: 1,
        id: 'bt_PAGEONLY',
        status: 'committed',
        kind: 'manual',
        schema_snapshot: currentSchemaSnapshot(),
        confidentiality: 'public',
        created_at: '2026-12-22T18:40:00+08:00',
        confirmed_at: '2026-12-22T18:40:00+08:00',
        changes: [{
          id: 'chg_PAGEONLY',
          action: 'retitle',
          target_id: 'kp_X',
          risk: 'low',
          before_sha256: fileSha256('before'),
          after_sha256: fileSha256('after'),
          reason: '不改标签目录',
        }],
      }
      await write(root, '.dsh-ip-wiki/batches/bt_PAGEONLY.json', `${JSON.stringify(pageBatch, null, 2)}\n`)
      await write(root, '.dsh-ip-wiki/batches/README.txt', 'ignore me')
      const rejected: ChangeBatchRecord = {
        schema_version: 1,
        id: 'bt_REJECTED',
        status: 'rejected',
        kind: 'manual',
        schema_snapshot: currentSchemaSnapshot(),
        confidentiality: 'public',
        created_at: '2026-12-22T18:50:00+08:00',
        changes: [{
          id: 'chg_REJECTED',
          action: 'tag_catalog_change',
          target_id: 'tags',
          risk: 'low',
          before_sha256: fileSha256(beforeText),
          after_sha256: fileSha256(stringifyYaml(current)),
          reason: '已拒绝批次',
        }],
      }
      await write(root, '.dsh-ip-wiki/batches/bt_REJECTED.json', `${JSON.stringify(rejected, null, 2)}\n`)

      const result = await createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' })
      expect(result.skipped).toEqual([])
      expect(result.proposal.batch.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
      expect(result.proposal.batch.changes.map(change => change.target_id)).toEqual(['tags'])
      const catalog = parseYaml(result.proposal.documents[0]?.content ?? '') as TagCatalogRecord
      expect(catalog.tags).toEqual([
        keepNoAlias,
        { id: 'tg_b', label: '创造性判断', status: 'active', created_at: '2026-12-22T10:05:00+08:00' },
      ])
      await confirmWikiProposal(root, result.proposal.batch.id, { confirmed_at: UNMERGED })
      expect((await readWikiSnapshot(root)).tagCatalog.tags.find(tag => tag.id === 'tg_b')?.status).toBe('active')
    }

    {
      const { root } = await catalogRoot(MERGED_NOW)
      await writeHistoryEntry(root, 'bt_NOTAG', CREATED, {
        schema_version: 1,
        tags: [ACTIVE_KEEP],
      }, {
        schema_version: 1,
        tags: [ACTIVE_KEEP, { id: 'tg_c', label: '新颖性', status: 'active', created_at: CREATED }],
      })
      const missingAfterTag = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(missingAfterTag).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' }))
    }

    {
      const { root } = await catalogRoot(MERGED_NOW)
      await writeHistoryEntry(root, 'bt_ACTIVE', CREATED, {
        schema_version: 1,
        tags: [ACTIVE_KEEP, { id: 'tg_b', label: '创造性判断', status: 'active', created_at: CREATED }],
      }, {
        schema_version: 1,
        tags: [ACTIVE_KEEP, { id: 'tg_b', label: '创造性判断', status: 'active', created_at: CREATED }],
      })
      const activeAfter = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(activeAfter).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' }))
    }

    {
      const { root } = await catalogRoot(MERGED_NOW)
      await writeHistoryEntry(root, 'bt_ALREADYMERGED', CREATED, MERGED_NOW, MERGED_NOW)
      const alreadyMergedBefore = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(alreadyMergedBefore).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' }))
    }

    {
      const { root } = await catalogRoot(MERGED_NOW)
      await writeHistoryEntry(root, 'bt_OTHERKEEP', CREATED, {
        schema_version: 1,
        tags: [
          { id: 'tg_c', label: '新颖性', status: 'active', created_at: CREATED },
          { id: 'tg_b', label: '创造性判断', status: 'merged', merged_into: 'tg_c', merged_at: CREATED },
        ],
      }, MERGED_NOW)
      const mergedBeforeElsewhere = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(mergedBeforeElsewhere).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-conflict', path: 'merge_tag_id' }))
    }

    {
      const { root } = await catalogRoot(MERGED_NOW)
      await writeHistoryEntry(root, 'bt_CREATEDMERGED', CREATED, undefined, MERGED_NOW)
      const noBeforeCatalog = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(noBeforeCatalog).toContainEqual(expect.objectContaining({ code: 'tag-unmerge-conflict', path: 'merge_tag_id' }))
    }

    {
      const { root } = await catalogRoot(MERGED_NOW)
      await write(root, '.dsh-ip-wiki/batches/bt_BROKEN.json', '{')
      const corrupt = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(corrupt).toContainEqual(expect.objectContaining({ code: 'batch-corrupt' }))
      await write(root, '.dsh-ip-wiki/batches/bt_BROKEN.json', '{"id":"bt_BROKEN"}')
      const invalid = await failedIssues(createTagUnmergeProposal(root, { merge_tag_id: 'tg_b' }))
      expect(invalid.map(item => item.code)).toContain('schema-invalid')
    }
  })

  it('restores a previously untagged page and flags corrupt page history', async () => {
    {
      const { root, texts } = await mergedWiki()
      await writeFile(versionPath(root, 'kp_01JXYZ', fileSha256(texts.get('kp_01JXYZ') ?? '')), 'corrupt')
      const result = await createTagUnmergeProposal(root, { merge_tag_id: 'tg_b', created_at: UNMERGED })
      expect(result.skipped).toEqual([{ target_id: 'kp_01JXYZ', reason: 'missing_before_version' }])
      expect(result.proposal.batch.changes.map(change => change.target_id)).toEqual([
        'tags', 'ss_01JABC', 'kp_01JABC', 'kp_01JCONF', 'kp_01JINTERNAL',
      ])
    }

    {
      const { root, texts } = await setupWiki()
      const currentCatalog: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          ACTIVE_KEEP,
          { id: 'tg_b', label: '创造性判断', status: 'merged', merged_into: 'tg_a', merged_at: CREATED },
        ],
      }
      const beforeCatalog: TagCatalogRecord = {
        schema_version: 1,
        tags: [
          ACTIVE_KEEP,
          { id: 'tg_b', label: '创造性判断', status: 'active', created_at: '2026-12-22T10:05:00+08:00' },
        ],
      }
      await write(root, 'Wiki/tags.yaml', stringifyYaml(currentCatalog))
      await rm(join(root, 'Wiki/sources/ss_01JABC.md'))
      for (const id of ['kp_01JABC', 'kp_01JCONF', 'kp_01JINTERNAL', 'kp_01JOTHER', 'kp_01JXYZ']) {
        await rm(join(root, `Wiki/pages/${id}.md`))
      }
      const beforePageText = texts.get('kp_01JNOTAG') ?? ''
      const beforeRecord = parseMarkdownRecord(beforePageText).metadata as KnowledgePageRecord
      const afterPageText = document(
        { ...beforeRecord, tags: ['tg_a'], updated_at: CREATED } as unknown as Record<string, unknown>,
        '\n# 无标签页\n\n正文 kp_01JNOTAG。\n',
      )
      await write(root, 'Wiki/pages/kp_01JNOTAG.md', afterPageText)
      const beforePageVersion = join(
        '.dsh-ip-wiki/versions/kp_01JNOTAG',
        `${revisionIdFor('kp_01JNOTAG', fileSha256(beforePageText))}.md`,
      )
      await write(root, beforePageVersion, beforePageText)
      const beforeCatalogText = stringifyYaml(beforeCatalog)
      const afterCatalogText = stringifyYaml(currentCatalog)
      const beforeCatalogSha = fileSha256(beforeCatalogText)
      const afterCatalogSha = fileSha256(afterCatalogText)
      await write(root, `.dsh-ip-wiki/versions/tags/${revisionIdFor('tags', beforeCatalogSha)}.yaml`, beforeCatalogText)
      await write(root, `.dsh-ip-wiki/versions/tags/${revisionIdFor('tags', afterCatalogSha)}.yaml`, afterCatalogText)
      const batch: ChangeBatchRecord = {
        schema_version: 1,
        id: 'bt_TAGLESS',
        status: 'committed',
        kind: 'manual',
        schema_snapshot: currentSchemaSnapshot(),
        confidentiality: 'public',
        created_at: CREATED,
        confirmed_at: CREATED,
        changes: [
          {
            id: 'chg_TAGLESS',
            action: 'tag_catalog_change',
            target_id: 'tags',
            risk: 'low',
            before_sha256: beforeCatalogSha,
            after_sha256: afterCatalogSha,
            reason: '手工合并标签',
          },
          {
            id: 'chg_TAGPAGE',
            action: 'tag_change',
            target_id: 'kp_01JNOTAG',
            risk: 'low',
            before_sha256: fileSha256(beforePageText),
            after_sha256: fileSha256(afterPageText),
            reason: '手工合并标签',
          },
        ],
      }
      await write(root, '.dsh-ip-wiki/batches/bt_TAGLESS.json', `${JSON.stringify(batch, null, 2)}\n`)

      const result = await createTagUnmergeProposal(root, { merge_tag_id: 'tg_b', created_at: UNMERGED })
      expect(result.skipped).toEqual([])
      const restoredPage = parseMarkdownRecord(
        result.proposal.documents.find(item => item.target_id === 'kp_01JNOTAG')?.content ?? '',
      )
      expect((restoredPage.metadata as KnowledgePageRecord).tags).toEqual([])
      expect((restoredPage.metadata as KnowledgePageRecord).updated_at).toBe(UNMERGED)
      expect(restoredPage.body).toBe('\n# 无标签页\n\n正文 kp_01JNOTAG。\n')
    }
  })
})
