/**
 * Read-only views over the v1 Wiki files.
 *
 * Tag counts, scoped lists, reverse relations and full-text matches are derived
 * on every read from the validated snapshot and the Markdown bodies on disk, so
 * they can be dropped and rebuilt at any time. Reads go through
 * `readWikiDocuments()`, which recovers interrupted commits first and derives
 * `needs_review` without rewriting files.
 *
 * @module dsh-ip-wiki/host/wiki-read
 */
import type {
  ActiveTagRecord,
  KnowledgePageRecord,
  MergedTagRecord,
  ModelSnapshot,
  PageStatus,
  RelationRecord,
  SourceSummaryRecord,
} from './data-model'
import { readWikiDocuments, type StoredWikiDocument } from './wiki-store'

export type WikiRecordKind = 'knowledge_page' | 'source_summary'
export type WikiDocumentRecord = KnowledgePageRecord | SourceSummaryRecord

export interface WikiLibrary {
  readonly snapshot: ModelSnapshot
  readonly documents: readonly StoredWikiDocument[]
}

/** Read the snapshot and every body through the recoverable Wiki store. */
export async function readWikiLibrary(root: string): Promise<WikiLibrary> {
  return readWikiDocuments(root)
}

export interface WikiTagSummary {
  readonly id: string
  readonly label: string
  readonly aliases: readonly string[]
  readonly counts: Readonly<Record<PageStatus, number>>
}

/** Active tags in catalog order, counting knowledge pages by status. */
export function wikiTagSummaries(snapshot: ModelSnapshot): WikiTagSummary[] {
  const summaries: WikiTagSummary[] = []
  const countsById = new Map<string, Record<PageStatus, number>>()
  for (const tag of snapshot.tagCatalog.tags) {
    if (tag.status !== 'active') continue
    const counts: Record<PageStatus, number> = { draft: 0, available: 0, needs_review: 0, superseded: 0, archived: 0 }
    countsById.set(tag.id, counts)
    summaries.push({ id: tag.id, label: tag.label, aliases: tag.aliases ?? [], counts })
  }
  for (const page of snapshot.knowledgePages) {
    for (const tagId of page.tags ?? []) {
      const counts = countsById.get(tagId)
      if (counts === undefined) continue
      counts[page.status] += 1
    }
  }
  return summaries
}

/** Greatest number of representative pages a tag row carries. */
const MAX_SAMPLE_PAGES = 3

/** One active tag's usage in the tag center. */
export interface WikiTagCenterTag {
  readonly id: string
  readonly label: string
  readonly aliases: readonly string[]
  readonly counts: Readonly<Record<PageStatus, number>>
  /** Knowledge pages carrying the tag, all statuses included. */
  readonly page_count: number
  /** Source summaries carrying the tag. */
  readonly source_count: number
  /** Most recent update among knowledge pages carrying the tag. */
  readonly recent_used_at: string | null
  readonly sample_pages: readonly WikiListRow[]
}

/** One merged tag kept in the catalog for history and aliases. */
export interface WikiMergedTagSummary {
  readonly id: string
  readonly label: string
  readonly aliases: readonly string[]
  readonly merged_into: string
  readonly merged_into_label: string
  readonly merged_at: string
}

export type WikiTagMergeReason = 'label_contains' | 'alias_match'

/** A deterministic pair of active tags worth comparing for a merge. */
export interface WikiTagMergeSuggestion {
  readonly tag_ids: readonly [string, string]
  readonly reason: WikiTagMergeReason
  /** Knowledge pages that carry both tags. */
  readonly shared_pages: number
}

/** Everything the tag center reads: active usage, merged history and suggestions. */
export interface WikiTagCenter {
  readonly tags: readonly WikiTagCenterTag[]
  readonly merged: readonly WikiMergedTagSummary[]
  readonly suggestions: readonly WikiTagMergeSuggestion[]
}

function normalizedTagLabel(label: string): string {
  return label.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

function suggestionReason(left: ActiveTagRecord, right: ActiveTagRecord): WikiTagMergeReason | undefined {
  const leftLabel = normalizedTagLabel(left.label)
  const rightLabel = normalizedTagLabel(right.label)
  const [shorter, longer] = leftLabel.length <= rightLabel.length
    ? [leftLabel, rightLabel]
    : [rightLabel, leftLabel]
  if (shorter.length > 1 && longer.includes(shorter)) return 'label_contains'
  const leftAliases = new Set((left.aliases ?? []).map(normalizedTagLabel))
  const rightAliases = new Set((right.aliases ?? []).map(normalizedTagLabel))
  if (
    leftAliases.has(rightLabel)
    || rightAliases.has(leftLabel)
    || [...leftAliases].some(alias => rightAliases.has(alias))
  ) {
    return 'alias_match'
  }
  return undefined
}

function sharedPageCount(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let count = 0
  for (const id of left) {
    if (right.has(id)) count += 1
  }
  return count
}

/**
 * Derive tag center data from the validated snapshot and body documents.
 *
 * Active tags keep catalog order with status counts, usage totals, the most
 * recent update and up to three representative pages. Merged tags keep the label
 * of the tag they were merged into, and suggestions pair active tags whose
 * labels contain one another or whose labels and aliases cross-match.
 */
export function wikiTagCenter(library: WikiLibrary): WikiTagCenter {
  const { snapshot, documents } = library
  const summaryById = new Map(wikiTagSummaries(snapshot).map(tag => [tag.id, tag]))
  const active = snapshot.tagCatalog.tags.filter((tag): tag is ActiveTagRecord => tag.status === 'active')
  const activeLabels = new Map(active.map(tag => [tag.id, tag.label]))
  const pagesByTag = new Map<string, StoredWikiDocument[]>()
  const sourceCounts = new Map<string, number>()
  const pageIdsByTag = new Map<string, Set<string>>(active.map(tag => [tag.id, new Set<string>()]))
  for (const document of documents) {
    for (const tagId of document.record.tags ?? []) {
      if (document.record.record_type === 'source_summary') {
        sourceCounts.set(tagId, (sourceCounts.get(tagId) ?? 0) + 1)
      } else {
        const list = pagesByTag.get(tagId)
        if (list === undefined) pagesByTag.set(tagId, [document])
        else list.push(document)
        pageIdsByTag.get(tagId)?.add(document.record.id)
      }
    }
  }

  const tags: WikiTagCenterTag[] = active.map((tag) => {
    const summary = summaryById.get(tag.id) as WikiTagSummary
    const sorted = [...(pagesByTag.get(tag.id) ?? [])].sort((left, right) => compareByRecent(left.record, right.record))
    const firstPage = sorted[0]
    const counts = summary.counts
    return {
      id: tag.id,
      label: tag.label,
      aliases: summary.aliases,
      counts,
      page_count: counts.draft + counts.available + counts.needs_review + counts.superseded + counts.archived,
      source_count: sourceCounts.get(tag.id) ?? 0,
      recent_used_at: firstPage === undefined ? null : firstPage.record.updated_at,
      sample_pages: sorted.slice(0, MAX_SAMPLE_PAGES).map(document => rowOf(document.record, document.body)),
    }
  })

  const merged: WikiMergedTagSummary[] = snapshot.tagCatalog.tags
    .filter((tag): tag is MergedTagRecord => tag.status === 'merged')
    .map(tag => ({
      id: tag.id,
      label: tag.label,
      aliases: tag.aliases ?? [],
      merged_into: tag.merged_into,
      merged_into_label: activeLabels.get(tag.merged_into) ?? tag.merged_into,
      merged_at: tag.merged_at,
    }))

  const suggestions: WikiTagMergeSuggestion[] = []
  for (let leftIndex = 0; leftIndex < active.length; leftIndex += 1) {
    const left = active[leftIndex] as ActiveTagRecord
    for (let rightIndex = leftIndex + 1; rightIndex < active.length; rightIndex += 1) {
      const right = active[rightIndex] as ActiveTagRecord
      const reason = suggestionReason(left, right)
      if (reason === undefined) continue
      suggestions.push({
        tag_ids: [left.id, right.id],
        reason,
        shared_pages: sharedPageCount(
          pageIdsByTag.get(left.id) as Set<string>,
          pageIdsByTag.get(right.id) as Set<string>,
        ),
      })
    }
  }

  return { tags, merged, suggestions }
}

export interface WikiScope {
  /** Every listed tag must be present on a record; multiple tags intersect. */
  readonly tags?: readonly string[]
  /** Defaults to `available`. */
  readonly statuses?: readonly PageStatus[]
  /** Defaults to knowledge pages only; source summaries live in their own layer. */
  readonly kinds?: readonly WikiRecordKind[]
}

export interface WikiEffectiveScope {
  readonly tags: readonly string[]
  readonly statuses: readonly PageStatus[]
  readonly kinds: readonly WikiRecordKind[]
}

const DEFAULT_STATUSES: readonly PageStatus[] = ['available']
const DEFAULT_KINDS: readonly WikiRecordKind[] = ['knowledge_page']
/** Formal-hit cap used by searches that omit an explicit limit. */
const DEFAULT_SEARCH_LIMIT = 50

function effectiveScope(scope: WikiScope): WikiEffectiveScope {
  return {
    tags: scope.tags ?? [],
    statuses: scope.statuses ?? DEFAULT_STATUSES,
    kinds: scope.kinds ?? DEFAULT_KINDS,
  }
}

function matchesTags(record: WikiDocumentRecord, tags: readonly string[]): boolean {
  if (tags.length === 0) return true
  const own = record.tags ?? []
  return tags.every(tag => own.includes(tag))
}

function inScope(record: WikiDocumentRecord, scope: WikiEffectiveScope): boolean {
  return scope.kinds.includes(record.record_type)
    && scope.statuses.includes(record.status)
    && matchesTags(record, scope.tags)
}

function documentSummary(body: string): string {
  for (const line of body.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    return trimmed.replace(/\s+/gu, ' ')
  }
  return ''
}

function compareByRecent(left: WikiDocumentRecord, right: WikiDocumentRecord): number {
  return Date.parse(right.updated_at) - Date.parse(left.updated_at) || left.id.localeCompare(right.id)
}

export interface WikiListRow {
  readonly id: string
  readonly record_type: WikiRecordKind
  readonly title: string
  readonly status: PageStatus
  readonly tags: readonly string[]
  readonly updated_at: string
  readonly summary: string
}

function rowOf(record: WikiDocumentRecord, body: string): WikiListRow {
  return {
    id: record.id,
    record_type: record.record_type,
    title: record.title,
    status: record.status,
    tags: record.tags ?? [],
    updated_at: record.updated_at,
    summary: documentSummary(body),
  }
}

/** List documents in scope, most recently updated first. */
export function listWikiDocuments(library: WikiLibrary, scope: WikiScope = {}): WikiListRow[] {
  const effective = effectiveScope(scope)
  return library.documents
    .filter(document => inScope(document.record, effective))
    .sort((left, right) => compareByRecent(left.record, right.record))
    .map(document => rowOf(document.record, document.body))
}

export type WikiMatchField = 'title' | 'alias' | 'body' | 'evidence'

export interface WikiSearchHit extends WikiListRow {
  readonly matched: readonly WikiMatchField[]
  readonly snippet: string
}

export interface WikiSearchResult {
  readonly query: string
  readonly scope: WikiEffectiveScope
  readonly hits: readonly WikiSearchHit[]
  readonly candidates: readonly WikiSearchHit[]
  readonly candidate_count: number
}

export interface WikiSearchOptions extends WikiScope {
  /** Greatest number of formal hits; candidates are always counted in full. */
  readonly limit?: number
}

function normalizeText(text: string): string {
  return text.normalize('NFC').toLowerCase()
}

function collapseSpace(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function firstTermIndex(text: string, terms: readonly string[]): number {
  const positions = terms
    .map(term => new RegExp(escapeRegExp(term), 'iu').exec(text))
    .filter((match): match is RegExpExecArray => match !== null)
    .map(match => match.index)
  return positions.length === 0 ? -1 : Math.min(...positions)
}

function windowAround(text: string, index: number): string {
  const start = Math.max(0, index - 40)
  const end = Math.min(text.length, index + 80)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

function snippetFor(body: string, quotes: readonly string[], terms: readonly string[]): string {
  const collapsedBody = collapseSpace(body)
  const bodyIndex = firstTermIndex(collapsedBody, terms)
  if (bodyIndex !== -1) return windowAround(collapsedBody, bodyIndex)
  const evidenceText = collapseSpace(quotes.join('\n'))
  const quoteIndex = firstTermIndex(evidenceText, terms)
  if (quoteIndex !== -1) return windowAround(evidenceText, quoteIndex)
  return ''
}

interface RankedMatch {
  readonly document: StoredWikiDocument
  readonly hit: WikiSearchHit
  readonly rank: number
}

function matchDocument(
  record: WikiDocumentRecord,
  body: string,
  normalizedQuery: string,
  terms: readonly string[],
): { readonly matched: WikiMatchField[]; readonly rank: number; readonly snippet: string } | undefined {
  const title = normalizeText(record.title)
  const aliases = (record.aliases ?? []).map(normalizeText)
  const evidence = record.evidence.map(item => item.quote)
  const fields: readonly [WikiMatchField, string][] = [
    ['title', title],
    ['alias', aliases.join('\n')],
    ['body', normalizeText(body)],
    ['evidence', normalizeText(evidence.join('\n'))],
  ]
  const combined = fields.map(([, text]) => text).join('\n')
  if (!terms.every(term => combined.includes(term))) return undefined
  const matched = fields
    .filter(([, text]) => terms.some(term => text.includes(term)))
    .map(([field]) => field)
  const exactTitle = title === normalizedQuery || aliases.includes(normalizedQuery)
  const titleHit = terms.some(term => title.includes(term))
    || aliases.some(alias => terms.some(term => alias.includes(term)))
  const rank = exactTitle ? 2 : titleHit ? 1 : 0
  return { matched, rank, snippet: snippetFor(body, evidence, terms) }
}

function compareMatches(left: RankedMatch, right: RankedMatch): number {
  return right.rank - left.rank || compareByRecent(left.document.record, right.document.record)
}

/**
 * Full-text search over scoped documents.
 *
 * All whitespace-separated terms must appear in the title, aliases, body or
 * evidence quotes. Exact title or alias matches rank first, then partial title
 * matches, then body and evidence matches. Matches outside the requested status
 * and kind scope are returned separately as candidates so they never mix into
 * formal results.
 */
export function searchWikiDocuments(library: WikiLibrary, query: string, scope: WikiSearchOptions = {}): WikiSearchResult {
  const effective = effectiveScope(scope)
  const normalizedQuery = normalizeText(query).trim()
  if (normalizedQuery === '') {
    return { query, scope: effective, hits: [], candidates: [], candidate_count: 0 }
  }
  const terms = normalizedQuery.split(/\s+/u)
  const limit = scope.limit ?? DEFAULT_SEARCH_LIMIT
  const matched: RankedMatch[] = []
  const candidates: RankedMatch[] = []
  for (const document of library.documents) {
    if (!matchesTags(document.record, effective.tags)) continue
    const match = matchDocument(document.record, document.body, normalizedQuery, terms)
    if (match === undefined) continue
    const entry: RankedMatch = {
      document,
      rank: match.rank,
      hit: { ...rowOf(document.record, document.body), matched: match.matched, snippet: match.snippet },
    }
    if (inScope(document.record, effective)) matched.push(entry)
    else candidates.push(entry)
  }
  matched.sort(compareMatches)
  candidates.sort(compareMatches)
  const candidateHits = candidates.map(entry => entry.hit)
  return {
    query,
    scope: effective,
    hits: matched.slice(0, limit).map(entry => entry.hit),
    candidates: candidateHits,
    candidate_count: candidateHits.length,
  }
}

export interface WikiRecordRef {
  readonly id: string
  readonly record_type: WikiRecordKind
  readonly title: string
  readonly status: PageStatus
}

export interface WikiRelationView {
  readonly relation: RelationRecord
  readonly source: WikiRecordRef
  readonly target: WikiRecordRef
}

export interface WikiRelations {
  readonly outgoing: readonly WikiRelationView[]
  readonly incoming: readonly WikiRelationView[]
}

function recordRef(record: WikiDocumentRecord): WikiRecordRef {
  return { id: record.id, record_type: record.record_type, title: record.title, status: record.status }
}

/** Outgoing relations and the reverse index computed from every record. */
export function wikiRelations(snapshot: ModelSnapshot, id: string): WikiRelations | undefined {
  const records: readonly WikiDocumentRecord[] = [...snapshot.knowledgePages, ...snapshot.sourceSummaries]
  const record = records.find(item => item.id === id)
  if (record === undefined) return undefined
  return relationsFor(snapshot, id, record)
}

function relationsFor(snapshot: ModelSnapshot, id: string, record: WikiDocumentRecord): WikiRelations {
  const records: readonly WikiDocumentRecord[] = [...snapshot.knowledgePages, ...snapshot.sourceSummaries]
  const pages = new Map(snapshot.knowledgePages.map(page => [page.id, page]))
  const outgoing: WikiRelationView[] = []
  for (const relation of record.relations ?? []) {
    const target = pages.get(relation.target_id)
    if (target === undefined) continue
    outgoing.push({ relation, source: recordRef(record), target: recordRef(target) })
  }
  const incoming: WikiRelationView[] = []
  const targetPage = pages.get(id)
  if (targetPage !== undefined) {
    for (const source of records) {
      for (const relation of source.relations ?? []) {
        if (relation.target_id !== id) continue
        incoming.push({ relation, source: recordRef(source), target: recordRef(targetPage) })
      }
    }
  }
  return { outgoing, incoming }
}

export interface WikiDocumentDetail {
  readonly document: StoredWikiDocument
  readonly relations: WikiRelations
}

/** Read one document body together with its outgoing and incoming relations. */
export function readWikiDocument(library: WikiLibrary, id: string): WikiDocumentDetail | undefined {
  const document = library.documents.find(item => item.record.id === id)
  if (document === undefined) return undefined
  return { document, relations: relationsFor(library.snapshot, id, document.record) }
}
