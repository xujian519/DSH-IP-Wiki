/**
 * Parsing the v1 Wiki wire payloads: the snapshot, proposals and batch results
 * are read field by field, and missing discriminants name the offending part.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import { readWikiDocument, readWikiLibrary } from '../src/host/wiki-read'
import { readWikiSnapshot } from '../src/host/wiki-store'
import {
  parseBatchCommitResult,
  parseChangeBatchRecord,
  parseLegacyMigrationArchivePage,
  parseLegacyMigrationDecisionResult,
  parseLegacyMigrationEntryDetail,
  parseLegacyMigrationReopenResult,
  parseLegacyMigrationReview,
  parseModelSnapshot,
  parseWikiDocumentDetail,
  parseWikiInboxDetail,
  parseWikiInboxDiscussion,
  parseWikiInboxItem,
  parseWikiInboxItems,
  parseWikiInboxNeighbors,
  parseWikiInboxRemoveResult,
  parseWikiPages,
  parseWikiProposal,
  parseWikiProposalList,
  parseWikiProposalRejected,
  parseWikiRelations,
  parseWikiSearchResult,
  parseWikiTagCenter,
  parseWikiTags,
  parseWikiTagUnmergeResult,
} from '../src/shared/parse'

const fixtureRoot = process.cwd()
const temporaryRoots: string[] = []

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

function onTheWire(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown
}

const RAW_ASSET = 'sample judgment asset\n'
const RAW_EXTRACTED_TEXT = [
  '确定最接近的现有技术后，应当依据区别特征在要求保护的发明中所能达到的技术效果，重新确定发明实际解决的技术问题。',
  '判断要求保护的技术方案是否显而易见，需要把要求保护的技术方案与最接近的现有技术进行比较。',
].join('\n')

const BATCH = {
  schema_version: 1,
  id: 'bt_01JTEST',
  status: 'pending',
  kind: 'ingest',
  source_ids: ['src_01JABC'],
  schema_snapshot: `sha256:${'b'.repeat(64)}`,
  confidentiality: 'public',
  created_at: '2026-12-22T16:00:00+08:00',
  changes: [
    {
      id: 'chg_A',
      action: 'create',
      target_id: 'kp_01JABC',
      risk: 'key',
      before_sha256: null,
      after_sha256: `sha256:${'a'.repeat(64)}`,
      reason: '新建',
    },
    {
      id: 'chg_B',
      action: 'tag_catalog_change',
      target_id: 'tags',
      risk: 'low',
      before_sha256: `sha256:${'c'.repeat(64)}`,
      after_sha256: `sha256:${'d'.repeat(64)}`,
      reason: '标签目录',
    },
  ],
  decisions: [{ change_id: 'chg_A', decision: 'accepted', decided_at: '2026-12-22T16:05:00+08:00', note: '确认' }],
}

const PROPOSAL = {
  batch: BATCH,
  documents: [{ target_id: 'kp_01JABC', content: '---\nid: kp_01JABC\n---\n\n# 正文\n' }],
}

const PAGE_ROW = {
  id: 'kp_01JABC',
  record_type: 'knowledge_page',
  title: '创造性判断',
  status: 'available',
  tags: ['tg_creative'],
  updated_at: '2026-12-22T16:50:00+08:00',
  summary: '判断显而易见需要依次核对三步法。',
}

function wirePage(): Record<string, unknown> {
  return {
    schema_version: 1,
    id: 'kp_01JABC',
    record_type: 'knowledge_page',
    title: '创造性判断',
    status: 'available',
    confidentiality: 'public',
    scope: { jurisdictions: [], procedures: [] },
    evidence: [{
      id: 'ev_01JABC',
      source_id: 'src_01JABC',
      role: 'supports',
      quote: '引文',
      quote_sha256: 'sha256:x',
      locator: { page: 1 },
    }],
    created_at: '2026-12-22T16:35:00+08:00',
    updated_at: '2026-12-22T16:50:00+08:00',
  }
}

async function setupWiki(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-parse-'))
  temporaryRoots.push(root)
  const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
  const summary = fixture<SourceSummaryRecord>('source-summary.yaml') as unknown as Record<string, unknown>
  const page = fixture<KnowledgePageRecord>('knowledge-page.yaml')
  const target = { ...page, id: 'kp_01JXYZ', title: '另一页', tags: [], relations: [] } as KnowledgePageRecord
  const catalog = fixture<TagCatalogRecord>('tag-catalog.yaml')
  await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
  await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
  await write(root, 'Raw/sources/src_01JABC/extracted/page-text.txt', RAW_EXTRACTED_TEXT)
  await write(root, 'Wiki/tags.yaml', stringifyYaml(catalog))
  await write(root, 'Wiki/sources/ss_01JABC.md', document(summary, '\n# 来源摘要\n'))
  await write(root, 'Wiki/pages/kp_01JABC.md', document(page as unknown as Record<string, unknown>, '\n# 创造性判断\n'))
  await write(root, 'Wiki/pages/kp_01JXYZ.md', document(target as unknown as Record<string, unknown>, '\n# 另一页\n'))
  return root
}

describe('parseModelSnapshot', () => {
  it('reads back what the host snapshot reader produced', async () => {
    const root = await setupWiki()
    const snapshot = await readWikiSnapshot(root)
    expect(parseModelSnapshot(onTheWire(snapshot))).toEqual(snapshot)
  })

  it('fills documented empty values for absent optional fields', () => {
    const parsed = parseModelSnapshot({
      sourceManifests: [{
        id: 'src_X',
        source_type: 'other',
        title: 'S',
        confidentiality: 'public',
        origin: { kind: 'file' },
        files: [{ asset_id: 'as_X', path: 'a' }],
      }],
      sourceSummaries: [{
        id: 'ss_X',
        record_type: 'source_summary',
        title: 'Sum',
        status: 'available',
        confidentiality: 'public',
        source_id: 'src_X',
        evidence: [{ id: 'ev_X', source_id: 'src_X', role: 'context', quote: 'q', locator: { section: 's' } }],
      }],
      knowledgePages: [{
        id: 'kp_X',
        record_type: 'knowledge_page',
        title: 'Page',
        status: 'available',
        confidentiality: 'internal',
        scope: { jurisdictions: [], procedures: [] },
        evidence: [{
          id: 'ev_Y',
          source_id: 'src_X',
          role: 'supports',
          quote: 'q',
          quote_sha256: 'sha256:y',
          locator: { start_char: 0, end_char: 1 },
        }],
      }],
      tagCatalog: { tags: [{ id: 'tg_X', label: '标签', status: 'active' }] },
    })
    expect(parsed.sourceManifests[0]).toEqual({
      schema_version: 1,
      id: 'src_X',
      source_type: 'other',
      title: 'S',
      captured_at: '',
      confidentiality: 'public',
      origin: { kind: 'file' },
      files: [{ asset_id: 'as_X', path: 'a', media_type: '', bytes: 0, sha256: '' }],
    })
    expect(parsed.sourceSummaries[0]).toEqual({
      schema_version: 1,
      id: 'ss_X',
      record_type: 'source_summary',
      title: 'Sum',
      status: 'available',
      confidentiality: 'public',
      source_id: 'src_X',
      evidence: [{
        id: 'ev_X',
        source_id: 'src_X',
        role: 'context',
        quote: 'q',
        quote_sha256: '',
        locator: { section: 's' },
      }],
      created_at: '',
      updated_at: '',
    })
    expect(parsed.knowledgePages[0]).toEqual({
      schema_version: 1,
      id: 'kp_X',
      record_type: 'knowledge_page',
      title: 'Page',
      status: 'available',
      confidentiality: 'internal',
      scope: { jurisdictions: [], procedures: [] },
      evidence: [{
        id: 'ev_Y',
        source_id: 'src_X',
        role: 'supports',
        quote: 'q',
        quote_sha256: 'sha256:y',
        locator: { start_char: 0, end_char: 1 },
      }],
      created_at: '',
      updated_at: '',
    })
    expect(parsed.tagCatalog).toEqual({
      schema_version: 1,
      tags: [{ id: 'tg_X', label: '标签', status: 'active', created_at: '' }],
    })
  })

  it('reads migrations, relation states, locators, origins and merged tags', () => {
    const evidence = {
      id: 'ev_Y',
      source_id: 'src_X',
      role: 'limits',
      quote: 'q',
      quote_sha256: 'h',
      locator: { page: 1, section: '一', paragraph: 2, start_char: 0, end_char: 1, web_anchor: '#a' },
      source_description: '说明',
    }
    const parsed = parseModelSnapshot({
      sourceManifests: [{
        schema_version: 1,
        id: 'src_X',
        source_type: 'webpage',
        title: 'S',
        captured_at: 't',
        published_at: null,
        issuer: 'i',
        jurisdiction: 'CN',
        confidentiality: 'internal',
        origin: { kind: 'url', url: 'https://example.test/a', original_ref: 'ref', accessed_at: 't' },
        capture_note: '记',
        files: [{ asset_id: 'as_X', path: 'a', media_type: 'text/plain', bytes: 3, sha256: 'h' }],
        extracted_text: [{ path: 'e', extractor: 'x', extractor_version: '2' }],
        version_of: 'src_OLD',
      }],
      sourceSummaries: [{
        id: 'ss_X',
        record_type: 'source_summary',
        title: 'Sum',
        aliases: ['别名'],
        status: 'needs_review',
        confidentiality: 'internal',
        source_id: 'src_X',
        scope: { jurisdictions: ['CN'], procedures: ['invalidation'], uncertainty: '待确认' },
        tags: ['tg_X'],
        relations: [{ id: 'rel_S', type: 'related', target_id: 'kp_X', state: 'resolved', resolution_note: '已解决' }],
        evidence: [evidence],
        created_at: 'c',
        updated_at: 'u',
      }],
      knowledgePages: [{
        id: 'kp_X',
        record_type: 'knowledge_page',
        title: 'Page',
        aliases: ['P'],
        status: 'superseded',
        confidentiality: 'confidential',
        scope: { jurisdictions: ['CN'], procedures: ['invalidation'] },
        tags: ['tg_X'],
        evidence: [evidence],
        relations: [{ id: 'rel_A', type: 'related', target_id: 'kp_X', rationale: 'r', evidence_refs: ['ev_Y'], state: 'open' }],
        created_at: 'c',
        updated_at: 'u',
        migration: {
          system: 'old',
          source_batch: 'b',
          imported_at: 't',
          original_records: [
            { database: 'db1', kind: 'card', original_id: 'o1', tags: ['t1'] },
            { database: 'db2', kind: 'card', tags: [] },
          ],
        },
      }],
      tagCatalog: {
        schema_version: 1,
        tags: [
          { id: 'tg_X', label: '标签', aliases: ['旧名'], status: 'active', created_at: 'c' },
          { id: 'tg_OLD', label: '旧标签', status: 'merged', merged_into: 'tg_X', merged_at: 'm' },
        ],
      },
    })
    expect(parsed.sourceManifests[0]?.published_at).toBeNull()
    expect(parsed.sourceManifests[0]?.origin).toEqual({
      kind: 'url', url: 'https://example.test/a', original_ref: 'ref', accessed_at: 't',
    })
    expect(parsed.sourceManifests[0]?.extracted_text?.[0]).toEqual({ path: 'e', extractor: 'x', extractor_version: '2' })
    expect(parsed.sourceManifests[0]?.version_of).toBe('src_OLD')
    expect(parsed.sourceSummaries[0]?.scope?.uncertainty).toBe('待确认')
    expect(parsed.sourceSummaries[0]?.relations?.[0]?.state).toBe('resolved')
    expect(parsed.sourceSummaries[0]?.relations?.[0]?.resolution_note).toBe('已解决')
    expect(parsed.knowledgePages[0]?.evidence[0]?.locator.web_anchor).toBe('#a')
    expect(parsed.knowledgePages[0]?.evidence[0]?.source_description).toBe('说明')
    expect(parsed.knowledgePages[0]?.relations?.[0]?.state).toBe('open')
    expect(parsed.knowledgePages[0]?.migration?.original_records).toHaveLength(2)
    expect(parsed.knowledgePages[0]?.migration?.original_records[0]?.original_id).toBe('o1')
    expect(parsed.tagCatalog.tags[0]?.aliases).toEqual(['旧名'])
    expect(parsed.tagCatalog.tags[1]).toEqual({
      id: 'tg_OLD', label: '旧标签', status: 'merged', merged_into: 'tg_X', merged_at: 'm',
    })
  })

  it('refuses malformed snapshots and names the offending segment', () => {
    expect(() => parseModelSnapshot('nope')).toThrow(/snapshot is not an object/u)
    expect(() => parseModelSnapshot({
      sourceManifests: [],
      sourceSummaries: [],
      knowledgePages: [],
      tagCatalog: null,
    })).toThrow(/tag catalog is not an object/u)

    const page = {
      id: 'kp_X',
      record_type: 'knowledge_page',
      title: 'P',
      status: 'available',
      confidentiality: 'public',
      scope: { jurisdictions: [], procedures: [] },
      evidence: [],
    }
    const snapshotWith = (overrides: Record<string, unknown>): unknown => ({
      sourceManifests: [],
      sourceSummaries: [],
      knowledgePages: [{ ...page, ...overrides }],
      tagCatalog: { tags: [] },
    })
    expect(() => parseModelSnapshot(snapshotWith({ status: 'bogus' })))
      .toThrow(/wiki page\[0\] status carries no known value: bogus/u)
    expect(() => parseModelSnapshot(snapshotWith({ status: 42 })))
      .toThrow(/wiki page\[0\] status carries no known value: 42/u)
    expect(() => parseModelSnapshot(snapshotWith({ title: '' })))
      .toThrow(/wiki page\[0\] title is missing/u)
    const missingTitle: Record<string, unknown> = { ...page }
    delete missingTitle['title']
    expect(() => parseModelSnapshot({
      sourceManifests: [],
      sourceSummaries: [],
      knowledgePages: [missingTitle],
      tagCatalog: { tags: [] },
    })).toThrow(/wiki page\[0\] title is missing/u)
    expect(() => parseModelSnapshot(snapshotWith({
      evidence: [{ id: 'ev_X', source_id: 'src_X', role: 'bogus', quote: 'q', locator: {} }],
    }))).toThrow(/wiki page\[0\] evidence\[0\] role carries no known value: bogus/u)
    expect(() => parseModelSnapshot({
      sourceManifests: [],
      sourceSummaries: [{
        id: 'ss_X',
        record_type: 'knowledge_page',
        title: 'Sum',
        status: 'available',
        confidentiality: 'public',
        source_id: 'src_X',
        evidence: [],
      }],
      knowledgePages: [],
      tagCatalog: { tags: [] },
    })).toThrow(/wiki summary\[0\] record_type carries no known value: knowledge_page/u)
    expect(() => parseModelSnapshot({
      sourceManifests: [],
      sourceSummaries: [],
      knowledgePages: [],
      tagCatalog: { tags: [{ id: 'tg_X', label: '标签', status: 'bogus' }] },
    })).toThrow(/tag\[0\] status carries no known value: bogus/u)
    expect(() => parseModelSnapshot({
      sourceManifests: [],
      sourceSummaries: [],
      knowledgePages: [],
      tagCatalog: { tags: [{ id: 'tg_X', label: '标签', status: 'merged' }] },
    })).toThrow(/tag\[0\] merged_into is missing/u)
    expect(() => parseModelSnapshot({
      sourceManifests: [{
        id: 'src_X',
        source_type: 'bogus',
        title: 'S',
        confidentiality: 'public',
        origin: { kind: 'file' },
        files: [],
      }],
      sourceSummaries: [],
      knowledgePages: [],
      tagCatalog: { tags: [] },
    })).toThrow(/source manifest\[0\] source_type carries no known value: bogus/u)
    expect(() => parseModelSnapshot({
      sourceManifests: [{
        id: 'src_X',
        source_type: 'other',
        title: 'S',
        confidentiality: 'public',
        origin: { kind: 'bogus' },
        files: [],
      }],
      sourceSummaries: [],
      knowledgePages: [],
      tagCatalog: { tags: [] },
    })).toThrow(/source manifest\[0\] origin kind carries no known value: bogus/u)
  })
})

describe('parseWikiTags, parseWikiPages, parseWikiSearchResult and document details', () => {
  it('reads tag counts with missing statuses as zeros', () => {
    expect(parseWikiTags({
      tags: [
        {
          id: 'tg_creative',
          label: '创造性',
          aliases: ['创造性判断'],
          counts: { draft: 1, available: 2, needs_review: 1, superseded: 0, archived: 0 },
        },
        { id: 'tg_method', label: '方法', counts: {} },
      ],
    })).toEqual([
      {
        id: 'tg_creative',
        label: '创造性',
        aliases: ['创造性判断'],
        counts: { draft: 1, available: 2, needs_review: 1, superseded: 0, archived: 0 },
      },
      {
        id: 'tg_method',
        label: '方法',
        aliases: [],
        counts: { draft: 0, available: 0, needs_review: 0, superseded: 0, archived: 0 },
      },
    ])
  })

  it('reads list rows and search results while dropping unknown match fields', () => {
    expect(parseWikiPages({ pages: [PAGE_ROW] })).toEqual([PAGE_ROW])
    const hit = { ...PAGE_ROW, matched: ['title', 'body', 'bogus', 3], snippet: '片段' }
    const result = {
      query: '三步法',
      scope: { tags: ['tg_creative'], statuses: ['available'], kinds: ['knowledge_page'] },
      hits: [hit],
      candidates: [{ ...PAGE_ROW, id: 'kp_01JDRAFT', status: 'draft', matched: [], snippet: '' }],
      candidate_count: 1,
    }
    expect(parseWikiSearchResult(onTheWire(result))).toEqual({
      query: '三步法',
      scope: { tags: ['tg_creative'], statuses: ['available'], kinds: ['knowledge_page'] },
      hits: [{ ...PAGE_ROW, matched: ['title', 'body'], snippet: '片段' }],
      candidates: [{ ...PAGE_ROW, id: 'kp_01JDRAFT', status: 'draft', matched: [], snippet: '' }],
      candidate_count: 1,
    })
    const minimal = parseWikiSearchResult({ query: '', scope: { tags: [] }, hits: [], candidates: [] })
    expect(minimal.scope).toEqual({ tags: [], statuses: [], kinds: [] })
    expect(minimal.candidate_count).toBe(0)
  })

  it('reads document details and relations back from the disk reader', async () => {
    const root = await setupWiki()
    const library = await readWikiLibrary(root)
    for (const id of ['kp_01JABC', 'ss_01JABC']) {
      const detail = readWikiDocument(library, id)
      if (detail === undefined) throw new Error(`expected document ${id}`)
      expect(parseWikiDocumentDetail(onTheWire(detail))).toEqual(detail)
    }
    const relations = parseWikiRelations({
      outgoing: [],
      incoming: [{
        relation: { id: 'rel_X', type: 'related', target_id: 'kp_01JABC' },
        source: { id: 'kp_01JXYZ', record_type: 'knowledge_page', title: '另一页', status: 'available' },
        target: { id: 'kp_01JABC', record_type: 'knowledge_page', title: '创造性判断', status: 'available' },
      }],
    })
    expect(relations.incoming[0]?.source.id).toBe('kp_01JXYZ')
    expect(parseWikiDocumentDetail({
      document: { record: wirePage(), body: '正文' },
      relations: { outgoing: [], incoming: [] },
    }).document.body).toBe('正文')
  })

  it('names offending segments in tag, page, search and document payloads', () => {
    expect(() => parseWikiTags({ tags: [{}] })).toThrow(/wiki tag\[0\] id is missing/u)
    expect(() => parseWikiPages(5)).toThrow(/wiki pages is not an object/u)
    expect(() => parseWikiPages({ pages: [{ ...PAGE_ROW, status: 'bogus' }] }))
      .toThrow(/wiki page\[0\] status carries no known value: bogus/u)
    expect(() => parseWikiPages({ pages: [{ ...PAGE_ROW, record_type: 'bogus' }] }))
      .toThrow(/wiki page\[0\] record_type carries no known value: bogus/u)
    expect(() => parseWikiSearchResult({ query: 'x', scope: { tags: [], statuses: ['bogus'], kinds: [] }, hits: [], candidates: [] }))
      .toThrow(/wiki search scope status carries no known value: bogus/u)
    expect(() => parseWikiSearchResult({ query: 'x', scope: { tags: [], statuses: [], kinds: ['bogus'] }, hits: [], candidates: [] }))
      .toThrow(/wiki search scope kind carries no known value: bogus/u)
    expect(() => parseWikiSearchResult({
      query: 'x',
      scope: { tags: [], statuses: [], kinds: [] },
      hits: [{ ...PAGE_ROW, record_type: 'bogus' }],
      candidates: [],
    })).toThrow(/wiki search hit\[0\] record_type carries no known value: bogus/u)
    expect(() => parseWikiDocumentDetail('nope')).toThrow(/wiki document detail is not an object/u)
    expect(() => parseWikiDocumentDetail({
      document: { record: { ...wirePage(), record_type: 'bogus' }, body: '' },
      relations: { outgoing: [], incoming: [] },
    })).toThrow(/wiki document record record_type carries no known value: bogus/u)
    expect(() => parseWikiDocumentDetail({
      document: { record: wirePage(), body: '' },
      relations: {
        outgoing: [{
          relation: { id: 'rel_X', type: 'related', target_id: 'kp_01JABC' },
          source: { id: 'kp_01JABC', record_type: 'knowledge_page', title: 'P', status: 'bogus' },
          target: { id: 'kp_01JABC', record_type: 'knowledge_page', title: 'P', status: 'available' },
        }],
        incoming: [],
      },
    })).toThrow(/wiki outgoing\[0\] source status carries no known value: bogus/u)
  })
})

describe('parseWikiTagCenter', () => {
  it('reads tag center usage, merged history and suggestions with defaults', () => {
    const center = parseWikiTagCenter({
      tags: [
        {
          id: 'tg_creative',
          label: '创造性',
          aliases: ['创造性判断'],
          counts: { draft: 0, available: 2, needs_review: 0, superseded: 0, archived: 0 },
          page_count: 2,
          source_count: 1,
          recent_used_at: '2026-12-22T16:50:00+08:00',
          sample_pages: [PAGE_ROW],
        },
        { id: 'tg_empty' },
      ],
      merged: [
        {
          id: 'tg_old',
          label: '旧创造',
          aliases: ['旧名'],
          merged_into: 'tg_creative',
          merged_into_label: '创造性',
          merged_at: '2026-12-22T17:00:00+08:00',
        },
      ],
      suggestions: [
        { tag_ids: ['tg_creative', 'tg_old'], reason: 'label_contains', shared_pages: 1 },
        { tag_ids: ['tg_creative', 'tg_empty'], reason: 'alias_match' },
      ],
    })
    expect(center).toEqual({
      tags: [
        {
          id: 'tg_creative',
          label: '创造性',
          aliases: ['创造性判断'],
          counts: { draft: 0, available: 2, needs_review: 0, superseded: 0, archived: 0 },
          page_count: 2,
          source_count: 1,
          recent_used_at: '2026-12-22T16:50:00+08:00',
          sample_pages: [PAGE_ROW],
        },
        {
          id: 'tg_empty',
          label: '',
          aliases: [],
          counts: { draft: 0, available: 0, needs_review: 0, superseded: 0, archived: 0 },
          page_count: 0,
          source_count: 0,
          recent_used_at: null,
          sample_pages: [],
        },
      ],
      merged: [
        {
          id: 'tg_old',
          label: '旧创造',
          aliases: ['旧名'],
          merged_into: 'tg_creative',
          merged_into_label: '创造性',
          merged_at: '2026-12-22T17:00:00+08:00',
        },
      ],
      suggestions: [
        { tag_ids: ['tg_creative', 'tg_old'], reason: 'label_contains', shared_pages: 1 },
        { tag_ids: ['tg_creative', 'tg_empty'], reason: 'alias_match', shared_pages: 0 },
      ],
    })
    expect(parseWikiTagCenter({})).toEqual({ tags: [], merged: [], suggestions: [] })
  })

  it('names offending segments in tag center payloads', () => {
    expect(() => parseWikiTagCenter('nope')).toThrow(/wiki tag center is not an object/u)
    expect(() => parseWikiTagCenter({ tags: [{}] })).toThrow(/wiki tag center tag\[0\] id is missing/u)
    expect(() => parseWikiTagCenter({ merged: [{ id: 'tg_x' }] }))
      .toThrow(/wiki tag center merged\[0\] merged_into is missing/u)
    expect(() => parseWikiTagCenter({ suggestions: [{ tag_ids: ['tg_a'], reason: 'alias_match' }] }))
      .toThrow(/wiki tag center suggestion\[0\] tag_ids must hold two ids/u)
    expect(() => parseWikiTagCenter({ suggestions: [{ tag_ids: ['tg_a', 'tg_b'], reason: 'bogus' }] }))
      .toThrow(/wiki tag center suggestion\[0\] reason carries no known value: bogus/u)
  })
})

describe('parseWikiTagUnmergeResult', () => {
  it('reads the pending reverse proposal and skipped pages with defaults', () => {
    const skipped = [{ target_id: 'kp_01JABC', reason: 'modified_after_merge' }]
    expect(parseWikiTagUnmergeResult({ proposal: onTheWire(PROPOSAL), skipped }))
      .toEqual({ proposal: PROPOSAL, skipped })
    expect(parseWikiTagUnmergeResult({ proposal: onTheWire(PROPOSAL) }))
      .toEqual({ proposal: PROPOSAL, skipped: [] })
  })

  it('names offending segments in unmerge payloads', () => {
    expect(() => parseWikiTagUnmergeResult(null)).toThrow(/wiki tag unmerge result is not an object/u)
    expect(() => parseWikiTagUnmergeResult({ proposal: PROPOSAL, skipped: [{}] }))
      .toThrow(/wiki tag unmerge skipped\[0\] target_id is missing/u)
    expect(() => parseWikiTagUnmergeResult({
      proposal: PROPOSAL,
      skipped: [{ target_id: 'kp_01JABC', reason: 'bogus' }],
    })).toThrow(/wiki tag unmerge skipped\[0\] reason carries no known value: bogus/u)
  })
})

describe('legacy migration payloads', () => {
  const hash = `sha256:${'a'.repeat(64)}`
  const original = {
    database: 'wb-a',
    id: 'a1',
    kind_code: 'lesson',
    title: '旧标题',
    content_md: '旧正文',
    tags: ['旧标签'],
    tags_json: '["旧标签"]',
    source_task_id: 'task-1',
    source_session_id: null,
    source_review_id: 'rev-1',
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-02T00:00:00Z',
    superseded_by_id: 'old-2',
    valid_until: '2026-12-31',
    matter_id: 'm-1',
    file_link: {
      database: 'wb-a',
      path: '/old/a.md',
      status: 'missing',
      check: { status: 'missing', size_bytes: null, sha256: null, preview: '', truncated: false },
    },
    usage: {
      hit_count: 2,
      cited_count: 1,
      last_hit_at: '2026-10-03T00:00:00Z',
      last_cited_at: null,
    },
  }
  const minimalOriginal = {
    database: 'wb-b',
    id: 'b1',
    content_md: '旧正文',
    file_link: null,
    usage: {},
  }
  const parsedMinimalOriginal = {
    database: 'wb-b',
    id: 'b1',
    kind_code: '',
    title: '',
    content_md: '旧正文',
    tags: [],
    tags_json: '',
    source_task_id: null,
    source_session_id: null,
    source_review_id: null,
    created_at: '',
    updated_at: '',
    superseded_by_id: null,
    valid_until: null,
    matter_id: null,
    file_link: null,
    usage: { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null },
  }
  const decision = {
    content_sha256: hash,
    destination: 'independent',
    decided_at: '2026-10-04T00:00:00Z',
    page_id: 'kp_mig',
    source_id: 'src_mig',
    batch_id: 'bt_mig',
  }

  it('reads migration review, details and decision results with defaults', () => {
    const review = {
      source_batch: 'mig_123',
      imported_at: '2026-10-01T00:00:00Z',
      generated_at: '2026-10-01T00:00:00Z',
      total: 2,
      pending: 1,
      decided: 1,
      deferred: 0,
      warnings: [
        { source: 'wb-a', code: 'invalid-tags', record_id: 'x1', message: '坏标签' },
        { source: 'wb-a', code: 'invalid-usage', record_id: 7, message: '坏召回' },
        { source: 'cards', code: 'invalid-card', record_id: 'cards/x.md', message: '坏卡片' },
      ],
      tag_groups: [{ tag: '答复策略', entry_count: 2, pending_count: 1 }],
      source_groups: [{ database: 'wb-a', entry_count: 2, pending_count: 1 }],
      entries: [
        {
          content_sha256: hash,
          title: '旧经验',
          tags: ['答复策略'],
          flags: [
            'duplicate_content',
            'same_title_different_content',
            'missing_source_file',
            'case_bound',
            'superseded',
            'time_bounded',
          ],
          hit_count: 2,
          cited_count: 1,
          last_used_at: '2026-10-03T00:00:00Z',
          latest_updated_at: '2026-10-02T00:00:00Z',
          original_count: 2,
          databases: ['wb-a', 'wb-b'],
          kind_codes: ['lesson', 'note'],
          file_links: [
            {
              database: 'wb-a',
              path: '/old/a.md',
              status: 'missing',
              check: { status: 'missing', size_bytes: null, sha256: null, preview: '', truncated: false },
            },
            { database: 'wb-b', path: '/old/b.md', status: 'present' },
            {
              database: 'wb-c',
              path: '/old/c.md',
              status: 'present',
              check: {
                status: 'ok',
                size_bytes: 5,
                sha256: `sha256:${'d'.repeat(64)}`,
                preview: 'hello',
                truncated: true,
              },
            },
          ],
          card_statuses: ['confirmed'],
          decision,
        },
        { content_sha256: `sha256:${'b'.repeat(64)}`, decision: null },
      ],
    }
    const parsed = parseLegacyMigrationReview(review)
    expect(parsed).toEqual({
      ...review,
      entries: [
        review.entries[0],
        {
          content_sha256: `sha256:${'b'.repeat(64)}`,
          title: '',
          tags: [],
          flags: [],
          hit_count: 0,
          cited_count: 0,
          last_used_at: null,
          latest_updated_at: '',
          original_count: 0,
          databases: [],
          kind_codes: [],
          file_links: [],
          card_statuses: [],
          decision: null,
        },
      ],
    })
    expect(parseLegacyMigrationReview({
      source_batch: 'mig_123',
      archive: {
        source_batch: 'mig_123',
        imported_at: '2026-10-01T00:00:00Z',
        draft_count: 2,
        recall_log_count: 3,
        task_memory_count: 4,
      },
    }).archive).toEqual({
      source_batch: 'mig_123',
      imported_at: '2026-10-01T00:00:00Z',
      draft_count: 2,
      recall_log_count: 3,
      task_memory_count: 4,
    })
    expect(parseLegacyMigrationReview({
      source_batch: 'mig_min',
      archive: { source_batch: 'mig_min' },
    }).archive).toEqual({
      source_batch: 'mig_min',
      imported_at: '',
      draft_count: 0,
      recall_log_count: 0,
      task_memory_count: 0,
    })
    expect(parseLegacyMigrationReview({
      source_batch: 'mig_min',
      tag_groups: [{ tag: 't' }],
      source_groups: [{ database: 'd' }],
    })).toEqual({
      source_batch: 'mig_min',
      imported_at: '',
      generated_at: '',
      total: 0,
      pending: 0,
      decided: 0,
      deferred: 0,
      warnings: [],
      tag_groups: [{ tag: 't', entry_count: 0, pending_count: 0 }],
      source_groups: [{ database: 'd', entry_count: 0, pending_count: 0 }],
      entries: [],
    })
    expect(parseLegacyMigrationArchivePage({
      source_batch: 'mig_123',
      stream: 'recall_logs',
      total: 2,
      offset: 1,
      limit: 1,
      rows: [{
        database: 'wb-a',
        id: '7',
        headline: 'turn',
        meta: 'matched 2',
        body: 'q',
        raw: '{"database":"wb-a","id":7}',
      }],
    })).toEqual({
      source_batch: 'mig_123',
      stream: 'recall_logs',
      total: 2,
      offset: 1,
      limit: 1,
      rows: [{
        database: 'wb-a',
        id: '7',
        headline: 'turn',
        meta: 'matched 2',
        body: 'q',
        raw: '{"database":"wb-a","id":7}',
      }],
    })
    expect(parseLegacyMigrationArchivePage({
      source_batch: 'mig_min',
      stream: 'drafts',
      rows: [{ database: 'wb-b' }],
    })).toEqual({
      source_batch: 'mig_min',
      stream: 'drafts',
      total: 0,
      offset: 0,
      limit: 0,
      rows: [{ database: 'wb-b', id: '', headline: '', meta: '', body: '', raw: '' }],
    })

    const detail = {
      source_batch: 'mig_123',
      entry: {
        content_sha256: hash,
        title: '旧经验',
        tags: ['答复策略'],
        originals: [original, minimalOriginal],
        flags: ['duplicate_content'],
        hit_count: 2,
        cited_count: 1,
        last_used_at: '2026-10-03T00:00:00Z',
        latest_updated_at: '2026-10-02T00:00:00Z',
        review_state: 'pending',
      },
      decision: {
        content_sha256: hash,
        destination: 'merge',
        decided_at: '2026-10-04T00:00:00Z',
        proposal_id: 'bt_mig',
        target_id: 'kp_1',
        source_id: 'src_mig',
      },
      proposal_pending: true,
      reopenable: true,
    }
    expect(parseLegacyMigrationEntryDetail(detail)).toEqual({
      ...detail,
      entry: { ...detail.entry, originals: [original, parsedMinimalOriginal] },
    })
    const fullCard = {
      path: 'cards/rule/c1.md',
      type: 'rule',
      status: 'confirmed',
      domain_l1: '专利',
      domain_l2: '审查',
      concept: '创造性',
      jurisdiction: 'CN',
      confidence: 0.8,
      quality: 0.9,
      version: 2,
      generated_by: 'extracted',
      source_kind: 'vault-wiki',
      source_path: '/old/c.md',
      source_quote: '引文',
      source_retrieved_at: '2026-10-01T00:00:00Z',
      wiki_path: 'Wiki/c.md',
      related_concepts: ['wiki-other'],
      law_refs: ['专利法第33条'],
      wiki_links: ['链接目标'],
      from_id: 'old-c',
      superseded_by: 'wiki-new',
      needs_review: true,
    }
    const cardDetail = {
      source_batch: 'mig_cards',
      entry: {
        content_sha256: hash,
        title: '卡片',
        tags: [],
        originals: [
          { ...minimalOriginal, id: 'c1', card: fullCard },
          { ...minimalOriginal, id: 'c2', card: {} },
        ],
        flags: [],
        hit_count: 0,
        cited_count: 0,
        last_used_at: null,
        latest_updated_at: '',
        review_state: 'pending',
      },
      decision: null,
    }
    const parsedCards = parseLegacyMigrationEntryDetail(cardDetail)
    expect(parsedCards.entry.originals[0]?.card).toEqual(fullCard)
    expect(parsedCards.entry.originals[1]?.card).toEqual({
      path: '',
      type: '',
      status: '',
      domain_l1: '',
      domain_l2: '',
      concept: '',
      jurisdiction: '',
      confidence: null,
      quality: null,
      version: null,
      generated_by: '',
      source_kind: '',
      source_path: '',
      source_quote: '',
      source_retrieved_at: '',
      wiki_path: '',
      related_concepts: [],
      law_refs: [],
      wiki_links: [],
      from_id: '',
      superseded_by: '',
      needs_review: false,
    })
    expect(parseLegacyMigrationEntryDetail({
      source_batch: 'mig_min',
      entry: { content_sha256: hash, originals: [{ database: 'd', id: 'i', file_link: null, usage: {} }], review_state: 'pending' },
      decision: null,
    })).toEqual({
      source_batch: 'mig_min',
      entry: {
        content_sha256: hash,
        title: '',
        tags: [],
        originals: [{
          ...parsedMinimalOriginal,
          database: 'd',
          id: 'i',
          content_md: '',
          file_link: null,
          usage: { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null },
        }],
        flags: [],
        hit_count: 0,
        cited_count: 0,
        last_used_at: null,
        latest_updated_at: '',
        review_state: 'pending',
      },
      decision: null,
      proposal_pending: false,
      reopenable: false,
    })
    expect(() => parseLegacyMigrationEntryDetail({
      source_batch: 'mig_min',
      entry: { content_sha256: hash, originals: [], review_state: 'pending' },
      decision: null,
    })).toThrow(/legacy migration entry originals must not be empty/u)
    expect(parseLegacyMigrationReopenResult({ content_sha256: hash })).toEqual({
      content_sha256: hash,
      reopened_at: '',
      rejected_proposal: false,
    })
    expect(parseLegacyMigrationReopenResult({
      content_sha256: hash,
      reopened_at: '2026-12-22T16:30:00+08:00',
      rejected_proposal: true,
    })).toEqual({
      content_sha256: hash,
      reopened_at: '2026-12-22T16:30:00+08:00',
      rejected_proposal: true,
    })

    expect(parseLegacyMigrationDecisionResult({ decision })).toEqual({ decision })
    expect(parseLegacyMigrationDecisionResult({
      decision: { content_sha256: hash, destination: 'merge', decided_at: 't', proposal_id: 'bt_m' },
      proposal: onTheWire(PROPOSAL),
    })).toEqual({
      decision: { content_sha256: hash, destination: 'merge', decided_at: 't', proposal_id: 'bt_m' },
      proposal: PROPOSAL,
    })
    const commit = {
      batch_id: 'bt_mig',
      documents: [{ target_id: 'kp_mig', path: 'Wiki/pages/kp_mig.md', revision_id: 'rev_1' }],
    }
    expect(parseLegacyMigrationDecisionResult({ decision, commit })).toEqual({ decision, commit })
  })

  it('names offending segments in migration payloads', () => {
    expect(() => parseLegacyMigrationReview('nope')).toThrow(/legacy migration review is not an object/u)
    expect(() => parseLegacyMigrationReview({})).toThrow(/legacy migration review source_batch is missing/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', entries: [{}] }))
      .toThrow(/legacy migration entry\[0\] content_sha256 is missing/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', entries: [{ content_sha256: hash, flags: ['bogus'], decision: null }] }))
      .toThrow(/legacy migration entry\[0\] flag carries no known value: bogus/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', entries: [{ content_sha256: hash, file_links: [{ status: 'bogus' }], decision: null }] }))
      .toThrow(/legacy migration entry\[0\] file_links\[0\] status carries no known value: bogus/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', warnings: [{ code: 'bogus' }] }))
      .toThrow(/legacy migration warning\[0\] code carries no known value: bogus/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', tag_groups: [{}] }))
      .toThrow(/legacy import tag group\[0\] tag is missing/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', source_groups: [{}] }))
      .toThrow(/legacy import source group\[0\] database is missing/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', archive: 'bad' }))
      .toThrow(/legacy migration archive is not an object/u)
    expect(() => parseLegacyMigrationReview({ source_batch: 'mig_x', archive: {} }))
      .toThrow(/legacy migration archive source_batch is missing/u)
    expect(() => parseLegacyMigrationArchivePage('nope')).toThrow(/legacy migration archive page is not an object/u)
    expect(() => parseLegacyMigrationArchivePage({})).toThrow(/legacy migration archive page source_batch is missing/u)
    expect(() => parseLegacyMigrationArchivePage({ source_batch: 'mig_x', stream: 'bogus' }))
      .toThrow(/legacy migration archive page stream carries no known value: bogus/u)
    expect(() => parseLegacyMigrationArchivePage({ source_batch: 'mig_x', stream: 'drafts', rows: [{}] }))
      .toThrow(/legacy migration archive row\[0\] database is missing/u)
    expect(() => parseLegacyMigrationEntryDetail('nope')).toThrow(/legacy migration entry detail is not an object/u)
    expect(() => parseLegacyMigrationEntryDetail({ source_batch: 'mig_x', entry: { content_sha256: hash, review_state: 'bogus' } }))
      .toThrow(/legacy migration entry review_state carries no known value: bogus/u)
    expect(() => parseLegacyMigrationEntryDetail({
      source_batch: 'mig_x',
      entry: { content_sha256: hash, originals: [{}], review_state: 'pending' },
    })).toThrow(/legacy original\[0\] database is missing/u)
    expect(() => parseLegacyMigrationEntryDetail({
      source_batch: 'mig_x',
      entry: { content_sha256: hash, review_state: 'pending', originals: [{ database: 'd', id: 'i', file_link: null, usage: {} }] },
      decision: { content_sha256: hash, destination: 'bogus' },
    })).toThrow(/legacy migration entry decision destination carries no known value: bogus/u)
    expect(() => parseLegacyMigrationDecisionResult('nope')).toThrow(/legacy migration decision result is not an object/u)
    expect(() => parseLegacyMigrationReopenResult('nope')).toThrow(/legacy migration reopen result is not an object/u)
    expect(() => parseLegacyMigrationReopenResult({})).toThrow(/legacy migration reopen result content_sha256 is missing/u)
    expect(() => parseLegacyMigrationEntryDetail({
      source_batch: 'mig_x',
      entry: {
        content_sha256: hash,
        review_state: 'pending',
        originals: [{
          database: 'd',
          id: 'i',
          file_link: null,
          usage: { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null },
          card: 'bad',
        }],
      },
      decision: null,
    })).toThrow(/legacy original\[0\] card is not an object/u)
    expect(() => parseLegacyMigrationEntryDetail({
      source_batch: 'mig_x',
      entry: {
        content_sha256: hash,
        review_state: 'pending',
        originals: [{
          database: 'd',
          id: 'i',
          file_link: { path: '/x', status: 'present', check: 'bad' },
          usage: { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null },
        }],
      },
      decision: null,
    })).toThrow(/legacy original\[0\] file_link check is not an object/u)
    expect(() => parseLegacyMigrationEntryDetail({
      source_batch: 'mig_x',
      entry: {
        content_sha256: hash,
        review_state: 'pending',
        originals: [{
          database: 'd',
          id: 'i',
          file_link: { path: '/x', status: 'present', check: { status: 'bogus' } },
          usage: { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null },
        }],
      },
      decision: null,
    })).toThrow(/legacy original\[0\] file_link check status carries no known value: bogus/u)
  })
})

describe('parseWikiProposal and batch payloads', () => {
  it('reads a proposal, the proposal list, a commit result and a rejection', () => {
    expect(parseWikiProposal(onTheWire(PROPOSAL))).toEqual(PROPOSAL)
    expect(parseWikiProposalList(onTheWire({ proposals: [PROPOSAL] }))).toEqual([PROPOSAL])
    expect(parseWikiProposalList({ proposals: [] })).toEqual([])
    expect(parseChangeBatchRecord(onTheWire(BATCH))).toEqual(BATCH)
    const commit = {
      batch_id: 'bt_01JTEST',
      documents: [
        { target_id: 'kp_01JABC', path: 'Wiki/pages/kp_01JABC.md', revision_id: 'rev_1' },
        { target_id: 'kp_01JXYZ', path: 'Wiki/pages/kp_01JXYZ.md', revision_id: 'rev_2', previous_revision_id: 'rev_1' },
      ],
    }
    expect(parseBatchCommitResult(onTheWire(commit))).toEqual(commit)
    const rejected = { ...BATCH, status: 'rejected' }
    expect(parseWikiProposalRejected(onTheWire({ batch: rejected }))).toEqual(rejected)
  })

  it('names the offending batch and document segments', () => {
    expect(() => parseWikiProposal('nope')).toThrow(/wiki proposal is not an object/u)
    expect(() => parseWikiProposalList(5)).toThrow(/wiki proposals is not an object/u)
    expect(() => parseWikiProposal({ batch: BATCH, documents: [{ content: 'x' }] }))
      .toThrow(/batch document target_id is missing/u)
    expect(() => parseBatchCommitResult({ batch_id: 'bt_X', documents: [{ target_id: 'kp_X', path: 'p' }] }))
      .toThrow(/committed document\[0\] revision_id is missing/u)
    expect(() => parseWikiProposalRejected({})).toThrow(/rejected batch is not an object/u)
    expect(() => parseChangeBatchRecord({ ...BATCH, status: 'bogus' }))
      .toThrow(/change batch status carries no known value: bogus/u)
    expect(() => parseChangeBatchRecord({ ...BATCH, kind: 'bogus' }))
      .toThrow(/change batch kind carries no known value: bogus/u)
    expect(() => parseChangeBatchRecord({ ...BATCH, confidentiality: 'bogus' }))
      .toThrow(/change batch confidentiality carries no known value: bogus/u)
    expect(() => parseChangeBatchRecord({
      ...BATCH,
      changes: [{ ...BATCH.changes[0], action: 'bogus' }],
    })).toThrow(/change batch changes\[0\] action carries no known value: bogus/u)
    expect(() => parseChangeBatchRecord({
      ...BATCH,
      changes: [{ ...BATCH.changes[0], risk: 'bogus' }],
    })).toThrow(/change batch changes\[0\] risk carries no known value: bogus/u)
    expect(() => parseChangeBatchRecord({
      ...BATCH,
      decisions: [{ change_id: 'chg_A', decision: 'bogus', decided_at: 't' }],
    })).toThrow(/change batch decisions\[0\] decision carries no known value: bogus/u)
  })
})

describe('parseWikiInbox payloads', () => {
  const HASH = `sha256:${'c'.repeat(64)}`
  const INBOX = {
    schema_version: 1,
    id: 'inb_0123456789abcdef0123456789abcdef',
    source_id: 'src_inb0123456789abcdef0123456789abcdef',
    stage: 'received',
    duplicate: false,
    title: '判决',
    source_type: 'judgment',
    confidentiality: 'internal',
    content_sha256: HASH,
    captured_at: '2026-12-22T08:00:00.000Z',
    imported_at: '2026-12-22T08:00:00.000Z',
    media_type: 'text/plain',
    bytes: 12,
    origin: { kind: 'clip' },
  }
  const SOURCE = {
    schema_version: 1,
    id: 'src_inb0123456789abcdef0123456789abcdef',
    source_type: 'judgment',
    title: '判决',
    captured_at: '2026-12-22T08:00:00.000Z',
    confidentiality: 'internal',
    origin: { kind: 'clip' },
    files: [{
      asset_id: 'as_inb0123456789abcdef0123456789abcdef',
      path: 'sources/src_inb0123456789abcdef0123456789abcdef/assets/original.txt',
      media_type: 'text/plain',
      bytes: 12,
      sha256: HASH,
    }],
    extracted_text: [{
      path: 'sources/src_inb0123456789abcdef0123456789abcdef/extracted/content.txt',
      extractor: 'raw-text',
      extractor_version: '1',
    }],
  }

  it('reads an inbox item, list and detail', () => {
    expect(parseWikiInboxItem(INBOX)).toEqual(INBOX)
    expect(parseWikiInboxItem({ ...INBOX, stage: 'discussing', duplicate: true }))
      .toMatchObject({ stage: 'discussing', duplicate: true })
    expect(parseWikiInboxItems({ items: [INBOX] })).toEqual([INBOX])
    expect(parseWikiInboxItems({})).toEqual([])
    expect(parseWikiInboxDetail({ item: INBOX, source: SOURCE, content: '判决正文' })).toEqual({
      item: INBOX,
      source: SOURCE,
      content: '判决正文',
    })
    expect(parseWikiInboxRemoveResult({ id: INBOX.id, source_id: INBOX.source_id }))
      .toEqual({ id: INBOX.id, source_id: INBOX.source_id })
  })

  it('names malformed inbox segments', () => {
    expect(() => parseWikiInboxItem('nope')).toThrow(/wiki inbox item is not an object/u)
    expect(() => parseWikiInboxItems(5)).toThrow(/wiki inbox list is not an object/u)
    expect(() => parseWikiInboxItems({ items: [{}] })).toThrow(/wiki inbox\[0\] id is missing/u)
    expect(() => parseWikiInboxItem({ ...INBOX, stage: 'done' }))
      .toThrow(/wiki inbox item stage carries no known value: done/u)
    expect(() => parseWikiInboxItem({ ...INBOX, source_type: 'bogus' }))
      .toThrow(/wiki inbox item source_type carries no known value: bogus/u)
    expect(() => parseWikiInboxItem({ ...INBOX, confidentiality: 'bogus' }))
      .toThrow(/wiki inbox item confidentiality carries no known value: bogus/u)
    expect(() => parseWikiInboxItem({ ...INBOX, bytes: '12' }))
      .toThrow(/wiki inbox item bytes is missing/u)
    expect(() => parseWikiInboxItem({ ...INBOX, bytes: Number.POSITIVE_INFINITY }))
      .toThrow(/wiki inbox item bytes is missing/u)
    expect(() => parseWikiInboxItem({ ...INBOX, origin: { kind: 'bogus' } }))
      .toThrow(/wiki inbox item origin kind carries no known value: bogus/u)
    expect(() => parseWikiInboxDetail({ item: INBOX, source: SOURCE, content: '' }))
      .toThrow(/wiki inbox detail content is missing/u)
    expect(() => parseWikiInboxDetail({ item: INBOX, source: {}, content: 'x' }))
      .toThrow(/source manifest\[0\].*id is missing/u)
    expect(() => parseWikiInboxRemoveResult('nope')).toThrow(/wiki inbox remove is not an object/u)
    expect(() => parseWikiInboxRemoveResult({ id: INBOX.id })).toThrow(/wiki inbox remove source_id is missing/u)
  })

  it('reads semantic near-duplicate check payloads', () => {
    const NEIGHBORS = {
      available: true,
      reason: '',
      threshold: 0.9,
      candidates: [{
        source_id: 'src_inb0123456789abcdef0123456789abcdef',
        title: '相似来源',
        score: 0.95,
        inbox_item_ids: [INBOX.id],
      }],
    }
    expect(parseWikiInboxNeighbors(NEIGHBORS)).toEqual(NEIGHBORS)
    expect(parseWikiInboxNeighbors({ available: false, reason: '未配置', threshold: 0.9 })).toEqual({
      available: false,
      reason: '未配置',
      threshold: 0.9,
      candidates: [],
    })
    expect(() => parseWikiInboxNeighbors('nope')).toThrow(/wiki inbox neighbors is not an object/u)
    expect(() => parseWikiInboxNeighbors({ reason: '', threshold: 0.9 }))
      .toThrow(/wiki inbox neighbors available is missing/u)
    expect(() => parseWikiInboxNeighbors({ available: true, reason: '', threshold: 'wide' }))
      .toThrow(/wiki inbox neighbors threshold is missing/u)
    expect(() => parseWikiInboxNeighbors({ available: true, reason: '', threshold: 0.9, candidates: [{}] }))
      .toThrow(/wiki inbox neighbors\[0\] source_id is missing/u)
    expect(() => parseWikiInboxNeighbors({
      available: true,
      reason: '',
      threshold: 0.9,
      candidates: [{ ...NEIGHBORS.candidates[0], score: 'high' }],
    })).toThrow(/wiki inbox neighbors\[0\] score is missing/u)
    expect(() => parseWikiInboxNeighbors({
      available: true,
      reason: '',
      threshold: 0.9,
      candidates: [{ ...NEIGHBORS.candidates[0], inbox_item_ids: [''] }],
    })).toThrow(/wiki inbox neighbors\[0\] inbox_item_ids\[0\] is missing/u)
  })

  it('reads a started discussion payload and names malformed segments', () => {
    expect(parseWikiInboxDiscussion({ item: INBOX, session_id: 'sess-1' }))
      .toEqual({ item: INBOX, session_id: 'sess-1' })
    expect(() => parseWikiInboxDiscussion('nope')).toThrow(/wiki inbox discussion is not an object/u)
    expect(() => parseWikiInboxDiscussion({ item: INBOX }))
      .toThrow(/wiki inbox discussion session_id is missing/u)
    expect(() => parseWikiInboxDiscussion({ item: {}, session_id: 'sess-1' }))
      .toThrow(/wiki inbox discussion item id is missing/u)
  })
})
