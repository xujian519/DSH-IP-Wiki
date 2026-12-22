/**
 * Host half of the IP knowledge library.
 *
 * It owns everything the browser half cannot do itself: reading the card library
 * from disk, answering the panel's requests, and running retrieval for both the
 * panel and the agent tools. The library root is a required configuration field,
 * because where a user keeps their knowledge is a deployment decision, not a
 * constant this package may guess.
 *
 * Service access goes through `ctx.get(...)` with the structural types declared
 * below rather than imports from other DSH packages, so this package's runtime
 * carries no dependency on any harness package and cannot break on a version
 * skew.
 * @module dsh-ip-wiki
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolveEmbeddingPlan, type EmbeddingConfig } from './host/embeddings'
import { isAbsoluteRoot } from './host/library'
import { GUIDANCE_NAME, GUIDANCE_ORDER, guidance } from './host/guidance'
import { ROUTE_PREFIX } from './shared/wire'
import { createHandler } from './host/routes'
import { deleteCard } from './host/delete'
import { createSearchService } from './host/search'
import {
  confirmDraft,
  discardDraft,
  listDrafts,
  revertDraft,
  viewDraft,
  type SourcePolicy,
} from './host/drafts'
import { rebuildIndex } from './host/index-file'
import { asTier, readLintReport, type LintTier } from './host/lint'
import { ipWikiTools, type ToolRegistryLike } from './host/tools'
import { ipWikiV1Tools } from './host/wiki-tools'
import * as wikiInbox from './host/wiki-inbox'
import { createInboxDiscussionService, type InboxSessionControllerLike } from './host/wiki-inbox-discussion'
import { createInboxNeighborService } from './host/wiki-inbox-neighbors'
import * as wikiMigration from './host/wiki-migration'
import * as wikiRead from './host/wiki-read'
import * as wikiStore from './host/wiki-store'
import { missingService } from './missing-service'

export { currentSchemaSnapshot } from './host/record-runtime'
export {
  WikiStoreValidationError,
  commitWikiBatch,
  confirmWikiProposal,
  createTagMergeProposal,
  createTagUnmergeProposal,
  createTagUpdateProposal,
  createWikiProposal,
  createWikiProposalFromDraft,
  listWikiProposals,
  readWikiProposal,
  readWikiSnapshot,
  recoverPendingBatchCommits,
  rejectWikiProposal,
  revisionIdFor,
  type BatchCommitResult,
  type BatchDocument,
  type CommitBatchRequest,
  type CommittedDocument,
  type ConfirmWikiProposalRequest,
  type RejectWikiProposalRequest,
  type WikiProposal,
  type WikiProposalChangeDraft,
  type WikiProposalDraft,
  type WikiProposalRequest,
  type WikiStoreIssue,
  type WikiTagMergeRequest,
  type WikiTagUnmergeRequest,
  type WikiTagUpdateRequest,
  type WikiTagUnmergeResult,
  type WikiTagUnmergeSkip,
  type WikiTagUnmergeSkipReason,
} from './host/wiki-store'
export type { BatchDecision, ChangeBatchRecord } from './host/data-model'
export {
  listWikiDocuments,
  readWikiDocument,
  readWikiLibrary,
  searchWikiDocuments,
  wikiRelations,
  wikiTagCenter,
  wikiTagSummaries,
  type WikiDocumentDetail,
  type WikiDocumentRecord,
  type WikiEffectiveScope,
  type WikiLibrary,
  type WikiListRow,
  type WikiMatchField,
  type WikiRecordKind,
  type WikiRecordRef,
  type WikiRelationView,
  type WikiRelations,
  type WikiScope,
  type WikiSearchHit,
  type WikiSearchOptions,
  type WikiSearchResult,
  type WikiTagCenter,
  type WikiTagCenterTag,
  type WikiTagMergeReason,
  type WikiTagMergeSuggestion,
  type WikiTagSummary,
  type WikiMergedTagSummary,
} from './host/wiki-read'
export {
  INBOX_ORIGIN_KINDS,
  INBOX_STAGES,
  MAX_INBOX_MATERIAL_BYTES,
  WikiInboxError,
  importWikiInboxMaterial,
  listRawSourceTexts,
  listWikiInboxItems,
  readWikiInboxItem,
  removeWikiInboxItem,
  setWikiInboxStage,
  type InboxItem,
  type WikiInboxDetail,
  type WikiInboxMaterialRequest,
  type WikiInboxRemoveRequest,
  type WikiInboxRemoveResult,
  type WikiInboxStageRequest,
  type WikiRawSourceText,
} from './host/wiki-inbox'
export {
  INBOX_NEAR_DUPLICATE_COSINE,
  INBOX_NEAR_DUPLICATE_LIMIT,
  createInboxNeighborService,
  type InboxNeighborDeps,
  type InboxNeighborService,
  type WikiInboxNeighbor,
  type WikiInboxNeighbors,
} from './host/wiki-inbox-neighbors'
export {
  INBOX_DISCUSSION_PROMPT_CHARS,
  createInboxDiscussionService,
  inboxDiscussionPrompt,
  type InboxDiscussionDeps,
  type InboxDiscussionService,
  type InboxSessionControllerLike,
  type InboxSessionCreateRequest,
  type InboxSessionPromptPart,
  type InboxSessionPromptRequest,
  type WikiInboxDiscussion,
} from './host/wiki-inbox-discussion'
export {
  WikiMigrationError,
  decideLegacyMigrationEntry,
  exportLegacyMigrationArchive,
  importLegacyMigrationArchive,
  importLegacyMigrationInventory,
  readLegacyMigrationArchivePage,
  readLegacyMigrationEntry,
  readLegacyMigrationReview,
  reopenLegacyMigrationEntry,
  type LegacyMigrationArchiveBrowseRow,
  type LegacyMigrationArchiveExportResult,
  type LegacyMigrationArchiveImportResult,
  type LegacyMigrationArchivePage,
  type LegacyMigrationArchivePageOptions,
  type LegacyMigrationArchiveStream,
  type LegacyMigrationArchiveSummary,
  type LegacyMigrationDecision,
  type LegacyMigrationDecisionRequest,
  type LegacyMigrationDecisionResult,
  type LegacyMigrationDestination,
  type LegacyMigrationEntryDetail,
  type LegacyMigrationEntrySummary,
  type LegacyMigrationFileLinkSummary,
  type LegacyMigrationImportResult,
  type LegacyMigrationReopenRequest,
  type LegacyMigrationReopenResult,
  type LegacyMigrationReview,
  type LegacyMigrationSourceGroup,
  type LegacyMigrationTagGroup,
  type StoredLegacyMigrationInventory,
} from './host/wiki-migration'

/** Plugin name, as the Loader entry and diagnostics spell it. */
export const name = 'dsh-ip-wiki'

/**
 * Services the host half cannot work without: the routes go on the Web server, the
 * guidance goes into the prompt registry, and the retrieval tools go into the tool
 * registry. Declaring them here also makes the Loader order this plugin after them.
 */
export const inject = ['webServer', 'systemPrompt', 'tools']

/** The row's configuration, as `cordis.patch.yml` may set it. */
export interface Config {
  /**
   * Absolute path of the card library this plugin reads. Required: a guessed
   * default would silently point the panel at the wrong directory.
   */
  readonly libraryRoot?: string
  /**
   * Local embedding and rerank settings. Absent means semantic retrieval is off
   * and search answers from keywords alone.
   */
  readonly embedding?: EmbeddingConfig
  /** Relevance floor for semantic candidates before reranking; defaults to 0.25. */
  readonly minScore?: number
  /**
   * Which models each material class may be sent to. Client material defaults to
   * `local-only`, which makes a draft recording a DSH model fail loudly.
   */
  readonly sourcePolicy?: SourcePolicy
  /** The tier the quality gate fails on; defaults to `warning`. */
  readonly lintFailOn?: LintTier
}

/** One named route as the Web server accepts it. */
interface WebServerLike {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/** The prompt registry slice this plugin contributes to. */
interface SystemPromptLike {
  section(section: { name: string; order: number; text: string; stable?: boolean }): () => void
}

/**
 * Resolve and check the configured library root.
 * @param config - the row's configuration.
 * @returns the absolute library root.
 * @throws {Error} when the field is absent, blank, or not an absolute path.
 */
export function resolveLibraryRoot(config: Config): string {
  const root = config.libraryRoot
  if (root === undefined || root.trim() === '') {
    throw new Error('dsh-ip-wiki: config.libraryRoot is required; set it to the absolute path of the card library')
  }
  if (root !== root.trim() || !isAbsoluteRoot(root)) {
    throw new Error(`dsh-ip-wiki: config.libraryRoot must be an absolute path without surrounding blanks, got ${JSON.stringify(root)}`)
  }
  return root
}

/**
 * Mount the host half.
 * @param ctx - the plugin's Cordis context.
 * @param config - the row's configuration, carrying the library root.
 * @throws {Error} when a required service is missing from the composition, or the
 * configured library root is unusable.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const root = resolveLibraryRoot(config)
  const webServer = ctx.get('webServer') as WebServerLike | undefined
  const systemPrompt = ctx.get('systemPrompt') as SystemPromptLike | undefined
  const tools = ctx.get('tools') as ToolRegistryLike | undefined
  if (webServer === undefined) throw new Error(missingService('webServer'))
  if (systemPrompt === undefined) throw new Error(missingService('systemPrompt'))
  if (tools === undefined) throw new Error(missingService('tools'))
  const embeddingPlan = resolveEmbeddingPlan(config.embedding)
  const search = createSearchService({
    libraryRoot: root,
    plan: embeddingPlan,
    fetchImpl: globalThis.fetch,
    minScore: config.minScore,
  })
  const inboxNeighbors = createInboxNeighborService({
    plan: embeddingPlan,
    fetchImpl: globalThis.fetch,
  })
  const inboxDiscussion = createInboxDiscussionService({
    sessionController: () => ctx.get('sessionController') as InboxSessionControllerLike | undefined,
  })
  // Warm the vector cache while nothing is waiting on it. The whole corpus takes about
  // 110 s to embed, so a start that leaves it to the first search makes that search
  // answer from keywords. The disposer stops the run before its next batch.
  ctx.effect(
    () => search.warm(),
    'dsh-ip-wiki: vector warmup',
  )
  ctx.effect(
    () => webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: createHandler({
        libraryRoot: root,
        search: (query, limit) => search.search(query, limit),
        searchStatus: () => search.describe(),
        lint: (failOn) => readLintReport(root, failOn),
        rebuildIndex: () => rebuildIndex(root),
        drafts: {
          list: () => listDrafts(root),
          view: (id) => viewDraft(root, id),
          confirm: (id) => confirmDraft(root, id),
          discard: (id) => discardDraft(root, id),
          revert: (id) => revertDraft(root, id),
        },
        deleteCard: (path) => deleteCard(root, path),
        wiki: {
          snapshot: () => wikiStore.readWikiSnapshot(root),
          listProposals: () => wikiStore.listWikiProposals(root),
          readProposal: (id) => wikiStore.readWikiProposal(root, id),
          createProposal: (request) => wikiStore.createWikiProposal(root, request),
          confirmProposal: (id, request) => wikiStore.confirmWikiProposal(root, id, request),
          rejectProposal: (id, request) => wikiStore.rejectWikiProposal(root, id, request),
          tags: async () => wikiRead.wikiTagSummaries((await wikiRead.readWikiLibrary(root)).snapshot),
          tagCenter: async () => wikiRead.wikiTagCenter(await wikiRead.readWikiLibrary(root)),
          createTagMerge: (request) => wikiStore.createTagMergeProposal(root, request),
          createTagUpdate: (request) => wikiStore.createTagUpdateProposal(root, request),
          createTagUnmerge: (request) => wikiStore.createTagUnmergeProposal(root, request),
          pages: async (scope) => wikiRead.listWikiDocuments(await wikiRead.readWikiLibrary(root), scope),
          search: async (query, options) => wikiRead.searchWikiDocuments(await wikiRead.readWikiLibrary(root), query, options),
          document: async (id) => wikiRead.readWikiDocument(await wikiRead.readWikiLibrary(root), id),
          migration: () => wikiMigration.readLegacyMigrationReview(root),
          migrationEntry: (sha) => wikiMigration.readLegacyMigrationEntry(root, sha),
          migrationArchive: (stream, options) => wikiMigration.readLegacyMigrationArchivePage(root, stream, options),
          decideMigration: (request) => wikiMigration.decideLegacyMigrationEntry(root, request),
          reopenMigration: (request) => wikiMigration.reopenLegacyMigrationEntry(root, request),
          inbox: () => wikiInbox.listWikiInboxItems(root),
          inboxItem: (id) => wikiInbox.readWikiInboxItem(root, id),
          inboxNeighbors: (id) => inboxNeighbors.check(root, id),
          discussInbox: (id) => inboxDiscussion.start(root, id),
          importInbox: (request) => wikiInbox.importWikiInboxMaterial(root, request),
          setInboxStage: (request) => wikiInbox.setWikiInboxStage(root, request),
          removeInbox: (request) => wikiInbox.removeWikiInboxItem(root, request),
        },
      }),
    }),
    'dsh-ip-wiki: library routes',
  )
  ctx.effect(
    () => {
      const failOn = asTier(config.lintFailOn, 'warning')
      const disposers = [
        ...ipWikiTools({ libraryRoot: root, search, sourcePolicy: config.sourcePolicy, lintFailOn: failOn }),
        ...ipWikiV1Tools({ libraryRoot: root }),
      ].map(tool => tools.register(tool))
      return () => { for (const dispose of disposers) dispose() }
    },
    'dsh-ip-wiki: retrieval tools',
  )
  ctx.effect(
    () => systemPrompt.section({
      name: GUIDANCE_NAME,
      order: GUIDANCE_ORDER,
      text: guidance(root),
      stable: true,
    }),
    'dsh-ip-wiki: guidance',
  )
}
