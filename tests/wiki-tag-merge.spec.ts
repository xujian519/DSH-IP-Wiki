/**
 * Tag merge proposals: the store rewrites the tag catalog and every tagged
 * document in one pending after-snapshot, and only confirmation touches Wiki.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  KnowledgePageRecord,
  SourceManifestRecord,
  SourceSummaryRecord,
  TagCatalogRecord,
} from '../src/host/data-model'
import { fileSha256, parseMarkdownRecord } from '../src/host/record-runtime'
import {
  WikiStoreValidationError,
  confirmWikiProposal,
  createTagMergeProposal,
  readWikiSnapshot,
} from '../src/host/wiki-store'

const fixtureRoot = process.cwd()
const temporaryRoots: string[] = []
const CREATED = '2026-12-22T18:20:00+08:00'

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

async function setupWiki(): Promise<{ root: string; tagsText: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-merge-'))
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
  await write(root, 'Wiki/sources/ss_01JABC.md', document(summary as unknown as Record<string, unknown>, '\n# 来源摘要\n'))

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
  for (const item of pages) {
    await write(root, `Wiki/pages/${item.id}.md`, document(item as unknown as Record<string, unknown>, `\n# ${item.title}\n\n正文 ${item.id}。\n`))
  }
  return { root, tagsText }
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

describe('tag merge proposals', () => {
  it('builds one pending snapshot that retags pages and summaries without touching Wiki', async () => {
    const { root, tagsText } = await setupWiki()
    const beforePage = await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')

    const proposal = await createTagMergeProposal(root, {
      keep_tag_id: 'tg_a',
      merge_tag_id: 'tg_b',
      created_at: CREATED,
    })

    expect(proposal.batch).toMatchObject({
      status: 'pending',
      kind: 'manual',
      confidentiality: 'confidential',
      created_at: CREATED,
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
    expect(proposal.batch.changes[0]?.before_sha256).toBe(fileSha256(tagsText))
    expect(proposal.batch.changes[0]?.after_sha256).toBe(fileSha256(proposal.documents[0]?.content ?? ''))
    expect(proposal.batch.changes.every(change => change.reason === '合并标签「创造性判断」到「创造性」')).toBe(true)
    expect(proposal.documents.map(item => item.target_id)).toEqual([
      'tags', 'ss_01JABC', 'kp_01JABC', 'kp_01JCONF', 'kp_01JINTERNAL', 'kp_01JXYZ',
    ])

    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsText)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(beforePage)

    const tagsDocument = proposal.documents.find(item => item.target_id === 'tags')
    expect(tagsDocument).toBeDefined()
    const catalog = parseYaml(tagsDocument?.content ?? '') as TagCatalogRecord
    expect(catalog.tags).toEqual([
      {
        id: 'tg_a',
        label: '创造性',
        aliases: ['旧创造', '创造性判断', '判断'],
        status: 'active',
        created_at: '2026-12-22T10:00:00+08:00',
      },
      {
        id: 'tg_b',
        label: '创造性判断',
        aliases: ['判断', '创造性'],
        status: 'merged',
        merged_into: 'tg_a',
        merged_at: CREATED,
      },
      CATALOG.tags[2],
      CATALOG.tags[3],
      CATALOG.tags[4],
    ])

    const pageDocument = proposal.documents.find(item => item.target_id === 'kp_01JABC')
    const parsedPage = parseMarkdownRecord(pageDocument?.content ?? '')
    const pageRecord = parsedPage.metadata as KnowledgePageRecord
    expect(pageRecord.tags).toEqual(['tg_a'])
    expect(pageRecord.updated_at).toBe(CREATED)
    expect(parsedPage.body).toBe('\n# 页面 kp_01JABC\n\n正文 kp_01JABC。\n')
    const summaryDocument = proposal.documents.find(item => item.target_id === 'ss_01JABC')
    const parsedSummary = parseMarkdownRecord(summaryDocument?.content ?? '')
    expect((parsedSummary.metadata as SourceSummaryRecord).tags).toEqual(['tg_a'])
    expect(parsedSummary.body).toBe('\n# 来源摘要\n')

    const committed = await confirmWikiProposal(root, proposal.batch.id, { confirmed_at: CREATED })
    expect(committed.batch_id).toBe(proposal.batch.id)
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.tagCatalog.tags.find(tag => tag.id === 'tg_a')).toMatchObject({
      status: 'active',
      aliases: ['旧创造', '创造性判断', '判断'],
    })
    expect(snapshot.tagCatalog.tags.find(tag => tag.id === 'tg_b')).toMatchObject({
      status: 'merged',
      merged_into: 'tg_a',
      merged_at: CREATED,
    })
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.tags).toEqual(['tg_a'])
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JCONF')?.tags).toEqual(['tg_a'])
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JOTHER')?.tags).toEqual(['tg_c'])
    expect(snapshot.sourceSummaries.find(item => item.id === 'ss_01JABC')?.tags).toEqual(['tg_a'])
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsDocument?.content)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(pageDocument?.content)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JNOTAG.md'), 'utf8')).toContain('无标签页')
  })

  it('merges an unused tag into a tag with no aliases and defaults a public batch', async () => {
    const { root } = await setupWiki()
    const proposal = await createTagMergeProposal(root, {
      keep_tag_id: 'tg_c',
      merge_tag_id: 'tg_unused',
      created_at: CREATED,
    })

    expect(proposal.batch.changes.map(change => [change.action, change.target_id])).toEqual([
      ['tag_catalog_change', 'tags'],
    ])
    expect(proposal.batch.confidentiality).toBe('public')
    const catalog = parseYaml(proposal.documents[0]?.content ?? '') as TagCatalogRecord
    expect(catalog.tags.find(tag => tag.id === 'tg_c')).toEqual({
      id: 'tg_c',
      label: '新颖性',
      aliases: ['未使用'],
      status: 'active',
      created_at: '2026-12-22T10:10:00+08:00',
    })
    const merged = catalog.tags.find(tag => tag.id === 'tg_unused')
    expect(merged).toEqual({
      id: 'tg_unused',
      label: '未使用',
      status: 'merged',
      merged_into: 'tg_c',
      merged_at: CREATED,
    })
    expect(merged).not.toHaveProperty('aliases')
    expect(merged).not.toHaveProperty('created_at')

    await confirmWikiProposal(root, proposal.batch.id, { confirmed_at: CREATED })
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.tagCatalog.tags.find(tag => tag.id === 'tg_unused')?.status).toBe('merged')
  })

  it('rejects missing, inactive and self merges without creating a proposal', async () => {
    const { root, tagsText } = await setupWiki()

    const missingKeep = await failedIssues(createTagMergeProposal(root, {
      keep_tag_id: 'tg_missing',
      merge_tag_id: 'tg_b',
    }))
    expect(missingKeep).toContainEqual(expect.objectContaining({ code: 'tag-merge-invalid', path: 'keep_tag_id' }))

    const inactiveKeep = await failedIssues(createTagMergeProposal(root, {
      keep_tag_id: 'tg_old',
      merge_tag_id: 'tg_b',
    }))
    expect(inactiveKeep.map(item => item.message).join()).toContain('保留标签不是活动标签')

    const missingMerge = await failedIssues(createTagMergeProposal(root, {
      keep_tag_id: 'tg_a',
      merge_tag_id: 'tg_missing',
    }))
    expect(missingMerge).toContainEqual(expect.objectContaining({ code: 'tag-merge-invalid', path: 'merge_tag_id' }))

    const inactiveMerge = await failedIssues(createTagMergeProposal(root, {
      keep_tag_id: 'tg_a',
      merge_tag_id: 'tg_old',
    }))
    expect(inactiveMerge.map(item => item.message).join()).toContain('被合并标签不是活动标签')

    const selfMerge = await failedIssues(createTagMergeProposal(root, {
      keep_tag_id: 'tg_a',
      merge_tag_id: 'tg_a',
    }))
    expect(selfMerge.map(item => item.message).join()).toContain('不能把标签合并到自身')

    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsText)
  })
})
