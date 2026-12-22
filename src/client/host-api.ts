/**
 * The Client's access to the library routes.
 *
 * One place builds every request, so the guard header and the route prefix cannot
 * drift between the calls, and the injected `fetch` keeps the whole module
 * testable without a browser global.
 * @module dsh-ip-wiki/client/host-api
 */
import type {
  CardDocument,
  DeleteResult,
  LibraryStatus,
  LibraryTree,
  ReportDocument,
  SearchResult,
  SearchStatus,
} from '../shared/card'
import type { IndexBuild } from '../shared/card'
import type { BatchDecision, ChangeBatchRecord, ModelSnapshot } from '../host/data-model'
import type { CardDraft, ConfirmResult, DraftView, RevertResult } from '../host/drafts'
import type { LintReport, LintTier } from '../host/lint'
import type {
  WikiDocumentDetail,
  WikiListRow,
  WikiScope,
  WikiSearchOptions,
  WikiSearchResult,
  WikiTagCenter,
  WikiTagSummary,
} from '../host/wiki-read'
import type {
  InboxItem,
  InboxStage,
  WikiInboxDetail,
  WikiInboxMaterialRequest,
  WikiInboxRemoveResult,
} from '../host/wiki-inbox'
import type { WikiInboxDiscussion } from '../host/wiki-inbox-discussion'
import type { WikiInboxNeighbors } from '../host/wiki-inbox-neighbors'
import type {
  LegacyMigrationArchivePage,
  LegacyMigrationArchiveStream,
  LegacyMigrationDecisionRequest,
  LegacyMigrationDecisionResult,
  LegacyMigrationEntryDetail,
  LegacyMigrationReopenRequest,
  LegacyMigrationReopenResult,
  LegacyMigrationReview,
} from '../host/wiki-migration'
import type {
  BatchCommitResult,
  BatchDocument,
  WikiProposal,
  WikiTagUnmergeResult,
} from '../host/wiki-store'
import type { Fetcher as SharedFetcher } from '../shared/wire'
import {
  CARD_DELETE_URL,
  DRAFTS_URL,
  DRAFT_CONFIRM_URL,
  DRAFT_DISCARD_URL,
  DRAFT_REVERT_URL,
  GUARD_HEADER,
  REPORTS_URL,
  SEARCH_STATUS_URL,
  STATUS_URL,
  TREE_URL,
  WIKI_INBOX_DISCUSS_URL,
  WIKI_INBOX_MATERIAL_URL,
  WIKI_INBOX_REMOVE_URL,
  WIKI_INBOX_STAGE_URL,
  WIKI_INBOX_URL,
  WIKI_MIGRATION_DECIDE_URL,
  WIKI_MIGRATION_REOPEN_URL,
  WIKI_MIGRATION_URL,
  WIKI_PROPOSAL_CONFIRM_URL,
  WIKI_PROPOSAL_REJECT_URL,
  WIKI_PROPOSALS_URL,
  WIKI_SNAPSHOT_URL,
  WIKI_TAG_CENTER_URL,
  WIKI_TAG_MERGE_URL,
  WIKI_TAG_UNMERGE_URL,
  WIKI_TAG_UPDATE_URL,
  WIKI_TAGS_URL,
  cardUrl,
  draftUrl,
  INDEX_REBUILD_URL,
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
} from '../shared/wire'
import {
  parseLegacyMigrationArchivePage,
  parseLegacyMigrationDecisionResult,
  parseLegacyMigrationEntryDetail,
  parseLegacyMigrationReopenResult,
  parseLegacyMigrationReview,
  parseBatchCommitResult,
  parseCardDocumentPayload,
  parseConfirmResult,
  parseDeleteResult,
  parseDraftList,
  parseDraftView,
  parseLibraryTree,
  parseIndexBuild,
  parseLintReport,
  parseModelSnapshot,
  parseReportDocument,
  parseReportList,
  parseRevertResult,
  parseSearchResult,
  parseSearchStatus,
  parseStatus,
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
  parseWikiSearchResult,
  parseWikiTagCenter,
  parseWikiTagUnmergeResult,
  parseWikiTags,
} from '../shared/parse'

/** The `fetch` implementation this module calls, shared with the Host half. */
export type Fetcher = SharedFetcher

/** What the panel calls. */
export interface HostApi {
  /** Read the tree and status strip. */
  fetchTree(): Promise<LibraryTree>
  /** Read the status strip alone. */
  fetchStatus(): Promise<LibraryStatus>
  /** Read one card's document. */
  fetchCard(path: string): Promise<CardDocument>
  /** Read one report's text. */
  fetchReport(name: string): Promise<ReportDocument>
  /** Read the report file names. */
  fetchReports(): Promise<string[]>
  /**
   * Search the library.
   * @param query - the query text.
   * @param limit - the greatest number of hits to ask for.
   * @returns the hits and the stage that ordered them.
   */
  fetchSearch(query: string, limit: number): Promise<SearchResult>
  /** Read whether semantic retrieval is available. */
  fetchSearchStatus(): Promise<SearchStatus>
  /**
   * Rebuild the derived card index.
   * @returns how many cards it now describes.
   */
  rebuildIndex(): Promise<IndexBuild>
  /**
   * Run the quality gate.
   * @param failOn - the tier the gate should fail on.
   * @returns the report.
   */
  fetchLint(failOn: LintTier): Promise<LintReport>
  /** Read the pending drafts. */
  fetchDrafts(): Promise<CardDraft[]>
  /**
   * Read one draft with the difference it would make.
   * @param id - the draft id.
   * @returns the view.
   */
  fetchDraft(id: string): Promise<DraftView>
  /**
   * Land one draft's card.
   * @param id - the draft id.
   * @returns where the card landed and what the write did.
   */
  confirmDraft(id: string): Promise<ConfirmResult>
  /**
   * Set one draft aside.
   * @param id - the draft id.
   */
  discardDraft(id: string): Promise<void>
  /**
   * Undo one confirmed draft.
   * @param id - the draft id.
   * @returns what the revert did.
   */
  revertDraft(id: string): Promise<RevertResult>
  /**
   * Delete one card for good, together with the references other cards make to it.
   * @param path - the card's library-relative path.
   * @returns the deleted card, the cards that lost a reference, and the new count.
   */
  deleteCard(path: string): Promise<DeleteResult>
  /** Read the v1 Wiki snapshot from disk. */
  fetchWikiSnapshot(): Promise<ModelSnapshot>
  /** Read the pending v1 Wiki proposals. */
  fetchWikiProposals(): Promise<WikiProposal[]>
  /**
   * Read one pending v1 Wiki proposal.
   * @param id - the proposal's batch id.
   * @returns the proposal.
   */
  fetchWikiProposal(id: string): Promise<WikiProposal>
  /**
   * Confirm one pending v1 Wiki proposal into a committed batch.
   * @param id - the proposal's batch id.
   * @param confirmedAt - ISO time of confirmation.
   * @param decisions - per-change decisions; key changes must each carry one.
   * @param documents - optional revised after-images for modified changes.
   * @returns the committed batch id and documents.
   */
  confirmWikiProposal(
    id: string,
    confirmedAt: string,
    decisions?: readonly BatchDecision[],
    documents?: readonly BatchDocument[],
  ): Promise<BatchCommitResult>
  /**
   * Reject one pending v1 Wiki proposal into its durable rejected batch record.
   * @param id - the proposal's batch id.
   * @param decisions - optional per-change decisions to record.
   * @returns the rejected batch record.
   */
  rejectWikiProposal(id: string, decisions?: readonly BatchDecision[]): Promise<ChangeBatchRecord>
  /** Read active v1 tags with their knowledge-page status counts. */
  fetchWikiTags(): Promise<WikiTagSummary[]>
  /** Read tag center usage, merged history and merge suggestions. */
  fetchWikiTagCenter(): Promise<WikiTagCenter>
  /**
   * Build a pending merge proposal for two active tags.
   * @param keepTagId - the tag whose label and id stay.
   * @param mergeTagId - the tag that becomes an alias and is merged away.
   * @returns the pending proposal.
   */
  createWikiTagMerge(keepTagId: string, mergeTagId: string): Promise<WikiProposal>
  /**
   * Build a pending proposal that edits one active tag's label and aliases.
   * @param tagId - the stable tag id.
   * @param label - the new display label.
   * @param aliases - the complete aliases list for the tag.
   * @returns the pending proposal.
   */
  createWikiTagUpdate(tagId: string, label: string, aliases: readonly string[]): Promise<WikiProposal>
  /**
   * Build a pending unmerge proposal that restores a merged tag.
   * @param mergeTagId - the currently merged tag to restore.
   * @returns the pending reverse proposal and the pages left untouched.
   */
  createWikiTagUnmerge(mergeTagId: string): Promise<WikiTagUnmergeResult>
  /**
   * List v1 documents in a scope.
   * @param scope - optional tag/status/kind scope; tags intersect.
   * @returns the matching list rows.
   */
  fetchWikiPages(scope?: WikiScope): Promise<WikiListRow[]>
  /**
   * Search v1 documents.
   * @param query - the query text.
   * @param options - optional scope and formal-hit limit.
   * @returns formal hits, candidates and the effective scope.
   */
  fetchWikiSearch(query: string, options?: WikiSearchOptions): Promise<WikiSearchResult>
  /**
   * Read one v1 document with its outgoing and incoming relations.
   * @param id - the document's stable record id.
   * @returns the document detail.
   */
  fetchWikiDocument(id: string): Promise<WikiDocumentDetail>
  /** Read the legacy migration review overview. */
  fetchWikiMigration(): Promise<LegacyMigrationReview>
  /**
   * Read one legacy migration entry with its original bodies.
   * @param contentSha256 - the entry's content SHA-256.
   * @returns the entry detail and its decision.
   */
  fetchWikiMigrationEntry(contentSha256: string): Promise<LegacyMigrationEntryDetail>
  /**
   * Read one verified page of an imported legacy archive stream.
   * @param stream - drafts, recall_logs or task_memories.
   * @param offset - zero-based row offset.
   * @param limit - page size.
   * @returns the stream, paging window and normalized rows.
   */
  fetchWikiMigrationArchive(
    stream: LegacyMigrationArchiveStream,
    offset: number,
    limit: number,
  ): Promise<LegacyMigrationArchivePage>
  /**
   * Record one explicit destination for a legacy migration entry.
   * @param request - the entry hash, destination and optional merge target/time.
   * @returns the recorded decision and any proposal or commit it produced.
   */
  decideWikiMigration(request: LegacyMigrationDecisionRequest): Promise<LegacyMigrationDecisionResult>
  /**
   * Undo one recorded destination so the entry returns to pending.
   * @param request - the entry hash and optional reopen time.
   * @returns the reopen time and whether a pending proposal was rejected.
   */
  reopenWikiMigration(request: LegacyMigrationReopenRequest): Promise<LegacyMigrationReopenResult>
  /** Read material inbox items, newest import first. */
  fetchWikiInbox(): Promise<InboxItem[]>
  /**
   * Read one inbox item with its Raw source manifest and original text.
   * @param id - the inbox item id.
   * @returns the current item, source manifest and content.
   */
  fetchWikiInboxItem(id: string): Promise<WikiInboxDetail>
  /**
   * Check one inbox item against the other Raw sources for semantic near duplicates.
   * @param id - the inbox item id.
   * @returns availability, threshold and matched sources.
   */
  fetchWikiInboxNeighbors(id: string): Promise<WikiInboxNeighbors>
  /**
   * Import one text or Markdown material into Raw and append its inbox item.
   * @param request - material metadata, text and origin.
   * @returns the new inbox item.
   */
  addWikiInboxMaterial(request: WikiInboxMaterialRequest): Promise<InboxItem>
  /**
   * Move one inbox item between processing stages.
   * @param id - the inbox item id.
   * @param stage - the target stage.
   * @returns the updated item.
   */
  setWikiInboxStage(id: string, stage: InboxStage): Promise<InboxItem>
  /**
   * Start a DSH discussion session for one inbox item and mark it `discussing`.
   * @param id - the inbox item id.
   * @returns the updated item and the new session id.
   */
  startWikiInboxDiscussion(id: string): Promise<WikiInboxDiscussion>
  /**
   * Remove one inbox runtime record while keeping its Raw source.
   * @param id - the inbox item id.
   * @returns the removed record and its retained Raw source id.
   */
  removeWikiInboxItem(id: string): Promise<WikiInboxRemoveResult>
}

/** The error message a failed response carries, when it carries one. */
function messageOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined
  const error = (payload as Record<string, unknown>)['error']
  return typeof error === 'string' ? error : undefined
}

/**
 * Build the Client's access to the library routes.
 * @param fetcher - the `fetch` implementation to use.
 * @returns the API the panel calls.
 */
export function createHostApi(fetcher: Fetcher): HostApi {
  async function request(url: string, init: {
    readonly method?: string
    readonly headers?: Record<string, string>
    readonly body?: string
  }): Promise<unknown> {
    const response = await fetcher(url, init)
    const payload = await response.json().catch(() => undefined)
    if (!response.ok) {
      throw new Error(messageOf(payload) ?? `HTTP ${String(response.status)}`)
    }
    return payload
  }
  async function get(url: string): Promise<unknown> {
    return request(url, { headers: { [GUARD_HEADER]: '1' } })
  }
  async function send(url: string, body: unknown): Promise<unknown> {
    return request(url, {
      method: 'POST',
      headers: { [GUARD_HEADER]: '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  async function post(url: string): Promise<unknown> {
    return request(url, {
      method: 'POST',
      headers: { [GUARD_HEADER]: '1', 'content-type': 'application/json' },
      body: '{}',
    })
  }
  return {
    async fetchTree() {
      return parseLibraryTree(await get(TREE_URL))
    },
    async fetchStatus() {
      return parseStatus(await get(STATUS_URL))
    },
    async fetchCard(path) {
      return parseCardDocumentPayload(await get(cardUrl(path)))
    },
    async fetchReport(name) {
      return parseReportDocument(await get(reportUrl(name)))
    },
    async fetchReports() {
      return parseReportList(await get(REPORTS_URL))
    },
    async fetchSearch(query, limit) {
      return parseSearchResult(await get(searchUrl(query, limit)))
    },
    async fetchSearchStatus() {
      return parseSearchStatus(await get(SEARCH_STATUS_URL))
    },
    async rebuildIndex() {
      return parseIndexBuild(await post(INDEX_REBUILD_URL))
    },
    async fetchLint(failOn) {
      return parseLintReport(await get(lintUrl(failOn)))
    },
    async fetchDrafts() {
      return parseDraftList(await get(DRAFTS_URL))
    },
    async fetchDraft(id) {
      return parseDraftView(await get(draftUrl(id)))
    },
    async confirmDraft(id) {
      return parseConfirmResult(await send(DRAFT_CONFIRM_URL, { id }))
    },
    async discardDraft(id) {
      await send(DRAFT_DISCARD_URL, { id })
    },
    async revertDraft(id) {
      return parseRevertResult(await send(DRAFT_REVERT_URL, { id }))
    },
    async deleteCard(path) {
      return parseDeleteResult(await send(CARD_DELETE_URL, { path }))
    },
    async fetchWikiSnapshot() {
      return parseModelSnapshot(await get(WIKI_SNAPSHOT_URL))
    },
    async fetchWikiProposals() {
      return parseWikiProposalList(await get(WIKI_PROPOSALS_URL))
    },
    async fetchWikiProposal(id) {
      return parseWikiProposal(await get(wikiProposalUrl(id)))
    },
    async confirmWikiProposal(id, confirmedAt, decisions, documents) {
      return parseBatchCommitResult(await send(WIKI_PROPOSAL_CONFIRM_URL, {
        id,
        confirmed_at: confirmedAt,
        ...(decisions === undefined ? {} : { decisions }),
        ...(documents === undefined ? {} : { documents }),
      }))
    },
    async rejectWikiProposal(id, decisions) {
      return parseWikiProposalRejected(await send(
        WIKI_PROPOSAL_REJECT_URL,
        decisions === undefined ? { id } : { id, decisions },
      ))
    },
    async fetchWikiTags() {
      return parseWikiTags(await get(WIKI_TAGS_URL))
    },
    async fetchWikiTagCenter() {
      return parseWikiTagCenter(await get(WIKI_TAG_CENTER_URL))
    },
    async createWikiTagMerge(keepTagId, mergeTagId) {
      return parseWikiProposal(await send(WIKI_TAG_MERGE_URL, {
        keep_tag_id: keepTagId,
        merge_tag_id: mergeTagId,
      }))
    },
    async createWikiTagUpdate(tagId, label, aliases) {
      return parseWikiProposal(await send(WIKI_TAG_UPDATE_URL, {
        tag_id: tagId,
        label,
        aliases: [...aliases],
      }))
    },
    async createWikiTagUnmerge(mergeTagId) {
      return parseWikiTagUnmergeResult(await send(WIKI_TAG_UNMERGE_URL, {
        merge_tag_id: mergeTagId,
      }))
    },
    async fetchWikiPages(scope) {
      return parseWikiPages(await get(wikiPagesUrl(scope)))
    },
    async fetchWikiSearch(query, options) {
      return parseWikiSearchResult(await get(wikiSearchUrl(query, options)))
    },
    async fetchWikiDocument(id) {
      return parseWikiDocumentDetail(await get(wikiDocumentUrl(id)))
    },
    async fetchWikiMigration() {
      return parseLegacyMigrationReview(await get(WIKI_MIGRATION_URL))
    },
    async fetchWikiMigrationEntry(contentSha256) {
      return parseLegacyMigrationEntryDetail(await get(wikiMigrationEntryUrl(contentSha256)))
    },
    async fetchWikiMigrationArchive(stream, offset, limit) {
      return parseLegacyMigrationArchivePage(await get(wikiMigrationArchiveUrl(stream, offset, limit)))
    },
    async decideWikiMigration(request) {
      return parseLegacyMigrationDecisionResult(await send(WIKI_MIGRATION_DECIDE_URL, request))
    },
    async reopenWikiMigration(request) {
      return parseLegacyMigrationReopenResult(await send(WIKI_MIGRATION_REOPEN_URL, request))
    },
    async fetchWikiInbox() {
      return parseWikiInboxItems(await get(WIKI_INBOX_URL))
    },
    async fetchWikiInboxItem(id) {
      return parseWikiInboxDetail(await get(wikiInboxItemUrl(id)))
    },
    async fetchWikiInboxNeighbors(id) {
      return parseWikiInboxNeighbors(await get(wikiInboxNeighborsUrl(id)))
    },
    async addWikiInboxMaterial(request) {
      return parseWikiInboxItem(await send(WIKI_INBOX_MATERIAL_URL, request))
    },
    async setWikiInboxStage(id, stage) {
      return parseWikiInboxItem(await send(WIKI_INBOX_STAGE_URL, { id, stage }))
    },
    async startWikiInboxDiscussion(id) {
      return parseWikiInboxDiscussion(await send(WIKI_INBOX_DISCUSS_URL, { id }))
    },
    async removeWikiInboxItem(id) {
      return parseWikiInboxRemoveResult(await send(WIKI_INBOX_REMOVE_URL, { id }))
    },
  }
}
