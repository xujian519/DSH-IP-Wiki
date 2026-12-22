/**
 * HTTP routes of the IP knowledge library.
 *
 * The routes live outside the `/api` channel, so they carry their own guard: a
 * required request header, which a cross-origin form or image request cannot set
 * without a preflight this plugin never answers, plus an origin check on browsers
 * that send `Sec-Fetch-Site`.
 *
 * Reading routes answer GET. The old card writes are POST routes for draft
 * confirm, discard and revert, index rebuild, and the permanent deletion of one
 * card; the v1 Wiki routes add GET snapshot/proposals/read views and POST
 * proposal create/confirm/reject, all through the same prefix and guard. The draft routes
 * never touch a card except through files they back up first, so every one of
 * them can be undone; deleting a card is the single write that cannot, and the
 * Client asks before it issues one.
 * @module dsh-ip-wiki/host/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DeleteResult, SearchResult, SearchStatus } from '../shared/card'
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
  WIKI_MIGRATION_REOPEN_PATH,
  WIKI_MIGRATION_ENTRY_PATH,
  WIKI_MIGRATION_PATH,
  WIKI_PAGES_PATH,
  WIKI_PROPOSAL_CONFIRM_PATH,
  WIKI_PROPOSAL_PATH,
  WIKI_PROPOSAL_REJECT_PATH,
  WIKI_PROPOSALS_PATH,
  WIKI_QUERY,
  WIKI_SEARCH_PATH,
  WIKI_SNAPSHOT_PATH,
  WIKI_TAG_CENTER_PATH,
  WIKI_TAG_MERGE_PATH,
  WIKI_TAG_UNMERGE_PATH,
  WIKI_TAG_UPDATE_PATH,
  WIKI_TAGS_PATH,
} from '../shared/wire'
import type {
  BatchDecision,
  ChangeBatchRecord,
  Confidentiality,
  ModelSnapshot,
  PageStatus,
  SourceType,
} from './data-model'
import type { CardDraft, ConfirmResult, DraftView, RevertResult } from './drafts'
import type { IndexBuildResult } from './index-file'
import { asTier, type LintReport, type LintTier } from './lint'
import { listReports, readCard, readReport, readStatus, readTree } from './library'
import type {
  WikiDocumentDetail,
  WikiListRow,
  WikiRecordKind,
  WikiScope,
  WikiSearchOptions,
  WikiSearchResult,
  WikiTagCenter,
  WikiTagSummary,
} from './wiki-read'
import {
  LEGACY_MIGRATION_ARCHIVE_MAX_LIMIT,
  LEGACY_MIGRATION_ARCHIVE_STREAMS,
  type LegacyMigrationArchivePage,
  type LegacyMigrationArchivePageOptions,
  type LegacyMigrationArchiveStream,
  type LegacyMigrationDecisionRequest,
  type LegacyMigrationDecisionResult,
  type LegacyMigrationEntryDetail,
  type LegacyMigrationReopenRequest,
  type LegacyMigrationReopenResult,
  type LegacyMigrationReview,
} from './wiki-migration'
import {
  INBOX_ORIGIN_KINDS,
  INBOX_STAGES,
  type InboxItem,
  type WikiInboxDetail,
  type WikiInboxMaterialRequest,
  type WikiInboxRemoveRequest,
  type WikiInboxRemoveResult,
  type WikiInboxStageRequest,
} from './wiki-inbox'
import type { WikiInboxDiscussion } from './wiki-inbox-discussion'
import type { WikiInboxNeighbors } from './wiki-inbox-neighbors'
import { WikiStoreValidationError } from './wiki-store'
import type {
  BatchCommitResult,
  BatchDocument,
  ConfirmWikiProposalRequest,
  RejectWikiProposalRequest,
  WikiProposal,
  WikiProposalRequest,
  WikiTagMergeRequest,
  WikiTagUnmergeRequest,
  WikiTagUnmergeResult,
  WikiTagUpdateRequest,
} from './wiki-store'

/** Largest accepted request body. */
const MAX_BODY_BYTES = 64 * 1024

/** Largest accepted body for wiki proposal creation and confirmation with full page Markdown. */
const MAX_WIKI_BODY_BYTES = 10 * 1024 * 1024

/** The route that rebuilds the derived index; it takes no id. */
const INDEX_REBUILD = '/index/rebuild'

/** The route that deletes one card for good; it takes a path, not a draft id. */
const CARD_DELETE = '/card/delete'

/** The draft operations the POST routes answer. */
const WRITE_ROUTES: Readonly<Record<string, 'confirm' | 'discard' | 'revert'>> = {
  '/draft/confirm': 'confirm',
  '/draft/discard': 'discard',
  '/draft/revert': 'revert',
}

/** Hits a search returns when the caller names no limit. */
const DEFAULT_LIMIT = 8

/** Greatest number of hits a search returns. */
const MAX_LIMIT = 50

/** What the v1 Wiki routes need from the confirmed file store. */
export interface WikiRouteDeps {
  /** Read the current validated snapshot, deriving `needs_review` at read time. */
  snapshot(): Promise<ModelSnapshot>
  /** Pending proposals, oldest first. */
  listProposals(): Promise<WikiProposal[]>
  /** One pending proposal, or `undefined` when absent or finalized. */
  readProposal(id: string): Promise<WikiProposal | undefined>
  /** Store a pending proposal and its after-images without touching Wiki. */
  createProposal(request: WikiProposalRequest): Promise<WikiProposal>
  /** Confirm a proposal, applying decisions and optional revised wording. */
  confirmProposal(id: string, request: ConfirmWikiProposalRequest): Promise<BatchCommitResult>
  /** Reject a proposal into its durable rejected batch record. */
  rejectProposal(id: string, request: RejectWikiProposalRequest): Promise<ChangeBatchRecord>
  /** Active tags with knowledge-page status counts. */
  tags(): Promise<WikiTagSummary[]>
  /** Tag center usage, merged history and merge suggestions. */
  tagCenter(): Promise<WikiTagCenter>
  /** Build a pending proposal that merges one active tag into another. */
  createTagMerge(request: WikiTagMergeRequest): Promise<WikiProposal>
  /** Build a pending proposal that edits one active tag's label and aliases. */
  createTagUpdate(request: WikiTagUpdateRequest): Promise<WikiProposal>
  /** Build a pending proposal that restores one merged tag. */
  createTagUnmerge(request: WikiTagUnmergeRequest): Promise<WikiTagUnmergeResult>
  /** List documents in the requested scope. */
  pages(scope: WikiScope): Promise<WikiListRow[]>
  /** Full-text search in the requested scope. */
  search(query: string, options: WikiSearchOptions): Promise<WikiSearchResult>
  /** One document with its relations, or `undefined` when absent. */
  document(id: string): Promise<WikiDocumentDetail | undefined>
  /** Legacy migration review overview, or `undefined` when no inventory was imported. */
  migration(): Promise<LegacyMigrationReview | undefined>
  /** One legacy migration entry with its original bodies, or `undefined` when absent. */
  migrationEntry(contentSha256: string): Promise<LegacyMigrationEntryDetail | undefined>
  /** One verified page of a stored legacy migration archive stream, or `undefined` without an inventory. */
  migrationArchive(
    stream: LegacyMigrationArchiveStream,
    options: LegacyMigrationArchivePageOptions,
  ): Promise<LegacyMigrationArchivePage | undefined>
  /** Record one explicit destination for a legacy migration entry. */
  decideMigration(request: LegacyMigrationDecisionRequest): Promise<LegacyMigrationDecisionResult>
  /** Undo one recorded legacy migration destination. */
  reopenMigration(request: LegacyMigrationReopenRequest): Promise<LegacyMigrationReopenResult>
  /** Material inbox items, newest import first. */
  inbox(): Promise<InboxItem[]>
  /** One material inbox item with its Raw source and original text, or `undefined` when absent. */
  inboxItem(id: string): Promise<WikiInboxDetail | undefined>
  /** Semantic near-duplicate Raw sources for one inbox item, or `undefined` when the item is absent. */
  inboxNeighbors(id: string): Promise<WikiInboxNeighbors | undefined>
  /** Start a DSH discussion session for one inbox item, or `undefined` when the item is absent. */
  discussInbox(id: string): Promise<WikiInboxDiscussion | undefined>
  /** Import one material into Raw and append its inbox item. */
  importInbox(request: WikiInboxMaterialRequest): Promise<InboxItem>
  /** Move one inbox item between processing stages. */
  setInboxStage(request: WikiInboxStageRequest): Promise<InboxItem>
  /** Remove one inbox runtime record while keeping its Raw source, or `undefined` when absent. */
  removeInbox(request: WikiInboxRemoveRequest): Promise<WikiInboxRemoveResult | undefined>
}

/** What the routes need from the plugin. */
export interface RouteDeps {
  /** Absolute library root the reader opens. */
  readonly libraryRoot: string
  /** v1 Wiki snapshot, proposals and confirmation. */
  readonly wiki: WikiRouteDeps
  /**
   * Run one search.
   * @param query - the query text.
   * @param limit - the greatest number of hits to return.
   * @returns the hits and the stage that ordered them.
   */
  readonly search: (query: string, limit: number) => Promise<SearchResult>
  /**
   * Report retrieval availability.
   * @returns whether the semantic stages can run, and why not when they cannot.
   */
  readonly searchStatus: () => Promise<SearchStatus>
  /**
   * Run the quality gate.
   * @param failOn - the tier the caller is willing to fail on.
   * @returns the report.
   */
  readonly lint: (failOn: LintTier) => Promise<LintReport>
  /**
   * Write the index the cards on disk imply.
   * @returns what was written.
   */
  readonly rebuildIndex: () => Promise<IndexBuildResult>
  /** What the draft routes do; every revertible write in the plugin goes through this. */
  readonly drafts: {
    /** Pending drafts, oldest first. */
    list(): Promise<CardDraft[]>
    /** One draft with what it would change. */
    view(id: string): Promise<DraftView | undefined>
    /** Land one draft's card. */
    confirm(id: string): Promise<ConfirmResult>
    /** Set one draft aside. */
    discard(id: string): Promise<void>
    /** Undo one confirmed draft. */
    revert(id: string): Promise<RevertResult>
  }
  /**
   * Delete one card, and the references other cards make to it. The only write
   * here that cannot be undone.
   * @param path - the card's library-relative path.
   * @returns what the deletion removed.
   */
  readonly deleteCard: (path: string) => Promise<DeleteResult>
}

class BodyTooLargeError extends Error {}

/** Read a request's JSON body, with a size ceiling. */
async function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > limit) throw new BodyTooLargeError(`request body exceeds ${String(limit)} bytes`)
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text === '') return {}
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

/** The `id` a write route needs, or `undefined` when the body carries none. */
function idOf(body: Record<string, unknown>): string | undefined {
  const id = body['id']
  return typeof id === 'string' && id !== '' ? id : undefined
}

/** Read one request field as a JSON object, naming the invalid field in the error. */
function objectField(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${name} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

/** Read one request field as a string, naming the invalid field in the error. */
function stringField(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`${name} must be a string`)
  return value
}

/** Read one request field as a string array, naming the invalid field in the error. */
function stringsField(value: unknown, name: string): readonly string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`${name} must be an array of strings`)
  }
  return value as string[]
}

/** Parse a proposal's or confirmation's after-image list from a request body. */
function documentsField(value: unknown, required: boolean): readonly BatchDocument[] | undefined {
  if (value === undefined && !required) return undefined
  if (!Array.isArray(value)) throw new Error('documents must be an array')
  return value.map((item) => {
    const record = objectField(item, 'each document')
    return {
      target_id: stringField(record['target_id'], 'target_id'),
      content: stringField(record['content'], 'content'),
    }
  })
}

/** Parse optional per-change decisions from a request body. */
function decisionsField(value: unknown): readonly BatchDecision[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('decisions must be an array')
  return value.map((item) => {
    const record = objectField(item, 'each decision')
    const changeId = stringField(record['change_id'], 'change_id')
    const decision = record['decision']
    if (decision !== 'accepted' && decision !== 'modified' && decision !== 'rejected') {
      throw new Error('decision must be accepted, modified or rejected')
    }
    const decidedAt = stringField(record['decided_at'], 'decided_at')
    const note = record['note']
    if (note !== undefined && typeof note !== 'string') throw new Error('note must be a string')
    return { change_id: changeId, decision, decided_at: decidedAt, ...(note === undefined ? {} : { note }) }
  })
}

const WIKI_STATUSES: readonly PageStatus[] = ['draft', 'available', 'needs_review', 'superseded', 'archived']
const WIKI_KINDS: readonly WikiRecordKind[] = ['knowledge_page', 'source_summary']
const WIKI_SOURCE_TYPES: readonly SourceType[] = [
  'article', 'judgment', 'decision', 'statute', 'guideline', 'review', 'note', 'webpage', 'other',
]
const WIKI_CONFIDENTIALITIES: readonly Confidentiality[] = ['public', 'internal', 'confidential']
const MIGRATION_DESTINATIONS = ['independent', 'merge', 'history', 'defer'] as const

function listQueryValue(params: URLSearchParams, key: string): string[] | undefined {
  const raw = params.get(key)
  if (raw === null || raw === '') return undefined
  return raw.split(',').map(item => item.trim()).filter(item => item !== '')
}

function queryEnum<T extends string>(value: string, allowed: readonly T[], name: string): T {
  const found = allowed.find(item => item === value)
  if (found === undefined) throw new Error(`${name} contains unknown value ${value}`)
  return found
}

function wikiScopeFromQuery(params: URLSearchParams): WikiScope {
  const tags = listQueryValue(params, WIKI_QUERY.tags)
  const statuses = listQueryValue(params, WIKI_QUERY.statuses)?.map(value => queryEnum(value, WIKI_STATUSES, 'statuses'))
  const kinds = listQueryValue(params, WIKI_QUERY.kinds)?.map(value => queryEnum(value, WIKI_KINDS, 'kinds'))
  return {
    ...(tags === undefined ? {} : { tags }),
    ...(statuses === undefined ? {} : { statuses }),
    ...(kinds === undefined ? {} : { kinds }),
  }
}

function wikiLimitFromQuery(params: URLSearchParams, max = MAX_LIMIT): number | undefined {
  const raw = params.get(WIKI_QUERY.limit)
  if (raw === null) return undefined
  if (!/^[1-9]\d*$/u.test(raw)) throw new Error('limit must be a positive integer')
  return Math.min(Number.parseInt(raw, 10), max)
}

function migrationArchiveStreamFromQuery(params: URLSearchParams): LegacyMigrationArchiveStream {
  const raw = params.get(WIKI_QUERY.stream) ?? ''
  const stream = LEGACY_MIGRATION_ARCHIVE_STREAMS.find(item => item === raw)
  if (stream === undefined) {
    throw new Error(`stream must be one of ${LEGACY_MIGRATION_ARCHIVE_STREAMS.join(', ')}`)
  }
  return stream
}

function migrationOffsetFromQuery(params: URLSearchParams): number {
  const raw = params.get(WIKI_QUERY.offset)
  if (raw === null) return 0
  if (!/^(0|[1-9]\d*)$/u.test(raw)) throw new Error('offset must be a non-negative integer')
  return Number.parseInt(raw, 10)
}

/** Write a v1 route failure as JSON, preserving structured validation issues. */
function sendWikiError(res: ServerResponse, cause: unknown): void {
  const error = cause instanceof Error ? cause.message : String(cause)
  if (cause instanceof WikiStoreValidationError) {
    sendJson(res, 400, { error, issues: cause.issues })
    return
  }
  if (cause instanceof BodyTooLargeError) {
    sendJson(res, 413, { error })
    return
  }
  sendJson(res, 400, { error })
}

/** Answer 405 unless the request uses the one method a route answers. */
function requireMethod(req: IncomingMessage, res: ServerResponse, method: 'GET' | 'POST'): boolean {
  if (req.method === method) return true
  sendJson(res, 405, { error: `${req.method ?? 'request'} is not allowed on this route; ${method} is` })
  return false
}

/**
 * Read a bounded integer query parameter.
 * @param raw - the parameter as it arrived, or `null` when absent.
 * @param fallback - the value to use when the parameter is absent or unusable.
 * @returns an integer within `[1, MAX_LIMIT]`.
 */
export function boundedLimit(raw: string | null, fallback: number): number {
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed < 1) return fallback
  return Math.min(parsed, MAX_LIMIT)
}

/** Write one JSON response. */
function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/** Whether a browser's own origin signal permits this request. */
function sameOrigin(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site']
  if (site === undefined) return true
  // A repeated header arrives as a list; flattening it keeps every such request
  // out of the two accepted values, which is the safe direction.
  const value = String(site)
  return value === 'same-origin' || value === 'none'
}

/**
 * Build the prefix handler for the plugin's routes.
 * @param deps - the library root every request reads.
 * @returns the handler to register on the Web server.
 */
export function createHandler(deps: RouteDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.headers[GUARD_HEADER] === undefined) {
      sendJson(res, 403, { error: `missing ${GUARD_HEADER} request header` })
      return
    }
    if (!sameOrigin(req)) {
      sendJson(res, 403, { error: 'cross-site request refused' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = url.pathname.startsWith(ROUTE_PREFIX)
      ? url.pathname.slice(ROUTE_PREFIX.length)
      : ''
    const root = deps.libraryRoot
    if (route === WIKI_SNAPSHOT_PATH || route === WIKI_PROPOSALS_PATH || route === WIKI_PROPOSAL_PATH) {
      if (route === WIKI_PROPOSAL_PATH && req.method !== 'GET') {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: `${req.method ?? 'request'} is not allowed on this route; GET or POST is` })
          return
        }
        try {
          const body = await readBody(req, MAX_WIKI_BODY_BYTES)
          const batch = objectField(body['batch'], 'batch') as unknown as ChangeBatchRecord
          const documents = documentsField(body['documents'], true) as readonly BatchDocument[]
          sendJson(res, 200, await deps.wiki.createProposal({ batch, documents }))
          return
        } catch (cause) {
          sendWikiError(res, cause)
          return
        }
      }
      if (!requireMethod(req, res, 'GET')) return
      try {
        if (route === WIKI_SNAPSHOT_PATH) {
          sendJson(res, 200, await deps.wiki.snapshot())
          return
        }
        if (route === WIKI_PROPOSALS_PATH) {
          sendJson(res, 200, { proposals: await deps.wiki.listProposals() })
          return
        }
        const id = url.searchParams.get('id') ?? ''
        const proposal = await deps.wiki.readProposal(id)
        if (proposal === undefined) {
          sendJson(res, 404, { error: `no proposal ${id}` })
          return
        }
        sendJson(res, 200, proposal)
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (
      route === WIKI_TAGS_PATH
      || route === WIKI_TAG_CENTER_PATH
      || route === WIKI_PAGES_PATH
      || route === WIKI_SEARCH_PATH
      || route === WIKI_DOCUMENT_PATH
    ) {
      if (!requireMethod(req, res, 'GET')) return
      try {
        if (route === WIKI_TAGS_PATH) {
          sendJson(res, 200, { tags: await deps.wiki.tags() })
          return
        }
        if (route === WIKI_TAG_CENTER_PATH) {
          sendJson(res, 200, await deps.wiki.tagCenter())
          return
        }
        if (route === WIKI_PAGES_PATH) {
          sendJson(res, 200, { pages: await deps.wiki.pages(wikiScopeFromQuery(url.searchParams)) })
          return
        }
        if (route === WIKI_SEARCH_PATH) {
          const scope = wikiScopeFromQuery(url.searchParams)
          const limit = wikiLimitFromQuery(url.searchParams)
          const query = url.searchParams.get(WIKI_QUERY.query) ?? ''
          const result = await deps.wiki.search(query, limit === undefined ? scope : { ...scope, limit })
          sendJson(res, 200, result)
          return
        }
        const id = url.searchParams.get(WIKI_QUERY.id) ?? ''
        const detail = await deps.wiki.document(id)
        if (detail === undefined) {
          sendJson(res, 404, { error: `no document ${id}` })
          return
        }
        sendJson(res, 200, detail)
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (
      route === WIKI_MIGRATION_PATH
      || route === WIKI_MIGRATION_ENTRY_PATH
      || route === WIKI_MIGRATION_ARCHIVE_PATH
    ) {
      if (!requireMethod(req, res, 'GET')) return
      try {
        if (route === WIKI_MIGRATION_PATH) {
          const review = await deps.wiki.migration()
          if (review === undefined) {
            sendJson(res, 404, { error: '尚未导入迁移清单' })
            return
          }
          sendJson(res, 200, review)
          return
        }
        if (route === WIKI_MIGRATION_ARCHIVE_PATH) {
          const limit = wikiLimitFromQuery(url.searchParams, LEGACY_MIGRATION_ARCHIVE_MAX_LIMIT)
          const page = await deps.wiki.migrationArchive(
            migrationArchiveStreamFromQuery(url.searchParams),
            {
              offset: migrationOffsetFromQuery(url.searchParams),
              ...(limit === undefined ? {} : { limit }),
            },
          )
          if (page === undefined) {
            sendJson(res, 404, { error: '尚未导入迁移清单' })
            return
          }
          sendJson(res, 200, page)
          return
        }
        const sha = url.searchParams.get(WIKI_QUERY.sha) ?? ''
        const detail = await deps.wiki.migrationEntry(sha)
        if (detail === undefined) {
          sendJson(res, 404, { error: `no migration entry ${sha}` })
          return
        }
        sendJson(res, 200, detail)
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_INBOX_PATH || route === WIKI_INBOX_ITEM_PATH || route === WIKI_INBOX_NEIGHBORS_PATH) {
      if (!requireMethod(req, res, 'GET')) return
      try {
        if (route === WIKI_INBOX_PATH) {
          sendJson(res, 200, { items: await deps.wiki.inbox() })
          return
        }
        const id = url.searchParams.get(WIKI_QUERY.id) ?? ''
        if (route === WIKI_INBOX_NEIGHBORS_PATH) {
          const neighbors = await deps.wiki.inboxNeighbors(id)
          if (neighbors === undefined) {
            sendJson(res, 404, { error: `no inbox item ${id}` })
            return
          }
          sendJson(res, 200, neighbors)
          return
        }
        const detail = await deps.wiki.inboxItem(id)
        if (detail === undefined) {
          sendJson(res, 404, { error: `no inbox item ${id}` })
          return
        }
        sendJson(res, 200, detail)
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_INBOX_MATERIAL_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req, MAX_WIKI_BODY_BYTES)
        const originRecord = objectField(body['origin'], 'origin')
        const originKind = queryEnum(
          stringField(originRecord['kind'], 'origin.kind'),
          INBOX_ORIGIN_KINDS,
          'origin.kind',
        )
        const suppliedName = originRecord['supplied_name'] === undefined
          ? undefined
          : stringField(originRecord['supplied_name'], 'origin.supplied_name')
        const link = originRecord['url'] === undefined
          ? undefined
          : stringField(originRecord['url'], 'origin.url')
        const capturedAt = body['captured_at'] === undefined
          ? undefined
          : stringField(body['captured_at'], 'captured_at')
        sendJson(res, 200, await deps.wiki.importInbox({
          title: stringField(body['title'], 'title'),
          source_type: queryEnum(stringField(body['source_type'], 'source_type'), WIKI_SOURCE_TYPES, 'source_type'),
          confidentiality: queryEnum(
            stringField(body['confidentiality'], 'confidentiality'),
            WIKI_CONFIDENTIALITIES,
            'confidentiality',
          ),
          text: stringField(body['text'], 'text'),
          origin: {
            kind: originKind,
            ...(suppliedName === undefined ? {} : { supplied_name: suppliedName }),
            ...(link === undefined ? {} : { url: link }),
          },
          ...(capturedAt === undefined ? {} : { captured_at: capturedAt }),
        }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_INBOX_STAGE_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const id = idOf(body)
        if (id === undefined) {
          sendJson(res, 400, { error: 'id is required' })
          return
        }
        const stage = queryEnum(stringField(body['stage'], 'stage'), INBOX_STAGES, 'stage')
        sendJson(res, 200, await deps.wiki.setInboxStage({ id, stage }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_INBOX_REMOVE_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const id = idOf(body)
        if (id === undefined) {
          sendJson(res, 400, { error: 'id is required' })
          return
        }
        const removed = await deps.wiki.removeInbox({ id })
        if (removed === undefined) {
          sendJson(res, 404, { error: `no inbox item ${id}` })
          return
        }
        sendJson(res, 200, removed)
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_INBOX_DISCUSS_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const id = idOf(body)
        if (id === undefined) {
          sendJson(res, 400, { error: 'id is required' })
          return
        }
        const discussion = await deps.wiki.discussInbox(id)
        if (discussion === undefined) {
          sendJson(res, 404, { error: `no inbox item ${id}` })
          return
        }
        sendJson(res, 200, discussion)
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_MIGRATION_DECIDE_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const contentSha = stringField(body['content_sha256'], 'content_sha256')
        const destination = queryEnum(
          stringField(body['destination'], 'destination'),
          MIGRATION_DESTINATIONS,
          'destination',
        )
        const targetId = body['target_id'] === undefined ? undefined : stringField(body['target_id'], 'target_id')
        const decidedAt = body['decided_at'] === undefined ? undefined : stringField(body['decided_at'], 'decided_at')
        sendJson(res, 200, await deps.wiki.decideMigration({
          content_sha256: contentSha,
          destination,
          ...(targetId === undefined ? {} : { target_id: targetId }),
          ...(decidedAt === undefined ? {} : { decided_at: decidedAt }),
        }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_MIGRATION_REOPEN_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const contentSha = stringField(body['content_sha256'], 'content_sha256')
        const reopenedAt = body['reopened_at'] === undefined ? undefined : stringField(body['reopened_at'], 'reopened_at')
        sendJson(res, 200, await deps.wiki.reopenMigration({
          content_sha256: contentSha,
          ...(reopenedAt === undefined ? {} : { reopened_at: reopenedAt }),
        }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_TAG_MERGE_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const keepTagId = stringField(body['keep_tag_id'], 'keep_tag_id')
        const mergeTagId = stringField(body['merge_tag_id'], 'merge_tag_id')
        sendJson(res, 200, await deps.wiki.createTagMerge({ keep_tag_id: keepTagId, merge_tag_id: mergeTagId }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_TAG_UPDATE_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const tagId = stringField(body['tag_id'], 'tag_id')
        const label = stringField(body['label'], 'label')
        const aliases = stringsField(body['aliases'], 'aliases')
        sendJson(res, 200, await deps.wiki.createTagUpdate({ tag_id: tagId, label, aliases }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_TAG_UNMERGE_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req)
        const mergeTagId = stringField(body['merge_tag_id'], 'merge_tag_id')
        sendJson(res, 200, await deps.wiki.createTagUnmerge({ merge_tag_id: mergeTagId }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === WIKI_PROPOSAL_CONFIRM_PATH || route === WIKI_PROPOSAL_REJECT_PATH) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const body = await readBody(req, MAX_WIKI_BODY_BYTES)
        const id = idOf(body)
        if (id === undefined) {
          sendJson(res, 400, { error: 'id is required' })
          return
        }
        const decisions = decisionsField(body['decisions'])
        if (route === WIKI_PROPOSAL_REJECT_PATH) {
          const batch = await deps.wiki.rejectProposal(id, decisions === undefined ? {} : { decisions })
          sendJson(res, 200, { batch })
          return
        }
        const confirmedAt = body['confirmed_at']
        if (typeof confirmedAt !== 'string') {
          sendJson(res, 400, { error: 'confirmed_at is required' })
          return
        }
        const documents = documentsField(body['documents'], false)
        sendJson(res, 200, await deps.wiki.confirmProposal(id, {
          confirmed_at: confirmedAt,
          ...(decisions === undefined ? {} : { decisions }),
          ...(documents === undefined ? {} : { documents }),
        }))
        return
      } catch (cause) {
        sendWikiError(res, cause)
        return
      }
    }
    if (route === INDEX_REBUILD) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        sendJson(res, 200, await deps.rebuildIndex())
        return
      } catch (cause) {
        sendJson(res, 400, { error: cause instanceof Error ? cause.message : String(cause) })
        return
      }
    }
    const write = WRITE_ROUTES[route]
    if (write !== undefined) {      if (!requireMethod(req, res, 'POST')) return
      try {
        const id = idOf(await readBody(req))
        if (id === undefined) {
          sendJson(res, 400, { error: 'id is required' })
          return
        }
        if (write === 'confirm') sendJson(res, 200, await deps.drafts.confirm(id))
        else if (write === 'discard') {
          await deps.drafts.discard(id)
          sendJson(res, 200, { ok: true })
        } else sendJson(res, 200, await deps.drafts.revert(id))
        return
      } catch (cause) {
        sendJson(res, 400, { error: cause instanceof Error ? cause.message : String(cause) })
        return
      }
    }
    if (route === CARD_DELETE) {
      if (!requireMethod(req, res, 'POST')) return
      try {
        const path = (await readBody(req))['path']
        if (typeof path !== 'string' || path === '') {
          sendJson(res, 400, { error: 'path is required' })
          return
        }
        sendJson(res, 200, await deps.deleteCard(path))
        return
      } catch (cause) {
        sendJson(res, 400, { error: cause instanceof Error ? cause.message : String(cause) })
        return
      }
    }
    if (!requireMethod(req, res, 'GET')) return
    switch (route) {
      case '/status': {
        sendJson(res, 200, await readStatus(root))
        return
      }
      case '/tree': {
        sendJson(res, 200, await readTree(root))
        return
      }
      case '/card': {
        const path = url.searchParams.get('path') ?? ''
        const card = await readCard(root, path)
        if (card === undefined) {
          sendJson(res, 404, { error: `no card at ${path}` })
          return
        }
        sendJson(res, 200, card)
        return
      }
      case '/reports': {
        sendJson(res, 200, { reports: await listReports(root) })
        return
      }
      case '/report': {
        const name = url.searchParams.get('name') ?? ''
        const report = await readReport(root, name)
        if (report === undefined) {
          sendJson(res, 404, { error: `no report at ${name}` })
          return
        }
        sendJson(res, 200, report)
        return
      }
      case '/search': {
        const query = url.searchParams.get('q') ?? ''
        const limit = boundedLimit(url.searchParams.get('limit'), DEFAULT_LIMIT)
        sendJson(res, 200, await deps.search(query, limit))
        return
      }
      case '/search-status': {
        sendJson(res, 200, await deps.searchStatus())
        return
      }
      case '/lint': {
        sendJson(res, 200, await deps.lint(asTier(url.searchParams.get('failOn') ?? undefined, 'warning')))
        return
      }
      case '/drafts': {
        sendJson(res, 200, { drafts: await deps.drafts.list() })
        return
      }
      case '/draft': {
        const id = url.searchParams.get('id') ?? ''
        const view = await deps.drafts.view(id)
        if (view === undefined) {
          sendJson(res, 404, { error: `no draft ${id}` })
          return
        }
        sendJson(res, 200, view)
        return
      }
      default: {
        sendJson(res, 404, { error: `unknown route ${ROUTE_PREFIX}${route}` })
      }
    }
  }
}
