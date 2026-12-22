/**
 * Parsing the library payloads at the wire boundary.
 *
 * The Client receives JSON, so it validates what it dereferences instead of
 * asserting a type onto it: every field the panel renders is read into a typed
 * value or replaced by a documented empty one, and a payload missing its
 * discriminant fails with a message naming the offending part rather than
 * rendering blank panes. The field names are this package's own Host route's, so
 * the parser reads the camelCase wire form and does not carry aliases.
 * @module dsh-ip-wiki/shared/parse
 */
import type { CardDraft, ConfirmResult, DraftKind, DraftView, RevertResult } from '../host/drafts'
import type {
  BatchDecision,
  ChangeBatchChange,
  ChangeBatchRecord,
  EvidenceLocator,
  EvidenceRecord,
  ExtractedTextRecord,
  KnowledgePageRecord,
  MigrationRecord,
  ModelSnapshot,
  PageStatus,
  RelationRecord,
  ScopeRecord,
  SourceAssetRecord,
  SourceManifestRecord,
  SourceOriginRecord,
  SourceSummaryRecord,
  TagCatalogRecord,
  TagRecord,
} from '../host/data-model'
import type { LintFinding, LintReport, LintTier } from '../host/lint'
import type {
  LegacyCardRecord,
  LegacyFileLinkCheck,
  LegacyFileLinkCheckStatus,
  LegacyMigrationEntry,
  LegacyMigrationEntryOriginal,
  LegacyMigrationWarning,
  LegacyRecallUsage,
} from '../host/legacy-migration'
import type {
  InboxItem,
  WikiInboxDetail,
  WikiInboxRemoveResult,
} from '../host/wiki-inbox'
import type { WikiInboxDiscussion } from '../host/wiki-inbox-discussion'
import type {
  WikiInboxNeighbor,
  WikiInboxNeighbors,
} from '../host/wiki-inbox-neighbors'
import type {
  LegacyMigrationArchiveBrowseRow,
  LegacyMigrationArchivePage,
  LegacyMigrationArchiveSummary,
  LegacyMigrationDecision,
  LegacyMigrationDecisionResult,
  LegacyMigrationEntryDetail,
  LegacyMigrationEntrySummary,
  LegacyMigrationFileLinkSummary,
  LegacyMigrationReopenResult,
  LegacyMigrationReview,
  LegacyMigrationSourceGroup,
  LegacyMigrationTagGroup,
} from '../host/wiki-migration'
import type {
  WikiDocumentDetail,
  WikiEffectiveScope,
  WikiListRow,
  WikiMatchField,
  WikiRecordRef,
  WikiRelationView,
  WikiRelations,
  WikiMergedTagSummary,
  WikiSearchHit,
  WikiSearchResult,
  WikiTagCenter,
  WikiTagCenterTag,
  WikiTagMergeReason,
  WikiTagMergeSuggestion,
  WikiTagSummary,
} from '../host/wiki-read'
import type {
  BatchCommitResult,
  BatchDocument,
  CommittedDocument,
  WikiProposal,
  WikiTagUnmergeResult,
  WikiTagUnmergeSkip,
  WikiTagUnmergeSkipReason,
} from '../host/wiki-store'
import type {
  CardDocument,
  CardGroup,
  CardStatus,
  CardSummary,
  CardType,
  CardTypeBranch,
  DeleteResult,
  IndexBuild,
  IndexDrift,
  LibraryCounts,
  LibraryStatus,
  LibraryTree,
  ReportDocument,
  ReviewCard,
  SearchHit,
  SearchMode,
  SearchResult,
  SearchStatus,
} from './card'
import { asCardStatus, asCardType } from './card'
import type { DiffLine } from './diff'

/** Read one value as an object, or fail naming what was expected. */
function objectOf(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`dsh-ip-wiki: ${what} is not an object`)
  }
  return value as Record<string, unknown>
}

/** Read a value as text, or `undefined`. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** Read a value as text, falling back to `''`. */
function textOr(value: unknown): string {
  return textOf(value) ?? ''
}

/** Read a value as a number, or `undefined`. */
function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Read a value as an array, or `[]`. */
function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** Read a value as a list of text items. */
function textsOf(value: unknown): string[] {
  return arrayOf(value).filter((item): item is string => typeof item === 'string')
}

/** Read a label-to-count map; counts are display-only, so a non-object reads as empty. */
function countsOf(value: unknown): Record<string, number> {
  const counts: Record<string, number> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return counts
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const count = numberOf(item)
    if (count !== undefined) counts[key] = count
  }
  return counts
}

/** Read the lifecycle status, defaulting to `draft` as the Host does. */
function statusOf(value: unknown): CardStatus {
  return asCardStatus(textOf(value))
}

/** Read the index-drift verdict. */
function driftOf(value: unknown): IndexDrift {
  switch (textOf(value) ?? '') {
    case 'none':
      return 'none'
    case 'missing':
      return 'missing'
    case 'count-mismatch':
      return 'count-mismatch'
    case 'unreadable':
      return 'unreadable'
    default:
      return 'unreadable'
  }
}

/** Read the card kind, failing when the payload names none the panel can render. */
function typeOf(value: unknown, path: string): CardType {
  const type = asCardType(textOf(value))
  if (type === undefined) throw new Error(`dsh-ip-wiki: card ${path} carries no known type`)
  return type
}

/**
 * Read one card summary.
 * @param value - the payload's summary object.
 * @returns the summary.
 * @throws {Error} when the object carries no known card kind.
 */
export function parseCardSummary(value: unknown): CardSummary {
  const item = objectOf(value, 'card')
  const path = textOr(item['path'])
  return {
    id: textOr(item['id']),
    type: typeOf(item['type'], path),
    title: textOr(item['title']),
    domainL1: textOr(item['domainL1']),
    domainL2: textOr(item['domainL2']),
    concept: textOr(item['concept']),
    status: statusOf(item['status']),
    confidence: numberOf(item['confidence']),
    quality: numberOf(item['quality']),
    path,
    relatedCount: numberOf(item['relatedCount']) ?? 0,
  }
}

/**
 * Read one review-queue entry.
 * @param value - the payload's entry object.
 * @returns the entry, which always carries the confidence that queued it.
 * @throws {Error} when the entry carries no known kind, or no confidence.
 */
export function parseReviewCard(value: unknown): ReviewCard {
  const summary = parseCardSummary(value)
  if (summary.confidence === undefined) {
    throw new Error(`dsh-ip-wiki: review entry ${summary.path} carries no confidence`)
  }
  return { ...summary, confidence: summary.confidence }
}

/** Read the status strip. */
export function parseStatus(value: unknown): LibraryStatus {
  const item = objectOf(value, 'status')
  return {
    root: textOr(item['root']),
    exists: item['exists'] === true,
    counts: parseCounts(item['counts']),
    indexGeneratedAt: textOf(item['indexGeneratedAt']),
    indexTotalCards: numberOf(item['indexTotalCards']),
    indexDrift: driftOf(item['indexDrift']),
    reports: textsOf(item['reports']),
    needsReview: arrayOf(item['needsReview']).map(parseReviewCard),
    problem: textOr(item['problem']),
  }
}

/** Read one tree group. */
function parseGroup(value: unknown, fallbackKey: string): CardGroup {
  const item = objectOf(value, 'group')
  return {
    key: textOr(item['key']) || fallbackKey,
    label: textOr(item['label']) || fallbackKey,
    cards: arrayOf(item['cards']).map(parseCardSummary),
  }
}

/** Read one card-kind branch. */
function parseBranch(value: unknown): CardTypeBranch {
  const item = objectOf(value, 'branch')
  const type = typeOf(item['type'], 'branch')
  const groups = arrayOf(item['groups'])
    .map((group, index) => parseGroup(group, `${type}#${String(index)}`))
  return {
    type,
    label: textOr(item['label']) || type,
    groups,
    total: numberOf(item['total']) ?? groups.reduce((sum, group) => sum + group.cards.length, 0),
  }
}

/** Read the counts block; counts are display-only, so an absent one reads as zeros. */
function parseCounts(value: unknown): LibraryCounts {
  const item = typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  return {
    total: numberOf(item['total']) ?? 0,
    byType: countsOf(item['byType']),
    byDomain: countsOf(item['byDomain']),
    byStatus: countsOf(item['byStatus']),
  }
}

/**
 * Read the tree payload.
 * @param value - the parsed JSON body.
 * @returns the status strip and branches.
 * @throws {Error} when the payload is not an object or carries no status.
 */
export function parseLibraryTree(value: unknown): LibraryTree {
  const item = objectOf(value, 'tree')
  return {
    status: parseStatus(item['status']),
    branches: arrayOf(item['branches']).map(parseBranch),
  }
}

/**
 * Read the card payload.
 * @param value - the parsed JSON body.
 * @returns the card document.
 * @throws {Error} when the payload is not an object or carries no known card kind.
 */
export function parseCardDocumentPayload(value: unknown): CardDocument {
  const item = objectOf(value, 'card document')
  return {
    ...parseCardSummary(value),
    body: textOr(item['body']),
    lawRefs: textsOf(item['lawRefs']),
    relatedConcepts: textsOf(item['relatedConcepts']),
    wikiLinks: textsOf(item['wikiLinks']),
    jurisdiction: textOr(item['jurisdiction']),
    fromId: textOr(item['fromId']),
    supersededBy: textOr(item['supersededBy']),
    sourcePath: textOr(item['sourcePath']),
    needsReview: item['needsReview'] === true,
  }
}

/**
 * Read one search hit.
 * @param value - the payload's hit object.
 * @returns the hit.
 * @throws {Error} when the hit carries no known card kind.
 */
export function parseSearchHit(value: unknown): SearchHit {
  const item = objectOf(value, 'search hit')
  const path = textOr(item['path'])
  return {
    path,
    title: textOr(item['title']),
    type: typeOf(item['type'], path),
    domainL2: textOr(item['domainL2']),
    concept: textOr(item['concept']),
    lawRefs: textsOf(item['lawRefs']),
    sourcePath: textOr(item['sourcePath']),
    status: statusOf(item['status']),
    score: numberOf(item['score']) ?? 0,
    matched: arrayOf(item['matched']).filter(isSearchMode),
    snippet: textOr(item['snippet']),
  }
}

/** Read one value as a retrieval stage name. */
function isSearchMode(value: unknown): value is SearchMode {
  return value === 'keyword' || value === 'vector' || value === 'rerank'
}

/**
 * Read the search payload.
 * @param value - the parsed JSON body.
 * @returns the hits and the stage that ordered them.
 * @throws {Error} when the payload is not an object or names no known stage.
 */
export function parseSearchResult(value: unknown): SearchResult {
  const item = objectOf(value, 'search result')
  const stage = textOf(item['mode'])
  if (stage !== 'keyword' && stage !== 'vector' && stage !== 'rerank') {
    throw new Error(`dsh-ip-wiki: search result names no known stage: ${String(stage)}`)
  }
  return {
    query: textOr(item['query']),
    mode: stage,
    degraded: textOr(item['degraded']),
    scanned: numberOf(item['scanned']) ?? 0,
    deprecated: numberOf(item['deprecated']) ?? 0,
    duplicates: numberOf(item['duplicates']) ?? 0,
    hits: arrayOf(item['hits']).map(parseSearchHit),
  }
}

/**
 * Read the retrieval-status payload.
 * @param value - the parsed JSON body.
 * @returns the availability and its reason.
 * @throws {Error} when the payload is not an object.
 */
export function parseSearchStatus(value: unknown): SearchStatus {
  const item = objectOf(value, 'search status')
  return {
    semantic: item['semantic'] === true,
    reason: textOr(item['reason']),
    embedModel: textOr(item['embedModel']),
    warmed: numberOf(item['warmed']) ?? 0,
    total: numberOf(item['total']) ?? 0,
  }
}

/** Read one draft kind off the wire, defaulting to a plain card draft. */
function draftKindOf(value: string | undefined): DraftKind {
  return value === 'merge' || value === 'status' ? value : 'card'
}

/** Read one stored draft. */
export function parseCardDraft(value: unknown): CardDraft {
  const item = objectOf(value, 'draft')
  const status = textOf(item['status'])
  return {
    id: textOr(item['id']),
    kind: draftKindOf(textOf(item['kind'])),
    target: textOr(item['target']),
    type: typeOf(item['type'], textOr(item['target'])),
    title: textOr(item['title']),
    content: textOr(item['content']),
    supersedes: textsOf(item['supersedes']),
    classification: textOf(item['classification']) === 'client-material' ? 'client-material' : 'public',
    generatedBy: textOf(item['generatedBy']) === 'dsh-model'
      ? 'dsh-model'
      : textOf(item['generatedBy']) === 'local-model' ? 'local-model' : 'human',
    policy: textOf(item['policy']) === 'local-only' ? 'local-only' : 'dsh-model-allowed',
    sourceRef: textOr(item['sourceRef']),
    note: textOr(item['note']),
    createdAt: textOr(item['createdAt']),
    status: status === 'confirmed' || status === 'discarded' ? status : 'pending',
    confirmedAt: textOf(item['confirmedAt']),
    revertedAt: textOf(item['revertedAt']),
  }
}

/** Read one difference line. */
function parseDiffLine(value: unknown): DiffLine {
  const item = objectOf(value, 'diff line')
  const kind = textOf(item['kind'])
  return {
    kind: kind === 'added' || kind === 'removed' ? kind : 'same',
    text: textOr(item['text']),
  }
}

/**
 * Read one draft with its difference.
 * @param value - the parsed JSON body.
 * @returns the view.
 * @throws {Error} when the payload is not an object.
 */
export function parseDraftView(value: unknown): DraftView {
  const item = objectOf(value, 'draft view')
  // Counts are display-only, so an absent block reads as zeros, as the tree's does.
  const counts = typeof item['counts'] === 'object' && item['counts'] !== null && !Array.isArray(item['counts'])
    ? item['counts'] as Record<string, unknown>
    : {}
  return {
    draft: parseCardDraft(item['draft']),
    diff: arrayOf(item['diff']).map(parseDiffLine),
    counts: { added: numberOf(counts['added']) ?? 0, removed: numberOf(counts['removed']) ?? 0 },
    existing: item['existing'] === true,
  }
}

/**
 * Read the pending-drafts payload.
 * @param value - the parsed JSON body.
 * @returns the drafts.
 * @throws {Error} when the payload is not an object.
 */
export function parseDraftList(value: unknown): CardDraft[] {
  return arrayOf(objectOf(value, 'drafts')['drafts']).map(parseCardDraft)
}

/**
 * Read the confirm payload.
 * @param value - the parsed JSON body.
 * @returns where the card landed and what the write did.
 * @throws {Error} when the payload is not an object.
 */
export function parseConfirmResult(value: unknown): ConfirmResult {
  const item = objectOf(value, 'confirm')
  const action = textOf(item['action'])
  return {
    path: textOr(item['path']),
    action: action === 'replaced' ? 'replaced' : 'created',
    backup: textOf(item['backup']),
    deprecated: textsOf(item['deprecated']),
  }
}

/**
 * Read the revert payload.
 * @param value - the parsed JSON body.
 * @returns the card the revert touched and what it did.
 * @throws {Error} when the payload is not an object.
 */
export function parseRevertResult(value: unknown): RevertResult {
  const item = objectOf(value, 'revert')
  const action = textOf(item['action'])
  return {
    path: textOr(item['path']),
    action: action === 'restored' ? 'restored' : 'deleted',
    restored: textsOf(item['restored']),
  }
}

/**
 * Read the delete payload.
 * @param value - the parsed JSON body.
 * @returns the card that went, the cards that lost a reference, and the new count.
 * @throws {Error} when the payload is not an object or names no card.
 */
export function parseDeleteResult(value: unknown): DeleteResult {
  const item = objectOf(value, 'delete')
  const path = textOf(item['path'])
  if (path === undefined || path === '') throw new Error('delete payload carries no path')
  return {
    path,
    title: textOr(item['title']),
    stripped: textsOf(item['stripped']),
    totalCards: numberOf(item['totalCards']) ?? 0,
  }
}

/** Read one tier name, defaulting to the least serious. */
function tierOf(value: unknown): LintTier {
  switch (textOf(value) ?? '') {
    case 'critical':
      return 'critical'
    case 'warning':
      return 'warning'
    default:
      return 'suggestion'
  }
}

/**
 * Read the result of an index rebuild.
 * @param value - the parsed JSON body.
 * @returns the counts the panel needs.
 * @throws {Error} when the payload is not an object.
 */
export function parseIndexBuild(value: unknown): IndexBuild {
  const item = objectOf(value, 'index build')
  return {
    totalCards: numberOf(item['totalCards']) ?? 0,
    byType: countsOf(item['byType']),
    byDomain: countsOf(item['byDomain']),
    backup: textOr(item['backup']),
  }
}

/**
 * Read the quality-gate report.
 * @param value - the parsed JSON body.
 * @returns the report.
 * @throws {Error} when the payload is not an object.
 */
export function parseLintReport(value: unknown): LintReport {
  const item = objectOf(value, 'lint report')
  const counts = typeof item['counts'] === 'object' && item['counts'] !== null && !Array.isArray(item['counts'])
    ? item['counts'] as Record<string, unknown>
    : {}
  const findings: LintFinding[] = arrayOf(item['findings']).map((entry) => {
    const finding = objectOf(entry, 'lint finding')
    return {
      tier: tierOf(finding['tier']),
      code: textOr(finding['code']),
      message: textOr(finding['message']),
      path: textOr(finding['path']),
    }
  })
  return {
    scanned: numberOf(item['scanned']) ?? 0,
    findings,
    counts: {
      critical: numberOf(counts['critical']) ?? 0,
      warning: numberOf(counts['warning']) ?? 0,
      suggestion: numberOf(counts['suggestion']) ?? 0,
    },
    failOn: tierOf(item['failOn']),
    verdict: textOf(item['verdict']) === 'fail' ? 'fail' : 'pass',
  }
}

/**
 * Read the report payload.
 * @param value - the parsed JSON body.
 * @returns the report.
 * @throws {Error} when the payload is not an object.
 */
export function parseReportDocument(value: unknown): ReportDocument {
  const item = objectOf(value, 'report')
  return { name: textOr(item['name']), text: textOr(item['text']) }
}

/**
 * Read the reports-list payload.
 * @param value - the parsed JSON body.
 * @returns the file names.
 * @throws {Error} when the payload is not an object.
 */
export function parseReportList(value: unknown): string[] {
  return textsOf(objectOf(value, 'reports')['reports'])
}

const CONFIDENTIALITY_VALUES = ['public', 'internal', 'confidential'] as const
const PAGE_STATUS_VALUES = ['draft', 'available', 'needs_review', 'superseded', 'archived'] as const
const SOURCE_TYPE_VALUES = [
  'article', 'judgment', 'decision', 'statute', 'guideline', 'review', 'note', 'webpage', 'other',
] as const
const EVIDENCE_ROLE_VALUES = ['supports', 'contradicts', 'limits', 'context'] as const
const RELATION_TYPE_VALUES = ['contradicts', 'limits', 'supersedes', 'related'] as const
const RELATION_STATE_VALUES = ['open', 'resolved'] as const
const ORIGIN_KIND_VALUES = ['file', 'url', 'clip', 'review_export'] as const
const TAG_STATUS_VALUES = ['active', 'merged'] as const
const BATCH_STATUS_VALUES = ['pending', 'committed', 'rejected', 'reverted'] as const
const BATCH_KIND_VALUES = ['ingest', 'lint', 'migration', 'manual', 'rollback'] as const
const CHANGE_ACTION_VALUES = [
  'create', 'update', 'merge', 'retitle', 'archive', 'relation_change', 'tag_change', 'tag_catalog_change',
] as const
const CHANGE_RISK_VALUES = ['key', 'low'] as const
const DECISION_VALUES = ['accepted', 'modified', 'rejected'] as const
const RECORD_KIND_VALUES = ['knowledge_page', 'source_summary'] as const
const MATCH_FIELD_VALUES = ['title', 'alias', 'body', 'evidence'] as const
const TAG_MERGE_REASON_VALUES = ['label_contains', 'alias_match'] as const
const LEGACY_FLAG_VALUES = [
  'duplicate_content', 'same_title_different_content', 'missing_source_file', 'case_bound', 'superseded', 'time_bounded',
] as const
const LEGACY_FILE_LINK_STATUS_VALUES = ['present', 'missing'] as const
const LEGACY_FILE_LINK_CHECK_STATUS_VALUES: readonly LegacyFileLinkCheckStatus[] = [
  'ok', 'missing', 'unreadable', 'not-file', 'too-large', 'binary', 'invalid-path',
]
const LEGACY_WARNING_CODE_VALUES = ['invalid-tags', 'invalid-usage', 'invalid-card'] as const
const LEGACY_REVIEW_STATE_VALUES = ['pending'] as const
const LEGACY_MIGRATION_ARCHIVE_STREAM_VALUES = ['drafts', 'recall_logs', 'task_memories'] as const
const MIGRATION_DESTINATION_VALUES = ['independent', 'merge', 'history', 'defer'] as const
const INBOX_STAGE_VALUES = ['received', 'discussing'] as const

/** Read one enum value, failing when the payload names none this Client knows. */
function oneOfValue<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value === 'string') {
    for (const candidate of allowed) {
      if (candidate === value) return candidate
    }
  }
  throw new Error(`dsh-ip-wiki: ${what} carries no known value: ${String(value)}`)
}

/** Read one enum value, dropping an absent or unknown one. */
function optionalOneOfValue<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== 'string') return undefined
  return allowed.find(candidate => candidate === value)
}

/** Read a required identifier or title, failing when it is missing. */
function requiredText(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`dsh-ip-wiki: ${what} is missing`)
  return value
}

/** Read an optional list of text items; a non-array reads as absent. */
function optionalTexts(value: unknown): string[] | undefined {
  return Array.isArray(value) ? textsOf(value) : undefined
}

/** Read an optional nullable text field. */
function nullableText(value: unknown): string | null | undefined {
  if (value === null) return null
  return textOf(value)
}

/** Read a hash that is either a string or explicitly null. */
function shaOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Keep an optional object key only when the value is present. */
function optionalField<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  if (value === undefined) return {}
  return { [key]: value } as Record<K, V>
}

/** Parse an optional nested value, leaving an absent key absent. */
function optionalParsed<T>(value: unknown, parse: (value: unknown) => T): T | undefined {
  return value === undefined ? undefined : parse(value)
}

/** Parse an optional array, leaving an absent key absent. */
function optionalArray<T>(value: unknown, parse: (entry: unknown, index: number) => T): T[] | undefined {
  return value === undefined ? undefined : arrayOf(value).map(parse)
}

function parseScope(value: unknown, what: string): ScopeRecord {
  const item = objectOf(value, `${what} scope`)
  return {
    jurisdictions: textsOf(item['jurisdictions']),
    procedures: textsOf(item['procedures']),
    ...optionalField('effective_from', nullableText(item['effective_from'])),
    ...optionalField('effective_to', nullableText(item['effective_to'])),
    ...optionalField('uncertainty', textOf(item['uncertainty'])),
  }
}

function parseEvidenceLocator(value: unknown, what: string): EvidenceLocator {
  const item = objectOf(value, `${what} locator`)
  return {
    ...optionalField('page', numberOf(item['page'])),
    ...optionalField('section', textOf(item['section'])),
    ...optionalField('paragraph', numberOf(item['paragraph'])),
    ...optionalField('start_char', numberOf(item['start_char'])),
    ...optionalField('end_char', numberOf(item['end_char'])),
    ...optionalField('web_anchor', textOf(item['web_anchor'])),
  }
}

function parseEvidence(value: unknown, what: string): EvidenceRecord {
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    source_id: requiredText(item['source_id'], `${what} source_id`),
    role: oneOfValue(item['role'], EVIDENCE_ROLE_VALUES, `${what} role`),
    quote: requiredText(item['quote'], `${what} quote`),
    quote_sha256: textOr(item['quote_sha256']),
    locator: parseEvidenceLocator(item['locator'], what),
    ...optionalField('source_description', textOf(item['source_description'])),
  }
}

function parseRelation(value: unknown, what: string): RelationRecord {
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    type: oneOfValue(item['type'], RELATION_TYPE_VALUES, `${what} type`),
    target_id: requiredText(item['target_id'], `${what} target_id`),
    ...optionalField('rationale', textOf(item['rationale'])),
    ...optionalField('evidence_refs', optionalTexts(item['evidence_refs'])),
    ...optionalField('state', optionalOneOfValue(item['state'], RELATION_STATE_VALUES)),
    ...optionalField('resolution_note', textOf(item['resolution_note'])),
  }
}

function parseMigration(value: unknown): MigrationRecord {
  const item = objectOf(value, 'wiki migration')
  return {
    system: textOr(item['system']),
    source_batch: textOr(item['source_batch']),
    original_records: arrayOf(item['original_records']).map((entry) => {
      const original = objectOf(entry, 'migration original record')
      return {
        database: textOr(original['database']),
        kind: textOr(original['kind']),
        ...optionalField('original_id', textOf(original['original_id'])),
        tags: textsOf(original['tags']),
      }
    }),
    imported_at: textOr(item['imported_at']),
  }
}

function parseTagRecord(value: unknown, what: string): TagRecord {
  const item = objectOf(value, what)
  const base = {
    id: requiredText(item['id'], `${what} id`),
    label: requiredText(item['label'], `${what} label`),
    ...optionalField('aliases', optionalTexts(item['aliases'])),
  }
  const status = oneOfValue(item['status'], TAG_STATUS_VALUES, `${what} status`)
  if (status === 'merged') {
    return {
      ...base,
      status,
      merged_into: requiredText(item['merged_into'], `${what} merged_into`),
      merged_at: textOr(item['merged_at']),
    }
  }
  return { ...base, status, created_at: textOr(item['created_at']) }
}

function parseTagCatalog(value: unknown): TagCatalogRecord {
  const item = objectOf(value, 'tag catalog')
  return {
    schema_version: 1,
    tags: arrayOf(item['tags']).map((entry, index) => parseTagRecord(entry, `tag[${String(index)}]`)),
  }
}

function knowledgePageOf(value: unknown, what: string): KnowledgePageRecord {
  const item = objectOf(value, what)
  return {
    schema_version: 1,
    id: requiredText(item['id'], `${what} id`),
    record_type: oneOfValue(item['record_type'], ['knowledge_page'] as const, `${what} record_type`),
    title: requiredText(item['title'], `${what} title`),
    ...optionalField('aliases', optionalTexts(item['aliases'])),
    status: oneOfValue(item['status'], PAGE_STATUS_VALUES, `${what} status`),
    confidentiality: oneOfValue(item['confidentiality'], CONFIDENTIALITY_VALUES, `${what} confidentiality`),
    scope: parseScope(item['scope'], what),
    ...optionalField('tags', optionalTexts(item['tags'])),
    evidence: arrayOf(item['evidence']).map((entry, evidenceIndex) => (
      parseEvidence(entry, `${what} evidence[${String(evidenceIndex)}]`)
    )),
    ...optionalField(
      'relations',
      optionalArray(item['relations'], (entry, relationIndex) => (
        parseRelation(entry, `${what} relations[${String(relationIndex)}]`)
      )),
    ),
    created_at: textOr(item['created_at']),
    updated_at: textOr(item['updated_at']),
    ...optionalField('migration', optionalParsed(item['migration'], parseMigration)),
  }
}

function parseKnowledgePage(value: unknown, index: number): KnowledgePageRecord {
  return knowledgePageOf(value, `wiki page[${String(index)}]`)
}

function sourceSummaryOf(value: unknown, what: string): SourceSummaryRecord {
  const item = objectOf(value, what)
  return {
    schema_version: 1,
    id: requiredText(item['id'], `${what} id`),
    record_type: oneOfValue(item['record_type'], ['source_summary'] as const, `${what} record_type`),
    title: requiredText(item['title'], `${what} title`),
    ...optionalField('aliases', optionalTexts(item['aliases'])),
    status: oneOfValue(item['status'], PAGE_STATUS_VALUES, `${what} status`),
    confidentiality: oneOfValue(item['confidentiality'], CONFIDENTIALITY_VALUES, `${what} confidentiality`),
    source_id: requiredText(item['source_id'], `${what} source_id`),
    ...optionalField('scope', optionalParsed(item['scope'], scope => parseScope(scope, what))),
    ...optionalField('tags', optionalTexts(item['tags'])),
    evidence: arrayOf(item['evidence']).map((entry, evidenceIndex) => (
      parseEvidence(entry, `${what} evidence[${String(evidenceIndex)}]`)
    )),
    ...optionalField(
      'relations',
      optionalArray(item['relations'], (entry, relationIndex) => (
        parseRelation(entry, `${what} relations[${String(relationIndex)}]`)
      )),
    ),
    created_at: textOr(item['created_at']),
    updated_at: textOr(item['updated_at']),
    ...optionalField('migration', optionalParsed(item['migration'], parseMigration)),
  }
}

function parseSourceSummary(value: unknown, index: number): SourceSummaryRecord {
  return sourceSummaryOf(value, `wiki summary[${String(index)}]`)
}

function parseSourceAsset(value: unknown, what: string): SourceAssetRecord {
  const item = objectOf(value, what)
  return {
    asset_id: requiredText(item['asset_id'], `${what} asset_id`),
    path: requiredText(item['path'], `${what} path`),
    media_type: textOr(item['media_type']),
    bytes: numberOf(item['bytes']) ?? 0,
    sha256: textOr(item['sha256']),
  }
}

function parseExtractedText(value: unknown, what: string): ExtractedTextRecord {
  const item = objectOf(value, what)
  return {
    path: requiredText(item['path'], `${what} path`),
    extractor: textOr(item['extractor']),
    extractor_version: textOr(item['extractor_version']),
  }
}

function parseOrigin(value: unknown, what: string): SourceOriginRecord {
  const item = objectOf(value, `${what} origin`)
  return {
    kind: oneOfValue(item['kind'], ORIGIN_KIND_VALUES, `${what} origin kind`),
    ...optionalField('supplied_name', textOf(item['supplied_name'])),
    ...optionalField('url', textOf(item['url'])),
    ...optionalField('original_ref', textOf(item['original_ref'])),
    ...optionalField('accessed_at', textOf(item['accessed_at'])),
  }
}

function parseSourceManifest(value: unknown, index: number): SourceManifestRecord {
  const what = `source manifest[${String(index)}]`
  const item = objectOf(value, what)
  return {
    schema_version: 1,
    id: requiredText(item['id'], `${what} id`),
    source_type: oneOfValue(item['source_type'], SOURCE_TYPE_VALUES, `${what} source_type`),
    title: requiredText(item['title'], `${what} title`),
    captured_at: textOr(item['captured_at']),
    ...optionalField('published_at', nullableText(item['published_at'])),
    ...optionalField('issuer', textOf(item['issuer'])),
    ...optionalField('jurisdiction', textOf(item['jurisdiction'])),
    confidentiality: oneOfValue(item['confidentiality'], CONFIDENTIALITY_VALUES, `${what} confidentiality`),
    origin: parseOrigin(item['origin'], what),
    ...optionalField('capture_note', textOf(item['capture_note'])),
    files: arrayOf(item['files']).map((entry, fileIndex) => (
      parseSourceAsset(entry, `${what} files[${String(fileIndex)}]`)
    )),
    ...optionalField(
      'extracted_text',
      optionalArray(item['extracted_text'], (entry, textIndex) => (
        parseExtractedText(entry, `${what} extracted_text[${String(textIndex)}]`)
      )),
    ),
    ...optionalField('version_of', textOf(item['version_of'])),
  }
}

function parseChange(value: unknown, what: string): ChangeBatchChange {
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    action: oneOfValue(item['action'], CHANGE_ACTION_VALUES, `${what} action`),
    target_id: requiredText(item['target_id'], `${what} target_id`),
    risk: oneOfValue(item['risk'], CHANGE_RISK_VALUES, `${what} risk`),
    before_sha256: shaOrNull(item['before_sha256']),
    after_sha256: textOr(item['after_sha256']),
    reason: textOr(item['reason']),
  }
}

function parseDecision(value: unknown, what: string): BatchDecision {
  const item = objectOf(value, what)
  return {
    change_id: requiredText(item['change_id'], `${what} change_id`),
    decision: oneOfValue(item['decision'], DECISION_VALUES, `${what} decision`),
    decided_at: textOr(item['decided_at']),
    ...optionalField('note', textOf(item['note'])),
  }
}

/**
 * Read one v1 change batch record off the wire.
 * @param value - the parsed JSON batch object.
 * @param what - the segment name used in error messages.
 * @returns the batch record with its change and decision discriminants checked.
 */
export function parseChangeBatchRecord(value: unknown, what = 'change batch'): ChangeBatchRecord {
  const item = objectOf(value, what)
  return {
    schema_version: 1,
    id: requiredText(item['id'], `${what} id`),
    status: oneOfValue(item['status'], BATCH_STATUS_VALUES, `${what} status`),
    kind: oneOfValue(item['kind'], BATCH_KIND_VALUES, `${what} kind`),
    ...optionalField('source_ids', optionalTexts(item['source_ids'])),
    ...optionalField('schema_snapshot', textOf(item['schema_snapshot'])),
    confidentiality: oneOfValue(item['confidentiality'], CONFIDENTIALITY_VALUES, `${what} confidentiality`),
    created_at: textOr(item['created_at']),
    ...optionalField('confirmed_at', textOf(item['confirmed_at'])),
    changes: arrayOf(item['changes']).map((entry, index) => parseChange(entry, `${what} changes[${String(index)}]`)),
    ...optionalField(
      'decisions',
      optionalArray(item['decisions'], (entry, index) => parseDecision(entry, `${what} decisions[${String(index)}]`)),
    ),
  }
}

function parseBatchDocument(value: unknown): BatchDocument {
  const item = objectOf(value, 'batch document')
  return {
    target_id: requiredText(item['target_id'], 'batch document target_id'),
    content: textOr(item['content']),
  }
}

/**
 * Read one pending v1 proposal off the wire.
 * @param value - the parsed JSON proposal object.
 * @returns the batch and its after-image documents.
 */
export function parseWikiProposal(value: unknown): WikiProposal {
  const item = objectOf(value, 'wiki proposal')
  return {
    batch: parseChangeBatchRecord(item['batch'], 'proposal batch'),
    documents: arrayOf(item['documents']).map(parseBatchDocument),
  }
}

/**
 * Read the pending-proposal list off the wire.
 * @param value - the parsed JSON body carrying `proposals`.
 * @returns the proposals.
 */
export function parseWikiProposalList(value: unknown): WikiProposal[] {
  return arrayOf(objectOf(value, 'wiki proposals')['proposals']).map(parseWikiProposal)
}

function parseCommittedDocument(value: unknown, index: number): CommittedDocument {
  const what = `committed document[${String(index)}]`
  const item = objectOf(value, what)
  return {
    target_id: requiredText(item['target_id'], `${what} target_id`),
    path: requiredText(item['path'], `${what} path`),
    revision_id: requiredText(item['revision_id'], `${what} revision_id`),
    ...optionalField('previous_revision_id', textOf(item['previous_revision_id'])),
  }
}

/**
 * Read the result of confirming a v1 proposal off the wire.
 * @param value - the parsed JSON body.
 * @returns the batch id and the documents it committed.
 */
export function parseBatchCommitResult(value: unknown): BatchCommitResult {
  const item = objectOf(value, 'batch commit result')
  return {
    batch_id: requiredText(item['batch_id'], 'batch commit result batch_id'),
    documents: arrayOf(item['documents']).map(parseCommittedDocument),
  }
}

/**
 * Read the batch returned when a v1 proposal is rejected.
 * @param value - the parsed JSON body carrying `batch`.
 * @returns the rejected change batch.
 */
export function parseWikiProposalRejected(value: unknown): ChangeBatchRecord {
  const item = objectOf(value, 'proposal rejection')
  return parseChangeBatchRecord(item['batch'], 'rejected batch')
}

/**
 * Read the v1 Wiki snapshot off the wire.
 * @param value - the parsed JSON body.
 * @returns the snapshot with record and tag discriminants checked.
 */
export function parseModelSnapshot(value: unknown): ModelSnapshot {
  const item = objectOf(value, 'snapshot')
  return {
    sourceManifests: arrayOf(item['sourceManifests']).map(parseSourceManifest),
    sourceSummaries: arrayOf(item['sourceSummaries']).map(parseSourceSummary),
    knowledgePages: arrayOf(item['knowledgePages']).map(parseKnowledgePage),
    tagCatalog: parseTagCatalog(item['tagCatalog']),
  }
}

function parseStatusCounts(value: unknown): Readonly<Record<PageStatus, number>> {
  const counts = countsOf(value)
  return {
    draft: counts['draft'] ?? 0,
    available: counts['available'] ?? 0,
    needs_review: counts['needs_review'] ?? 0,
    superseded: counts['superseded'] ?? 0,
    archived: counts['archived'] ?? 0,
  }
}

function parseWikiTagSummary(value: unknown, index: number): WikiTagSummary {
  const what = `wiki tag[${String(index)}]`
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    label: textOr(item['label']),
    aliases: textsOf(item['aliases']),
    counts: parseStatusCounts(item['counts']),
  }
}

/**
 * Read the v1 tag counts payload.
 * @param value - the parsed JSON body carrying `tags`.
 * @returns active tags with their per-status counts.
 */
export function parseWikiTags(value: unknown): WikiTagSummary[] {
  return arrayOf(objectOf(value, 'wiki tags')['tags']).map(parseWikiTagSummary)
}

function parseWikiTagCenterTag(value: unknown, index: number): WikiTagCenterTag {
  const what = `wiki tag center tag[${String(index)}]`
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    label: textOr(item['label']),
    aliases: textsOf(item['aliases']),
    counts: parseStatusCounts(item['counts']),
    page_count: numberOf(item['page_count']) ?? 0,
    source_count: numberOf(item['source_count']) ?? 0,
    recent_used_at: textOf(item['recent_used_at']) ?? null,
    sample_pages: arrayOf(item['sample_pages']).map((entry, sampleIndex) => (
      parseWikiListRow(entry, `${what} sample[${String(sampleIndex)}]`)
    )),
  }
}

function parseWikiMergedTag(value: unknown, index: number): WikiMergedTagSummary {
  const what = `wiki tag center merged[${String(index)}]`
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    label: textOr(item['label']),
    aliases: textsOf(item['aliases']),
    merged_into: requiredText(item['merged_into'], `${what} merged_into`),
    merged_into_label: textOr(item['merged_into_label']),
    merged_at: textOr(item['merged_at']),
  }
}

function parseWikiTagMergeSuggestion(value: unknown, index: number): WikiTagMergeSuggestion {
  const what = `wiki tag center suggestion[${String(index)}]`
  const item = objectOf(value, what)
  const ids = textsOf(item['tag_ids'])
  if (ids.length !== 2) throw new Error(`dsh-ip-wiki: ${what} tag_ids must hold two ids`)
  const [first, second] = ids as [string, string]
  return {
    tag_ids: [first, second],
    reason: oneOfValue<WikiTagMergeReason>(item['reason'], TAG_MERGE_REASON_VALUES, `${what} reason`),
    shared_pages: numberOf(item['shared_pages']) ?? 0,
  }
}

/**
 * Read the v1 tag center payload.
 * @param value - the parsed JSON body carrying `tags`, `merged` and `suggestions`.
 * @returns active tag usage, merged history and merge suggestions.
 */
export function parseWikiTagCenter(value: unknown): WikiTagCenter {
  const item = objectOf(value, 'wiki tag center')
  return {
    tags: arrayOf(item['tags']).map((entry, index) => parseWikiTagCenterTag(entry, index)),
    merged: arrayOf(item['merged']).map((entry, index) => parseWikiMergedTag(entry, index)),
    suggestions: arrayOf(item['suggestions']).map((entry, index) => parseWikiTagMergeSuggestion(entry, index)),
  }
}

const TAG_UNMERGE_SKIP_REASON_VALUES: readonly WikiTagUnmergeSkipReason[] = [
  'modified_after_merge',
  'missing_current',
  'missing_before_version',
]

function parseWikiTagUnmergeSkip(value: unknown, index: number): WikiTagUnmergeSkip {
  const what = `wiki tag unmerge skipped[${String(index)}]`
  const item = objectOf(value, what)
  return {
    target_id: requiredText(item['target_id'], `${what} target_id`),
    reason: oneOfValue<WikiTagUnmergeSkipReason>(item['reason'], TAG_UNMERGE_SKIP_REASON_VALUES, `${what} reason`),
  }
}

/**
 * Read the v1 tag unmerge payload.
 * @param value - the parsed JSON body carrying `proposal` and `skipped`.
 * @returns the pending reverse proposal and the pages left untouched.
 */
export function parseWikiTagUnmergeResult(value: unknown): WikiTagUnmergeResult {
  const item = objectOf(value, 'wiki tag unmerge result')
  return {
    proposal: parseWikiProposal(item['proposal']),
    skipped: arrayOf(item['skipped']).map((entry, index) => parseWikiTagUnmergeSkip(entry, index)),
  }
}

function parseWikiListRow(value: unknown, what: string): WikiListRow {
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    record_type: oneOfValue(item['record_type'], RECORD_KIND_VALUES, `${what} record_type`),
    title: textOr(item['title']),
    status: oneOfValue(item['status'], PAGE_STATUS_VALUES, `${what} status`),
    tags: textsOf(item['tags']),
    updated_at: textOr(item['updated_at']),
    summary: textOr(item['summary']),
  }
}

/**
 * Read the scoped v1 document list payload.
 * @param value - the parsed JSON body carrying `pages`.
 * @returns the list rows.
 */
export function parseWikiPages(value: unknown): WikiListRow[] {
  return arrayOf(objectOf(value, 'wiki pages')['pages']).map((entry, index) => (
    parseWikiListRow(entry, `wiki page[${String(index)}]`)
  ))
}

function isWikiMatchField(value: unknown): value is WikiMatchField {
  return typeof value === 'string' && MATCH_FIELD_VALUES.some(allowed => allowed === value)
}

function parseWikiSearchHit(value: unknown, index: number): WikiSearchHit {
  const what = `wiki search hit[${String(index)}]`
  const item = objectOf(value, what)
  const row = parseWikiListRow(value, what)
  return {
    ...row,
    matched: arrayOf(item['matched']).filter(isWikiMatchField),
    snippet: textOr(item['snippet']),
  }
}

function parseWikiEffectiveScope(value: unknown): WikiEffectiveScope {
  const item = objectOf(value, 'wiki search scope')
  return {
    tags: textsOf(item['tags']),
    statuses: arrayOf(item['statuses']).map(status => oneOfValue(status, PAGE_STATUS_VALUES, 'wiki search scope status')),
    kinds: arrayOf(item['kinds']).map(kind => oneOfValue(kind, RECORD_KIND_VALUES, 'wiki search scope kind')),
  }
}

/**
 * Read the v1 full-text search result off the wire.
 * @param value - the parsed JSON body.
 * @returns the formal hits, candidates and the effective scope.
 */
export function parseWikiSearchResult(value: unknown): WikiSearchResult {
  const item = objectOf(value, 'wiki search result')
  return {
    query: textOr(item['query']),
    scope: parseWikiEffectiveScope(item['scope']),
    hits: arrayOf(item['hits']).map(parseWikiSearchHit),
    candidates: arrayOf(item['candidates']).map(parseWikiSearchHit),
    candidate_count: numberOf(item['candidate_count']) ?? 0,
  }
}

function parseLegacyRecallUsage(value: unknown, what: string): LegacyRecallUsage {
  const item = objectOf(value, `${what} usage`)
  return {
    hit_count: numberOf(item['hit_count']) ?? 0,
    cited_count: numberOf(item['cited_count']) ?? 0,
    last_hit_at: textOf(item['last_hit_at']) ?? null,
    last_cited_at: textOf(item['last_cited_at']) ?? null,
  }
}

function parseLegacyFileLinkCheck(value: unknown, what: string): LegacyFileLinkCheck {
  const item = objectOf(value, `${what} check`)
  return {
    status: oneOfValue(item['status'], LEGACY_FILE_LINK_CHECK_STATUS_VALUES, `${what} check status`),
    size_bytes: numberOf(item['size_bytes']) ?? null,
    sha256: textOf(item['sha256']) ?? null,
    preview: textOr(item['preview']),
    truncated: item['truncated'] === true,
  }
}

function parseLegacyFileLink(value: unknown, what: string): LegacyMigrationFileLinkSummary {
  const item = objectOf(value, what)
  const check = item['check']
  return {
    database: textOr(item['database']),
    path: textOr(item['path']),
    status: oneOfValue(item['status'], LEGACY_FILE_LINK_STATUS_VALUES, `${what} status`),
    ...(check === undefined ? {} : { check: parseLegacyFileLinkCheck(check, what) }),
  }
}

function parseLegacyCard(value: unknown, what: string): LegacyCardRecord {
  const item = objectOf(value, what)
  return {
    path: textOr(item['path']),
    type: textOr(item['type']),
    status: textOr(item['status']),
    domain_l1: textOr(item['domain_l1']),
    domain_l2: textOr(item['domain_l2']),
    concept: textOr(item['concept']),
    jurisdiction: textOr(item['jurisdiction']),
    confidence: numberOf(item['confidence']) ?? null,
    quality: numberOf(item['quality']) ?? null,
    version: numberOf(item['version']) ?? null,
    generated_by: textOr(item['generated_by']),
    source_kind: textOr(item['source_kind']),
    source_path: textOr(item['source_path']),
    source_quote: textOr(item['source_quote']),
    source_retrieved_at: textOr(item['source_retrieved_at']),
    wiki_path: textOr(item['wiki_path']),
    related_concepts: textsOf(item['related_concepts']),
    law_refs: textsOf(item['law_refs']),
    wiki_links: textsOf(item['wiki_links']),
    from_id: textOr(item['from_id']),
    superseded_by: textOr(item['superseded_by']),
    needs_review: item['needs_review'] === true,
  }
}

function parseLegacyOriginal(value: unknown, index: number): LegacyMigrationEntryOriginal {
  const what = `legacy original[${String(index)}]`
  const item = objectOf(value, what)
  const link = item['file_link']
  const card = item['card']
  return {
    database: requiredText(item['database'], `${what} database`),
    id: requiredText(item['id'], `${what} id`),
    kind_code: textOr(item['kind_code']),
    title: textOr(item['title']),
    content_md: textOr(item['content_md']),
    tags: textsOf(item['tags']),
    tags_json: textOr(item['tags_json']),
    source_task_id: textOf(item['source_task_id']) ?? null,
    source_session_id: textOf(item['source_session_id']) ?? null,
    source_review_id: textOf(item['source_review_id']) ?? null,
    created_at: textOr(item['created_at']),
    updated_at: textOr(item['updated_at']),
    superseded_by_id: textOf(item['superseded_by_id']) ?? null,
    valid_until: textOf(item['valid_until']) ?? null,
    matter_id: textOf(item['matter_id']) ?? null,
    file_link: link === null ? null : parseLegacyFileLink(link, `${what} file_link`),
    usage: parseLegacyRecallUsage(item['usage'], what),
    ...(card === undefined ? {} : { card: parseLegacyCard(card, `${what} card`) }),
  }
}

function parseLegacyDecisionValue(value: unknown, what: string): LegacyMigrationDecision {
  const item = objectOf(value, what)
  return {
    content_sha256: requiredText(item['content_sha256'], `${what} content_sha256`),
    destination: oneOfValue(item['destination'], MIGRATION_DESTINATION_VALUES, `${what} destination`),
    decided_at: textOr(item['decided_at']),
    ...optionalField('page_id', textOf(item['page_id'])),
    ...optionalField('source_id', textOf(item['source_id'])),
    ...optionalField('batch_id', textOf(item['batch_id'])),
    ...optionalField('proposal_id', textOf(item['proposal_id'])),
    ...optionalField('target_id', textOf(item['target_id'])),
  }
}

function parseOptionalLegacyDecision(value: unknown, what: string): LegacyMigrationDecision | null {
  return value === null ? null : parseLegacyDecisionValue(value, what)
}

function parseLegacyEntrySummary(value: unknown, index: number): LegacyMigrationEntrySummary {
  const what = `legacy migration entry[${String(index)}]`
  const item = objectOf(value, what)
  return {
    content_sha256: requiredText(item['content_sha256'], `${what} content_sha256`),
    title: textOr(item['title']),
    tags: textsOf(item['tags']),
    flags: arrayOf(item['flags']).map(entry => oneOfValue(entry, LEGACY_FLAG_VALUES, `${what} flag`)),
    hit_count: numberOf(item['hit_count']) ?? 0,
    cited_count: numberOf(item['cited_count']) ?? 0,
    last_used_at: textOf(item['last_used_at']) ?? null,
    latest_updated_at: textOr(item['latest_updated_at']),
    original_count: numberOf(item['original_count']) ?? 0,
    databases: textsOf(item['databases']),
    kind_codes: textsOf(item['kind_codes']),
    file_links: arrayOf(item['file_links']).map((entry, linkIndex) => (
      parseLegacyFileLink(entry, `${what} file_links[${String(linkIndex)}]`)
    )),
    card_statuses: textsOf(item['card_statuses']),
    decision: parseOptionalLegacyDecision(item['decision'], `${what} decision`),
  }
}

function parseLegacyWarning(value: unknown, index: number): LegacyMigrationWarning {
  const what = `legacy migration warning[${String(index)}]`
  const item = objectOf(value, what)
  const recordId = item['record_id']
  return {
    source: textOr(item['source']),
    code: oneOfValue(item['code'], LEGACY_WARNING_CODE_VALUES, `${what} code`),
    record_id: typeof recordId === 'number' ? recordId : textOr(recordId),
    message: textOr(item['message']),
  }
}

function parseLegacyTagGroup(value: unknown, index: number): LegacyMigrationTagGroup {
  const what = `legacy import tag group[${String(index)}]`
  const item = objectOf(value, what)
  return {
    tag: requiredText(item['tag'], `${what} tag`),
    entry_count: numberOf(item['entry_count']) ?? 0,
    pending_count: numberOf(item['pending_count']) ?? 0,
  }
}

function parseLegacySourceGroup(value: unknown, index: number): LegacyMigrationSourceGroup {
  const what = `legacy import source group[${String(index)}]`
  const item = objectOf(value, what)
  return {
    database: requiredText(item['database'], `${what} database`),
    entry_count: numberOf(item['entry_count']) ?? 0,
    pending_count: numberOf(item['pending_count']) ?? 0,
  }
}

function parseLegacyArchiveSummary(value: unknown): LegacyMigrationArchiveSummary {
  const item = objectOf(value, 'legacy migration archive')
  return {
    source_batch: requiredText(item['source_batch'], 'legacy migration archive source_batch'),
    imported_at: textOr(item['imported_at']),
    draft_count: numberOf(item['draft_count']) ?? 0,
    recall_log_count: numberOf(item['recall_log_count']) ?? 0,
    task_memory_count: numberOf(item['task_memory_count']) ?? 0,
  }
}

function parseLegacyArchiveBrowseRow(value: unknown, index: number): LegacyMigrationArchiveBrowseRow {
  const what = `legacy migration archive row[${String(index)}]`
  const item = objectOf(value, what)
  return {
    database: requiredText(item['database'], `${what} database`),
    id: textOr(item['id']),
    headline: textOr(item['headline']),
    meta: textOr(item['meta']),
    body: textOr(item['body']),
    raw: textOr(item['raw']),
  }
}

/**
 * Read one page of a legacy migration archive stream off the wire.
 * @param value - the parsed JSON body.
 * @returns the stream name, paging window and normalized rows.
 */
export function parseLegacyMigrationArchivePage(value: unknown): LegacyMigrationArchivePage {
  const item = objectOf(value, 'legacy migration archive page')
  return {
    source_batch: requiredText(item['source_batch'], 'legacy migration archive page source_batch'),
    stream: oneOfValue(item['stream'], LEGACY_MIGRATION_ARCHIVE_STREAM_VALUES, 'legacy migration archive page stream'),
    total: numberOf(item['total']) ?? 0,
    offset: numberOf(item['offset']) ?? 0,
    limit: numberOf(item['limit']) ?? 0,
    rows: arrayOf(item['rows']).map(parseLegacyArchiveBrowseRow),
  }
}

/**
 * Read the legacy migration review overview off the wire.
 * @param value - the parsed JSON body.
 * @returns progress counts, old-tag and source groups, and entry summaries.
 */
export function parseLegacyMigrationReview(value: unknown): LegacyMigrationReview {
  const item = objectOf(value, 'legacy migration review')
  const archive = item['archive']
  return {
    source_batch: requiredText(item['source_batch'], 'legacy migration review source_batch'),
    imported_at: textOr(item['imported_at']),
    generated_at: textOr(item['generated_at']),
    total: numberOf(item['total']) ?? 0,
    pending: numberOf(item['pending']) ?? 0,
    decided: numberOf(item['decided']) ?? 0,
    deferred: numberOf(item['deferred']) ?? 0,
    warnings: arrayOf(item['warnings']).map(parseLegacyWarning),
    tag_groups: arrayOf(item['tag_groups']).map(parseLegacyTagGroup),
    source_groups: arrayOf(item['source_groups']).map(parseLegacySourceGroup),
    entries: arrayOf(item['entries']).map(parseLegacyEntrySummary),
    ...(archive === undefined ? {} : { archive: parseLegacyArchiveSummary(archive) }),
  }
}

function parseLegacyEntry(value: unknown, what: string): LegacyMigrationEntry {
  const item = objectOf(value, what)
  const originals = arrayOf(item['originals']).map(parseLegacyOriginal)
  const entry: LegacyMigrationEntry = {
    content_sha256: requiredText(item['content_sha256'], `${what} content_sha256`),
    title: textOr(item['title']),
    tags: textsOf(item['tags']),
    originals,
    flags: arrayOf(item['flags']).map(entry => oneOfValue(entry, LEGACY_FLAG_VALUES, `${what} flag`)),
    hit_count: numberOf(item['hit_count']) ?? 0,
    cited_count: numberOf(item['cited_count']) ?? 0,
    last_used_at: textOf(item['last_used_at']) ?? null,
    latest_updated_at: textOr(item['latest_updated_at']),
    review_state: oneOfValue(item['review_state'], LEGACY_REVIEW_STATE_VALUES, `${what} review_state`),
  }
  if (entry.originals.length === 0) throw new Error(`${what} originals must not be empty`)
  return entry
}

/**
 * Read one legacy migration entry detail with original record bodies.
 * @param value - the parsed JSON body.
 * @returns the canonical entry and its current decision.
 */
export function parseLegacyMigrationEntryDetail(value: unknown): LegacyMigrationEntryDetail {
  const item = objectOf(value, 'legacy migration entry detail')
  return {
    source_batch: requiredText(item['source_batch'], 'legacy migration entry detail source_batch'),
    entry: parseLegacyEntry(item['entry'], 'legacy migration entry'),
    decision: parseOptionalLegacyDecision(item['decision'], 'legacy migration entry decision'),
    proposal_pending: item['proposal_pending'] === true,
    reopenable: item['reopenable'] === true,
  }
}

/**
 * Read the outcome of recording one legacy migration destination.
 * @param value - the parsed JSON body.
 * @returns the recorded decision plus an optional proposal or commit result.
 */
export function parseLegacyMigrationDecisionResult(value: unknown): LegacyMigrationDecisionResult {
  const item = objectOf(value, 'legacy migration decision result')
  return {
    decision: parseLegacyDecisionValue(item['decision'], 'legacy migration decision'),
    ...optionalField('proposal', optionalParsed(item['proposal'], parseWikiProposal)),
    ...optionalField('commit', optionalParsed(item['commit'], parseBatchCommitResult)),
  }
}

/**
 * Read the outcome of undoing one legacy migration destination.
 * @param value - the parsed JSON body.
 * @returns the entry hash, reopen time and whether a pending proposal was rejected.
 */
export function parseLegacyMigrationReopenResult(value: unknown): LegacyMigrationReopenResult {
  const item = objectOf(value, 'legacy migration reopen result')
  return {
    content_sha256: requiredText(item['content_sha256'], 'legacy migration reopen result content_sha256'),
    reopened_at: textOr(item['reopened_at']),
    rejected_proposal: item['rejected_proposal'] === true,
  }
}

function parseWikiRecordRef(value: unknown, what: string): WikiRecordRef {
  const item = objectOf(value, what)
  return {
    id: requiredText(item['id'], `${what} id`),
    record_type: oneOfValue(item['record_type'], RECORD_KIND_VALUES, `${what} record_type`),
    title: textOr(item['title']),
    status: oneOfValue(item['status'], PAGE_STATUS_VALUES, `${what} status`),
  }
}

function parseWikiRelationView(value: unknown, what: string): WikiRelationView {
  const item = objectOf(value, what)
  return {
    relation: parseRelation(item['relation'], `${what} relation`),
    source: parseWikiRecordRef(item['source'], `${what} source`),
    target: parseWikiRecordRef(item['target'], `${what} target`),
  }
}

/**
 * Read a document's outgoing and incoming v1 relations.
 * @param value - the parsed JSON relations object.
 * @returns both relation directions.
 */
export function parseWikiRelations(value: unknown): WikiRelations {
  const item = objectOf(value, 'wiki relations')
  return {
    outgoing: arrayOf(item['outgoing']).map((entry, index) => (
      parseWikiRelationView(entry, `wiki outgoing[${String(index)}]`)
    )),
    incoming: arrayOf(item['incoming']).map((entry, index) => (
      parseWikiRelationView(entry, `wiki incoming[${String(index)}]`)
    )),
  }
}

function parseDocumentRecord(value: unknown): KnowledgePageRecord | SourceSummaryRecord {
  const item = objectOf(value, 'wiki document record')
  const type = oneOfValue(item['record_type'], RECORD_KIND_VALUES, 'wiki document record record_type')
  return type === 'knowledge_page'
    ? knowledgePageOf(value, 'wiki document record')
    : sourceSummaryOf(value, 'wiki document record')
}

function requiredNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`dsh-ip-wiki: ${what} is missing`)
  return value
}

function parseInboxItemValue(value: unknown, what: string): InboxItem {
  const item = objectOf(value, what)
  return {
    schema_version: 1,
    id: requiredText(item['id'], `${what} id`),
    source_id: requiredText(item['source_id'], `${what} source_id`),
    stage: oneOfValue(item['stage'], INBOX_STAGE_VALUES, `${what} stage`),
    duplicate: item['duplicate'] === true,
    title: requiredText(item['title'], `${what} title`),
    source_type: oneOfValue(item['source_type'], SOURCE_TYPE_VALUES, `${what} source_type`),
    confidentiality: oneOfValue(item['confidentiality'], CONFIDENTIALITY_VALUES, `${what} confidentiality`),
    content_sha256: requiredText(item['content_sha256'], `${what} content_sha256`),
    captured_at: requiredText(item['captured_at'], `${what} captured_at`),
    imported_at: requiredText(item['imported_at'], `${what} imported_at`),
    media_type: requiredText(item['media_type'], `${what} media_type`),
    bytes: requiredNumber(item['bytes'], `${what} bytes`),
    origin: parseOrigin(item['origin'], what),
  }
}

/**
 * Read one material inbox item payload.
 * @param value - the parsed JSON body.
 * @returns the inbox item.
 */
export function parseWikiInboxItem(value: unknown): InboxItem {
  return parseInboxItemValue(value, 'wiki inbox item')
}

/**
 * Read the material inbox list payload.
 * @param value - the parsed JSON body carrying `items`.
 * @returns the inbox items.
 */
export function parseWikiInboxItems(value: unknown): InboxItem[] {
  const item = objectOf(value, 'wiki inbox list')
  return arrayOf(item['items']).map((entry, index) => (
    parseInboxItemValue(entry, `wiki inbox[${String(index)}]`)
  ))
}

/**
 * Read one material inbox item detail with its Raw source and original text.
 * @param value - the parsed JSON body carrying `item`, `source` and `content`.
 * @returns the inbox item, source manifest and original text.
 */
export function parseWikiInboxDetail(value: unknown): WikiInboxDetail {
  const item = objectOf(value, 'wiki inbox detail')
  return {
    item: parseInboxItemValue(item['item'], 'wiki inbox detail item'),
    source: parseSourceManifest(item['source'], 0),
    content: requiredText(item['content'], 'wiki inbox detail content'),
  }
}

/**
 * Read the payload returned after starting a DSH discussion session for an inbox item.
 * @param value - the parsed JSON body carrying `item` and `session_id`.
 * @returns the updated inbox item and its DSH session id.
 */
export function parseWikiInboxDiscussion(value: unknown): WikiInboxDiscussion {
  const payload = objectOf(value, 'wiki inbox discussion')
  return {
    item: parseInboxItemValue(payload['item'], 'wiki inbox discussion item'),
    session_id: requiredText(payload['session_id'], 'wiki inbox discussion session_id'),
  }
}

/**
 * Read the removed material inbox record payload.
 * @param value - the parsed JSON body carrying the removed record and retained source ids.
 * @returns the removed record ids.
 */
export function parseWikiInboxRemoveResult(value: unknown): WikiInboxRemoveResult {
  const removed = objectOf(value, 'wiki inbox remove')
  return {
    id: requiredText(removed['id'], 'wiki inbox remove id'),
    source_id: requiredText(removed['source_id'], 'wiki inbox remove source_id'),
  }
}

function parseWikiInboxNeighbor(value: unknown, what: string): WikiInboxNeighbor {
  const item = objectOf(value, what)
  return {
    source_id: requiredText(item['source_id'], `${what} source_id`),
    title: requiredText(item['title'], `${what} title`),
    score: requiredNumber(item['score'], `${what} score`),
    inbox_item_ids: arrayOf(item['inbox_item_ids']).map((id, index) => (
      requiredText(id, `${what} inbox_item_ids[${String(index)}]`)
    )),
  }
}

/**
 * Read one material inbox semantic near-duplicate check payload.
 * @param value - the parsed JSON body carrying availability, threshold and candidates.
 * @returns the check result.
 */
export function parseWikiInboxNeighbors(value: unknown): WikiInboxNeighbors {
  const payload = objectOf(value, 'wiki inbox neighbors')
  const available = payload['available']
  if (typeof available !== 'boolean') throw new Error('dsh-ip-wiki: wiki inbox neighbors available is missing')
  return {
    available,
    reason: textOr(payload['reason']),
    threshold: requiredNumber(payload['threshold'], 'wiki inbox neighbors threshold'),
    candidates: arrayOf(payload['candidates']).map((entry, index) => (
      parseWikiInboxNeighbor(entry, `wiki inbox neighbors[${String(index)}]`)
    )),
  }
}

/**
 * Read one v1 document detail payload.
 * @param value - the parsed JSON body carrying `document` and `relations`.
 * @returns the record, body and relations.
 */
export function parseWikiDocumentDetail(value: unknown): WikiDocumentDetail {
  const item = objectOf(value, 'wiki document detail')
  const document = objectOf(item['document'], 'wiki document')
  return {
    document: {
      record: parseDocumentRecord(document['record']),
      body: textOr(document['body']),
      ...optionalField('sha256', textOf(document['sha256'])),
    },
    relations: parseWikiRelations(item['relations']),
  }
}
