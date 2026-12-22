/**
 * The wire facts both halves must agree on.
 *
 * Both entry points import these rather than declaring their own copies: a
 * header name or prefix that drifts between the Host routes and the Client's
 * fetch is a silently broken panel, and one shared constant cannot drift.
 * @module dsh-ip-wiki/shared/wire
 */

/** Request header every library route requires. */
export const GUARD_HEADER = 'x-dsh-ip-wiki'

/** Route prefix owned by this plugin. */
export const ROUTE_PREFIX = '/dsh-ip-wiki'

/** Absolute URL of the status route. */
export const STATUS_URL = `${ROUTE_PREFIX}/status`

/** Absolute URL of the tree route. */
export const TREE_URL = `${ROUTE_PREFIX}/tree`

/** Absolute URL of the reports route. */
export const REPORTS_URL = `${ROUTE_PREFIX}/reports`

/**
 * Absolute URL of the card route.
 * @param path - the card's library-relative path.
 * @returns the URL to fetch.
 */
export function cardUrl(path: string): string {
  return `${ROUTE_PREFIX}/card?path=${encodeURIComponent(path)}`
}

/**
 * Absolute URL of the report route.
 * @param name - the report's file name.
 * @returns the URL to fetch.
 */
export function reportUrl(name: string): string {
  return `${ROUTE_PREFIX}/report?name=${encodeURIComponent(name)}`
}

/**
 * Absolute URL of the search route.
 * @param query - the search text.
 * @param limit - the greatest number of hits to ask for.
 * @returns the URL to fetch.
 */
export function searchUrl(query: string, limit: number): string {
  return `${ROUTE_PREFIX}/search?q=${encodeURIComponent(query)}&limit=${String(limit)}`
}

/** Absolute URL of the retrieval-status route. */
export const SEARCH_STATUS_URL = `${ROUTE_PREFIX}/search-status`

/**
 * Absolute URL of the quality-gate route.
 * @param failOn - the tier the gate should fail on.
 * @returns the URL to fetch.
 */
export function lintUrl(failOn: string): string {
  return `${ROUTE_PREFIX}/lint?failOn=${encodeURIComponent(failOn)}`
}

/** Absolute URL of the index-rebuild route (a write). */
export const INDEX_REBUILD_URL = `${ROUTE_PREFIX}/index/rebuild`

/** Absolute URL of the pending-drafts route. */
export const DRAFTS_URL = `${ROUTE_PREFIX}/drafts`

/** Absolute URL of the draft-confirm route. */
export const DRAFT_CONFIRM_URL = `${ROUTE_PREFIX}/draft/confirm`

/** Absolute URL of the draft-discard route. */
export const DRAFT_DISCARD_URL = `${ROUTE_PREFIX}/draft/discard`

/** Absolute URL of the draft-revert route. */
export const DRAFT_REVERT_URL = `${ROUTE_PREFIX}/draft/revert`

/**
 * Absolute URL of the single-draft route.
 * @param id - the draft id.
 * @returns the URL to fetch.
 */
export function draftUrl(id: string): string {
  return `${ROUTE_PREFIX}/draft?id=${encodeURIComponent(id)}`
}

/** Absolute URL of the card-delete route (a write, and the only one that cannot be undone). */
export const CARD_DELETE_URL = `${ROUTE_PREFIX}/card/delete`

/** Route suffix for the v1 Wiki snapshot read. */
export const WIKI_SNAPSHOT_PATH = '/wiki/snapshot'

/** Route suffix for listing pending v1 Wiki proposals. */
export const WIKI_PROPOSALS_PATH = '/wiki/proposals'

/** Route suffix for reading or creating one v1 Wiki proposal. */
export const WIKI_PROPOSAL_PATH = '/wiki/proposal'

/** Route suffix for confirming a pending v1 Wiki proposal. */
export const WIKI_PROPOSAL_CONFIRM_PATH = '/wiki/proposal/confirm'

/** Route suffix for rejecting a pending v1 Wiki proposal. */
export const WIKI_PROPOSAL_REJECT_PATH = '/wiki/proposal/reject'

/** Route suffix for the v1 Wiki tag counts read. */
export const WIKI_TAGS_PATH = '/wiki/tags'

/** Route suffix for the v1 Wiki tag center read. */
export const WIKI_TAG_CENTER_PATH = '/wiki/tag-center'

/** Route suffix for creating a pending v1 Wiki tag merge proposal. */
export const WIKI_TAG_MERGE_PATH = '/wiki/tag/merge'

/** Route suffix for creating a pending v1 Wiki tag update proposal. */
export const WIKI_TAG_UPDATE_PATH = '/wiki/tag/update'

/** Route suffix for creating a pending v1 Wiki tag unmerge proposal. */
export const WIKI_TAG_UNMERGE_PATH = '/wiki/tag/unmerge'

/** Route suffix for the scoped v1 Wiki document list. */
export const WIKI_PAGES_PATH = '/wiki/pages'

/** Route suffix for the v1 Wiki full-text search. */
export const WIKI_SEARCH_PATH = '/wiki/search'

/** Route suffix for reading one v1 Wiki document and its relations. */
export const WIKI_DOCUMENT_PATH = '/wiki/document'

/** Route suffix for listing material inbox items. */
export const WIKI_INBOX_PATH = '/wiki/inbox'

/** Route suffix for reading one material inbox item with its Raw source. */
export const WIKI_INBOX_ITEM_PATH = '/wiki/inbox/item'

/** Route suffix for importing one material into the inbox. */
export const WIKI_INBOX_MATERIAL_PATH = '/wiki/inbox/material'

/** Route suffix for moving one inbox item between processing stages. */
export const WIKI_INBOX_STAGE_PATH = '/wiki/inbox/stage'

/** Route suffix for removing one inbox runtime record while keeping its Raw source. */
export const WIKI_INBOX_REMOVE_PATH = '/wiki/inbox/remove'

/** Route suffix for checking one inbox item against other Raw sources for semantic near duplicates. */
export const WIKI_INBOX_NEIGHBORS_PATH = '/wiki/inbox/neighbors'

/** Route suffix for starting a DSH discussion session for one inbox item. */
export const WIKI_INBOX_DISCUSS_PATH = '/wiki/inbox/discuss'

/** Route suffix for reading the legacy migration review overview. */
export const WIKI_MIGRATION_PATH = '/wiki/migration'

/** Route suffix for reading one legacy migration entry detail. */
export const WIKI_MIGRATION_ENTRY_PATH = '/wiki/migration/entry'

/** Route suffix for reading one paged legacy migration archive stream. */
export const WIKI_MIGRATION_ARCHIVE_PATH = '/wiki/migration/archive'

/** Route suffix for recording one legacy migration destination. */
export const WIKI_MIGRATION_DECIDE_PATH = '/wiki/migration/decide'

/** Route suffix for undoing one recorded legacy migration destination. */
export const WIKI_MIGRATION_REOPEN_PATH = '/wiki/migration/reopen'

/** Query-parameter names shared by the v1 read routes and their Client URLs. */
export const WIKI_QUERY = {
  tags: 'tags',
  statuses: 'statuses',
  kinds: 'kinds',
  limit: 'limit',
  query: 'q',
  id: 'id',
  sha: 'sha',
  stream: 'stream',
  offset: 'offset',
} as const

/** Absolute URL of the v1 Wiki snapshot route. */
export const WIKI_SNAPSHOT_URL = `${ROUTE_PREFIX}${WIKI_SNAPSHOT_PATH}`

/** Absolute URL of the pending v1 Wiki proposals route. */
export const WIKI_PROPOSALS_URL = `${ROUTE_PREFIX}${WIKI_PROPOSALS_PATH}`

/** Absolute URL of the v1 Wiki proposal create route. */
export const WIKI_PROPOSAL_URL = `${ROUTE_PREFIX}${WIKI_PROPOSAL_PATH}`

/** Absolute URL of the v1 Wiki proposal confirm route. */
export const WIKI_PROPOSAL_CONFIRM_URL = `${ROUTE_PREFIX}${WIKI_PROPOSAL_CONFIRM_PATH}`

/** Absolute URL of the v1 Wiki proposal reject route. */
export const WIKI_PROPOSAL_REJECT_URL = `${ROUTE_PREFIX}${WIKI_PROPOSAL_REJECT_PATH}`

/** Absolute URL of the v1 Wiki tag counts route. */
export const WIKI_TAGS_URL = `${ROUTE_PREFIX}${WIKI_TAGS_PATH}`

/** Absolute URL of the v1 Wiki tag center route. */
export const WIKI_TAG_CENTER_URL = `${ROUTE_PREFIX}${WIKI_TAG_CENTER_PATH}`

/** Absolute URL of the v1 Wiki tag merge proposal route. */
export const WIKI_TAG_MERGE_URL = `${ROUTE_PREFIX}${WIKI_TAG_MERGE_PATH}`

/** Absolute URL of the v1 Wiki tag update proposal route. */
export const WIKI_TAG_UPDATE_URL = `${ROUTE_PREFIX}${WIKI_TAG_UPDATE_PATH}`

/** Absolute URL of the v1 Wiki tag unmerge proposal route. */
export const WIKI_TAG_UNMERGE_URL = `${ROUTE_PREFIX}${WIKI_TAG_UNMERGE_PATH}`

/** Absolute URL of the v1 Wiki document list route. */
export const WIKI_PAGES_URL = `${ROUTE_PREFIX}${WIKI_PAGES_PATH}`

/** Absolute URL of the v1 Wiki search route. */
export const WIKI_SEARCH_URL = `${ROUTE_PREFIX}${WIKI_SEARCH_PATH}`

/** Absolute URL of the v1 Wiki document read route. */
export const WIKI_DOCUMENT_URL = `${ROUTE_PREFIX}${WIKI_DOCUMENT_PATH}`

/** Absolute URL of the material inbox list route. */
export const WIKI_INBOX_URL = `${ROUTE_PREFIX}${WIKI_INBOX_PATH}`

/** Absolute URL of the material inbox import route. */
export const WIKI_INBOX_MATERIAL_URL = `${ROUTE_PREFIX}${WIKI_INBOX_MATERIAL_PATH}`

/** Absolute URL of the material inbox stage route. */
export const WIKI_INBOX_STAGE_URL = `${ROUTE_PREFIX}${WIKI_INBOX_STAGE_PATH}`

/** Absolute URL of the material inbox runtime record removal route. */
export const WIKI_INBOX_REMOVE_URL = `${ROUTE_PREFIX}${WIKI_INBOX_REMOVE_PATH}`

/** Absolute URL of the material inbox semantic near-duplicate check route. */
export const WIKI_INBOX_NEIGHBORS_URL = `${ROUTE_PREFIX}${WIKI_INBOX_NEIGHBORS_PATH}`

/** Absolute URL of the material inbox discussion start route. */
export const WIKI_INBOX_DISCUSS_URL = `${ROUTE_PREFIX}${WIKI_INBOX_DISCUSS_PATH}`

/** Absolute URL of the legacy migration review overview route. */
export const WIKI_MIGRATION_URL = `${ROUTE_PREFIX}${WIKI_MIGRATION_PATH}`

/** Absolute URL of the legacy migration entry detail route. */
export const WIKI_MIGRATION_ENTRY_URL = `${ROUTE_PREFIX}${WIKI_MIGRATION_ENTRY_PATH}`

/** Absolute URL of the legacy migration archive stream route. */
export const WIKI_MIGRATION_ARCHIVE_URL = `${ROUTE_PREFIX}${WIKI_MIGRATION_ARCHIVE_PATH}`

/** Absolute URL of the legacy migration decide route. */
export const WIKI_MIGRATION_DECIDE_URL = `${ROUTE_PREFIX}${WIKI_MIGRATION_DECIDE_PATH}`

/** Absolute URL of the legacy migration reopen route. */
export const WIKI_MIGRATION_REOPEN_URL = `${ROUTE_PREFIX}${WIKI_MIGRATION_REOPEN_PATH}`

/**
 * Absolute URL of one pending proposal detail route.
 * @param id - the proposal's batch id.
 * @returns the URL to fetch.
 */
export function wikiProposalUrl(id: string): string {
  return `${WIKI_PROPOSAL_URL}?id=${encodeURIComponent(id)}`
}

/**
 * Absolute URL of one v1 Wiki document read.
 * @param id - the document's stable record id.
 * @returns the URL to fetch.
 */
export function wikiDocumentUrl(id: string): string {
  return `${WIKI_DOCUMENT_URL}?id=${encodeURIComponent(id)}`
}

/**
 * Absolute URL of one material inbox item detail read.
 * @param id - the inbox item id.
 * @returns the URL to fetch.
 */
export function wikiInboxItemUrl(id: string): string {
  return `${ROUTE_PREFIX}${WIKI_INBOX_ITEM_PATH}?${WIKI_QUERY.id}=${encodeURIComponent(id)}`
}

/**
 * Absolute URL of one material inbox semantic near-duplicate check.
 * @param id - the inbox item id.
 * @returns the URL to fetch.
 */
export function wikiInboxNeighborsUrl(id: string): string {
  return `${ROUTE_PREFIX}${WIKI_INBOX_NEIGHBORS_PATH}?${WIKI_QUERY.id}=${encodeURIComponent(id)}`
}

/**
 * Absolute URL of one legacy migration entry detail read.
 * @param contentSha256 - the canonical entry's content SHA-256.
 * @returns the URL to fetch.
 */
export function wikiMigrationEntryUrl(contentSha256: string): string {
  return `${WIKI_MIGRATION_ENTRY_URL}?${WIKI_QUERY.sha}=${encodeURIComponent(contentSha256)}`
}

/**
 * Absolute URL of one paged legacy migration archive stream read.
 * @param stream - the archive stream name.
 * @param offset - zero-based row offset.
 * @param limit - page size.
 * @returns the URL to fetch.
 */
export function wikiMigrationArchiveUrl(stream: string, offset: number, limit: number): string {
  return `${WIKI_MIGRATION_ARCHIVE_URL}?${WIKI_QUERY.stream}=${encodeURIComponent(stream)}&${WIKI_QUERY.offset}=${String(offset)}&${WIKI_QUERY.limit}=${String(limit)}`
}

/** Scope fields shared by the v1 list and search reads. */
export interface WikiScopeQuery {
  /** Every tag must be present; multiple tags intersect. */
  readonly tags?: readonly string[]
  readonly statuses?: readonly string[]
  readonly kinds?: readonly string[]
  /** Greatest number of formal search hits. */
  readonly limit?: number
}

function appendWikiScope(params: URLSearchParams, scope: WikiScopeQuery): void {
  if (scope.tags !== undefined && scope.tags.length > 0) params.set(WIKI_QUERY.tags, scope.tags.join(','))
  if (scope.statuses !== undefined && scope.statuses.length > 0) params.set(WIKI_QUERY.statuses, scope.statuses.join(','))
  if (scope.kinds !== undefined && scope.kinds.length > 0) params.set(WIKI_QUERY.kinds, scope.kinds.join(','))
  if (scope.limit !== undefined) params.set(WIKI_QUERY.limit, String(scope.limit))
}

/**
 * Absolute URL of the scoped v1 Wiki document list.
 * @param scope - tag/status/kind scope; an empty scope yields the bare route URL.
 * @returns the URL to fetch.
 */
export function wikiPagesUrl(scope: WikiScopeQuery = {}): string {
  const params = new URLSearchParams()
  appendWikiScope(params, scope)
  const query = params.toString()
  return query === '' ? WIKI_PAGES_URL : `${WIKI_PAGES_URL}?${query}`
}

/**
 * Absolute URL of the v1 Wiki full-text search.
 * @param query - the query text.
 * @param scope - tag/status/kind scope and optional hit limit.
 * @returns the URL to fetch.
 */
export function wikiSearchUrl(query: string, scope: WikiScopeQuery = {}): string {
  const params = new URLSearchParams()
  params.set(WIKI_QUERY.query, query)
  appendWikiScope(params, scope)
  return `${WIKI_SEARCH_URL}?${params.toString()}`
}

/** The subset of `fetch` both halves use, so a double has one shape to satisfy. */
export type Fetcher = (
  url: string,
  init: {
    readonly method?: string
    readonly headers?: Record<string, string>
    readonly body?: string
    readonly signal?: AbortSignal
  },
) => Promise<{
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}>
