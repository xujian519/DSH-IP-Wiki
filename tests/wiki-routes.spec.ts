/**
 * The v1 Wiki HTTP routes over a real socket and a real temporary library:
 * guarded reads, proposal creation, confirmation and rejection.
 */
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  ChangeBatchRecord,
  KnowledgePageRecord,
  SourceManifestRecord,
  TagCatalogRecord,
} from '../src/host/data-model'
import { currentSchemaSnapshot, fileSha256 } from '../src/host/record-runtime'
import { createHandler, type RouteDeps, type WikiRouteDeps } from '../src/host/routes'
import {
  listWikiDocuments,
  readWikiDocument,
  readWikiLibrary,
  searchWikiDocuments,
  wikiTagCenter,
  wikiTagSummaries,
} from '../src/host/wiki-read'
import {
  importWikiInboxMaterial,
  listWikiInboxItems,
  readWikiInboxItem,
  removeWikiInboxItem,
  setWikiInboxStage,
} from '../src/host/wiki-inbox'
import {
  decideLegacyMigrationEntry,
  importLegacyMigrationArchive,
  importLegacyMigrationInventory,
  readLegacyMigrationArchivePage,
  readLegacyMigrationEntry,
  readLegacyMigrationReview,
  reopenLegacyMigrationEntry,
} from '../src/host/wiki-migration'
import type { LegacyMigrationArchive, LegacyMigrationInventory } from '../src/host/legacy-migration'
import {
  confirmWikiProposal,
  createTagMergeProposal,
  createTagUnmergeProposal,
  createTagUpdateProposal,
  createWikiProposal,
  listWikiProposals,
  readWikiProposal,
  readWikiSnapshot,
  rejectWikiProposal,
} from '../src/host/wiki-store'
import {
  GUARD_HEADER,
  ROUTE_PREFIX,
  WIKI_DOCUMENT_PATH,
  WIKI_INBOX_DISCUSS_PATH,
  WIKI_INBOX_ITEM_PATH,
  WIKI_INBOX_MATERIAL_PATH,
  WIKI_INBOX_NEIGHBORS_PATH,
  WIKI_INBOX_PATH,
  WIKI_INBOX_REMOVE_PATH,
  WIKI_INBOX_STAGE_PATH,
  WIKI_MIGRATION_ARCHIVE_PATH,
  WIKI_MIGRATION_DECIDE_PATH,
  WIKI_MIGRATION_ENTRY_PATH,
  WIKI_MIGRATION_PATH,
  WIKI_MIGRATION_REOPEN_PATH,
  WIKI_PAGES_PATH,
  WIKI_PROPOSAL_CONFIRM_PATH,
  WIKI_PROPOSAL_PATH,
  WIKI_PROPOSAL_REJECT_PATH,
  WIKI_PROPOSALS_PATH,
  WIKI_SEARCH_PATH,
  WIKI_SNAPSHOT_PATH,
  WIKI_SNAPSHOT_URL,
  WIKI_TAG_CENTER_PATH,
  WIKI_TAG_MERGE_PATH,
  WIKI_TAG_UNMERGE_PATH,
  WIKI_TAG_UPDATE_PATH,
  WIKI_TAGS_PATH,
  wikiProposalUrl,
} from '../src/shared/wire'

const fixtureRoot = process.cwd()
const temporaryRoots: string[] = []
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close((error) => { if (error === undefined) resolve(); else reject(error) })
  })))
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function fixture<T>(name: string): T {
  return parseYaml(readFileSync(join(fixtureRoot, 'tests/fixtures/data-model', name), 'utf8')) as T
}

function document(metadata: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(metadata)}---\n${body}`
}

function page(id = 'kp_01JABC', tagIds: readonly string[] = ['tg_creative']): KnowledgePageRecord {
  const value = fixture<KnowledgePageRecord>('knowledge-page.yaml')
  value.id = id
  value.relations = []
  value.tags = [...tagIds]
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

async function write(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function setupWiki(): Promise<{ root: string; page: ExistingPage }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-routes-'))
  temporaryRoots.push(root)
  const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
  const summary = fixture<Record<string, unknown>>('source-summary.yaml')
  const catalog = fixture<TagCatalogRecord>('tag-catalog.yaml') as unknown as Record<string, unknown>
  const existing = page()
  const existingText = document(existing as unknown as Record<string, unknown>, '\n# 创造性判断\n\n当前正文。\n')
  await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
  await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
  await write(root, 'Raw/sources/src_01JABC/extracted/page-text.txt', RAW_EXTRACTED_TEXT)
  await write(root, 'Wiki/tags.yaml', stringifyYaml(catalog))
  await write(root, 'Wiki/sources/ss_01JABC.md', document(summary, '\n# 来源摘要\n'))
  await write(root, 'Wiki/pages/kp_01JABC.md', existingText)
  await write(root, 'Wiki/pages/kp_01JXYZ.md', document(page('kp_01JXYZ', []) as unknown as Record<string, unknown>, '\n# 另一页\n'))
  return { root, page: { record: existing, content: existingText } }
}

function changedPageText(existing: ExistingPage, title: string, body = `\n# ${title}\n`): string {
  const record = { ...existing.record, title, updated_at: '2026-12-22T17:00:00+08:00' } as KnowledgePageRecord
  return document(record as unknown as Record<string, unknown>, body)
}

function pendingBatch(
  changes: ChangeBatchRecord['changes'],
  id = 'bt_01JHTTP',
): ChangeBatchRecord {
  return {
    schema_version: 1,
    id,
    status: 'pending',
    kind: 'ingest',
    source_ids: ['src_01JABC'],
    schema_snapshot: currentSchemaSnapshot(),
    confidentiality: 'public',
    created_at: '2026-12-22T16:45:00+08:00',
    changes,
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
    reason: 'HTTP 更新',
  }
}

function retitleChange(existing: ExistingPage, text: string): ChangeBatchRecord['changes'][number] {
  return {
    id: 'chg_RETITLE',
    action: 'retitle',
    target_id: existing.record.id,
    risk: 'low',
    before_sha256: fileSha256(existing.content),
    after_sha256: fileSha256(text),
    reason: 'HTTP 改名',
  }
}

function wikiDeps(root: string, overrides: Partial<WikiRouteDeps> = {}): WikiRouteDeps {
  const library = () => readWikiLibrary(root)
  return {
    snapshot: () => readWikiSnapshot(root),
    listProposals: () => listWikiProposals(root),
    readProposal: id => readWikiProposal(root, id),
    createProposal: request => createWikiProposal(root, request),
    confirmProposal: (id, request) => confirmWikiProposal(root, id, request),
    rejectProposal: (id, request) => rejectWikiProposal(root, id, request),
    tags: async () => wikiTagSummaries((await library()).snapshot),
    tagCenter: async () => wikiTagCenter(await library()),
    createTagMerge: request => createTagMergeProposal(root, request),
    createTagUpdate: request => createTagUpdateProposal(root, request),
    createTagUnmerge: request => createTagUnmergeProposal(root, request),
    pages: async scope => listWikiDocuments(await library(), scope),
    search: async (query, options) => searchWikiDocuments(await library(), query, options),
    document: async id => readWikiDocument(await library(), id),
    migration: () => readLegacyMigrationReview(root),
    migrationEntry: sha => readLegacyMigrationEntry(root, sha),
    migrationArchive: (stream, options) => readLegacyMigrationArchivePage(root, stream, options),
    decideMigration: request => decideLegacyMigrationEntry(root, request),
    reopenMigration: request => reopenLegacyMigrationEntry(root, request),
    inbox: () => listWikiInboxItems(root),
    inboxItem: id => readWikiInboxItem(root, id),
    inboxNeighbors: async () => ({ available: false, reason: 'spec stub', threshold: 0.9, candidates: [] }),
    discussInbox: async () => undefined,
    importInbox: request => importWikiInboxMaterial(root, request),
    setInboxStage: request => setWikiInboxStage(root, request),
    removeInbox: request => removeWikiInboxItem(root, request),
    ...overrides,
  }
}

function routeDeps(root: string, overrides: Partial<WikiRouteDeps> = {}): RouteDeps {
  return {
    libraryRoot: root,
    search: async (query, limit) => ({ query, mode: 'keyword', degraded: '', scanned: limit, deprecated: 0, duplicates: 0, hits: [] }),
    searchStatus: async () => ({ semantic: false, reason: 'spec stub', embedModel: '', warmed: 0, total: 0 }),
    rebuildIndex: async () => {
      throw new Error('unused in wiki route tests')
    },
    lint: async () => {
      throw new Error('unused in wiki route tests')
    },
    drafts: {
      list: async () => [],
      view: async () => undefined,
      confirm: async () => {
        throw new Error('unused in wiki route tests')
      },
      discard: async () => {},
      revert: async () => {
        throw new Error('unused in wiki route tests')
      },
    },
    deleteCard: async () => {
      throw new Error('unused in wiki route tests')
    },
    wiki: wikiDeps(root, overrides),
  }
}

async function startServer(deps: RouteDeps): Promise<string> {
  const server = createServer(createHandler(deps))
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a TCP address')
  return `http://127.0.0.1:${String(address.port)}`
}

interface Reply {
  readonly status: number
  readonly body: unknown
}

async function request(
  base: string,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const headers = init.headers ?? { [GUARD_HEADER]: '1', 'content-type': 'application/json' }
  const payload = init.body === undefined
    ? undefined
    : typeof init.body === 'string' ? init.body : JSON.stringify(init.body)
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(payload === undefined ? {} : { body: payload }),
  })
  return { status: response.status, body: await response.json() }
}

function urlFor(path: string): string {
  return `${ROUTE_PREFIX}${path}`
}

describe('the v1 wiki read routes', () => {
  it('serves the snapshot, proposal list and proposal detail', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))
    expect(WIKI_SNAPSHOT_URL).toBe(urlFor(WIKI_SNAPSHOT_PATH))

    const snapshot = await request(base, urlFor(WIKI_SNAPSHOT_PATH))
    expect(snapshot.status).toBe(200)
    const snapshotBody = snapshot.body as {
      knowledgePages: KnowledgePageRecord[]
      sourceSummaries: Array<{ id: string }>
      tagCatalog: { tags: unknown[] }
    }
    expect(snapshotBody.knowledgePages.find(item => item.id === 'kp_01JABC')).toMatchObject({
      title: '创造性判断',
      status: 'available',
    })
    expect(snapshotBody.sourceSummaries.map(item => item.id)).toEqual(['ss_01JABC'])
    expect(snapshotBody.tagCatalog.tags).toHaveLength(2)

    await writeFile(join(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf'), 'tampered\n')
    const degraded = await request(base, urlFor(WIKI_SNAPSHOT_PATH))
    const degradedBody = degraded.body as { knowledgePages: KnowledgePageRecord[] }
    expect(degradedBody.knowledgePages.find(item => item.id === 'kp_01JABC')?.status).toBe('needs_review')

    const proposals = await request(base, urlFor(WIKI_PROPOSALS_PATH))
    expect(proposals).toEqual({ status: 200, body: { proposals: [] } })

    const missing = await request(base, urlFor(`${WIKI_PROPOSAL_PATH}?id=bt_MISSING`))
    expect(missing.status).toBe(404)
    expect(missing.body).toEqual({ error: 'no proposal bt_MISSING' })
    const noId = await request(base, urlFor(WIKI_PROPOSAL_PATH))
    expect(noId.status).toBe(404)
    expect(noId.body).toEqual({ error: 'no proposal ' })
  })

  it('serves tags, scoped pages, search and document reads', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))

    const tags = await request(base, urlFor(WIKI_TAGS_PATH))
    expect(tags.status).toBe(200)
    expect(tags.body).toEqual({
      tags: [{
        id: 'tg_creative',
        label: '创造性',
        aliases: ['创造性判断'],
        counts: { draft: 0, available: 1, needs_review: 0, superseded: 0, archived: 0 },
      }],
    })

    const pages = await request(base, urlFor(WIKI_PAGES_PATH))
    expect(pages.status).toBe(200)
    expect((pages.body as { pages: Array<{ id: string }> }).pages.map(row => row.id))
      .toEqual(['kp_01JABC', 'kp_01JXYZ'])
    const creative = await request(base, urlFor(`${WIKI_PAGES_PATH}?tags=tg_creative`))
    expect((creative.body as { pages: Array<{ id: string }> }).pages.map(row => row.id)).toEqual(['kp_01JABC'])
    const padded = await request(base, urlFor(`${WIKI_PAGES_PATH}?tags=%2Ctg_creative%2C`))
    expect((padded.body as { pages: Array<{ id: string }> }).pages.map(row => row.id)).toEqual(['kp_01JABC'])
    const emptyParams = await request(base, urlFor(`${WIKI_PAGES_PATH}?tags=&statuses=&kinds=`))
    expect((emptyParams.body as { pages: Array<{ id: string }> }).pages).toHaveLength(2)
    const intersection = await request(base, urlFor(`${WIKI_PAGES_PATH}?tags=tg_creative,tg_missing`))
    expect(intersection.body).toEqual({ pages: [] })
    const summaries = await request(base, urlFor(`${WIKI_PAGES_PATH}?kinds=source_summary`))
    expect((summaries.body as { pages: Array<{ id: string }> }).pages.map(row => row.id)).toEqual(['ss_01JABC'])

    const search = await request(base, urlFor(`${WIKI_SEARCH_PATH}?q=${encodeURIComponent('创造性')}`))
    expect(search.status).toBe(200)
    const searchBody = search.body as {
      hits: Array<{ id: string }>
      candidates: Array<{ id: string }>
      candidate_count: number
      scope: { tags: string[]; statuses: string[]; kinds: string[] }
    }
    expect(searchBody.hits.map(hit => hit.id)).toEqual(['kp_01JABC', 'kp_01JXYZ'])
    expect(searchBody.candidates.map(hit => hit.id)).toEqual(['ss_01JABC'])
    expect(searchBody.candidate_count).toBe(1)
    expect(searchBody.scope).toEqual({ tags: [], statuses: ['available'], kinds: ['knowledge_page'] })
    const scoped = await request(base, urlFor(`${WIKI_SEARCH_PATH}?q=${encodeURIComponent('创造性')}&tags=tg_creative`))
    expect((scoped.body as { hits: Array<{ id: string }> }).hits.map(hit => hit.id)).toEqual(['kp_01JABC'])
    expect((scoped.body as { candidates: unknown[] }).candidates).toEqual([])
    const summariesOnly = await request(
      base,
      urlFor(`${WIKI_SEARCH_PATH}?q=${encodeURIComponent('创造性')}&statuses=available&kinds=source_summary&limit=100`),
    )
    expect((summariesOnly.body as { hits: Array<{ id: string }> }).hits.map(hit => hit.id)).toEqual(['ss_01JABC'])
    expect((summariesOnly.body as { candidates: Array<{ id: string }> }).candidates.map(item => item.id))
      .toEqual(['kp_01JABC', 'kp_01JXYZ'])
    const blank = await request(base, urlFor(WIKI_SEARCH_PATH))
    expect(blank.status).toBe(200)
    expect(blank.body).toMatchObject({ query: '', hits: [], candidates: [], candidate_count: 0 })

    const documentResponse = await request(base, urlFor(`${WIKI_DOCUMENT_PATH}?id=kp_01JABC`))
    expect(documentResponse.status).toBe(200)
    const detail = documentResponse.body as {
      document: { record: { title: string }; body: string }
      relations: { outgoing: unknown[]; incoming: unknown[] }
    }
    expect(detail.document.record.title).toBe('创造性判断')
    expect(detail.document.body).toContain('当前正文。')
    expect(detail.relations).toEqual({ outgoing: [], incoming: [] })
    const summaryDocument = await request(base, urlFor(`${WIKI_DOCUMENT_PATH}?id=ss_01JABC`))
    expect((summaryDocument.body as { document: { record: { record_type: string } } }).document.record.record_type)
      .toBe('source_summary')
    const missingDocument = await request(base, urlFor(`${WIKI_DOCUMENT_PATH}?id=kp_MISSING`))
    expect(missingDocument).toEqual({ status: 404, body: { error: 'no document kp_MISSING' } })
    const noDocumentId = await request(base, urlFor(WIKI_DOCUMENT_PATH))
    expect(noDocumentId).toEqual({ status: 404, body: { error: 'no document ' } })

    const badStatus = await request(base, urlFor(`${WIKI_PAGES_PATH}?statuses=bogus`))
    expect(badStatus).toEqual({ status: 400, body: { error: 'statuses contains unknown value bogus' } })
    const badKind = await request(base, urlFor(`${WIKI_PAGES_PATH}?kinds=bogus`))
    expect(badKind).toEqual({ status: 400, body: { error: 'kinds contains unknown value bogus' } })
    const badLimit = await request(base, urlFor(`${WIKI_SEARCH_PATH}?q=x&limit=zero`))
    expect(badLimit).toEqual({ status: 400, body: { error: 'limit must be a positive integer' } })
  })

  it('requires the guard and rejects unsupported methods on every route', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))

    const unguarded = await request(base, urlFor(WIKI_SNAPSHOT_PATH), { headers: {} })
    expect(unguarded.status).toBe(403)

    const postOnRead = await request(base, urlFor(WIKI_SNAPSHOT_PATH), { method: 'POST' })
    expect(postOnRead).toEqual({
      status: 405,
      body: { error: 'POST is not allowed on this route; GET is' },
    })
    const postOnProposals = await request(base, urlFor(WIKI_PROPOSALS_PATH), { method: 'POST' })
    expect(postOnProposals.status).toBe(405)
    const postOnTags = await request(base, urlFor(WIKI_TAGS_PATH), { method: 'POST' })
    expect(postOnTags).toEqual({
      status: 405,
      body: { error: 'POST is not allowed on this route; GET is' },
    })
    const putOnProposal = await request(base, urlFor(WIKI_PROPOSAL_PATH), { method: 'PUT' })
    expect(putOnProposal).toEqual({
      status: 405,
      body: { error: 'PUT is not allowed on this route; GET or POST is' },
    })
    const getOnConfirm = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH))
    expect(getOnConfirm).toEqual({
      status: 405,
      body: { error: 'GET is not allowed on this route; POST is' },
    })
    const getOnReject = await request(base, urlFor(WIKI_PROPOSAL_REJECT_PATH))
    expect(getOnReject.status).toBe(405)
  })

  it('serves the tag center and creates a merge proposal that takes effect only after confirmation', async () => {
    const { root, page: existing } = await setupWiki()
    const catalog: TagCatalogRecord = {
      schema_version: 1,
      tags: [
        {
          id: 'tg_creative',
          label: '创造性',
          aliases: ['创造性判断'],
          status: 'active',
          created_at: '2026-12-22T10:00:00+08:00',
        },
        {
          id: 'tg_judge',
          label: '创造性判断',
          status: 'active',
          created_at: '2026-12-22T10:05:00+08:00',
        },
      ],
    }
    const catalogText = stringifyYaml(catalog)
    await write(root, 'Wiki/tags.yaml', catalogText)
    const pageText = document(
      { ...existing.record, tags: ['tg_creative', 'tg_judge'] } as unknown as Record<string, unknown>,
      '\n# 创造性判断\n\n当前正文。\n',
    )
    await write(root, 'Wiki/pages/kp_01JABC.md', pageText)
    const base = await startServer(routeDeps(root))

    const center = await request(base, urlFor(WIKI_TAG_CENTER_PATH))
    expect(center.status).toBe(200)
    const centerBody = center.body as {
      tags: Array<{ id: string; page_count: number; source_count: number; sample_pages: Array<{ id: string }> }>
      merged: unknown[]
      suggestions: Array<{ tag_ids: string[]; reason: string; shared_pages: number }>
    }
    expect(centerBody.tags.map(tag => tag.id)).toEqual(['tg_creative', 'tg_judge'])
    expect(centerBody.tags[0]).toMatchObject({
      page_count: 1,
      source_count: 0,
      sample_pages: [expect.objectContaining({ id: 'kp_01JABC' })],
    })
    expect(centerBody.merged).toEqual([])
    expect(centerBody.suggestions).toEqual([
      { tag_ids: ['tg_creative', 'tg_judge'], reason: 'label_contains', shared_pages: 1 },
    ])

    const created = await request(base, urlFor(WIKI_TAG_MERGE_PATH), {
      method: 'POST',
      body: { keep_tag_id: 'tg_creative', merge_tag_id: 'tg_judge' },
    })
    expect(created.status).toBe(200)
    const proposal = created.body as {
      batch: {
        id: string
        status: string
        kind: string
        confidentiality: string
        changes: Array<{ action: string; target_id: string; risk: string }>
      }
      documents: Array<{ target_id: string; content: string }>
    }
    expect(proposal.batch).toMatchObject({
      status: 'pending',
      kind: 'manual',
      confidentiality: 'public',
    })
    expect(proposal.batch.id).toMatch(/^bt_/u)
    expect(proposal.batch.changes.map(change => [change.action, change.target_id, change.risk])).toEqual([
      ['tag_catalog_change', 'tags', 'low'],
      ['tag_change', 'kp_01JABC', 'low'],
    ])
    expect(proposal.documents.map(item => item.target_id)).toEqual(['tags', 'kp_01JABC'])
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(catalogText)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(pageText)

    const confirmed = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: { id: proposal.batch.id, confirmed_at: '2026-12-22T18:30:00+08:00' },
    })
    expect(confirmed.status).toBe(200)
    const snapshot = await request(base, urlFor(WIKI_SNAPSHOT_PATH))
    const snapshotBody = snapshot.body as {
      knowledgePages: KnowledgePageRecord[]
      tagCatalog: TagCatalogRecord
    }
    expect(snapshotBody.knowledgePages.find(item => item.id === 'kp_01JABC')?.tags).toEqual(['tg_creative'])
    expect(snapshotBody.tagCatalog.tags.find(tag => tag.id === 'tg_judge')).toMatchObject({
      status: 'merged',
      merged_into: 'tg_creative',
    })
    const afterCenter = await request(base, urlFor(WIKI_TAG_CENTER_PATH))
    const afterBody = afterCenter.body as {
      merged: Array<{ id: string; merged_into_label: string }>
      suggestions: unknown[]
    }
    expect(afterBody.merged).toEqual([
      expect.objectContaining({ id: 'tg_judge', merged_into_label: '创造性' }),
    ])
    expect(afterBody.suggestions).toEqual([])
  })

  it('serves a tag update proposal and changes only tags.yaml after confirmation', async () => {
    const { root } = await setupWiki()
    const catalogText = await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')
    const pageText = await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')
    const base = await startServer(routeDeps(root))

    const response = await request(base, urlFor(WIKI_TAG_UPDATE_PATH), {
      method: 'POST',
      body: { tag_id: 'tg_creative', label: '创造性新', aliases: ['旧创造'] },
    })
    expect(response.status).toBe(200)
    const proposal = response.body as {
      batch: {
        id: string
        status: string
        kind: string
        confidentiality: string
        changes: Array<{ action: string; target_id: string; risk: string; reason: string }>
      }
      documents: Array<{ target_id: string; content: string }>
    }
    expect(proposal.batch).toMatchObject({
      status: 'pending',
      kind: 'manual',
      confidentiality: 'public',
    })
    expect(proposal.batch.changes.map(change => [change.action, change.target_id, change.risk])).toEqual([
      ['tag_catalog_change', 'tags', 'low'],
    ])
    expect(proposal.batch.changes[0]?.reason).toBe('更新标签「创造性」为「创造性新」并修改别名')
    expect(proposal.documents.map(item => item.target_id)).toEqual(['tags'])
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(catalogText)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(pageText)

    const confirmed = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: { id: proposal.batch.id, confirmed_at: '2026-12-22T19:10:00+08:00' },
    })
    expect(confirmed.status).toBe(200)
    const snapshot = (await request(base, urlFor(WIKI_SNAPSHOT_PATH))).body as {
      knowledgePages: KnowledgePageRecord[]
      tagCatalog: TagCatalogRecord
    }
    expect(snapshot.tagCatalog.tags.find(tag => tag.id === 'tg_creative')).toEqual({
      id: 'tg_creative',
      label: '创造性新',
      aliases: ['旧创造'],
      status: 'active',
      created_at: '2026-12-22T10:00:00+08:00',
    })
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.tags).toEqual(['tg_creative'])
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(pageText)
  })

  it('serves a tag unmerge proposal after a confirmed merge and restores only on confirmation', async () => {
    const { root, page: existing } = await setupWiki()
    const catalog: TagCatalogRecord = {
      schema_version: 1,
      tags: [
        {
          id: 'tg_creative',
          label: '创造性',
          aliases: ['创造性判断'],
          status: 'active',
          created_at: '2026-12-22T10:00:00+08:00',
        },
        {
          id: 'tg_judge',
          label: '创造性判断',
          status: 'active',
          created_at: '2026-12-22T10:05:00+08:00',
        },
      ],
    }
    await write(root, 'Wiki/tags.yaml', stringifyYaml(catalog))
    await write(root, 'Wiki/pages/kp_01JABC.md', document(
      { ...existing.record, tags: ['tg_creative', 'tg_judge'] } as unknown as Record<string, unknown>,
      '\n# 创造性判断\n\n当前正文。\n',
    ))
    const base = await startServer(routeDeps(root))
    const merged = await request(base, urlFor(WIKI_TAG_MERGE_PATH), {
      method: 'POST',
      body: { keep_tag_id: 'tg_creative', merge_tag_id: 'tg_judge' },
    })
    const mergedProposal = merged.body as { batch: { id: string } }
    const mergeConfirmed = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: { id: mergedProposal.batch.id, confirmed_at: '2026-12-22T18:30:00+08:00' },
    })
    expect(mergeConfirmed.status).toBe(200)
    const mergedTags = await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')
    const mergedPage = await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')

    const unmerged = await request(base, urlFor(WIKI_TAG_UNMERGE_PATH), {
      method: 'POST',
      body: { merge_tag_id: 'tg_judge' },
    })
    expect(unmerged.status).toBe(200)
    const payload = unmerged.body as {
      proposal: {
        batch: {
          id: string
          status: string
          kind: string
          changes: Array<{ action: string; target_id: string; risk: string }>
        }
        documents: Array<{ target_id: string; content: string }>
      }
      skipped: unknown[]
    }
    expect(payload.skipped).toEqual([])
    expect(payload.proposal.batch).toMatchObject({ status: 'pending', kind: 'rollback' })
    expect(payload.proposal.batch.changes.map(change => [change.action, change.target_id, change.risk])).toEqual([
      ['tag_catalog_change', 'tags', 'low'],
      ['tag_change', 'kp_01JABC', 'low'],
    ])
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(mergedTags)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(mergedPage)

    const unmergeConfirmed = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: { id: payload.proposal.batch.id, confirmed_at: '2026-12-22T19:00:00+08:00' },
    })
    expect(unmergeConfirmed.status).toBe(200)
    const snapshot = (await request(base, urlFor(WIKI_SNAPSHOT_PATH))).body as {
      knowledgePages: KnowledgePageRecord[]
      tagCatalog: TagCatalogRecord
    }
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.tags)
      .toEqual(['tg_creative', 'tg_judge'])
    expect(snapshot.tagCatalog.tags.find(tag => tag.id === 'tg_judge')).toMatchObject({
      status: 'active',
      created_at: '2026-12-22T10:05:00+08:00',
    })
  })

  it('rejects unsupported methods and malformed tag center, merge, update and unmerge requests', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))

    const getOnMerge = await request(base, urlFor(WIKI_TAG_MERGE_PATH))
    expect(getOnMerge).toEqual({
      status: 405,
      body: { error: 'GET is not allowed on this route; POST is' },
    })
    const getOnUpdate = await request(base, urlFor(WIKI_TAG_UPDATE_PATH))
    expect(getOnUpdate).toEqual({
      status: 405,
      body: { error: 'GET is not allowed on this route; POST is' },
    })
    const getOnUnmerge = await request(base, urlFor(WIKI_TAG_UNMERGE_PATH))
    expect(getOnUnmerge).toEqual({
      status: 405,
      body: { error: 'GET is not allowed on this route; POST is' },
    })
    const postOnCenter = await request(base, urlFor(WIKI_TAG_CENTER_PATH), { method: 'POST' })
    expect(postOnCenter).toEqual({
      status: 405,
      body: { error: 'POST is not allowed on this route; GET is' },
    })
    const unguarded = await request(base, urlFor(WIKI_TAG_CENTER_PATH), { headers: {} })
    expect(unguarded.status).toBe(403)

    const mergePath = urlFor(WIKI_TAG_MERGE_PATH)
    const missingKeep = await request(base, mergePath, { method: 'POST', body: {} })
    expect(missingKeep).toEqual({ status: 400, body: { error: 'keep_tag_id must be a string' } })
    const missingMerge = await request(base, mergePath, {
      method: 'POST',
      body: { keep_tag_id: 'tg_creative' },
    })
    expect(missingMerge).toEqual({ status: 400, body: { error: 'merge_tag_id must be a string' } })
    const invalidKeep = await request(base, mergePath, {
      method: 'POST',
      body: { keep_tag_id: 'tg_missing', merge_tag_id: 'tg_oldcreative' },
    })
    expect(invalidKeep.status).toBe(400)
    expect(invalidKeep.body).toMatchObject({
      issues: [expect.objectContaining({ code: 'tag-merge-invalid', path: 'keep_tag_id' })],
    })
    const selfMerge = await request(base, mergePath, {
      method: 'POST',
      body: { keep_tag_id: 'tg_creative', merge_tag_id: 'tg_creative' },
    })
    expect(selfMerge.status).toBe(400)
    expect(JSON.stringify(selfMerge.body)).toContain('不能把标签合并到自身')
    const malformed = await request(base, mergePath, { method: 'POST', body: '{' })
    expect(malformed.status).toBe(400)

    const updatePath = urlFor(WIKI_TAG_UPDATE_PATH)
    const missingTagId = await request(base, updatePath, { method: 'POST', body: {} })
    expect(missingTagId).toEqual({ status: 400, body: { error: 'tag_id must be a string' } })
    const missingLabel = await request(base, updatePath, {
      method: 'POST',
      body: { tag_id: 'tg_creative' },
    })
    expect(missingLabel).toEqual({ status: 400, body: { error: 'label must be a string' } })
    const missingAliases = await request(base, updatePath, {
      method: 'POST',
      body: { tag_id: 'tg_creative', label: '创造性' },
    })
    expect(missingAliases).toEqual({ status: 400, body: { error: 'aliases must be an array of strings' } })
    const badAlias = await request(base, updatePath, {
      method: 'POST',
      body: { tag_id: 'tg_creative', label: '创造性', aliases: ['旧创造', 1] },
    })
    expect(badAlias).toEqual({ status: 400, body: { error: 'aliases must be an array of strings' } })
    const invalidUpdate = await request(base, updatePath, {
      method: 'POST',
      body: { tag_id: 'tg_missing', label: '新名', aliases: [] },
    })
    expect(invalidUpdate.status).toBe(400)
    expect(invalidUpdate.body).toMatchObject({
      issues: [expect.objectContaining({ code: 'tag-update-invalid', path: 'tag_id' })],
    })

    const unmergePath = urlFor(WIKI_TAG_UNMERGE_PATH)
    const missingUnmerge = await request(base, unmergePath, { method: 'POST', body: {} })
    expect(missingUnmerge).toEqual({ status: 400, body: { error: 'merge_tag_id must be a string' } })
    const invalidUnmerge = await request(base, unmergePath, {
      method: 'POST',
      body: { merge_tag_id: 'tg_missing' },
    })
    expect(invalidUnmerge.status).toBe(400)
    expect(invalidUnmerge.body).toMatchObject({
      issues: [expect.objectContaining({ code: 'tag-unmerge-invalid', path: 'merge_tag_id' })],
    })
  })

  it('treats a request without a method as not allowed on the proposal route', async () => {
    const { root } = await setupWiki()
    const handler = createHandler(routeDeps(root))
    let status = 0
    let text = ''
    const res = {
      writeHead: (code: number) => { status = code },
      end: (body: string) => { text = body },
    } as unknown as ServerResponse
    const req = {
      headers: { [GUARD_HEADER]: '1' },
      url: urlFor(WIKI_PROPOSAL_PATH),
    } as unknown as IncomingMessage
    await handler(req, res)
    expect(status).toBe(405)
    expect(JSON.parse(text)).toEqual({ error: 'request is not allowed on this route; GET or POST is' })
  })

  it('reports snapshot validation failures with their issues', async () => {
    const { root } = await setupWiki()
    await write(root, 'Wiki/pages/kp_01JABC.md', '# missing frontmatter\n')
    const base = await startServer(routeDeps(root))
    const response = await request(base, urlFor(WIKI_SNAPSHOT_PATH))
    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({
      issues: [expect.objectContaining({ code: 'frontmatter-invalid' })],
    })
  })

  it('returns a plain dependency error as JSON too', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root, {
      snapshot: async () => {
        throw 'snapshot exploded'
      },
    }))
    const response = await request(base, urlFor(WIKI_SNAPSHOT_PATH))
    expect(response).toEqual({ status: 400, body: { error: 'snapshot exploded' } })
  })
})

describe('the v1 wiki proposal write routes', () => {
  it('creates, lists, reads and confirms a proposal over HTTP', async () => {
    const { root, page: existing } = await setupWiki()
    const base = await startServer(routeDeps(root))
    const text = changedPageText(existing, 'HTTP 确认后的标题')
    const batch = pendingBatch([updateChange(existing, text)])
    const documents = [{ target_id: existing.record.id, content: text }]

    const created = await request(base, urlFor(WIKI_PROPOSAL_PATH), {
      method: 'POST',
      body: { batch, documents },
    })
    expect(created).toEqual({ status: 200, body: { batch, documents } })
    expect(await readFile(join(root, '.dsh-ip-wiki/proposals/bt_01JHTTP/batch.json'), 'utf8')).toContain('bt_01JHTTP')
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)

    const listed = await request(base, urlFor(WIKI_PROPOSALS_PATH))
    expect(listed).toEqual({ status: 200, body: { proposals: [{ batch, documents }] } })
    const detail = await request(base, wikiProposalUrl(batch.id))
    expect(detail).toEqual({ status: 200, body: { batch, documents } })

    const confirmed = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: {
        id: batch.id,
        confirmed_at: '2026-12-22T16:50:00+08:00',
        decisions: [{ change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00', note: '已核对' }],
      },
    })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body).toMatchObject({ batch_id: batch.id })
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(text)
    expect(await listWikiProposals(root)).toEqual([])
    const after = await request(base, urlFor(WIKI_SNAPSHOT_PATH))
    const afterBody = after.body as { knowledgePages: KnowledgePageRecord[] }
    expect(afterBody.knowledgePages.find(item => item.id === 'kp_01JABC')?.title).toBe('HTTP 确认后的标题')
  })

  it('confirms a low-risk proposal without decisions or documents', async () => {
    const { root, page: existing } = await setupWiki()
    const base = await startServer(routeDeps(root))
    const body = '\n# 创造性判断\n\n当前正文。\n'
    const text = changedPageText(existing, '低风险改名', body)
    const batch = pendingBatch([retitleChange(existing, text)], 'bt_01JLOW')
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: text }] })

    const confirmed = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: { id: batch.id, confirmed_at: '2026-12-22T16:50:00+08:00' },
    })
    expect(confirmed.status).toBe(200)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(text)
  })

  it('confirms a modified wording when the decision is modified', async () => {
    const { root, page: existing } = await setupWiki()
    const base = await startServer(routeDeps(root))
    const proposed = changedPageText(existing, '提案标题')
    const revised = changedPageText(existing, '人改写后的标题')
    const batch = pendingBatch([updateChange(existing, proposed)], 'bt_01JMOD')
    await createWikiProposal(root, { batch, documents: [{ target_id: existing.record.id, content: proposed }] })

    const rejectedRevision = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: {
        id: batch.id,
        confirmed_at: '2026-12-22T16:50:00+08:00',
        decisions: [{ change_id: 'chg_UPDATE', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }],
        documents: [{ target_id: existing.record.id, content: revised }],
      },
    })
    expect(rejectedRevision.status).toBe(400)
    expect(rejectedRevision.body).toMatchObject({
      issues: [expect.objectContaining({ code: 'modified-decision-required' })],
    })

    const confirmed = await request(base, urlFor(WIKI_PROPOSAL_CONFIRM_PATH), {
      method: 'POST',
      body: {
        id: batch.id,
        confirmed_at: '2026-12-22T16:51:00+08:00',
        decisions: [{ change_id: 'chg_UPDATE', decision: 'modified', decided_at: '2026-12-22T16:51:00+08:00', note: '调整措辞' }],
        documents: [{ target_id: existing.record.id, content: revised }],
      },
    })
    expect(confirmed.status).toBe(200)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(revised)
  })

  it('rejects proposals with and without decisions', async () => {
    const { root, page: existing } = await setupWiki()
    const base = await startServer(routeDeps(root))
    const body = '\n# 创造性判断\n\n当前正文。\n'
    const firstText = changedPageText(existing, '退回一', body)
    const secondText = changedPageText(existing, '退回二', body)
    const firstBatch = pendingBatch([retitleChange(existing, firstText)], 'bt_01JREJECT1')
    const secondBatch = pendingBatch([retitleChange(existing, secondText)], 'bt_01JREJECT2')
    await createWikiProposal(root, { batch: firstBatch, documents: [{ target_id: existing.record.id, content: firstText }] })
    await createWikiProposal(root, { batch: secondBatch, documents: [{ target_id: existing.record.id, content: secondText }] })

    const withDecisions = await request(base, urlFor(WIKI_PROPOSAL_REJECT_PATH), {
      method: 'POST',
      body: {
        id: firstBatch.id,
        decisions: [{ change_id: 'chg_RETITLE', decision: 'rejected', decided_at: '2026-12-22T16:50:00+08:00', note: '不要' }],
      },
    })
    expect(withDecisions.status).toBe(200)
    expect(withDecisions.body).toMatchObject({ batch: { id: firstBatch.id, status: 'rejected' } })

    const withoutDecisions = await request(base, urlFor(WIKI_PROPOSAL_REJECT_PATH), {
      method: 'POST',
      body: { id: secondBatch.id },
    })
    expect(withoutDecisions.status).toBe(200)
    expect(withoutDecisions.body).toMatchObject({ batch: { id: secondBatch.id, status: 'rejected' } })
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)
    expect(await listWikiProposals(root)).toEqual([])
  })

  it('explains malformed write bodies without crashing', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))
    const confirmPath = urlFor(WIKI_PROPOSAL_CONFIRM_PATH)
    const createPath = urlFor(WIKI_PROPOSAL_PATH)
    const rejectPath = urlFor(WIKI_PROPOSAL_REJECT_PATH)

    const createErrors: Array<[unknown, string]> = [
      [{}, 'batch must be a JSON object'],
      [{ batch: {} }, 'documents must be an array'],
      [{ batch: {}, documents: 'bad' }, 'documents must be an array'],
      [{ batch: {}, documents: ['bad'] }, 'each document must be a JSON object'],
      [{ batch: {}, documents: [{}] }, 'target_id must be a string'],
      [{ batch: {}, documents: [{ target_id: 'kp_X' }] }, 'content must be a string'],
    ]
    for (const [body, error] of createErrors) {
      const response = await request(base, createPath, { method: 'POST', body })
      expect(response).toEqual({ status: 400, body: { error } })
    }
    const invalidBatch = await request(base, createPath, { method: 'POST', body: { batch: {}, documents: [] } })
    expect(invalidBatch.status).toBe(400)
    const invalidIssues = (invalidBatch.body as { issues: Array<{ code: string }> }).issues
    expect(invalidIssues.some(item => item.code === 'schema-invalid')).toBe(true)

    const missingId = await request(base, confirmPath, { method: 'POST', body: {} })
    expect(missingId).toEqual({ status: 400, body: { error: 'id is required' } })
    const missingConfirmedAt = await request(base, confirmPath, { method: 'POST', body: { id: 'bt_X' } })
    expect(missingConfirmedAt).toEqual({ status: 400, body: { error: 'confirmed_at is required' } })

    const badConfirmBodies: Array<[unknown, string]> = [
      [{ id: 'bt_X', confirmed_at: '2026-12-22T16:50:00+08:00', decisions: 'bad' }, 'decisions must be an array'],
      [{ id: 'bt_X', confirmed_at: '2026-12-22T16:50:00+08:00', decisions: ['bad'] }, 'each decision must be a JSON object'],
      [{ id: 'bt_X', confirmed_at: '2026-12-22T16:50:00+08:00', decisions: [{ decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00' }] }, 'change_id must be a string'],
      [{ id: 'bt_X', confirmed_at: '2026-12-22T16:50:00+08:00', decisions: [{ change_id: 'c', decision: 'maybe', decided_at: '2026-12-22T16:50:00+08:00' }] }, 'decision must be accepted, modified or rejected'],
      [{ id: 'bt_X', confirmed_at: '2026-12-22T16:50:00+08:00', decisions: [{ change_id: 'c', decision: 'accepted' }] }, 'decided_at must be a string'],
      [{ id: 'bt_X', confirmed_at: '2026-12-22T16:50:00+08:00', decisions: [{ change_id: 'c', decision: 'accepted', decided_at: '2026-12-22T16:50:00+08:00', note: 3 }] }, 'note must be a string'],
      [{ id: 'bt_X', confirmed_at: '2026-12-22T16:50:00+08:00', documents: 'bad' }, 'documents must be an array'],
    ]
    for (const [body, error] of badConfirmBodies) {
      const response = await request(base, confirmPath, { method: 'POST', body })
      expect(response).toEqual({ status: 400, body: { error } })
    }

    const overLarge = await request(base, confirmPath, {
      method: 'POST',
      body: JSON.stringify({
        id: 'bt_X',
        confirmed_at: '2026-12-22T16:50:00+08:00',
        documents: [{ target_id: 'kp_X', content: 'x'.repeat(10 * 1024 * 1024) }],
      }),
    })
    expect(overLarge).toEqual({ status: 413, body: { error: 'request body exceeds 10485760 bytes' } })
    const largeButAllowed = await request(base, createPath, {
      method: 'POST',
      body: { batch: {}, documents: [{ target_id: 'kp_X', content: 'x'.repeat(70 * 1024) }] },
    })
    expect(largeButAllowed.status).toBe(400)
    expect((largeButAllowed.body as { issues?: unknown[] }).issues).toBeDefined()

    const missingProposal = await request(base, confirmPath, {
      method: 'POST',
      body: { id: 'bt_MISSING', confirmed_at: '2026-12-22T16:50:00+08:00' },
    })
    expect(missingProposal.status).toBe(400)
    expect((missingProposal.body as { issues: Array<{ code: string }> }).issues.map(item => item.code))
      .toContain('proposal-not-found')

    const rejectMissingId = await request(base, rejectPath, { method: 'POST', body: {} })
    expect(rejectMissingId).toEqual({ status: 400, body: { error: 'id is required' } })

    const malformedJson = await request(base, confirmPath, { method: 'POST', body: '{' })
    expect(malformedJson.status).toBe(400)
    expect(typeof (malformedJson.body as { error: unknown }).error).toBe('string')
  })

  it('serves the legacy migration review, entry detail and decisions', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))
    const reviewBefore = await request(base, urlFor(WIKI_MIGRATION_PATH))
    expect(reviewBefore).toEqual({ status: 404, body: { error: '尚未导入迁移清单' } })
    expect(await request(base, `${urlFor(WIKI_MIGRATION_ARCHIVE_PATH)}?stream=drafts`))
      .toEqual({ status: 404, body: { error: '尚未导入迁移清单' } })

    const hash = fileSha256('旧经验正文')
    const inventory: LegacyMigrationInventory = {
      schema_version: 1,
      generated_at: '2026-12-22T09:00:00+08:00',
      sources: [],
      entries: [{
        content_sha256: hash,
        title: '旧经验',
        tags: ['答复策略'],
        originals: [{
          database: 'wb-a',
          id: 'e1',
          kind_code: 'note',
          title: '旧经验',
          content_md: '旧经验正文',
          tags: ['答复策略'],
          tags_json: '["答复策略"]',
          source_task_id: null,
          source_session_id: null,
          source_review_id: null,
          created_at: '2026-10-01T00:00:00Z',
          updated_at: '2026-10-02T00:00:00Z',
          superseded_by_id: null,
          valid_until: null,
          matter_id: null,
          file_link: null,
          usage: {
            hit_count: 1,
            cited_count: 0,
            last_hit_at: '2026-10-02T00:00:00Z',
            last_cited_at: null,
          },
        }],
        flags: [],
        hit_count: 1,
        cited_count: 0,
        last_used_at: '2026-10-02T00:00:00Z',
        latest_updated_at: '2026-10-02T00:00:00Z',
        review_state: 'pending',
      }],
      duplicate_content_groups: [],
      same_title_groups: [],
      tag_summaries: [],
      warnings: [],
    }
    const imported = await importLegacyMigrationInventory(root, inventory)
    expect(imported.entry_count).toBe(1)
    expect(await request(base, `${urlFor(WIKI_MIGRATION_ARCHIVE_PATH)}?stream=drafts`))
      .toEqual({ status: 400, body: { error: '尚未导入迁移归档' } })
    const archive = {
      drafts: [{
        database: 'wb-a',
        id: 'd1',
        kind_code: 'knowledge',
        status_code: 'abandoned',
        created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-10-02T00:00:00Z',
        payload_json: '{"title":"草稿"}',
      }],
      recall_logs: [{ database: 'wb-a', id: 1, trigger_code: 'turn', query: 'q' }],
      task_memories: [],
    } as unknown as LegacyMigrationArchive
    const archiveImported = await importLegacyMigrationArchive(root, archive)
    const archivePath = urlFor(WIKI_MIGRATION_ARCHIVE_PATH)
    expect(await request(base, `${archivePath}?stream=drafts&offset=0&limit=1`)).toEqual({
      status: 200,
      body: {
        source_batch: archiveImported.source_batch,
        stream: 'drafts',
        total: 1,
        offset: 0,
        limit: 1,
        rows: [{
          database: 'wb-a',
          id: 'd1',
          headline: 'knowledge · abandoned',
          meta: '2026-10-01T00:00:00Z · 2026-10-02T00:00:00Z',
          body: '{"title":"草稿"}',
          raw: JSON.stringify(archive.drafts[0]),
        }],
      },
    })
    expect((await request(base, `${archivePath}?stream=recall_logs`)).body).toMatchObject({
      stream: 'recall_logs',
      total: 1,
      offset: 0,
      limit: 25,
      rows: [{ database: 'wb-a', id: '1', headline: 'turn', body: 'q' }],
    })
    expect((await request(base, `${archivePath}?stream=drafts&offset=1&limit=200`)).body)
      .toMatchObject({ offset: 1, limit: 100, rows: [] })
    expect(await request(base, `${archivePath}?stream=bogus`))
      .toEqual({ status: 400, body: { error: 'stream must be one of drafts, recall_logs, task_memories' } })
    expect(await request(base, archivePath))
      .toEqual({ status: 400, body: { error: 'stream must be one of drafts, recall_logs, task_memories' } })
    expect(await request(base, `${archivePath}?stream=drafts&offset=-1`))
      .toEqual({ status: 400, body: { error: 'offset must be a non-negative integer' } })
    expect(await request(base, `${archivePath}?stream=drafts&offset=abc`))
      .toEqual({ status: 400, body: { error: 'offset must be a non-negative integer' } })
    expect(await request(base, `${archivePath}?stream=drafts&limit=0`))
      .toEqual({ status: 400, body: { error: 'limit must be a positive integer' } })
    expect((await request(base, archivePath, { method: 'POST', body: {} })).status).toBe(405)

    const review = await request(base, urlFor(WIKI_MIGRATION_PATH))
    expect(review.status).toBe(200)
    expect(review.body).toMatchObject({
      source_batch: imported.source_batch,
      total: 1,
      pending: 1,
      entries: [{ content_sha256: hash, title: '旧经验', decision: null }],
    })
    const entryPath = `${urlFor(WIKI_MIGRATION_ENTRY_PATH)}?sha=${encodeURIComponent(hash)}`
    const entry = await request(base, entryPath)
    expect(entry.status).toBe(200)
    expect(entry.body).toMatchObject({
      source_batch: imported.source_batch,
      entry: {
        title: '旧经验',
        originals: [{ database: 'wb-a', id: 'e1', content_md: '旧经验正文' }],
      },
      decision: null,
    })
    expect((await request(base, urlFor(WIKI_MIGRATION_ENTRY_PATH))).status).toBe(404)
    expect((await request(base, entryPath, { method: 'POST', body: {} })).status).toBe(405)
    expect((await request(base, urlFor(WIKI_MIGRATION_PATH), { method: 'POST', body: {} })).status).toBe(405)
    expect((await request(base, urlFor(WIKI_MIGRATION_DECIDE_PATH))).status).toBe(405)

    const decidePath = urlFor(WIKI_MIGRATION_DECIDE_PATH)
    expect(await request(base, decidePath, { method: 'POST', body: {} }))
      .toEqual({ status: 400, body: { error: 'content_sha256 must be a string' } })
    expect(await request(base, decidePath, {
      method: 'POST',
      body: { content_sha256: hash, destination: 'nope' },
    })).toEqual({ status: 400, body: { error: 'destination contains unknown value nope' } })
    expect(await request(base, decidePath, {
      method: 'POST',
      body: { content_sha256: hash, destination: 'merge', target_id: 3 },
    })).toEqual({ status: 400, body: { error: 'target_id must be a string' } })
    expect(await request(base, decidePath, {
      method: 'POST',
      body: { content_sha256: hash, destination: 'history', decided_at: 3 },
    })).toEqual({ status: 400, body: { error: 'decided_at must be a string' } })

    const deferred = await request(base, decidePath, {
      method: 'POST',
      body: { content_sha256: hash, destination: 'defer' },
    })
    expect(deferred.status).toBe(200)
    expect(deferred.body).toMatchObject({ decision: { destination: 'defer' } })
    expect(await request(base, decidePath, {
      method: 'POST',
      body: { content_sha256: hash, destination: 'merge' },
    })).toEqual({ status: 400, body: { error: '合并去向需要 target_id' } })
    expect(await request(base, decidePath, {
      method: 'POST',
      body: { content_sha256: hash, destination: 'merge', target_id: 'kp_missing' },
    })).toEqual({ status: 400, body: { error: '合并目标页面不存在：kp_missing' } })
    const history = await request(base, decidePath, {
      method: 'POST',
      body: { content_sha256: hash, destination: 'history', decided_at: '2026-12-22T18:00:00+08:00' },
    })
    expect(history.status).toBe(200)
    expect(history.body).toMatchObject({
      decision: { destination: 'history', decided_at: '2026-12-22T10:00:00.000Z' },
    })
    expect((await request(base, urlFor(WIKI_MIGRATION_PATH))).body).toMatchObject({
      pending: 0,
      decided: 1,
      deferred: 0,
    })

    const reopenPath = urlFor(WIKI_MIGRATION_REOPEN_PATH)
    expect((await request(base, reopenPath)).status).toBe(405)
    expect(await request(base, reopenPath, { method: 'POST', body: {} }))
      .toEqual({ status: 400, body: { error: 'content_sha256 must be a string' } })
    expect(await request(base, reopenPath, {
      method: 'POST',
      body: { content_sha256: hash, reopened_at: 3 },
    })).toEqual({ status: 400, body: { error: 'reopened_at must be a string' } })
    expect(await request(base, reopenPath, {
      method: 'POST',
      body: { content_sha256: hash, reopened_at: 'bad-time' },
    })).toEqual({ status: 400, body: { error: 'reopened_at 不是有效时间：bad-time' } })
    const reopened = await request(base, reopenPath, {
      method: 'POST',
      body: { content_sha256: hash, reopened_at: '2026-12-22T19:00:00+08:00' },
    })
    expect(reopened).toEqual({
      status: 200,
      body: {
        content_sha256: hash,
        reopened_at: '2026-12-22T11:00:00.000Z',
        rejected_proposal: false,
      },
    })
    expect((await request(base, urlFor(WIKI_MIGRATION_PATH))).body).toMatchObject({
      pending: 1,
      decided: 0,
      deferred: 0,
    })
    expect(await request(base, reopenPath, {
      method: 'POST',
      body: { content_sha256: hash },
    })).toEqual({ status: 400, body: { error: '该条目尚无可撤销的迁入决定' } })

    const brokenBase = await startServer(routeDeps(root, {
      migration: async () => {
        throw new Error('迁移清单读取失败')
      },
    }))
    expect(await request(brokenBase, urlFor(WIKI_MIGRATION_PATH)))
      .toEqual({ status: 400, body: { error: '迁移清单读取失败' } })
    const brokenReopenBase = await startServer(routeDeps(root, {
      reopenMigration: async () => {
        throw new Error('撤销迁移决定失败')
      },
    }))
    expect(await request(brokenReopenBase, reopenPath, {
      method: 'POST',
      body: { content_sha256: hash },
    })).toEqual({ status: 400, body: { error: '撤销迁移决定失败' } })
    const brokenArchiveBase = await startServer(routeDeps(root, {
      migrationArchive: async () => {
        throw new Error('归档流读取失败')
      },
    }))
    expect(await request(brokenArchiveBase, `${archivePath}?stream=drafts`))
      .toEqual({ status: 400, body: { error: '归档流读取失败' } })
  })
})

describe('the v1 wiki inbox routes', () => {
  it('imports, lists, reads and stages an inbox material over HTTP', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))
    expect(await request(base, urlFor(WIKI_INBOX_PATH))).toEqual({ status: 200, body: { items: [] } })

    const imported = await request(base, urlFor(WIKI_INBOX_MATERIAL_PATH), {
      method: 'POST',
      body: {
        title: '粘贴判决',
        source_type: 'judgment',
        confidentiality: 'internal',
        text: '判决正文第一段。',
        origin: { kind: 'clip' },
      },
    })
    expect(imported.status).toBe(200)
    const item = imported.body as {
      id: string
      source_id: string
      title: string
      stage: string
      duplicate: boolean
      origin: Record<string, unknown>
    }
    expect(item).toMatchObject({
      title: '粘贴判决',
      stage: 'received',
      duplicate: false,
      origin: { kind: 'clip' },
    })
    expect(item.source_id).toMatch(/^src_inb[0-9a-f]{24}$/u)
    expect(await readFile(join(root, 'Raw', 'sources', item.source_id, 'assets', 'original.txt'), 'utf8'))
      .toBe('判决正文第一段。')

    const fileImport = await request(base, urlFor(WIKI_INBOX_MATERIAL_PATH), {
      method: 'POST',
      body: {
        title: '文本文件材料',
        source_type: 'article',
        confidentiality: 'public',
        text: '文本文件正文。',
        origin: { kind: 'file', supplied_name: 'note.txt' },
        captured_at: '2026-12-22T16:00:00+08:00',
      },
    })
    expect(fileImport.status).toBe(200)
    expect((fileImport.body as { origin: Record<string, unknown> }).origin)
      .toEqual({ kind: 'file', supplied_name: 'note.txt' })

    const urlImport = await request(base, urlFor(WIKI_INBOX_MATERIAL_PATH), {
      method: 'POST',
      body: {
        title: '网页材料',
        source_type: 'webpage',
        confidentiality: 'internal',
        text: '网页原文快照。',
        origin: { kind: 'url', url: 'https://example.com/a' },
        captured_at: '2026-12-22T16:00:00+08:00',
      },
    })
    expect(urlImport.status).toBe(200)
    expect((urlImport.body as { origin: Record<string, unknown> }).origin)
      .toEqual({ kind: 'url', url: 'https://example.com/a' })

    const list = await request(base, urlFor(WIKI_INBOX_PATH))
    expect(list.status).toBe(200)
    expect((list.body as { items: unknown[] }).items).toHaveLength(3)

    const detailPath = `${urlFor(WIKI_INBOX_ITEM_PATH)}?id=${encodeURIComponent(item.id)}`
    const detail = await request(base, detailPath)
    expect(detail.status).toBe(200)
    expect(detail.body).toMatchObject({
      item: { id: item.id, title: '粘贴判决', stage: 'received' },
      content: '判决正文第一段。',
      source: { id: item.source_id, title: '粘贴判决' },
    })

    const stagePath = urlFor(WIKI_INBOX_STAGE_PATH)
    const staged = await request(base, stagePath, {
      method: 'POST',
      body: { id: item.id, stage: 'discussing' },
    })
    expect(staged.status).toBe(200)
    expect((staged.body as { stage: string }).stage).toBe('discussing')
    expect((await request(base, detailPath)).body).toMatchObject({ item: { stage: 'discussing' } })

    expect(await request(base, `${urlFor(WIKI_INBOX_ITEM_PATH)}?id=missing`)).toEqual({
      status: 404,
      body: { error: 'no inbox item missing' },
    })
    expect(await request(base, urlFor(WIKI_INBOX_ITEM_PATH))).toEqual({
      status: 404,
      body: { error: 'no inbox item ' },
    })

    const removed = await request(base, urlFor(WIKI_INBOX_REMOVE_PATH), {
      method: 'POST',
      body: { id: item.id },
    })
    expect(removed).toEqual({ status: 200, body: { id: item.id, source_id: item.source_id } })
    expect((await request(base, detailPath))).toEqual({ status: 404, body: { error: `no inbox item ${item.id}` } })
    expect((await request(base, urlFor(WIKI_INBOX_PATH))).body).toMatchObject({ items: [{}, {}] })
    expect(await readFile(join(root, 'Raw', 'sources', item.source_id, 'assets', 'original.txt'), 'utf8'))
      .toBe('判决正文第一段。')
  })

  it('explains malformed inbox requests and rejects unsupported methods', async () => {
    const { root } = await setupWiki()
    const base = await startServer(routeDeps(root))
    const materialPath = urlFor(WIKI_INBOX_MATERIAL_PATH)
    const stagePath = urlFor(WIKI_INBOX_STAGE_PATH)
    const removePath = urlFor(WIKI_INBOX_REMOVE_PATH)

    expect(await request(base, urlFor(WIKI_INBOX_PATH), { method: 'POST' })).toEqual({
      status: 405,
      body: { error: 'POST is not allowed on this route; GET is' },
    })
    expect(await request(base, urlFor(WIKI_INBOX_ITEM_PATH), { method: 'POST' })).toEqual({
      status: 405,
      body: { error: 'POST is not allowed on this route; GET is' },
    })
    expect((await request(base, materialPath)).status).toBe(405)
    expect((await request(base, stagePath)).status).toBe(405)
    expect((await request(base, removePath)).status).toBe(405)

    const baseBody = {
      title: '标题',
      source_type: 'article',
      confidentiality: 'internal',
      text: '正文。',
      origin: { kind: 'clip' },
    }
    expect(await request(base, materialPath, { method: 'POST', body: { ...baseBody, origin: [] } }))
      .toEqual({ status: 400, body: { error: 'origin must be a JSON object' } })
    expect(await request(base, materialPath, { method: 'POST', body: { ...baseBody, title: 2 } }))
      .toEqual({ status: 400, body: { error: 'title must be a string' } })
    expect(await request(base, materialPath, { method: 'POST', body: { ...baseBody, source_type: 'bogus' } }))
      .toEqual({ status: 400, body: { error: 'source_type contains unknown value bogus' } })
    expect(await request(base, materialPath, { method: 'POST', body: { ...baseBody, confidentiality: 'secret' } }))
      .toEqual({ status: 400, body: { error: 'confidentiality contains unknown value secret' } })
    expect(await request(base, materialPath, { method: 'POST', body: { ...baseBody, text: 2 } }))
      .toEqual({ status: 400, body: { error: 'text must be a string' } })
    expect(await request(base, materialPath, { method: 'POST', body: { ...baseBody, origin: { kind: 'review_export' } } }))
      .toEqual({ status: 400, body: { error: 'origin.kind contains unknown value review_export' } })
    expect(await request(base, materialPath, {
      method: 'POST',
      body: { ...baseBody, origin: { kind: 'file', supplied_name: 2 } },
    })).toEqual({ status: 400, body: { error: 'origin.supplied_name must be a string' } })
    expect(await request(base, materialPath, {
      method: 'POST',
      body: { ...baseBody, origin: { kind: 'url', url: 2 } },
    })).toEqual({ status: 400, body: { error: 'origin.url must be a string' } })
    expect(await request(base, materialPath, {
      method: 'POST',
      body: { ...baseBody, captured_at: 2 },
    })).toEqual({ status: 400, body: { error: 'captured_at must be a string' } })
    expect(await request(base, materialPath, {
      method: 'POST',
      body: { ...baseBody, title: ' ' },
    })).toEqual({ status: 400, body: { error: '材料标题不能为空' } })

    expect(await request(base, stagePath, { method: 'POST', body: {} }))
      .toEqual({ status: 400, body: { error: 'id is required' } })
    expect(await request(base, stagePath, {
      method: 'POST',
      body: { id: 'inb_0123456789abcdef0123456789abcdef', stage: 2 },
    })).toEqual({ status: 400, body: { error: 'stage must be a string' } })
    expect(await request(base, stagePath, {
      method: 'POST',
      body: { id: 'inb_0123456789abcdef0123456789abcdef', stage: 'done' },
    })).toEqual({ status: 400, body: { error: 'stage contains unknown value done' } })
    expect(await request(base, stagePath, {
      method: 'POST',
      body: { id: 'inb_0123456789abcdef0123456789abcdef', stage: 'discussing' },
    })).toEqual({ status: 400, body: { error: '收件箱条目不存在：inb_0123456789abcdef0123456789abcdef' } })

    expect(await request(base, removePath, { method: 'POST', body: {} }))
      .toEqual({ status: 400, body: { error: 'id is required' } })
    expect(await request(base, removePath, {
      method: 'POST',
      body: { id: 'inb_0123456789abcdef0123456789abcdef' },
    })).toEqual({ status: 404, body: { error: 'no inbox item inb_0123456789abcdef0123456789abcdef' } })

    const brokenBase = await startServer(routeDeps(root, {
      inbox: async () => {
        throw new Error('收件箱读取失败')
      },
      removeInbox: async () => {
        throw new Error('收件箱移除失败')
      },
    }))
    expect(await request(brokenBase, urlFor(WIKI_INBOX_PATH)))
      .toEqual({ status: 400, body: { error: '收件箱读取失败' } })
    expect(await request(brokenBase, removePath, { method: 'POST', body: { id: 'inb_x' } }))
      .toEqual({ status: 400, body: { error: '收件箱移除失败' } })
  })

  it('checks semantic near duplicates for an inbox item over HTTP', async () => {
    const { root } = await setupWiki()
    const imported = await importWikiInboxMaterial(root, {
      title: '粘贴判决',
      source_type: 'judgment',
      confidentiality: 'internal',
      text: '判决正文第一段。',
      origin: { kind: 'clip' },
    })
    const neighbors = {
      available: true,
      reason: '',
      threshold: 0.9,
      candidates: [{ source_id: 'src_other', title: '相似来源', score: 0.95, inbox_item_ids: [] }],
    }
    const base = await startServer(routeDeps(root, {
      inboxNeighbors: async id => (id === imported.id ? neighbors : undefined),
    }))
    const neighborsPath = `${urlFor(WIKI_INBOX_NEIGHBORS_PATH)}?id=${encodeURIComponent(imported.id)}`
    expect(await request(base, neighborsPath)).toEqual({ status: 200, body: neighbors })
    expect(await request(base, `${urlFor(WIKI_INBOX_NEIGHBORS_PATH)}?id=missing`)).toEqual({
      status: 404,
      body: { error: 'no inbox item missing' },
    })
    expect(await request(base, urlFor(WIKI_INBOX_NEIGHBORS_PATH), { method: 'POST' })).toEqual({
      status: 405,
      body: { error: 'POST is not allowed on this route; GET is' },
    })
    const brokenBase = await startServer(routeDeps(root, {
      inboxNeighbors: async () => {
        throw new Error('近似重复检查失败')
      },
    }))
    expect(await request(brokenBase, neighborsPath)).toEqual({
      status: 400,
      body: { error: '近似重复检查失败' },
    })
  })

  it('starts a DSH discussion session for an inbox item over HTTP', async () => {
    const { root } = await setupWiki()
    const imported = await importWikiInboxMaterial(root, {
      title: '粘贴判决',
      source_type: 'judgment',
      confidentiality: 'internal',
      text: '判决正文第一段。',
      origin: { kind: 'clip' },
    })
    const discussion = { item: { ...imported, stage: 'discussing' as const }, session_id: 'sess_abc' }
    const base = await startServer(routeDeps(root, {
      discussInbox: async id => (id === imported.id ? discussion : undefined),
    }))
    const discussPath = urlFor(WIKI_INBOX_DISCUSS_PATH)
    expect(await request(base, discussPath, { method: 'POST', body: { id: imported.id } }))
      .toEqual({ status: 200, body: discussion })
    expect(await request(base, discussPath, { method: 'POST', body: { id: 'missing' } }))
      .toEqual({ status: 404, body: { error: 'no inbox item missing' } })
    expect(await request(base, discussPath, { method: 'POST', body: {} }))
      .toEqual({ status: 400, body: { error: 'id is required' } })
    expect(await request(base, discussPath)).toEqual({
      status: 405,
      body: { error: 'GET is not allowed on this route; POST is' },
    })
    const brokenBase = await startServer(routeDeps(root, {
      discussInbox: async () => {
        throw new Error('讨论会话启动失败')
      },
    }))
    expect(await request(brokenBase, discussPath, { method: 'POST', body: { id: imported.id } }))
      .toEqual({ status: 400, body: { error: '讨论会话启动失败' } })
  })
})
