/** The Client's host API: the requests it builds and the failures it reports. */
import { describe, expect, it } from 'vitest'
import { createHostApi, type Fetcher } from '../src/client/host-api'
import {
  CARD_DELETE_URL,
  DRAFT_CONFIRM_URL,
  GUARD_HEADER,
  INDEX_REBUILD_URL,
  ROUTE_PREFIX,
  WIKI_INBOX_DISCUSS_URL,
  WIKI_INBOX_MATERIAL_URL,
  WIKI_INBOX_REMOVE_URL,
  WIKI_INBOX_STAGE_URL,
  WIKI_INBOX_URL,
  WIKI_MIGRATION_DECIDE_URL,
  WIKI_MIGRATION_REOPEN_URL,
  WIKI_MIGRATION_URL,
  WIKI_PAGES_URL,
  WIKI_PROPOSAL_CONFIRM_URL,
  WIKI_PROPOSAL_REJECT_URL,
  WIKI_PROPOSALS_URL,
  WIKI_SEARCH_URL,
  WIKI_SNAPSHOT_URL,
  WIKI_TAG_CENTER_URL,
  WIKI_TAG_MERGE_URL,
  WIKI_TAG_UNMERGE_URL,
  WIKI_TAG_UPDATE_URL,
  WIKI_TAGS_URL,
  cardUrl,
  draftUrl,
  lintUrl,
  reportUrl,
  searchUrl,
  wikiDocumentUrl,
  wikiInboxItemUrl,
  wikiInboxNeighborsUrl,
  wikiMigrationArchiveUrl,
  wikiMigrationEntryUrl,
  wikiPagesUrl,
  wikiProposalUrl,
  wikiSearchUrl,
} from '../src/shared/wire'

/** One recorded call and the answers the stub gives per URL. */
function stubFetcher(answers: Record<string, { ok: boolean; status: number; body: unknown }>): {
  readonly fetcher: Fetcher
  readonly calls: { url: string; headers: Record<string, string> }[]
  readonly requests: { url: string; method: string | undefined; body: string | undefined }[]
} {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const requests: { url: string; method: string | undefined; body: string | undefined }[] = []
  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, headers: init.headers ?? {} })
    requests.push({ url, method: init.method, body: init.body })
    const answer = answers[url]
    if (answer === undefined) throw new Error(`unexpected request: ${url}`)
    return {
      ok: answer.ok,
      status: answer.status,
      json: async () => answer.body,
    }
  }
  return { fetcher, calls, requests }
}

/** One draft the host would send. */
const DRAFT = {
  id: 'abc',
  target: 'cards/rule/a.md',
  type: 'rule',
  title: '拟新增',
  content: '---\ntype: rule\n---\n',
  classification: 'public',
  generatedBy: 'human',
  policy: 'dsh-model-allowed',
  sourceRef: '',
  note: '',
  createdAt: '2026-09-29T00:00:00.000Z',
  status: 'pending',
  confirmedAt: undefined,
  revertedAt: undefined,
}

/** A search answer with one hit. */
const SEARCH = {
  query: '三步法',
  mode: 'rerank',
  degraded: '',
  scanned: 2,
  deprecated: 0,
  duplicates: 0,
  hits: [{
    path: 'cards/rule/rule-1.md',
    title: '创造性判断的三步法',
    type: 'rule',
    domainL2: 'OA 答复',
    concept: '三步法',
    lawRefs: ['专利法第 22 条第 3 款'],
    sourcePath: '/vault/cards/rule-1.md',
    score: 0.9,
    matched: ['keyword', 'vector', 'rerank'],
    snippet: '三步法的第一步',
  }],
}

/** A v1 snapshot with one knowledge page. */
const WIKI_SNAPSHOT = {
  sourceManifests: [],
  sourceSummaries: [],
  knowledgePages: [{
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
  }],
  tagCatalog: { schema_version: 1, tags: [] },
}

/** One pending v1 proposal. */
const WIKI_PROPOSAL = {
  batch: {
    schema_version: 1,
    id: 'bt_01JABC',
    status: 'pending',
    kind: 'ingest',
    confidentiality: 'public',
    created_at: '2026-12-22T16:00:00+08:00',
    changes: [{
      id: 'chg_A',
      action: 'create',
      target_id: 'kp_01JABC',
      risk: 'key',
      before_sha256: null,
      after_sha256: 'sha256:x',
      reason: '新建',
    }],
  },
  documents: [{ target_id: 'kp_01JABC', content: '---\nid: kp_01JABC\n---\n' }],
}

/** A tree payload with one branch and one card. */
const TREE = {
  status: {
    root: '/lib',
    exists: true,
    counts: { total: 1, byType: { rule: 1 }, byDomain: { OA: 1 }, byStatus: { draft: 1 } },
    indexGeneratedAt: '2026-09-29T00:00:00+08:00',
    indexTotalCards: 1,
    indexDrift: 'none',
    reports: ['pilot-mapping.md'],
    needsReview: [],
    problem: '',
  },
  branches: [{
    type: 'rule',
    label: '规则卡',
    total: 1,
    groups: [{ key: 'rule/OA', label: 'OA', cards: [{ type: 'rule', path: 'cards/rule/a.md', title: 'A' }] }],
  }],
}

describe('createHostApi', () => {
  it('sends the guard header on every request', async () => {
    const stub = stubFetcher({ [`${ROUTE_PREFIX}/tree`]: { ok: true, status: 200, body: TREE } })
    await createHostApi(stub.fetcher).fetchTree()
    expect(stub.calls).toEqual([{ url: `${ROUTE_PREFIX}/tree`, headers: { [GUARD_HEADER]: '1' } }])
  })

  it('reads the tree', async () => {
    const stub = stubFetcher({ [`${ROUTE_PREFIX}/tree`]: { ok: true, status: 200, body: TREE } })
    const tree = await createHostApi(stub.fetcher).fetchTree()
    expect(tree.status.counts.total).toBe(1)
    expect(tree.branches[0]?.groups[0]?.cards[0]?.title).toBe('A')
  })

  it('reads the status alone', async () => {
    const stub = stubFetcher({ [`${ROUTE_PREFIX}/status`]: { ok: true, status: 200, body: TREE.status } })
    const status = await createHostApi(stub.fetcher).fetchStatus()
    expect(status.root).toBe('/lib')
    expect(status.indexDrift).toBe('none')
  })

  it('builds the search URL with an encoded query and a limit', () => {
    expect(searchUrl('三步法', 5)).toBe(`${ROUTE_PREFIX}/search?q=%E4%B8%89%E6%AD%A5%E6%B3%95&limit=5`)
  })

  it('reads one card through its encoded path', async () => {
    const url = cardUrl('cards/rule/a b.md')
    const stub = stubFetcher({ [url]: { ok: true, status: 200, body: { type: 'rule', title: 'A', path: 'cards/rule/a b.md' } } })
    const card = await createHostApi(stub.fetcher).fetchCard('cards/rule/a b.md')
    expect(url).toBe(`${ROUTE_PREFIX}/card?path=cards%2Frule%2Fa%20b.md`)
    expect(card.title).toBe('A')
  })

  it('reads one report and the report list', async () => {
    const stub = stubFetcher({
      [reportUrl('pilot-mapping.md')]: { ok: true, status: 200, body: { name: 'pilot-mapping.md', text: '# 报告' } },
      [`${ROUTE_PREFIX}/reports`]: { ok: true, status: 200, body: { reports: ['pilot-mapping.md'] } },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.fetchReport('pilot-mapping.md')).resolves.toEqual({ name: 'pilot-mapping.md', text: '# 报告' })
    await expect(api.fetchReports()).resolves.toEqual(['pilot-mapping.md'])
  })

  it('reads a search answer', async () => {
    const stub = stubFetcher({ [searchUrl('三步法', 5)]: { ok: true, status: 200, body: SEARCH } })
    const result = await createHostApi(stub.fetcher).fetchSearch('三步法', 5)
    expect(result.mode).toBe('rerank')
    expect(result.hits[0]?.title).toBe('创造性判断的三步法')
    expect(result.hits[0]?.matched).toEqual(['keyword', 'vector', 'rerank'])
    expect(result.hits[0]?.lawRefs).toEqual(['专利法第 22 条第 3 款'])
    expect(result.degraded).toBe('')
  })

  it('reads the retrieval status', async () => {
    const stub = stubFetcher({ [`${ROUTE_PREFIX}/search-status`]: { ok: true, status: 200, body: { semantic: true, reason: '', embedModel: 'm' } } })
    await expect(createHostApi(stub.fetcher).fetchSearchStatus()).resolves.toEqual({ semantic: true, reason: '', embedModel: 'm', warmed: 0, total: 0 })
  })

  it('reports a search that failed', async () => {
    const stub = stubFetcher({ [searchUrl('x', 5)]: { ok: false, status: 500, body: { error: '检索挂了' } } })
    await expect(createHostApi(stub.fetcher).fetchSearch('x', 5)).rejects.toThrow('检索挂了')
  })

  it('rebuilds the index over POST', async () => {
    const stub = stubFetcher({
      [INDEX_REBUILD_URL]: {
        ok: true,
        status: 200,
        body: { path: 'index/card-index.json', totalCards: 31, byType: { rule: 26 }, byDomain: {}, backup: '.dsh-ip-wiki/backups/index/x.json' },
      },
    })
    const built = await createHostApi(stub.fetcher).rebuildIndex()
    expect(built.totalCards).toBe(31)
    expect(built.byType).toEqual({ rule: 26 })
    expect(built.backup).toContain('backups/index')
    expect(stub.calls[0]?.url).toBe(INDEX_REBUILD_URL)
  })

  it('reads a quality-gate report', async () => {
    const stub = stubFetcher({
      [lintUrl('critical')]: {
        ok: true,
        status: 200,
        body: { scanned: 2, findings: [], counts: { critical: 0 }, failOn: 'critical', verdict: 'pass' },
      },
    })
    const report = await createHostApi(stub.fetcher).fetchLint('critical')
    expect(report.verdict).toBe('pass')
    expect(report.failOn).toBe('critical')
    expect(lintUrl('critical')).toBe(`${ROUTE_PREFIX}/lint?failOn=critical`)
  })

  it('reads the pending drafts and one draft with its difference', async () => {
    const stub = stubFetcher({
      [`${ROUTE_PREFIX}/drafts`]: { ok: true, status: 200, body: { drafts: [DRAFT] } },
      [draftUrl('abc')]: {
        ok: true,
        status: 200,
        body: { draft: DRAFT, diff: [{ kind: 'added', text: 'a' }], counts: { added: 1, removed: 0 }, existing: false },
      },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.fetchDrafts()).resolves.toHaveLength(1)
    const view = await api.fetchDraft('abc')
    expect(view.counts).toEqual({ added: 1, removed: 0 })
    expect(view.diff[0]).toEqual({ kind: 'added', text: 'a' })
  })

  it('confirms, discards, and reverts over POST', async () => {
    const stub = stubFetcher({
      [DRAFT_CONFIRM_URL]: { ok: true, status: 200, body: { path: 'cards/rule/a.md', action: 'replaced', backup: 'b' } },
      [`${ROUTE_PREFIX}/draft/discard`]: { ok: true, status: 200, body: { ok: true } },
      [`${ROUTE_PREFIX}/draft/revert`]: { ok: true, status: 200, body: { path: 'cards/rule/a.md', action: 'deleted' } },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.confirmDraft('abc')).resolves.toEqual({
      path: 'cards/rule/a.md', action: 'replaced', backup: 'b', deprecated: [],
    })
    await expect(api.discardDraft('abc')).resolves.toBeUndefined()
    await expect(api.revertDraft('abc')).resolves.toEqual({
      path: 'cards/rule/a.md', action: 'deleted', restored: [],
    })
  })

  it('deletes a card over POST and reads what it cleared', async () => {
    const stub = stubFetcher({
      [CARD_DELETE_URL]: {
        ok: true,
        status: 200,
        body: { path: 'cards/rule/a.md', title: '要删的卡', stripped: ['cards/rule/b.md'], totalCards: 4 },
      },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.deleteCard('cards/rule/a.md')).resolves.toEqual({
      path: 'cards/rule/a.md', title: '要删的卡', stripped: ['cards/rule/b.md'], totalCards: 4,
    })
    expect(stub.calls[0]?.url).toBe(CARD_DELETE_URL)
    expect(stub.calls[0]?.headers[GUARD_HEADER]).toBe('1')
  })

  it('reads the v1 Wiki snapshot, proposal list and one proposal', async () => {
    const url = wikiProposalUrl('bt_01JABC')
    const stub = stubFetcher({
      [WIKI_SNAPSHOT_URL]: { ok: true, status: 200, body: WIKI_SNAPSHOT },
      [WIKI_PROPOSALS_URL]: { ok: true, status: 200, body: { proposals: [WIKI_PROPOSAL] } },
      [url]: { ok: true, status: 200, body: WIKI_PROPOSAL },
    })
    const api = createHostApi(stub.fetcher)
    const snapshot = await api.fetchWikiSnapshot()
    expect(snapshot.knowledgePages[0]?.title).toBe('创造性判断')
    await expect(api.fetchWikiProposals()).resolves.toEqual([WIKI_PROPOSAL])
    await expect(api.fetchWikiProposal('bt_01JABC')).resolves.toEqual(WIKI_PROPOSAL)
    expect(stub.calls.map(call => call.url)).toEqual([WIKI_SNAPSHOT_URL, WIKI_PROPOSALS_URL, url])
    expect(stub.calls.every(call => call.headers[GUARD_HEADER] === '1')).toBe(true)
    expect(wikiProposalUrl('bt_A/B')).toBe(`${ROUTE_PREFIX}/wiki/proposal?id=bt_A%2FB`)
  })

  it('builds scoped v1 read URLs and reads tags, pages, search and documents', async () => {
    expect(wikiPagesUrl()).toBe(WIKI_PAGES_URL)
    expect(wikiPagesUrl({ tags: ['tg_a', 'tg_b'], statuses: ['available'], kinds: ['knowledge_page'] }))
      .toBe(`${WIKI_PAGES_URL}?tags=tg_a%2Ctg_b&statuses=available&kinds=knowledge_page`)
    expect(wikiPagesUrl({ tags: [], statuses: [], kinds: [] })).toBe(WIKI_PAGES_URL)
    expect(wikiSearchUrl('三步法'))
      .toBe(`${WIKI_SEARCH_URL}?q=%E4%B8%89%E6%AD%A5%E6%B3%95`)
    expect(wikiSearchUrl('三步法', { tags: ['tg_a'], limit: 5 }))
      .toBe(`${WIKI_SEARCH_URL}?q=%E4%B8%89%E6%AD%A5%E6%B3%95&tags=tg_a&limit=5`)

    const tag = {
      id: 'tg_creative',
      label: '创造性',
      aliases: ['创造性判断'],
      counts: { draft: 0, available: 1, needs_review: 0, superseded: 0, archived: 0 },
    }
    const row = {
      id: 'kp_01JABC',
      record_type: 'knowledge_page',
      title: '创造性判断',
      status: 'available',
      tags: ['tg_creative'],
      updated_at: '2026-12-22T16:50:00+08:00',
      summary: '判断显而易见需要依次核对三步法。',
    }
    const search = {
      query: '三步法',
      scope: { tags: ['tg_creative'], statuses: ['available'], kinds: ['knowledge_page'] },
      hits: [{ ...row, matched: ['title'], snippet: '片段' }],
      candidates: [],
      candidate_count: 0,
    }
    const detail = {
      document: { record: WIKI_SNAPSHOT.knowledgePages[0], body: '# 创造性判断\n' },
      relations: { outgoing: [], incoming: [] },
    }
    const pagesUrl = wikiPagesUrl({ tags: ['tg_creative'] })
    const searchUrlValue = wikiSearchUrl('三步法', { tags: ['tg_creative'], limit: 3 })
    const detailUrl = wikiDocumentUrl('kp_01JABC')
    expect(detailUrl).toBe(`${ROUTE_PREFIX}/wiki/document?id=kp_01JABC`)
    const stub = stubFetcher({
      [WIKI_TAGS_URL]: { ok: true, status: 200, body: { tags: [tag] } },
      [pagesUrl]: { ok: true, status: 200, body: { pages: [row] } },
      [searchUrlValue]: { ok: true, status: 200, body: search },
      [detailUrl]: { ok: true, status: 200, body: detail },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.fetchWikiTags()).resolves.toEqual([tag])
    await expect(api.fetchWikiPages({ tags: ['tg_creative'] })).resolves.toEqual([row])
    await expect(api.fetchWikiSearch('三步法', { tags: ['tg_creative'], limit: 3 })).resolves.toEqual(search)
    const document = await api.fetchWikiDocument('kp_01JABC')
    expect(document.document.body).toContain('创造性判断')
    expect(stub.calls.map(call => call.url)).toEqual([WIKI_TAGS_URL, pagesUrl, searchUrlValue, detailUrl])
    expect(stub.calls.every(call => call.headers[GUARD_HEADER] === '1')).toBe(true)
  })

  it('reads the tag center and creates pending tag merge and unmerge proposals', async () => {
    expect(WIKI_TAG_CENTER_URL).toBe(`${ROUTE_PREFIX}/wiki/tag-center`)
    expect(WIKI_TAG_MERGE_URL).toBe(`${ROUTE_PREFIX}/wiki/tag/merge`)
    expect(WIKI_TAG_UPDATE_URL).toBe(`${ROUTE_PREFIX}/wiki/tag/update`)
    expect(WIKI_TAG_UNMERGE_URL).toBe(`${ROUTE_PREFIX}/wiki/tag/unmerge`)
    const row = {
      id: 'kp_01JABC',
      record_type: 'knowledge_page',
      title: '创造性判断',
      status: 'available',
      tags: ['tg_creative'],
      updated_at: '2026-12-22T16:50:00+08:00',
      summary: '摘要',
    }
    const tagCenter = {
      tags: [{
        id: 'tg_creative',
        label: '创造性',
        aliases: ['创造性判断'],
        counts: { draft: 0, available: 1, needs_review: 0, superseded: 0, archived: 0 },
        page_count: 1,
        source_count: 0,
        recent_used_at: '2026-12-22T16:50:00+08:00',
        sample_pages: [row],
      }],
      merged: [{
        id: 'tg_old',
        label: '旧创造',
        aliases: [],
        merged_into: 'tg_creative',
        merged_into_label: '创造性',
        merged_at: '2026-12-22T17:00:00+08:00',
      }],
      suggestions: [{ tag_ids: ['tg_creative', 'tg_old'], reason: 'label_contains', shared_pages: 0 }],
    }
    const unmerged = {
      proposal: WIKI_PROPOSAL,
      skipped: [{ target_id: 'kp_01JABC', reason: 'modified_after_merge' }],
    }
    const stub = stubFetcher({
      [WIKI_TAG_CENTER_URL]: { ok: true, status: 200, body: tagCenter },
      [WIKI_TAG_MERGE_URL]: { ok: true, status: 200, body: WIKI_PROPOSAL },
      [WIKI_TAG_UPDATE_URL]: { ok: true, status: 200, body: WIKI_PROPOSAL },
      [WIKI_TAG_UNMERGE_URL]: { ok: true, status: 200, body: unmerged },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.fetchWikiTagCenter()).resolves.toEqual(tagCenter)
    await expect(api.createWikiTagMerge('tg_creative', 'tg_old')).resolves.toEqual(WIKI_PROPOSAL)
    await expect(api.createWikiTagUpdate('tg_creative', '创造性', ['旧创造'])).resolves.toEqual(WIKI_PROPOSAL)
    await expect(api.createWikiTagUnmerge('tg_old')).resolves.toEqual(unmerged)
    expect(stub.calls.map(call => call.url)).toEqual([
      WIKI_TAG_CENTER_URL, WIKI_TAG_MERGE_URL, WIKI_TAG_UPDATE_URL, WIKI_TAG_UNMERGE_URL,
    ])
    expect(stub.calls.every(call => call.headers[GUARD_HEADER] === '1')).toBe(true)
    expect(stub.requests[1]).toEqual({
      url: WIKI_TAG_MERGE_URL,
      method: 'POST',
      body: JSON.stringify({ keep_tag_id: 'tg_creative', merge_tag_id: 'tg_old' }),
    })
    expect(stub.requests[2]).toEqual({
      url: WIKI_TAG_UPDATE_URL,
      method: 'POST',
      body: JSON.stringify({ tag_id: 'tg_creative', label: '创造性', aliases: ['旧创造'] }),
    })
    expect(stub.requests[3]).toEqual({
      url: WIKI_TAG_UNMERGE_URL,
      method: 'POST',
      body: JSON.stringify({ merge_tag_id: 'tg_old' }),
    })
  })

  it('confirms a pending v1 proposal with decisions and optional revised documents', async () => {
    const committed = { batch_id: 'bt_01JABC', documents: [{ target_id: 'kp_01JABC', path: 'Wiki/pages/kp_01JABC.md', revision_id: 'rev_1' }] }
    const stub = stubFetcher({
      [WIKI_PROPOSAL_CONFIRM_URL]: { ok: true, status: 200, body: committed },
    })
    const api = createHostApi(stub.fetcher)
    const decisions = [{ change_id: 'chg_A', decision: 'accepted' as const, decided_at: '2026-12-22T17:00:00+08:00' }]
    await expect(api.confirmWikiProposal('bt_01JABC', '2026-12-22T17:01:00+08:00', decisions))
      .resolves.toEqual(committed)
    await expect(api.confirmWikiProposal('bt_01JABC', '2026-12-22T17:01:00+08:00'))
      .resolves.toEqual(committed)
    expect(stub.requests).toEqual([
      {
        url: WIKI_PROPOSAL_CONFIRM_URL,
        method: 'POST',
        body: JSON.stringify({ id: 'bt_01JABC', confirmed_at: '2026-12-22T17:01:00+08:00', decisions }),
      },
      {
        url: WIKI_PROPOSAL_CONFIRM_URL,
        method: 'POST',
        body: JSON.stringify({ id: 'bt_01JABC', confirmed_at: '2026-12-22T17:01:00+08:00' }),
      },
    ])
    expect(stub.calls.every(call => call.headers[GUARD_HEADER] === '1')).toBe(true)
  })

  it('confirms a pending proposal with revised documents when given', async () => {
    const committed = { batch_id: 'bt_01JABC', documents: [] }
    const stub = stubFetcher({
      [WIKI_PROPOSAL_CONFIRM_URL]: { ok: true, status: 200, body: committed },
    })
    const api = createHostApi(stub.fetcher)
    const documents = [{ target_id: 'kp_01JABC', content: '---\nid: kp_01JABC\n---\n改后\n' }]
    await api.confirmWikiProposal('bt_01JABC', '2026-12-22T17:01:00+08:00', undefined, documents)
    expect(stub.requests[0]?.body).toBe(JSON.stringify({
      id: 'bt_01JABC',
      confirmed_at: '2026-12-22T17:01:00+08:00',
      documents,
    }))
  })

  it('rejects a pending v1 proposal with and without decisions', async () => {
    const rejected = { ...WIKI_PROPOSAL.batch, status: 'rejected' }
    const stub = stubFetcher({
      [WIKI_PROPOSAL_REJECT_URL]: { ok: true, status: 200, body: { batch: rejected } },
    })
    const api = createHostApi(stub.fetcher)
    const decisions = [{ change_id: 'chg_A', decision: 'rejected' as const, decided_at: '2026-12-22T17:00:00+08:00' }]
    await expect(api.rejectWikiProposal('bt_01JABC', decisions)).resolves.toEqual(rejected)
    await expect(api.rejectWikiProposal('bt_01JABC')).resolves.toEqual(rejected)
    expect(stub.requests).toEqual([
      { url: WIKI_PROPOSAL_REJECT_URL, method: 'POST', body: JSON.stringify({ id: 'bt_01JABC', decisions }) },
      { url: WIKI_PROPOSAL_REJECT_URL, method: 'POST', body: JSON.stringify({ id: 'bt_01JABC' }) },
    ])
    expect(stub.calls.every(call => call.headers[GUARD_HEADER] === '1')).toBe(true)
  })

  it('reports a write the host refuses', async () => {
    const stub = stubFetcher({
      [DRAFT_CONFIRM_URL]: { ok: false, status: 400, body: { error: 'draft abc is pending, not confirmed' } },
    })
    await expect(createHostApi(stub.fetcher).confirmDraft('abc'))
      .rejects.toThrow('draft abc is pending, not confirmed')
  })

  it('reports the message a failed response carries', async () => {
    const stub = stubFetcher({ [cardUrl('')]: { ok: false, status: 404, body: { error: 'no card at x' } } })
    await expect(createHostApi(stub.fetcher).fetchCard('')).rejects.toThrow('no card at x')
  })

  it('falls back to the status line when a failed response carries no message', async () => {
    const stub = stubFetcher({ [`${ROUTE_PREFIX}/status`]: { ok: false, status: 500, body: 'boom' } })
    await expect(createHostApi(stub.fetcher).fetchStatus()).rejects.toThrow('HTTP 500')
  })

  it('falls back to the status line when the failure body carries no error text', async () => {
    const stub = stubFetcher({ [`${ROUTE_PREFIX}/status`]: { ok: false, status: 502, body: {} } })
    await expect(createHostApi(stub.fetcher).fetchStatus()).rejects.toThrow('HTTP 502')
  })

  it('reads migration review data, posts one migration decision and reopens it', async () => {
    const hash = `sha256:${'a'.repeat(64)}`
    const review = {
      source_batch: 'mig_123',
      imported_at: '2026-12-22T16:00:00+08:00',
      generated_at: '2026-12-22T16:00:00+08:00',
      total: 1,
      pending: 1,
      decided: 0,
      deferred: 0,
      warnings: [],
      tag_groups: [],
      source_groups: [],
      entries: [{
        content_sha256: hash,
        title: '旧经验',
        tags: [],
        flags: [],
        hit_count: 0,
        cited_count: 0,
        last_used_at: null,
        latest_updated_at: '2026-12-22T16:00:00+08:00',
        original_count: 1,
        databases: ['wb'],
        kind_codes: ['note'],
        file_links: [],
        card_statuses: [],
        decision: null,
      }],
    }
    const detail = {
      source_batch: 'mig_123',
      entry: {
        content_sha256: hash,
        title: '旧经验',
        tags: [],
        originals: [{
          database: 'wb',
          id: 'o1',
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
        }],
        flags: [],
        hit_count: 0,
        cited_count: 0,
        last_used_at: null,
        latest_updated_at: '2026-12-22T16:00:00+08:00',
        review_state: 'pending',
      },
      decision: null,
      proposal_pending: false,
      reopenable: false,
    }
    const result = {
      decision: {
        content_sha256: hash,
        destination: 'defer',
        decided_at: '2026-12-22T16:00:00+08:00',
      },
    }
    const reopened = {
      content_sha256: hash,
      reopened_at: '2026-12-22T16:30:00+08:00',
      rejected_proposal: true,
    }
    const archivePage = {
      source_batch: 'mig_123',
      stream: 'drafts',
      total: 1,
      offset: 0,
      limit: 25,
      rows: [{ database: 'wb-a', id: 'd1', headline: 'h', meta: 'm', body: 'b', raw: '{}' }],
    }
    const archiveUrl = wikiMigrationArchiveUrl('drafts', 0, 25)
    const stub = stubFetcher({
      [WIKI_MIGRATION_URL]: { ok: true, status: 200, body: review },
      [wikiMigrationEntryUrl(hash)]: { ok: true, status: 200, body: detail },
      [WIKI_MIGRATION_DECIDE_URL]: { ok: true, status: 200, body: result },
      [WIKI_MIGRATION_REOPEN_URL]: { ok: true, status: 200, body: reopened },
      [archiveUrl]: { ok: true, status: 200, body: archivePage },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.fetchWikiMigration()).resolves.toEqual(review)
    await expect(api.fetchWikiMigrationEntry(hash)).resolves.toEqual(detail)
    await expect(api.decideWikiMigration({ content_sha256: hash, destination: 'defer' })).resolves.toEqual(result)
    await expect(api.reopenWikiMigration({ content_sha256: hash })).resolves.toEqual(reopened)
    await expect(api.fetchWikiMigrationArchive('drafts', 0, 25)).resolves.toEqual(archivePage)
    expect(stub.calls.map(call => call.url)).toEqual([
      WIKI_MIGRATION_URL,
      wikiMigrationEntryUrl(hash),
      WIKI_MIGRATION_DECIDE_URL,
      WIKI_MIGRATION_REOPEN_URL,
      archiveUrl,
    ])
    expect(stub.requests[2]).toEqual({
      url: WIKI_MIGRATION_DECIDE_URL,
      method: 'POST',
      body: JSON.stringify({ content_sha256: hash, destination: 'defer' }),
    })
    expect(stub.requests[3]).toEqual({
      url: WIKI_MIGRATION_REOPEN_URL,
      method: 'POST',
      body: JSON.stringify({ content_sha256: hash }),
    })
  })

  it('reads inbox items, imports a material and stages an item', async () => {
    const hash = `sha256:${'c'.repeat(64)}`
    const inbox = {
      schema_version: 1,
      id: 'inb_0123456789abcdef0123456789abcdef',
      source_id: 'src_inb0123456789abcdef0123456789abcdef',
      stage: 'received',
      duplicate: false,
      title: '判决',
      source_type: 'judgment',
      confidentiality: 'internal',
      content_sha256: hash,
      captured_at: '2026-12-22T08:00:00.000Z',
      imported_at: '2026-12-22T08:00:00.000Z',
      media_type: 'text/plain',
      bytes: 12,
      origin: { kind: 'clip' },
    }
    const source = {
      schema_version: 1,
      id: inbox.source_id,
      source_type: 'judgment',
      title: '判决',
      captured_at: inbox.captured_at,
      confidentiality: 'internal',
      origin: { kind: 'clip' },
      files: [{
        asset_id: 'as_inb0123456789abcdef0123456789abcdef',
        path: `sources/${inbox.source_id}/assets/original.txt`,
        media_type: 'text/plain',
        bytes: 12,
        sha256: hash,
      }],
      extracted_text: [{
        path: `sources/${inbox.source_id}/extracted/content.txt`,
        extractor: 'raw-text',
        extractor_version: '1',
      }],
    }
    const detail = { item: inbox, source, content: '判决正文' }
    const neighbors = {
      available: true,
      reason: '',
      threshold: 0.9,
      candidates: [{ source_id: 'src_mig1', title: '相似来源', score: 0.95, inbox_item_ids: [inbox.id] }],
    }
    const request = {
      title: '判决',
      source_type: 'judgment' as const,
      confidentiality: 'internal' as const,
      text: '判决正文',
      origin: { kind: 'clip' as const },
    }
    const stub = stubFetcher({
      [WIKI_INBOX_URL]: { ok: true, status: 200, body: { items: [inbox] } },
      [wikiInboxItemUrl(inbox.id)]: { ok: true, status: 200, body: detail },
      [wikiInboxNeighborsUrl(inbox.id)]: { ok: true, status: 200, body: neighbors },
      [WIKI_INBOX_MATERIAL_URL]: { ok: true, status: 200, body: inbox },
      [WIKI_INBOX_STAGE_URL]: { ok: true, status: 200, body: { ...inbox, stage: 'discussing' } },
      [WIKI_INBOX_DISCUSS_URL]: { ok: true, status: 200, body: { item: { ...inbox, stage: 'discussing' }, session_id: 'sess-1' } },
      [WIKI_INBOX_REMOVE_URL]: { ok: true, status: 200, body: { id: inbox.id, source_id: inbox.source_id } },
    })
    const api = createHostApi(stub.fetcher)
    await expect(api.fetchWikiInbox()).resolves.toEqual([inbox])
    await expect(api.fetchWikiInboxItem(inbox.id)).resolves.toEqual(detail)
    await expect(api.fetchWikiInboxNeighbors(inbox.id)).resolves.toEqual(neighbors)
    await expect(api.addWikiInboxMaterial(request)).resolves.toEqual(inbox)
    await expect(api.setWikiInboxStage(inbox.id, 'discussing')).resolves.toEqual({ ...inbox, stage: 'discussing' })
    await expect(api.startWikiInboxDiscussion(inbox.id))
      .resolves.toEqual({ item: { ...inbox, stage: 'discussing' }, session_id: 'sess-1' })
    await expect(api.removeWikiInboxItem(inbox.id))
      .resolves.toEqual({ id: inbox.id, source_id: inbox.source_id })
    expect(stub.calls.map(call => call.url)).toEqual([
      WIKI_INBOX_URL,
      wikiInboxItemUrl(inbox.id),
      wikiInboxNeighborsUrl(inbox.id),
      WIKI_INBOX_MATERIAL_URL,
      WIKI_INBOX_STAGE_URL,
      WIKI_INBOX_DISCUSS_URL,
      WIKI_INBOX_REMOVE_URL,
    ])
    expect(stub.requests[2]).toEqual({
      url: wikiInboxNeighborsUrl(inbox.id),
      method: undefined,
      body: undefined,
    })
    expect(stub.requests[3]).toEqual({
      url: WIKI_INBOX_MATERIAL_URL,
      method: 'POST',
      body: JSON.stringify(request),
    })
    expect(stub.requests[4]).toEqual({
      url: WIKI_INBOX_STAGE_URL,
      method: 'POST',
      body: JSON.stringify({ id: inbox.id, stage: 'discussing' }),
    })
    expect(stub.requests[5]).toEqual({
      url: WIKI_INBOX_DISCUSS_URL,
      method: 'POST',
      body: JSON.stringify({ id: inbox.id }),
    })
    expect(stub.requests[6]).toEqual({
      url: WIKI_INBOX_REMOVE_URL,
      method: 'POST',
      body: JSON.stringify({ id: inbox.id }),
    })
  })

  it('fails when a successful response is not JSON', async () => {
    const fetcher: Fetcher = async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new Error('not json') },
    })
    await expect(createHostApi(fetcher).fetchTree()).rejects.toThrow(/tree is not an object/u)
  })

  it('fails when a successful response carries an unexpected payload', async () => {
    const stub = stubFetcher({ [`${ROUTE_PREFIX}/tree`]: { ok: true, status: 200, body: 3 } })
    await expect(createHostApi(stub.fetcher).fetchTree()).rejects.toThrow(/tree is not an object/u)
  })
})
