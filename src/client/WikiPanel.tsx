/**
 * The v1 knowledge library reader inside the IP-wiki panel.
 *
 * The panel opens on a home view that continues the last reading position,
 * lists pinned tags and recent topics, and shows pending batches only when
 * there are any. It also browses the disk-derived v1 views: active tags with
 * their status counts, a list scoped by tag intersection and layer, full-text
 * search with out-of-scope candidates kept apart, one document with its
 * outgoing and computed incoming relations, and the pending proposal inbox
 * where a person accepts or rejects each key change before a batch can be
 * committed.
 *
 * Every write here calls an existing guarded v1 route. The reader itself owns
 * only view state and browser-local UI preferences, so closing and reopening
 * the panel rebuilds every derived list from the files on disk.
 * @module dsh-ip-wiki/client/WikiPanel
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { parse as parseYaml } from 'yaml'
import type {
  BatchDecision,
  ChangeAction,
  ChangeBatchChange,
  ChangeBatchRecord,
  Confidentiality,
  EvidenceRole,
  KnowledgePageRecord,
  OriginKind,
  PageStatus,
  RelationType,
  SourceOriginRecord,
  SourceSummaryRecord,
  SourceType,
} from '../host/data-model'
import type {
  LegacyFileLink,
  LegacyFileLinkCheck,
  LegacyFileLinkCheckStatus,
  LegacyMigrationFlag,
} from '../host/legacy-migration'
import type {
  WikiDocumentDetail,
  WikiListRow,
  WikiMatchField,
  WikiRecordKind,
  WikiRelationView,
  WikiSearchOptions,
  WikiSearchResult,
  WikiTagCenter,
  WikiTagCenterTag,
  WikiTagMergeReason,
  WikiTagMergeSuggestion,
  WikiTagSummary,
} from '../host/wiki-read'
import type {
  InboxItem,
  InboxStage,
  WikiInboxDetail,
  WikiInboxMaterialRequest,
} from '../host/wiki-inbox'
import type { WikiInboxNeighbors } from '../host/wiki-inbox-neighbors'
import type {
  LegacyMigrationArchivePage,
  LegacyMigrationArchiveStream,
  LegacyMigrationDecision,
  LegacyMigrationDestination,
  LegacyMigrationEntryDetail,
  LegacyMigrationReview,
} from '../host/wiki-migration'
import type { BatchDocument, WikiProposal } from '../host/wiki-store'
import { diffCounts, diffLines } from '../shared/diff'
import { parseFrontmatter } from '../shared/frontmatter'
import type { HostApi } from './host-api'
import { Markdown } from './markdown'
import { dictionaryFor, type MessageKey } from './locales'
import { libraryStyles } from './styles'
import {
  loadPinnedTagIds,
  loadRecentDocuments,
  recordRecentDocument,
  savePinnedTagIds,
  saveRecentDocuments,
  updateRecentScroll,
  type RecentDocument,
  type RecentLayer,
} from './wiki-prefs'

/** Dictionary the panel renders with. */
type Messages = Readonly<Record<MessageKey, string>>

/** How many formal search hits the panel asks for; candidates are counted in full. */
const SEARCH_LIMIT = 20

/** How many other recent documents the home view lists. */
const HOME_RECENT_LIMIT = 5

/** Minimum milliseconds between reading-position writes while scrolling. */
const SCROLL_SAVE_MS = 200

/** The list layers a reader can enter; available knowledge is the default. */
type Layer = RecentLayer

/** The tag filter and list layer an opened document restores. */
interface OpenContext {
  readonly tags: readonly string[]
  readonly layer: Layer
}

const LAYER_LABELS: Readonly<Record<Layer, MessageKey>> = {
  available: 'wikiLayerAvailable',
  draft: 'wikiStatusDraft',
  needs_review: 'wikiStatusNeedsReview',
  sources: 'wikiDocSourceSummary',
}

const LAYER_SCOPES: Readonly<Record<Layer, {
  readonly statuses: readonly PageStatus[]
  readonly kinds: readonly WikiRecordKind[]
}>> = {
  available: { statuses: ['available'], kinds: ['knowledge_page'] },
  draft: { statuses: ['draft'], kinds: ['knowledge_page'] },
  needs_review: { statuses: ['needs_review'], kinds: ['knowledge_page'] },
  sources: { statuses: ['available'], kinds: ['source_summary'] },
}

const STATUS_LABELS: Readonly<Record<PageStatus, MessageKey>> = {
  draft: 'wikiStatusDraft',
  available: 'wikiStatusAvailable',
  needs_review: 'wikiStatusNeedsReview',
  superseded: 'wikiStatusSuperseded',
  archived: 'wikiStatusArchived',
}

const RECORD_KIND_LABELS: Readonly<Record<WikiRecordKind, MessageKey>> = {
  knowledge_page: 'wikiDocKnowledgePage',
  source_summary: 'wikiDocSourceSummary',
}

const CONFIDENTIALITY_LABELS: Readonly<Record<Confidentiality, MessageKey>> = {
  public: 'wikiConfPublic',
  internal: 'wikiConfInternal',
  confidential: 'wikiConfConfidential',
}

const SOURCE_TYPE_LABELS: Readonly<Record<SourceType, MessageKey>> = {
  article: 'wikiInboxSourceTypeArticle',
  judgment: 'wikiInboxSourceTypeJudgment',
  decision: 'wikiInboxSourceTypeDecision',
  statute: 'wikiInboxSourceTypeStatute',
  guideline: 'wikiInboxSourceTypeGuideline',
  review: 'wikiInboxSourceTypeReview',
  note: 'wikiInboxSourceTypeNote',
  webpage: 'wikiInboxSourceTypeWebpage',
  other: 'wikiInboxSourceTypeOther',
}

const ORIGIN_KIND_LABELS: Readonly<Record<OriginKind, MessageKey>> = {
  file: 'wikiInboxOriginFile',
  url: 'wikiInboxOriginUrl',
  clip: 'wikiInboxOriginClip',
  review_export: 'wikiInboxOriginReview',
}

const INBOX_STAGE_LABELS: Readonly<Record<InboxStage, MessageKey>> = {
  received: 'wikiInboxStageReceived',
  discussing: 'wikiInboxStageDiscussing',
}

type InboxOriginMode = 'clip' | 'file' | 'url'

const INBOX_ORIGIN_MODES: readonly InboxOriginMode[] = ['clip', 'file', 'url']

const ACTION_LABELS: Readonly<Record<ChangeBatchRecord['changes'][number]['action'], MessageKey>> = {
  create: 'wikiChangeCreate',
  update: 'wikiChangeUpdate',
  merge: 'wikiChangeMerge',
  retitle: 'wikiChangeRetitle',
  archive: 'wikiChangeArchive',
  relation_change: 'wikiChangeRelation',
  tag_change: 'wikiChangeTag',
  tag_catalog_change: 'wikiChangeTagCatalog',
}

const BATCH_KIND_LABELS: Readonly<Record<ChangeBatchRecord['kind'], MessageKey>> = {
  ingest: 'wikiBatchIngest',
  lint: 'wikiBatchLint',
  migration: 'wikiBatchMigration',
  manual: 'wikiBatchManual',
  rollback: 'wikiBatchRollback',
}

const RISK_LABELS: Readonly<Record<'key' | 'low', MessageKey>> = {
  key: 'wikiRiskKey',
  low: 'wikiRiskLow',
}

const MATCH_LABELS: Readonly<Record<WikiMatchField, MessageKey>> = {
  title: 'wikiMatchedTitle',
  alias: 'wikiMatchedAlias',
  body: 'wikiMatchedBody',
  evidence: 'wikiMatchedEvidence',
}

const RELATION_LABELS: Readonly<Record<RelationType, MessageKey>> = {
  contradicts: 'wikiRelContradicts',
  limits: 'wikiRelLimits',
  supersedes: 'wikiRelSupersedes',
  related: 'wikiRelRelated',
}

const ROLE_LABELS: Readonly<Record<EvidenceRole, MessageKey>> = {
  supports: 'wikiRoleSupports',
  contradicts: 'wikiRoleContradicts',
  limits: 'wikiRoleLimits',
  context: 'wikiRoleContext',
}

const SUGGESTION_REASON_LABELS: Readonly<Record<WikiTagMergeReason, MessageKey>> = {
  label_contains: 'wikiTagCenterReasonLabelContains',
  alias_match: 'wikiTagCenterReasonAliasMatch',
}

const MIGRATION_DESTINATIONS: readonly LegacyMigrationDestination[] = [
  'independent',
  'merge',
  'history',
  'defer',
]

const MIGRATION_DESTINATION_LABELS: Readonly<Record<LegacyMigrationDestination, MessageKey>> = {
  independent: 'wikiMigrationIndependent',
  merge: 'wikiMigrationMerge',
  history: 'wikiMigrationHistory',
  defer: 'wikiMigrationDefer',
}

const MIGRATION_FLAG_LABELS: Readonly<Record<LegacyMigrationFlag, MessageKey>> = {
  duplicate_content: 'wikiMigrationFlagDuplicate',
  same_title_different_content: 'wikiMigrationFlagSameTitle',
  missing_source_file: 'wikiMigrationFlagMissingFile',
  case_bound: 'wikiMigrationFlagCaseBound',
  superseded: 'wikiMigrationFlagSuperseded',
  time_bounded: 'wikiMigrationFlagTimeBounded',
}

const CARD_STATUS_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  confirmed: 'wikiMigrationCardConfirmed',
  draft: 'wikiMigrationCardDraft',
  deprecated: 'wikiMigrationCardDeprecated',
}

const FILE_CHECK_LABEL_KEYS: Readonly<Record<LegacyFileLinkCheckStatus, MessageKey>> = {
  ok: 'wikiMigrationFileCheckOk',
  missing: 'wikiMigrationFileCheckMissing',
  unreadable: 'wikiMigrationFileCheckUnreadable',
  'not-file': 'wikiMigrationFileCheckNotFile',
  'too-large': 'wikiMigrationFileCheckTooLarge',
  binary: 'wikiMigrationFileCheckBinary',
  'invalid-path': 'wikiMigrationFileCheckInvalidPath',
}

const MIGRATION_ARCHIVE_PAGE_SIZE = 25

const MIGRATION_ARCHIVE_STREAMS: readonly LegacyMigrationArchiveStream[] = [
  'drafts',
  'recall_logs',
  'task_memories',
]

const MIGRATION_ARCHIVE_STREAM_LABELS: Readonly<Record<LegacyMigrationArchiveStream, MessageKey>> = {
  drafts: 'wikiMigrationArchiveDrafts',
  recall_logs: 'wikiMigrationArchiveRecallLogs',
  task_memories: 'wikiMigrationArchiveTaskMemories',
}

/** Apply a response or error only while its request is still the latest one. */
function whenCurrent(guard: { readonly current: number }, seq: number, apply: () => void): void {
  if (guard.current === seq) apply()
}

function layerForRow(row: WikiListRow): Layer {
  if (row.record_type === 'source_summary') return 'sources'
  if (row.status === 'draft') return 'draft'
  if (row.status === 'needs_review') return 'needs_review'
  return 'available'
}

function cardStatusLabel(status: string, t: Messages): string {
  const key = CARD_STATUS_LABEL_KEYS[status]
  return key === undefined ? status : t[key]
}

function fileLinkCheckLine(check: LegacyFileLinkCheck, t: Messages): string {
  const parts: string[] = [t[FILE_CHECK_LABEL_KEYS[check.status]]]
  if (check.size_bytes !== null) parts.push(`${t.wikiMigrationFileSize}：${String(check.size_bytes)} B`)
  if (check.sha256 !== null) parts.push(`SHA-256：${check.sha256}`)
  if (check.truncated) parts.push(t.wikiMigrationFileTruncated)
  return `${t.wikiMigrationFileCheck}：${parts.join(' · ')}`
}

function MigrationFileLinkInfo({ link, t }: {
  readonly link: LegacyFileLink
  readonly t: Messages
}): ReactNode {
  const check = link.check
  return (
    <>
      <span className={link.status === 'present' ? 'iw-chip iw-chip-ok' : 'iw-chip iw-chip-warn'}>
        {`${link.path} · ${link.status === 'present' ? t.wikiMigrationFilePresent : t.wikiMigrationFileMissing}`}
      </span>
      {check === undefined ? null : (
        <>
          <span className="iw-row-meta iw-wiki-migration-file-check">{fileLinkCheckLine(check, t)}</span>
          {check.preview === '' ? null : (
            <>
              <span className="iw-row-meta">{t.wikiMigrationFilePreview}</span>
              <pre className="iw-wiki-migration-preview">{check.preview}</pre>
            </>
          )}
        </>
      )}
    </>
  )
}

function migrationStatusLabel(decision: LegacyMigrationDecision | null, t: Messages): string {
  if (decision === null) return t.wikiMigrationPending
  return t[MIGRATION_DESTINATION_LABELS[decision.destination]]
}

function MigrationReview({ api, t, onDecided, onOpenProposal }: {
  readonly api: HostApi
  readonly t: Messages
  readonly onDecided: (text: string) => void
  readonly onOpenProposal: (id: string) => void
}): ReactNode {
  const [review, setReview] = useState<LegacyMigrationReview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [targetsError, setTargetsError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [group, setGroup] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedSha, setSelectedSha] = useState<string | null>(null)
  const [detail, setDetail] = useState<LegacyMigrationEntryDetail | null>(null)
  const [destination, setDestination] = useState<LegacyMigrationDestination | ''>('')
  const [targetId, setTargetId] = useState('')
  const [targets, setTargets] = useState<readonly WikiListRow[]>([])
  const [busy, setBusy] = useState(false)
  const [archiveStream, setArchiveStream] = useState<LegacyMigrationArchiveStream>('drafts')
  const [archiveOffset, setArchiveOffset] = useState(0)
  const [archivePage, setArchivePage] = useState<LegacyMigrationArchivePage | null>(null)
  const [archiveLoading, setArchiveLoading] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const reviewSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const targetsSeqRef = useRef(0)
  const archiveSeqRef = useRef(0)

  useEffect(() => {
    const seq = ++reviewSeqRef.current
    setLoading(true)
    void (async () => {
      try {
        const next = await api.fetchWikiMigration()
        whenCurrent(reviewSeqRef, seq, () => {
          setReview(next)
          setError(null)
        })
      } catch (cause) {
        whenCurrent(reviewSeqRef, seq, () => {
          setReview(null)
          setError(describe(cause))
        })
      } finally {
        whenCurrent(reviewSeqRef, seq, () => { setLoading(false) })
      }
    })()
  }, [api, reloadToken])

  useEffect(() => {
    const seq = ++detailSeqRef.current
    if (selectedSha === null) {
      setDetail(null)
      setDetailError(null)
      return
    }
    setDetail(null)
    setDetailError(null)
    void (async () => {
      try {
        const next = await api.fetchWikiMigrationEntry(selectedSha)
        whenCurrent(detailSeqRef, seq, () => { setDetail(next) })
      } catch (cause) {
        whenCurrent(detailSeqRef, seq, () => { setDetailError(describe(cause)) })
      }
    })()
  }, [api, selectedSha, reloadToken])

  useEffect(() => {
    const seq = ++targetsSeqRef.current
    if (destination !== 'merge') return
    setTargetsError(null)
    void (async () => {
      try {
        const next = await api.fetchWikiPages({ statuses: ['available'], kinds: ['knowledge_page'] })
        whenCurrent(targetsSeqRef, seq, () => { setTargets(next) })
      } catch (cause) {
        whenCurrent(targetsSeqRef, seq, () => {
          setTargetsError(describe(cause))
          setTargets([])
        })
      }
    })()
  }, [api, destination, reloadToken])

  useEffect(() => {
    const seq = ++archiveSeqRef.current
    if (review?.archive === undefined) {
      setArchivePage(null)
      setArchiveError(null)
      return
    }
    setArchiveLoading(true)
    void (async () => {
      try {
        const next = await api.fetchWikiMigrationArchive(archiveStream, archiveOffset, MIGRATION_ARCHIVE_PAGE_SIZE)
        whenCurrent(archiveSeqRef, seq, () => {
          setArchivePage(next)
          setArchiveError(null)
        })
      } catch (cause) {
        whenCurrent(archiveSeqRef, seq, () => {
          setArchivePage(null)
          setArchiveError(describe(cause))
        })
      } finally {
        whenCurrent(archiveSeqRef, seq, () => { setArchiveLoading(false) })
      }
    })()
  }, [api, review?.archive, archiveStream, archiveOffset, reloadToken])

  const submitDecision = useCallback(async (
    contentSha256: string,
    next: LegacyMigrationDestination,
    target: string,
  ): Promise<void> => {
    setBusy(true)
    try {
      await api.decideWikiMigration({
        content_sha256: contentSha256,
        destination: next,
        ...(next === 'merge' ? { target_id: target } : {}),
      })
      const notice: MessageKey = next === 'independent'
        ? 'wikiMigrationNoticeIndependent'
        : next === 'merge'
          ? 'wikiMigrationNoticeMerge'
          : next === 'history'
            ? 'wikiMigrationNoticeHistory'
            : 'wikiMigrationNoticeDefer'
      onDecided(t[notice])
      setDestination('')
      setTargetId('')
      setError(null)
      setReloadToken(previous => previous + 1)
    } catch (cause) {
      setError(describe(cause))
    } finally {
      setBusy(false)
    }
  }, [api, onDecided, t])

  const submitReopen = useCallback(async (contentSha256: string): Promise<void> => {
    setBusy(true)
    try {
      const result = await api.reopenWikiMigration({ content_sha256: contentSha256 })
      onDecided(t[result.rejected_proposal ? 'wikiMigrationNoticeReopenProposal' : 'wikiMigrationNoticeReopen'])
      setDestination('')
      setTargetId('')
      setError(null)
      setReloadToken(previous => previous + 1)
    } catch (cause) {
      setError(describe(cause))
    } finally {
      setBusy(false)
    }
  }, [api, onDecided, t])

  if (loading) return <div className="iw-hint">{t.loading}</div>
  if (review === null) return <div className="iw-hint">{error}</div>
  const detailProposalId = detail === null ? undefined : detail.decision?.proposal_id

  const trimmed = query.trim().toLowerCase()
  const visibleEntries = review.entries.filter((entry) => {
    const matchesQuery = trimmed === ''
      || entry.title.toLowerCase().includes(trimmed)
      || entry.tags.some(tag => tag.toLowerCase().includes(trimmed))
    if (!matchesQuery) return false
    if (group === 'all') return true
    if (group.startsWith('tag:')) return entry.tags.includes(group.slice('tag:'.length))
    return entry.databases.includes(group.slice('source:'.length))
  })

  return (
    <div className="iw-wiki-migration">
      <h2>{t.wikiMigration}</h2>
      <div className="iw-wiki-migration-meta">
        <span className="iw-chip">{review.source_batch}</span>
        <span className="iw-chip">{`${t.wikiMigrationPending} ${String(review.pending)}`}</span>
        <span className="iw-chip">{`${t.wikiMigrationDecided} ${String(review.decided)}`}</span>
        <span className="iw-chip">{`${t.wikiMigrationDefer} ${String(review.deferred)}`}</span>
      </div>
      {review.archive === undefined ? null : (
        <>
          <p className="iw-hint">
            {`${t.wikiMigrationArchive}：${t.wikiMigrationArchiveDrafts} ${String(review.archive.draft_count)} · ${t.wikiMigrationArchiveRecallLogs} ${String(review.archive.recall_log_count)} · ${t.wikiMigrationArchiveTaskMemories} ${String(review.archive.task_memory_count)} · ${review.archive.imported_at}`}
          </p>
          <section className="iw-wiki-migration-archive">
            <h3>{t.wikiMigrationArchiveBrowse}</h3>
            <div className="iw-wiki-migration-archive-controls">
              {MIGRATION_ARCHIVE_STREAMS.map(stream => (
                <button
                  key={stream}
                  type="button"
                  aria-pressed={archiveStream === stream}
                  className={archiveStream === stream ? 'iw-btn iw-row-selected' : 'iw-btn'}
                  onClick={() => {
                    setArchiveStream(stream)
                    setArchiveOffset(0)
                  }}
                >
                  {t[MIGRATION_ARCHIVE_STREAM_LABELS[stream]]}
                </button>
              ))}
            </div>
            {archiveError === null ? null : <div className="iw-error" role="alert">{archiveError}</div>}
            {archiveLoading ? (
              <div className="iw-hint">{t.loading}</div>
            ) : archivePage === null ? null : (
              <>
                <div className="iw-wiki-migration-archive-pager">
                  <span className="iw-chip">{`${t.wikiMigrationArchiveTotal} ${String(archivePage.total)}`}</span>
                  <button
                    type="button"
                    className="iw-btn"
                    disabled={archivePage.offset === 0}
                    onClick={() => { setArchiveOffset(Math.max(0, archivePage.offset - archivePage.limit)) }}
                  >
                    {t.wikiMigrationArchivePrev}
                  </button>
                  <button
                    type="button"
                    className="iw-btn"
                    disabled={archivePage.offset + archivePage.limit >= archivePage.total}
                    onClick={() => { setArchiveOffset(archivePage.offset + archivePage.limit) }}
                  >
                    {t.wikiMigrationArchiveNext}
                  </button>
                </div>
                {archivePage.rows.length === 0 ? (
                  <div className="iw-empty">{t.wikiMigrationArchiveEmpty}</div>
                ) : (
                  <div className="iw-wiki-migration-archive-list">
                    {archivePage.rows.map((row, index) => (
                      <article key={`${String(archivePage.offset)}:${String(index)}`} className="iw-wiki-migration-archive-row">
                        <span className="iw-row-title">
                          {`${row.database} / ${row.id}${row.headline === '' ? '' : ` · ${row.headline}`}`}
                        </span>
                        {row.meta === '' ? null : <span className="iw-row-meta">{row.meta}</span>}
                        {row.body === '' ? null : <pre className="iw-wiki-migration-preview">{row.body}</pre>}
                        <details className="iw-wiki-migration-archive-raw">
                          <summary>{t.wikiMigrationArchiveRaw}</summary>
                          <pre className="iw-wiki-migration-preview">{row.raw}</pre>
                        </details>
                      </article>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
      {error === null ? null : <div className="iw-error" role="alert">{error}</div>}
      <div className="iw-wiki-migration-filters">
        <label className="iw-wiki-tag-field">
          <span>{t.wikiMigrationGroup}</span>
          <select
            className="iw-input"
            aria-label={t.wikiMigrationGroup}
            value={group}
            onChange={(event) => { setGroup(event.target.value) }}
          >
            <option value="all">{t.wikiMigrationAll}</option>
            <optgroup label={t.wikiMigrationSources}>
              {review.source_groups.map(item => (
                <option key={item.database} value={`source:${item.database}`}>
                  {`${item.database}（${String(item.entry_count)}）`}
                </option>
              ))}
            </optgroup>
            <optgroup label={t.wikiMigrationTags}>
              {review.tag_groups.map(item => (
                <option key={item.tag} value={`tag:${item.tag}`}>
                  {`${item.tag}（${String(item.entry_count)}）`}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label className="iw-wiki-tag-field">
          <span>{t.search}</span>
          <input
            className="iw-input"
            type="search"
            aria-label={t.wikiMigrationSearchPlaceholder}
            placeholder={t.wikiMigrationSearchPlaceholder}
            value={query}
            onChange={(event) => { setQuery(event.target.value) }}
          />
        </label>
      </div>
      <div className="iw-wiki-migration-list">
        {visibleEntries.length === 0 ? (
          <div className="iw-empty">{t.wikiMigrationEmpty}</div>
        ) : visibleEntries.map(entry => (
          <button
            key={entry.content_sha256}
            type="button"
            className={selectedSha === entry.content_sha256
              ? 'iw-row iw-row-line iw-row-flat iw-wiki-migration-entry iw-row-selected'
              : 'iw-row iw-row-line iw-row-flat iw-wiki-migration-entry'}
            onClick={() => {
              setSelectedSha(entry.content_sha256)
              setDestination('')
              setTargetId('')
            }}
          >
            <span className="iw-row-title">{entry.title}</span>
            <span className="iw-row-meta">{entry.tags.join(' · ')}</span>
            <span className="iw-row-meta">
              {`${t.wikiMigrationUsage} ${String(entry.hit_count)} / ${String(entry.cited_count)}`}
            </span>
            {entry.card_statuses.map(status => (
              <span key={status} className={status === 'confirmed' ? 'iw-chip iw-chip-ok' : 'iw-chip'}>
                {cardStatusLabel(status, t)}
              </span>
            ))}
            <span className="iw-chip">{migrationStatusLabel(entry.decision, t)}</span>
          </button>
        ))}
      </div>
      {selectedSha === null ? null : detail === null ? (
        <div className="iw-hint">{detailError ?? t.loading}</div>
      ) : (
        <section className="iw-wiki-migration-detail">
          <div className="iw-wiki-migration-head">
            <h3>{detail.entry.title}</h3>
            <span className="iw-chip">{migrationStatusLabel(detail.decision, t)}</span>
          </div>
          <div className="iw-wiki-tag-stats">
            {detail.entry.flags.map(flag => (
              <span key={flag} className="iw-chip iw-chip-warn">{t[MIGRATION_FLAG_LABELS[flag]]}</span>
            ))}
            {detail.entry.tags.map(tag => <span key={tag} className="iw-chip">{tag}</span>)}
          </div>
          <h4>{t.wikiMigrationOriginal}</h4>
          <div className="iw-wiki-migration-body">
            {detail.entry.originals[0]?.content_md ?? ''}
          </div>
          <h4>{t.wikiMigrationOriginals}</h4>
          <div className="iw-wiki-migration-originals">
            {detail.entry.originals.map(original => (
              <div key={`${original.database}:${original.id}`} className="iw-wiki-migration-original">
                <span>{`${original.database} / ${original.id} · ${original.kind_code} · ${original.updated_at}`}</span>
                <span className="iw-row-meta">{original.tags.join(' · ')}</span>
                {original.file_link === null ? null : <MigrationFileLinkInfo link={original.file_link} t={t} />}
                <span className="iw-row-meta">
                  {`${t.wikiMigrationUsage} ${String(original.usage.hit_count)} / ${String(original.usage.cited_count)}`}
                </span>
                {original.card === undefined ? null : (
                  <>
                    <span className="iw-row-meta iw-wiki-migration-card-meta">
                      {`${t.wikiMigrationCardPath}：${original.card.path} · ${t.wikiMigrationCardType}：${original.card.type || 'unknown'} · ${t.wikiMigrationCardStatus}：${cardStatusLabel(original.card.status, t)} · ${t.wikiMigrationCardDomains}：${[original.card.domain_l1, original.card.domain_l2].filter(part => part !== '').join(' / ') || '-'} · ${t.wikiMigrationCardConcept}：${original.card.concept || '-'} · ${t.wikiMigrationCardScores}：${original.card.confidence === null ? '-' : String(original.card.confidence)} / ${original.card.quality === null ? '-' : String(original.card.quality)}`}
                    </span>
                    <span className="iw-row-meta">
                      {`${t.wikiMigrationCardLinks}：${[...original.card.related_concepts, ...original.card.wiki_links].join(' · ') || '-'}`}
                    </span>
                  </>
                )}
              </div>
            ))}
          </div>
          <p className="iw-hint">{`${t.wikiMigrationProvenance} · ${review.source_batch} · ${detail.entry.content_sha256}`}</p>
          {detail.decision === null || detail.decision.destination === 'defer' ? (
            <section className="iw-wiki-migration-decide">
              <h4>{t.wikiMigrationDecideTitle}</h4>
              <p className="iw-hint">{t.wikiMigrationDecideHint}</p>
              <div className="iw-wiki-migration-destinations">
                {MIGRATION_DESTINATIONS.map(item => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={destination === item}
                    disabled={busy}
                    className={destination === item ? 'iw-btn iw-wiki-migration-dest iw-row-selected' : 'iw-btn iw-wiki-migration-dest'}
                    onClick={() => { setDestination(item) }}
                  >
                    {t[MIGRATION_DESTINATION_LABELS[item]]}
                  </button>
                ))}
              </div>
              {destination === 'merge' ? (
                <label className="iw-wiki-tag-field">
                  <span>{t.wikiMigrationTarget}</span>
                  <select
                    className="iw-input"
                    aria-label={t.wikiMigrationTarget}
                    disabled={busy}
                    value={targetId}
                    onChange={(event) => { setTargetId(event.target.value) }}
                  >
                    <option value="">{t.wikiMigrationTargetPlaceholder}</option>
                    {targets.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
                  </select>
                  {targets.length === 0 ? <span className="iw-hint">{t.wikiMigrationNoTargets}</span> : null}
                  {targetsError === null ? null : <div className="iw-error" role="alert">{targetsError}</div>}
                </label>
              ) : null}
              <div className="iw-wiki-migration-actions">
                <button
                  type="button"
                  className="iw-btn iw-btn-primary"
                  disabled={busy || destination === '' || (destination === 'merge' && targetId === '')}
                  onClick={() => {
                    void submitDecision(
                      detail.entry.content_sha256,
                      destination as LegacyMigrationDestination,
                      targetId,
                    )
                  }}
                >
                  {t.wikiMigrationConfirm}
                </button>
              </div>
            </section>
          ) : (
            <section className="iw-wiki-migration-decide">
              <p>{`${t.wikiMigrationDecided}：${migrationStatusLabel(detail.decision, t)} · ${detail.decision.decided_at}`}</p>
              {detail.reopenable ? (
                <p className="iw-hint">{t.wikiMigrationReopenHint}</p>
              ) : detail.decision.destination === 'independent' ? (
                <p className="iw-hint">{t.wikiMigrationLockedIndependent}</p>
              ) : (
                <p className="iw-hint">{t.wikiMigrationLockedMerge}</p>
              )}
              <div className="iw-wiki-migration-actions">
                {detail.proposal_pending && detailProposalId !== undefined ? (
                  <button
                    type="button"
                    className="iw-btn"
                    disabled={busy}
                    onClick={() => {
                      onOpenProposal(detailProposalId)
                    }}
                  >
                    {t.wikiMigrationOpenProposal}
                  </button>
                ) : null}
                {detail.reopenable ? (
                  <button
                    type="button"
                    className="iw-btn"
                    disabled={busy}
                    onClick={() => {
                      void submitReopen(detail.entry.content_sha256)
                    }}
                  >
                    {t.wikiMigrationReopen}
                  </button>
                ) : null}
              </div>
            </section>
          )}
        </section>
      )}
    </div>
  )
}

/** One comparison opened from a suggested tag pair. */
interface TagCenterCompareState {
  readonly suggestion: WikiTagMergeSuggestion
  readonly pair: readonly [WikiTagCenterTag, WikiTagCenterTag]
}

/** What the reader pane is showing. */
type Selection =
  | { readonly kind: 'document'; readonly id: string }
  | { readonly kind: 'proposal'; readonly id: string }
  | { readonly kind: 'tagCenter' }
  | { readonly kind: 'tagCompare'; readonly compare: TagCenterCompareState }
  | { readonly kind: 'tagEdit'; readonly tagId: string }
  | { readonly kind: 'migration' }
  | { readonly kind: 'inbox' }

/** Tag center views that share the sidebar's active highlight and empty-reader handling. */
type TagSelection = Extract<Selection, { readonly kind: 'tagCenter' | 'tagCompare' | 'tagEdit' }>

/** A person's choice for one proposal change; `modified` carries the revised body. */
type ChangeChoice =
  | { readonly decision: 'accepted' }
  | { readonly decision: 'rejected' }
  | { readonly decision: 'modified'; readonly content: string }

/** Open one DSH session by id; returns whether a session view was opened. */
export type OpenWikiSession = (sessionId: string) => boolean

/** What the panel's slot injects for the v1 reader. */
export interface WikiLibraryPanelProps {
  /** The Client's access to the library routes. */
  readonly api: HostApi
  /** Active locale id, from the Client locale service. */
  readonly localeId: string
  /** Switch back to the legacy card library view. */
  readonly onShowCards: () => void
  /** Open a newly started DSH discussion session when the Host provides the Client service. */
  readonly openSession?: OpenWikiSession
}

/** The message one failure renders as. */
function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Label one source origin for display in the inbox list and detail. */
function inboxOriginText(origin: SourceOriginRecord, t: Messages): string {
  const label = t[ORIGIN_KIND_LABELS[origin.kind]]
  const detail = origin.kind === 'file' ? origin.supplied_name : origin.url
  return detail === undefined ? label : `${label} · ${detail}`
}

/** Material Inbox: import text materials into Raw and browse their original text. */
function InboxReader({
  api,
  t,
  onOpenSession,
}: {
  readonly api: HostApi
  readonly t: Messages
  readonly onOpenSession: OpenWikiSession | undefined
}): ReactNode {
  const [items, setItems] = useState<readonly InboxItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingError, setLoadingError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<WikiInboxDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [sourceType, setSourceType] = useState<SourceType>('article')
  const [confidentiality, setConfidentiality] = useState<Confidentiality>('internal')
  const [originMode, setOriginMode] = useState<InboxOriginMode>('clip')
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([])
  const [batchError, setBatchError] = useState<string | null>(null)
  const [neighbors, setNeighbors] = useState<WikiInboxNeighbors | null>(null)
  const [neighborsError, setNeighborsError] = useState<string | null>(null)
  const [checkingNeighbors, setCheckingNeighbors] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const listSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const neighborsSeqRef = useRef(0)

  useEffect(() => {
    const seq = ++listSeqRef.current
    setLoading(true)
    void (async () => {
      try {
        const next = await api.fetchWikiInbox()
        whenCurrent(listSeqRef, seq, () => {
          setItems(next)
          setSelectedIds(previous => previous.filter(id => (
            next.some(item => item.id === id && item.stage === 'received')
          )))
          setLoadingError(null)
        })
      } catch (cause) {
        whenCurrent(listSeqRef, seq, () => { setLoadingError(describe(cause)) })
      } finally {
        whenCurrent(listSeqRef, seq, () => { setLoading(false) })
      }
    })()
  }, [api, reloadToken])

  useEffect(() => {
    const seq = ++detailSeqRef.current
    neighborsSeqRef.current += 1
    setConfirmingRemove(false)
    setNeighbors(null)
    setNeighborsError(null)
    setCheckingNeighbors(false)
    if (selectedId === null) {
      setDetail(null)
      setDetailError(null)
      return
    }
    setDetail(null)
    setDetailError(null)
    void (async () => {
      try {
        const next = await api.fetchWikiInboxItem(selectedId)
        whenCurrent(detailSeqRef, seq, () => { setDetail(next) })
      } catch (cause) {
        whenCurrent(detailSeqRef, seq, () => { setDetailError(describe(cause)) })
      }
    })()
  }, [api, selectedId, reloadToken])

  const submitMaterial = useCallback(async (): Promise<void> => {
    setNotice(null)
    setFormError(null)
    const trimmedTitle = title.trim()
    if (trimmedTitle === '') {
      setFormError(t.wikiInboxTitleRequired)
      return
    }
    const trimmedUrl = url.trim()
    if (originMode === 'url' && trimmedUrl === '') {
      setFormError(t.wikiInboxUrlRequired)
      return
    }
    if (originMode === 'file' && fileName === '') {
      setFormError(t.wikiInboxFileRequired)
      return
    }
    if (text.trim() === '') {
      setFormError(t.wikiInboxTextRequired)
      return
    }
    const origin: WikiInboxMaterialRequest['origin'] = originMode === 'file'
      ? { kind: 'file', supplied_name: fileName }
      : originMode === 'url'
        ? { kind: 'url', url: trimmedUrl }
        : { kind: 'clip' }
    setBusy(true)
    try {
      const item = await api.addWikiInboxMaterial({
        title: trimmedTitle,
        source_type: sourceType,
        confidentiality,
        text,
        origin,
      })
      setNotice(item.duplicate ? t.wikiInboxNoticeDuplicate : t.wikiInboxNoticeImported)
      setTitle('')
      setUrl('')
      setText('')
      setFileName('')
      setSelectedId(item.id)
      setReloadToken(previous => previous + 1)
    } catch (cause) {
      setFormError(describe(cause))
    } finally {
      setBusy(false)
    }
  }, [api, confidentiality, fileName, originMode, sourceType, t, text, title, url])

  const startOrganizing = useCallback(async (id: string): Promise<void> => {
    setBusy(true)
    setNotice(null)
    setDetailError(null)
    try {
      const started = await api.startWikiInboxDiscussion(id)
      const opened = onOpenSession?.(started.session_id) ?? false
      setNotice(opened ? t.wikiInboxNoticeDiscussing : `${t.wikiInboxNoticeDiscussing}（${started.session_id}）`)
      setReloadToken(previous => previous + 1)
    } catch (cause) {
      setDetailError(describe(cause))
    } finally {
      setBusy(false)
    }
  }, [api, onOpenSession, t])

  const checkNeighbors = useCallback(async (id: string): Promise<void> => {
    const seq = ++neighborsSeqRef.current
    setCheckingNeighbors(true)
    setNeighbors(null)
    setNeighborsError(null)
    try {
      const next = await api.fetchWikiInboxNeighbors(id)
      whenCurrent(neighborsSeqRef, seq, () => { setNeighbors(next) })
    } catch (cause) {
      whenCurrent(neighborsSeqRef, seq, () => { setNeighborsError(describe(cause)) })
    } finally {
      whenCurrent(neighborsSeqRef, seq, () => { setCheckingNeighbors(false) })
    }
  }, [api])

  const removeItem = useCallback(async (id: string): Promise<void> => {
    setBusy(true)
    setNotice(null)
    setDetailError(null)
    try {
      await api.removeWikiInboxItem(id)
      setConfirmingRemove(false)
      setSelectedId(null)
      setNotice(t.wikiInboxNoticeRemoved)
      setReloadToken(previous => previous + 1)
    } catch (cause) {
      setDetailError(describe(cause))
    } finally {
      setBusy(false)
    }
  }, [api, t])

  const toggleSelected = useCallback((id: string, checked: boolean): void => {
    setSelectedIds(previous => (
      checked ? [...previous, id] : previous.filter(entry => entry !== id)
    ))
  }, [])

  const startSelected = useCallback(async (ids: readonly string[]): Promise<void> => {
    setBusy(true)
    setNotice(null)
    setBatchError(null)
    try {
      let lastSessionId = ''
      for (const id of ids) {
        lastSessionId = (await api.startWikiInboxDiscussion(id)).session_id
      }
      const opened = onOpenSession?.(lastSessionId) ?? false
      setNotice(opened ? t.wikiInboxNoticeBatchDiscussing : `${t.wikiInboxNoticeBatchDiscussing}（${lastSessionId}）`)
      setSelectedIds([])
    } catch (cause) {
      setBatchError(describe(cause))
    } finally {
      setReloadToken(previous => previous + 1)
      setBusy(false)
    }
  }, [api, onOpenSession, t])

  return (
    <div className="iw-wiki-inbox">
      <h2 className="iw-read-title">{t.wikiInbox}</h2>
      {notice === null ? null : (
        <div className="iw-head iw-banner" role="status">
          <span className="iw-chip iw-chip-ok">{notice}</span>
          <span className="iw-spacer" />
          <button type="button" className="iw-btn iw-btn-quiet" onClick={() => { setNotice(null) }}>
            {t.dismiss}
          </button>
        </div>
      )}
      <section className="iw-wiki-inbox-form">
        <h3>{t.wikiInboxAdd}</h3>
        <label className="iw-wiki-inbox-field">
          <span>{t.wikiInboxTitleLabel}</span>
          <input
            className="iw-input"
            aria-label={t.wikiInboxTitleLabel}
            value={title}
            onChange={(event) => { setTitle(event.target.value) }}
          />
        </label>
        <label className="iw-wiki-inbox-field">
          <span>{t.wikiInboxSourceTypeLabel}</span>
          <select
            className="iw-input"
            aria-label={t.wikiInboxSourceTypeLabel}
            value={sourceType}
            onChange={(event) => { setSourceType(event.target.value as SourceType) }}
          >
            {(Object.keys(SOURCE_TYPE_LABELS) as SourceType[]).map(entry => (
              <option key={entry} value={entry}>{t[SOURCE_TYPE_LABELS[entry]]}</option>
            ))}
          </select>
        </label>
        <label className="iw-wiki-inbox-field">
          <span>{t.wikiConfidentiality}</span>
          <select
            className="iw-input"
            aria-label={t.wikiConfidentiality}
            value={confidentiality}
            onChange={(event) => { setConfidentiality(event.target.value as Confidentiality) }}
          >
            {(Object.keys(CONFIDENTIALITY_LABELS) as Confidentiality[]).map(entry => (
              <option key={entry} value={entry}>{t[CONFIDENTIALITY_LABELS[entry]]}</option>
            ))}
          </select>
        </label>
        <label className="iw-wiki-inbox-field">
          <span>{t.wikiInboxOriginLabel}</span>
          <select
            className="iw-input"
            aria-label={t.wikiInboxOriginLabel}
            value={originMode}
            onChange={(event) => { setOriginMode(event.target.value as InboxOriginMode) }}
          >
            {INBOX_ORIGIN_MODES.map(entry => (
              <option key={entry} value={entry}>{t[ORIGIN_KIND_LABELS[entry]]}</option>
            ))}
          </select>
        </label>
        {originMode === 'url' ? (
          <>
            <label className="iw-wiki-inbox-field">
              <span>{t.wikiInboxUrlLabel}</span>
              <input
                className="iw-input"
                type="url"
                aria-label={t.wikiInboxUrlLabel}
                placeholder={t.wikiInboxUrlPlaceholder}
                value={url}
                onChange={(event) => { setUrl(event.target.value) }}
              />
            </label>
            <span className="iw-hint">{t.wikiInboxUrlHint}</span>
          </>
        ) : null}
        {originMode === 'file' ? (
          <label className="iw-wiki-inbox-field">
            <span>{t.wikiInboxFileLabel}</span>
            <input
              key={fileName}
              type="file"
              accept=".txt,.md,.markdown,text/plain,text/markdown"
              aria-label={t.wikiInboxFileLabel}
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file === undefined) return
                setFormError(null)
                setFileName(file.name)
                void file.text().then(
                  (content) => { setText(content) },
                  (cause: unknown) => { setFormError(describe(cause)) },
                )
              }}
            />
            {fileName === '' ? null : <span className="iw-row-meta">{fileName}</span>}
          </label>
        ) : null}
        <label className="iw-wiki-inbox-field">
          <span>{t.wikiInboxTextLabel}</span>
          <textarea
            className="iw-input iw-wiki-inbox-text"
            aria-label={t.wikiInboxTextLabel}
            placeholder={t.wikiInboxTextPlaceholder}
            value={text}
            onChange={(event) => { setText(event.target.value) }}
          />
        </label>
        {formError === null ? null : (
          <div className="iw-error" role="alert">
            <span className="iw-error-text">{formError}</span>
          </div>
        )}
        <div className="iw-actions">
          <button
            type="button"
            className="iw-btn iw-btn-primary"
            disabled={busy}
            onClick={() => { void submitMaterial() }}
          >
            {t.wikiInboxSubmit}
          </button>
        </div>
      </section>
      <section>
        <div className="iw-section-title iw-wiki-section-head">
          <span>{`${t.wikiInboxItems}（${String(items.length)}）`}</span>
          <span className="iw-wiki-inbox-head-actions">
            {selectedIds.length === 0 ? null : (
              <button
                type="button"
                className="iw-btn iw-btn-primary"
                disabled={busy}
                onClick={() => { void startSelected(selectedIds) }}
              >
                {`${t.wikiInboxStartSelected}（${String(selectedIds.length)}）`}
              </button>
            )}
            <button
              type="button"
              className="iw-btn iw-btn-quiet"
              onClick={() => { setReloadToken(previous => previous + 1) }}
            >
              {t.refresh}
            </button>
          </span>
        </div>
        {batchError === null ? null : (
          <div className="iw-error" role="alert">
            <span className="iw-error-text">{batchError}</span>
          </div>
        )}
        {loadingError !== null ? (
          <div className="iw-error" role="alert">
            <span className="iw-error-text">{loadingError}</span>
            <button
              type="button"
              className="iw-btn"
              onClick={() => { setReloadToken(previous => previous + 1) }}
            >
              {t.retry}
            </button>
          </div>
        ) : loading ? (
          <div className="iw-hint">{t.loading}</div>
        ) : items.length === 0 ? (
          <div className="iw-empty">{t.wikiInboxEmpty}</div>
        ) : (
          <div className="iw-wiki-inbox-list">
            {items.map(item => (
              <div key={item.id} className="iw-wiki-inbox-row">
                <input
                  type="checkbox"
                  className="iw-wiki-inbox-select"
                  aria-label={`${t.wikiInboxSelect}：${item.title}`}
                  title={item.stage === 'received' ? t.wikiInboxSelect : t.wikiInboxStageDiscussing}
                  checked={selectedIds.includes(item.id)}
                  disabled={busy || item.stage !== 'received'}
                  onChange={(event) => { toggleSelected(item.id, event.target.checked) }}
                />
                <button
                  type="button"
                  className={selectedId === item.id
                    ? 'iw-row iw-wiki-inbox-item iw-row-selected'
                    : 'iw-row iw-wiki-inbox-item'}
                  onClick={() => { setSelectedId(item.id) }}
                >
                  <span className="iw-row-title">{item.title}</span>
                  <span className="iw-row-meta">
                    {[t[SOURCE_TYPE_LABELS[item.source_type]], t[CONFIDENTIALITY_LABELS[item.confidentiality]], t[INBOX_STAGE_LABELS[item.stage]], inboxOriginText(item.origin, t), item.imported_at].join(' · ')}
                  </span>
                  {item.duplicate ? <span className="iw-chip iw-chip-warn">{t.wikiInboxDuplicate}</span> : null}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
      {selectedId === null ? (
        <div className="iw-hint">{t.wikiInboxPick}</div>
      ) : detailError !== null ? (
        <div className="iw-error" role="alert">
          <span className="iw-error-text">{detailError}</span>
        </div>
      ) : detail === null ? (
        <div className="iw-hint">{t.loading}</div>
      ) : (
        <article className="iw-wiki-inbox-detail">
          <h3>{detail.item.title}</h3>
          <div className="iw-wiki-inbox-meta">
            <span className="iw-chip">{`${t.wikiInboxSourceId}：${detail.item.source_id}`}</span>
            <span className="iw-chip">{t[SOURCE_TYPE_LABELS[detail.item.source_type]]}</span>
            <span className="iw-chip">{t[CONFIDENTIALITY_LABELS[detail.item.confidentiality]]}</span>
            <span className="iw-chip">{t[INBOX_STAGE_LABELS[detail.item.stage]]}</span>
            <span className="iw-chip">{inboxOriginText(detail.item.origin, t)}</span>
            <span className="iw-chip">{`${t.wikiInboxImportedAt}：${detail.item.imported_at}`}</span>
            <span className="iw-chip">{`${t.wikiInboxCapturedAt}：${detail.item.captured_at}`}</span>
            <span className="iw-chip">{`${t.wikiInboxBytes}：${String(detail.item.bytes)}`}</span>
            <span className="iw-chip">{`${t.wikiInboxSha}：${detail.item.content_sha256}`}</span>
          </div>
          <div className="iw-actions">
            {detail.item.stage === 'received' ? (
              <button
                type="button"
                className="iw-btn iw-btn-primary"
                disabled={busy}
                onClick={() => { void startOrganizing(detail.item.id) }}
              >
                {t.wikiInboxStart}
              </button>
            ) : null}
            <button
              type="button"
              className="iw-btn"
              disabled={busy || checkingNeighbors}
              onClick={() => { void checkNeighbors(detail.item.id) }}
            >
              {checkingNeighbors ? t.wikiInboxNeighborsChecking : t.wikiInboxNeighborsCheck}
            </button>
            <button
              type="button"
              className="iw-btn iw-btn-danger"
              disabled={busy}
              onClick={() => { setConfirmingRemove(true) }}
            >
              {t.wikiInboxRemove}
            </button>
          </div>
          {neighborsError === null ? null : (
            <div className="iw-error" role="alert">
              <span className="iw-error-text">{neighborsError}</span>
            </div>
          )}
          {neighbors === null ? null : !neighbors.available ? (
            <p className="iw-hint">{`${t.wikiInboxNeighborsUnavailable}：${neighbors.reason}`}</p>
          ) : neighbors.candidates.length === 0 ? (
            <p className="iw-hint">{`${t.wikiInboxNeighborsNone}（≥ ${neighbors.threshold.toFixed(2)}）`}</p>
          ) : (
            <section className="iw-wiki-inbox-neighbors" aria-label={t.wikiInboxNeighborsTitle}>
              <h4>{`${t.wikiInboxNeighborsTitle}（${String(neighbors.candidates.length)}）`}</h4>
              <p className="iw-hint">{`${t.wikiInboxNeighborsHint}（≥ ${neighbors.threshold.toFixed(2)}）`}</p>
              <ul className="iw-wiki-inbox-neighbor-list">
                {neighbors.candidates.map(candidate => (
                  <li key={candidate.source_id} className="iw-wiki-inbox-neighbor">
                    <span className="iw-wiki-inbox-neighbor-score">{candidate.score.toFixed(3)}</span>
                    <span className="iw-wiki-inbox-neighbor-title">{candidate.title}</span>
                    <span className="iw-row-meta">{candidate.source_id}</span>
                    {candidate.inbox_item_ids.length === 0 ? null : (
                      <button
                        type="button"
                        className="iw-btn iw-btn-quiet"
                        onClick={() => { setSelectedId(candidate.inbox_item_ids[0] as string) }}
                      >
                        {t.wikiInboxNeighborsOpen}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {detail.item.stage === 'discussing' ? <p className="iw-hint">{t.wikiInboxDiscussingHint}</p> : null}
          {!confirmingRemove ? null : (
            <div className="iw-confirm iw-confirm-stack" role="group" aria-label={t.wikiInboxRemoveAsk}>
              <span className="iw-confirm-ask">{t.wikiInboxRemoveAsk}</span>
              <div className="iw-confirm-actions">
                <button
                  type="button"
                  className="iw-btn iw-btn-danger"
                  disabled={busy}
                  onClick={() => { void removeItem(detail.item.id) }}
                >
                  {t.wikiInboxRemoveConfirm}
                </button>
                <button
                  type="button"
                  className="iw-btn iw-btn-quiet"
                  disabled={busy}
                  onClick={() => { setConfirmingRemove(false) }}
                >
                  {t.cancel}
                </button>
              </div>
            </div>
          )}
          <h4>{t.wikiInboxOriginal}</h4>
          <pre className="iw-wiki-inbox-content">{detail.content}</pre>
        </article>
      )}
    </div>
  )
}

/** One labelled chip. */
function Chip({ label, value }: { readonly label: string; readonly value: string | number }): ReactNode {
  return (
    <span className="iw-chip">
      {label}
      <b>{value}</b>
    </span>
  )
}

/** One key/value row of a document's metadata grid. */
function Fact({ name, value }: { readonly name: string; readonly value: string }): ReactNode {
  if (value === '') return null
  return (
    <>
      <span className="iw-fact-key">{name}</span>
      <span className="iw-fact-value">{value}</span>
    </>
  )
}

/** A tag's display label, falling back to its id when the catalog no longer holds it. */
function tagLabel(id: string, tags: readonly WikiTagSummary[]): string {
  const found = tags.find(tag => tag.id === id)
  return found === undefined ? id : found.label
}

/** Active tag ids as the labels a reader picked. */
function tagLabels(ids: readonly string[], tags: readonly WikiTagSummary[]): string {
  return ids.map(id => tagLabel(id, tags)).join('、')
}

/** What a proposal document would replace: metadata, body and exact current file hash. */
interface ProposalBase {
  readonly record: KnowledgePageRecord | SourceSummaryRecord
  readonly body: string
  readonly sha256?: string
}

/** The Markdown body after a document's frontmatter. */
function documentBody(content: string): string {
  return parseFrontmatter(content).body
}

/** Parse the YAML frontmatter object of a proposal document, or `undefined` when malformed. */
function proposalMetadataOf(content: string): Record<string, unknown> | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content)
  if (match === null) return undefined
  try {
    const parsed: unknown = parseYaml(match[1] as string)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** Top-level frontmatter fields whose proposal value differs from the current record. */
function changedMetadataFields(
  current: Record<string, unknown>,
  proposed: Record<string, unknown>,
): readonly string[] {
  const keys = [...new Set([...Object.keys(current), ...Object.keys(proposed)])].sort()
  return keys.filter(key => stableJson(current[key]) !== stableJson(proposed[key]))
}

/** Rewrite only the Markdown body, preserving the frontmatter bytes exactly. */
function replaceDocumentBody(content: string, body: string): string {
  const original = documentBody(content)
  return `${content.slice(0, content.length - original.length)}${body}`
}

/** The first non-heading line of a Markdown body, collapsed for list rows. */
function summaryOfBody(body: string): string {
  for (const line of body.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    return trimmed.replace(/\s+/gu, ' ')
  }
  return ''
}

/**
 * Apply a scroll offset to the reader pane, clamping negatives to zero.
 * @param element - the reader pane element, or null before mount.
 * @param top - the desired vertical scroll offset.
 */
export function setScrollTop(element: HTMLElement | null, top: number): void {
  if (element === null) return
  element.scrollTop = Math.max(0, top)
}

/** The scope an effective search answer used, written out for the reader. */
function scopeText(scope: WikiSearchResult['scope'], tags: readonly WikiTagSummary[], t: Messages): string {
  const tagPart = scope.tags.length === 0 ? t.wikiScopeAll : tagLabels(scope.tags, tags)
  const statusPart = scope.statuses.map(status => t[STATUS_LABELS[status]]).join('、')
  const kindPart = scope.kinds.map(kind => t[RECORD_KIND_LABELS[kind]]).join('、')
  return `${t.wikiScopeTags}：${tagPart} · ${t.wikiScopeStatuses}：${statusPart} · ${t.wikiScopeKinds}：${kindPart}`
}

/** The small status hint a tag row carries beneath its label. */
function tagMeta(tag: WikiTagSummary, t: Messages): string {
  const review = tag.counts.needs_review > 0
    ? ` · ${t.wikiStatusNeedsReview} ${String(tag.counts.needs_review)}`
    : ''
  return `${t.wikiAvailable} ${String(tag.counts.available)}${review}`
}

/** One relation edge, with its counterpart as a button into that document. */
function RelationList({ title, items, side, t, onOpen }: {
  readonly title: string
  readonly items: readonly WikiRelationView[]
  readonly side: 'outgoing' | 'incoming'
  readonly t: Messages
  readonly onOpen: (id: string) => void
}): ReactNode {
  return (
    <div className="iw-wiki-relation-group">
      <div className="iw-row-meta">{`${title}（${String(items.length)}）`}</div>
      {items.map(item => {
        const counterpart = side === 'outgoing' ? item.target : item.source
        const label = counterpart.title === '' ? counterpart.id : counterpart.title
        const rationale = item.relation.rationale
        return (
          <div key={item.relation.id} className="iw-wiki-relation-item">
            <button
              type="button"
              className="iw-wikilink iw-wikilink-open"
              onClick={() => { onOpen(counterpart.id) }}
            >
              {label}
            </button>
            <span className="iw-chip">{t[RELATION_LABELS[item.relation.type]]}</span>
            {rationale === undefined ? null : <span className="iw-row-meta">{rationale}</span>}
          </div>
        )
      })}
    </div>
  )
}

/** The reader pane for one document with its evidence and both relation directions. */
function WikiDocumentReader({ detail, tags, t, onOpen }: {
  readonly detail: WikiDocumentDetail
  readonly tags: readonly WikiTagSummary[]
  readonly t: Messages
  readonly onOpen: (id: string) => void
}): ReactNode {
  const record = detail.document.record
  const recordTags = record.tags ?? []
  const { outgoing, incoming } = detail.relations
  return (
    <article>
      <h2 className="iw-read-title">{record.title}</h2>
      <div className="iw-meta">
        <Chip label={t.type} value={t[RECORD_KIND_LABELS[record.record_type]]} />
        {record.status === 'available'
          ? null
          : <span className="iw-chip iw-chip-warn">{t[STATUS_LABELS[record.status]]}</span>}
        <Chip label={t.wikiConfidentiality} value={t[CONFIDENTIALITY_LABELS[record.confidentiality]]} />
        {recordTags.map(tagId => (
          <span key={tagId} className="iw-chip">{`# ${tagLabel(tagId, tags)}`}</span>
        ))}
      </div>
      <details className="iw-details">
        <summary>{t.metadata}</summary>
        <div className="iw-facts">
          <Fact name="id" value={record.id} />
          <Fact name={t.source} value={record.record_type === 'source_summary' ? record.source_id : ''} />
          <Fact name={t.status} value={t[STATUS_LABELS[record.status]]} />
          <Fact name="updated_at" value={record.updated_at} />
        </div>
      </details>
      {record.evidence.length === 0 ? null : (
        <section className="iw-wiki-evidence">
          <div className="iw-section-title">{`${t.wikiEvidence}（${String(record.evidence.length)}）`}</div>
          {record.evidence.map(item => (
            <div key={item.id} className="iw-wiki-evidence-item">
              <span className="iw-wiki-evidence-quote">{item.quote}</span>
              <span className="iw-row-meta">{`${t[ROLE_LABELS[item.role]]} · ${item.source_id}`}</span>
            </div>
          ))}
        </section>
      )}
      <section className="iw-wiki-relations">
        <div className="iw-section-title">{t.wikiRelations}</div>
        {outgoing.length === 0 ? null : (
          <RelationList title={t.wikiOutgoing} items={outgoing} side="outgoing" t={t} onOpen={onOpen} />
        )}
        {incoming.length === 0 ? null : (
          <RelationList title={t.wikiIncoming} items={incoming} side="incoming" t={t} onOpen={onOpen} />
        )}
        {outgoing.length === 0 && incoming.length === 0 ? (
          <div className="iw-hint">{t.wikiRelationsEmpty}</div>
        ) : null}
      </section>
      <Markdown text={detail.document.body} omitLeadingHeading={record.title} />
    </article>
  )
}

/** One search hit, formal or a separately counted out-of-scope candidate. */
function WikiHitRow({ hit, tags, t, selected, onOpen }: {
  readonly hit: WikiSearchResult['hits'][number]
  readonly tags: readonly WikiTagSummary[]
  readonly t: Messages
  readonly selected: boolean
  readonly onOpen: (id: string) => void
}): ReactNode {
  return (
    <div className="iw-hit" data-selected={selected ? 'true' : 'false'}>
      <button type="button" className="iw-hit-open" onClick={() => { onOpen(hit.id) }}>
        <span className="iw-hit-head">
          <span className="iw-hit-title">{hit.title}</span>
          {hit.status === 'available'
            ? null
            : <span className="iw-chip iw-chip-warn">{t[STATUS_LABELS[hit.status]]}</span>}
        </span>
        <span className="iw-hit-snippet">{hit.summary}</span>
        {hit.snippet === '' ? null : <span className="iw-hit-snippet">{hit.snippet}</span>}
        <span className="iw-hit-matched">
          {`${t.wikiMatched}：${hit.matched.map(field => t[MATCH_LABELS[field]]).join('、')}`}
        </span>
        {hit.tags.length === 0 ? null : (
          <span className="iw-row-meta">{tagLabels(hit.tags, tags)}</span>
        )}
      </button>
    </div>
  )
}

/** The body and metadata difference one proposal document would make, or its tag YAML. */
function ProposalBodyDiff({ targetId, action, content, base, t }: {
  readonly targetId: string
  readonly action: ChangeAction
  readonly content: string
  readonly base: ProposalBase | null | undefined
  readonly t: Messages
}): ReactNode {
  if (targetId === 'tags') {
    return (
      <div className="iw-wiki-proposal-diff">
        <div className="iw-section-title">{t.wikiProposalTagsBody}</div>
        <pre className="iw-diff iw-wiki-yaml-preview">{content}</pre>
      </div>
    )
  }
  const before = action === 'create' ? '' : base?.body
  if (typeof before !== 'string') {
    return <div className="iw-hint">{t.wikiProposalCurrentUnavailable}</div>
  }
  const currentRecord = action === 'create' ? undefined : base?.record
  const proposed = proposalMetadataOf(content)
  const changedFields = currentRecord === undefined || proposed === undefined
    ? []
    : changedMetadataFields(currentRecord as unknown as Record<string, unknown>, proposed)
  const diff = diffLines(before, documentBody(content))
  const counts = diffCounts(diff)
  return (
    <div className="iw-wiki-proposal-diff">
      {changedFields.length === 0 ? null : (
        <div className="iw-wiki-proposal-meta-diff">
          <div className="iw-section-title">{t.wikiProposalMetadata}</div>
          <div className="iw-row-meta">{`${t.wikiProposalMetadataChanged}：${changedFields.join('、')}`}</div>
        </div>
      )}
      <div className="iw-section-title">{t.wikiProposalBody}</div>
      {counts.added === 0 && counts.removed === 0 ? (
        <div className="iw-hint">{t.wikiBodyUnchanged}</div>
      ) : (
        <>
          <div className="iw-row-meta">{`+${String(counts.added)} / -${String(counts.removed)}`}</div>
          <pre className="iw-diff">
            {diff.map((line, index) => (
              <div key={`d${String(index)}`} className={`iw-diff-${line.kind}`}>
                {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                {line.text}
              </div>
            ))}
          </pre>
        </>
      )}
    </div>
  )
}

/** The reader pane for one pending proposal and its per-change decisions. */
function ProposalReader({ proposal, bases, t, busy, onConfirm, onReject }: {
  readonly proposal: WikiProposal
  readonly bases: Readonly<Record<string, ProposalBase | null>>
  readonly t: Messages
  readonly busy: boolean
  readonly onConfirm: (decisions: readonly BatchDecision[], documents: readonly BatchDocument[]) => void
  readonly onReject: (decisions: readonly BatchDecision[]) => void
}): ReactNode {
  const [choices, setChoices] = useState<Readonly<Record<string, ChangeChoice>>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [confirmingReject, setConfirmingReject] = useState(false)
  const batch = proposal.batch
  const undecidedKeys = batch.changes.filter(
    change => change.risk === 'key' && choices[change.id] === undefined,
  ).length
  const isStale = (change: ChangeBatchChange): boolean => {
    if (change.before_sha256 === null) return false
    const base = bases[change.target_id]
    return base !== undefined && base !== null && base.sha256 !== undefined && base.sha256 !== change.before_sha256
  }
  const staleCount = batch.changes.filter(isStale).length
  const documentFor = (targetId: string): BatchDocument | undefined =>
    proposal.documents.find(document => document.target_id === targetId)
  const effectiveContent = (changeId: string, document: BatchDocument): string => {
    const choice = choices[changeId]
    return choice?.decision === 'modified' ? choice.content : document.content
  }
  const settle = (changeId: string, decision: 'accepted' | 'rejected'): void => {
    setChoices(previous => ({ ...previous, [changeId]: { decision } }))
  }
  const startEdit = (changeId: string, targetId: string, document: BatchDocument): void => {
    const content = effectiveContent(changeId, document)
    setDraft(targetId === 'tags' ? content : documentBody(content))
    setEditing(changeId)
  }
  const applyEdit = (changeId: string, targetId: string, document: BatchDocument): void => {
    const revised = targetId === 'tags' ? draft : replaceDocumentBody(document.content, draft)
    setEditing(null)
    if (revised === document.content) {
      setChoices(previous => previous[changeId]?.decision === 'modified'
        ? { ...previous, [changeId]: { decision: 'accepted' } }
        : previous)
      return
    }
    setChoices(previous => ({ ...previous, [changeId]: { decision: 'modified', content: revised } }))
  }
  const resetEdit = (changeId: string): void => {
    setChoices(previous => ({ ...previous, [changeId]: { decision: 'accepted' } }))
  }
  const collectedDecisions = (): BatchDecision[] => {
    const decidedAt = new Date().toISOString()
    return batch.changes.flatMap(change => {
      const choice = choices[change.id]
      return choice === undefined ? [] : [{ change_id: change.id, decision: choice.decision, decided_at: decidedAt }]
    })
  }
  const collectedDocuments = (): BatchDocument[] => batch.changes.flatMap(change => {
    const choice = choices[change.id]
    if (choice === undefined || choice.decision !== 'modified') return []
    return [{ target_id: change.target_id, content: choice.content }]
  })
  return (
    <article>
      <h2 className="iw-read-title">{t.wikiProposalTitle}</h2>
      <div className="iw-meta">
        <span className="iw-chip">{batch.id}</span>
        <Chip label={t.wikiProposalKind} value={t[BATCH_KIND_LABELS[batch.kind]]} />
        <Chip label={t.wikiConfidentiality} value={t[CONFIDENTIALITY_LABELS[batch.confidentiality]]} />
        <Chip label={t.wikiChangeCount} value={batch.changes.length} />
        {undecidedKeys === 0 ? null : (
          <span className="iw-chip iw-chip-warn">{`${t.wikiUndecided} ${String(undecidedKeys)}`}</span>
        )}
      </div>
      {batch.changes.length === 0 ? (
        <div className="iw-empty">{t.wikiChangesEmpty}</div>
      ) : batch.changes.map(change => {
        const choice = choices[change.id]
        const document = documentFor(change.target_id)
        const editingThis = editing === change.id
        return (
          <div
            key={change.id}
            className="iw-wiki-proposal-change"
            data-risk={change.risk}
            data-decision={choice?.decision ?? 'none'}
            data-target={change.target_id}
          >
            <div className="iw-wiki-proposal-head">
              <span className="iw-wiki-proposal-action">{t[ACTION_LABELS[change.action]]}</span>
              <span className="iw-wiki-proposal-target">{change.target_id}</span>
              <span className={change.risk === 'key' ? 'iw-chip iw-chip-warn' : 'iw-chip'}>
                {t[RISK_LABELS[change.risk]]}
              </span>
              {choice?.decision === 'modified' ? (
                <span className="iw-chip iw-chip-ok">{t.wikiModified}</span>
              ) : null}
            </div>
            <div className="iw-row-meta">{change.reason}</div>
            {isStale(change) ? <div className="iw-error" role="alert">{t.wikiProposalStale}</div> : null}
            {document === undefined ? (
              <div className="iw-hint">{t.wikiProposalMissingDoc}</div>
            ) : editingThis ? (
              <div className="iw-wiki-proposal-edit">
                <textarea
                  className="iw-wiki-body-editor"
                  aria-label={t.wikiEditBody}
                  value={draft}
                  disabled={busy}
                  onChange={(event) => { setDraft(event.target.value) }}
                />
                <div className="iw-actions">
                  <button
                    type="button"
                    className="iw-btn iw-btn-primary"
                    disabled={busy}
                    onClick={() => { applyEdit(change.id, change.target_id, document) }}
                  >
                    {t.wikiApplyEdit}
                  </button>
                  <button
                    type="button"
                    className="iw-btn iw-btn-quiet"
                    disabled={busy}
                    onClick={() => { setEditing(null) }}
                  >
                    {t.wikiCancelEdit}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="iw-actions">
                  <button
                    type="button"
                    className="iw-btn"
                    disabled={busy}
                    onClick={() => { startEdit(change.id, change.target_id, document) }}
                  >
                    {t.wikiEditBody}
                  </button>
                  {choice?.decision === 'modified' ? (
                    <button
                      type="button"
                      className="iw-btn iw-btn-quiet"
                      disabled={busy}
                      onClick={() => { resetEdit(change.id) }}
                    >
                      {t.wikiResetEdit}
                    </button>
                  ) : null}
                </div>
                <ProposalBodyDiff
                  targetId={change.target_id}
                  action={change.action}
                  content={effectiveContent(change.id, document)}
                  base={bases[change.target_id]}
                  t={t}
                />
              </>
            )}
            <div className="iw-actions">
              <button
                type="button"
                className={choice?.decision === 'accepted' ? 'iw-btn iw-btn-primary' : 'iw-btn'}
                aria-pressed={choice?.decision === 'accepted'}
                disabled={busy}
                onClick={() => { settle(change.id, 'accepted') }}
              >
                {t.wikiAccept}
              </button>
              <button
                type="button"
                className={choice?.decision === 'rejected' ? 'iw-btn iw-btn-danger' : 'iw-btn'}
                aria-pressed={choice?.decision === 'rejected'}
                disabled={busy}
                onClick={() => { settle(change.id, 'rejected') }}
              >
                {t.wikiRejectChange}
              </button>
            </div>
          </div>
        )
      })}
      {undecidedKeys === 0 ? null : <div className="iw-hint">{t.wikiDecideKeyFirst}</div>}
      {!confirmingReject ? null : (
        <div className="iw-confirm iw-confirm-stack" role="group" aria-label={t.wikiRejectProposalAsk}>
          <span className="iw-confirm-ask">{t.wikiRejectProposalAsk}</span>
          <div className="iw-confirm-actions">
            <button
              type="button"
              className="iw-btn iw-btn-danger"
              disabled={busy}
              onClick={() => { onReject(collectedDecisions()) }}
            >
              {t.wikiRejectProposal}
            </button>
            <button
              type="button"
              className="iw-btn iw-btn-quiet"
              disabled={busy}
              onClick={() => { setConfirmingReject(false) }}
            >
              {t.cancel}
            </button>
          </div>
        </div>
      )}
      <div className="iw-actions">
        <button
          type="button"
          className="iw-btn iw-btn-primary"
          disabled={busy || undecidedKeys > 0 || staleCount > 0}
          onClick={() => { onConfirm(collectedDecisions(), collectedDocuments()) }}
        >
          {t.wikiConfirmProposal}
        </button>
        <button
          type="button"
          className="iw-btn iw-btn-danger"
          disabled={busy}
          onClick={() => { setConfirmingReject(true) }}
        >
          {t.wikiRejectProposal}
        </button>
      </div>
    </article>
  )
}

/** The sidebar meta line of the tag center entry. */
function tagCenterMeta(center: WikiTagCenter | null, t: Messages): string {
  if (center === null) return ''
  if (center.suggestions.length === 0) return t.wikiTagCenterSuggestionsEmpty
  return `${t.wikiTagCenterSuggestions} ${String(center.suggestions.length)}`
}

/** Resolve a tag usage row, falling back to an empty placeholder for stale ids. */
function usageFor(id: string, center: WikiTagCenter): WikiTagCenterTag {
  const found = center.tags.find(tag => tag.id === id)
  if (found !== undefined) return found
  return {
    id,
    label: id,
    aliases: [],
    counts: { draft: 0, available: 0, needs_review: 0, superseded: 0, archived: 0 },
    page_count: 0,
    source_count: 0,
    recent_used_at: null,
    sample_pages: [],
  }
}

/** The tag center overview: merge suggestions, active usage and merged history. */
function TagCenterReader({ center, t, busy, pinned, onTogglePin, onCompare, onEdit, onUnmerge }: {
  readonly center: WikiTagCenter
  readonly t: Messages
  readonly busy: boolean
  readonly pinned: readonly string[]
  readonly onTogglePin: (tagId: string) => void
  readonly onCompare: (suggestion: WikiTagMergeSuggestion) => void
  readonly onEdit: (tagId: string) => void
  readonly onUnmerge: (mergeTagId: string) => void
}): ReactNode {
  const pinnedTags = center.tags.filter(tag => pinned.includes(tag.id))
  const otherTags = center.tags.filter(tag => !pinned.includes(tag.id))
  const activeRow = (tag: WikiTagCenterTag, isPinned: boolean): ReactNode => (
    <div
      key={tag.id}
      className={isPinned
        ? 'iw-row iw-row-line iw-row-flat iw-wiki-tag-active iw-wiki-tag-pinned'
        : 'iw-row iw-row-line iw-row-flat iw-wiki-tag-active'}
    >
      <span className="iw-row-title">{tag.label}</span>
      {tag.aliases.length === 0 ? null : (
        <span className="iw-row-meta">{`${t.wikiTagCenterAliases}：${tag.aliases.join('、')}`}</span>
      )}
      <span className="iw-row-meta">
        {`${t.wikiTagCenterPageCount} ${String(tag.page_count)} · ${t.wikiTagCenterSourceCount} ${String(tag.source_count)}`}
      </span>
      <button
        type="button"
        className={isPinned ? 'iw-btn iw-btn-pinned' : 'iw-btn'}
        aria-pressed={isPinned}
        onClick={() => { onTogglePin(tag.id) }}
      >
        {isPinned ? t.wikiTagCenterPinned : t.wikiTagCenterPin}
      </button>
      <button
        type="button"
        className="iw-btn"
        disabled={busy}
        onClick={() => { onEdit(tag.id) }}
      >
        {t.wikiTagCenterEdit}
      </button>
    </div>
  )
  return (
    <article className="iw-wiki-tag-center">
      <h2 className="iw-read-title">{t.wikiTagCenter}</h2>
      <section className="iw-wiki-tag-center-section">
        <div className="iw-section-title">{`${t.wikiTagCenterSuggestions}（${String(center.suggestions.length)}）`}</div>
        {center.suggestions.length === 0 ? (
          <div className="iw-hint">{t.wikiTagCenterSuggestionsEmpty}</div>
        ) : center.suggestions.map(suggestion => (
          <div
            key={`${suggestion.tag_ids[0]}-${suggestion.tag_ids[1]}`}
            className="iw-wiki-tag-suggestion"
            data-reason={suggestion.reason}
          >
            <div className="iw-wiki-proposal-head">
              <span className="iw-wiki-proposal-action">{tagLabel(suggestion.tag_ids[0], center.tags)}</span>
              <span className="iw-row-meta">↔</span>
              <span className="iw-wiki-proposal-action">{tagLabel(suggestion.tag_ids[1], center.tags)}</span>
            </div>
            <div className="iw-row-meta">
              {`${t[SUGGESTION_REASON_LABELS[suggestion.reason]]} · ${t.wikiTagCenterSharedPages} ${String(suggestion.shared_pages)}`}
            </div>
            <div className="iw-actions">
              <button type="button" className="iw-btn" disabled={busy} onClick={() => { onCompare(suggestion) }}>
                {t.wikiTagCenterCompare}
              </button>
            </div>
          </div>
        ))}
      </section>
      <section className="iw-wiki-tag-center-section">
        <div className="iw-section-title">{`${t.wikiTagCenterActive}（${String(center.tags.length)}）`}</div>
        {center.tags.length === 0 ? (
          <div className="iw-hint">{t.wikiTagCenterNoTags}</div>
        ) : (
          <>
            {pinnedTags.length === 0 ? null : (
              <>
                <div className="iw-wiki-tag-group-title">
                  {`${t.wikiTagCenterPinned}（${String(pinnedTags.length)}）`}
                </div>
                {pinnedTags.map(tag => activeRow(tag, true))}
              </>
            )}
            {otherTags.length === 0 ? null : (
              <>
                {pinnedTags.length === 0 ? null : (
                  <div className="iw-wiki-tag-group-title">
                    {`${t.wikiTagCenterOtherActive}（${String(otherTags.length)}）`}
                  </div>
                )}
                {otherTags.map(tag => activeRow(tag, false))}
              </>
            )}
          </>
        )}
      </section>
      {center.merged.length === 0 ? null : (
        <section className="iw-wiki-tag-center-section">
          <div className="iw-section-title">{`${t.wikiTagCenterMerged}（${String(center.merged.length)}）`}</div>
          {center.merged.map(tag => (
            <div key={tag.id} className="iw-row iw-row-line iw-row-flat iw-wiki-tag-merged">
              <span className="iw-row-title">{tag.label}</span>
              <span className="iw-row-meta">
                {`${t.wikiTagCenterMergedInto} ${tag.merged_into_label} · ${tag.merged_at}`}
              </span>
              <button
                type="button"
                className="iw-btn"
                disabled={busy}
                onClick={() => { onUnmerge(tag.id) }}
              >
                {t.wikiTagCenterUnmerge}
              </button>
            </div>
          ))}
        </section>
      )}
    </article>
  )
}

/** The edit form for one active tag's display label and aliases. */
function TagCenterEdit({ tag, t, busy, onBack, onSubmit }: {
  readonly tag: WikiTagCenterTag
  readonly t: Messages
  readonly busy: boolean
  readonly onBack: () => void
  readonly onSubmit: (tagId: string, label: string, aliases: readonly string[]) => void
}): ReactNode {
  const [label, setLabel] = useState(tag.label)
  const [aliasesText, setAliasesText] = useState(tag.aliases.join('\n'))
  const trimmedLabel = label.trim()
  const aliases = aliasesText
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '')
  const unchanged = trimmedLabel === tag.label
    && aliases.length === tag.aliases.length
    && aliases.every((alias, index) => alias === tag.aliases[index])
  return (
    <article className="iw-wiki-tag-center">
      <h2 className="iw-read-title">{`${t.wikiTagCenterEditTitle}：${tag.label}`}</h2>
      <div className="iw-hint">{t.wikiTagCenterEditHint}</div>
      <div className="iw-wiki-tag-edit">
        <label className="iw-wiki-tag-field">
          <span>{t.wikiTagCenterLabel}</span>
          <input
            className="iw-input"
            value={label}
            disabled={busy}
            onChange={(event) => { setLabel(event.target.value) }}
          />
        </label>
        <label className="iw-wiki-tag-field">
          <span>{t.wikiTagCenterAliases}</span>
          <textarea
            className="iw-wiki-body-editor iw-wiki-tag-alias-editor"
            placeholder={t.wikiTagCenterAliasesPlaceholder}
            value={aliasesText}
            disabled={busy}
            onChange={(event) => { setAliasesText(event.target.value) }}
          />
        </label>
      </div>
      <div className="iw-actions">
        <button type="button" className="iw-btn" onClick={onBack}>{t.wikiTagCenterBack}</button>
        <button
          type="button"
          className="iw-btn iw-btn-primary"
          disabled={busy || trimmedLabel === '' || unchanged}
          onClick={() => { onSubmit(tag.id, trimmedLabel, aliases) }}
        >
          {t.wikiTagCenterSaveProposal}
        </button>
      </div>
    </article>
  )
}

/** The side-by-side comparison page for one suggested tag merge. */
function TagCenterCompare({ pair, suggestion, t, busy, onBack, onCreateMerge }: {
  readonly pair: readonly [WikiTagCenterTag, WikiTagCenterTag]
  readonly suggestion: WikiTagMergeSuggestion
  readonly t: Messages
  readonly busy: boolean
  readonly onBack: () => void
  readonly onCreateMerge: (keepId: string, mergeId: string) => void
}): ReactNode {
  const [keepId, setKeepId] = useState<string | null>(null)
  const [first, second] = pair
  const selected = keepId === null ? undefined : pair.find(tag => tag.id === keepId)
  const chosen = selected === undefined
    ? null
    : { keep: selected, alias: selected.id === first.id ? second : first }
  return (
    <article className="iw-wiki-tag-center">
      <h2 className="iw-read-title">{t.wikiTagCenterCompareTitle}</h2>
      <div className="iw-hint">{t.wikiTagCenterCompareHint}</div>
      <div className="iw-wiki-compare-grid">
        {pair.map(tag => {
          const selectedTag = keepId === tag.id
          return (
            <label
              key={tag.id}
              className={selectedTag ? 'iw-wiki-compare-card iw-wiki-compare-card-selected' : 'iw-wiki-compare-card'}
              data-keep={selectedTag ? 'true' : 'false'}
            >
              <div className="iw-wiki-compare-head">
                <span className="iw-wiki-proposal-action">{tag.label}</span>
                <input
                  type="radio"
                  name={`keep-${suggestion.tag_ids[0]}-${suggestion.tag_ids[1]}`}
                  checked={selectedTag}
                  aria-label={`${t.wikiTagCenterKeep} ${tag.label}`}
                  onChange={() => { setKeepId(tag.id) }}
                />
              </div>
              {tag.aliases.length === 0 ? null : (
                <div className="iw-row-meta">{`${t.wikiTagCenterAliases}：${tag.aliases.join('、')}`}</div>
              )}
              <div className="iw-wiki-tag-stats">
                <span className="iw-chip">{`${t.wikiTagCenterPageCount} ${String(tag.page_count)}`}</span>
                <span className="iw-chip">{`${t.wikiTagCenterSourceCount} ${String(tag.source_count)}`}</span>
                <span className="iw-chip">
                  {tag.recent_used_at === null
                    ? t.wikiTagCenterNeverUsed
                    : `${t.wikiTagCenterRecent} ${tag.recent_used_at}`}
                </span>
              </div>
              <div className="iw-section-title">{t.wikiTagCenterRepresentative}</div>
              {tag.sample_pages.length === 0 ? (
                <div className="iw-hint">{t.wikiTagCenterNoPages}</div>
              ) : tag.sample_pages.map(page => (
                <div key={page.id} className="iw-wiki-tag-sample">
                  <span className="iw-row-title">{page.title}</span>
                  {page.status === 'available'
                    ? null
                    : <span className="iw-chip iw-chip-warn">{t[STATUS_LABELS[page.status]]}</span>}
                </div>
              ))}
            </label>
          )
        })}
      </div>
      {chosen === null ? (
        <div className="iw-hint">{t.wikiTagCenterChooseKeep}</div>
      ) : (
        <div className="iw-wiki-compare-preview">
          <strong>{`${t.wikiTagCenterMergePreview}：${chosen.keep.label}`}</strong>
          <div className="iw-row-meta">
            {`${t.wikiTagCenterUnionPages} ${String(chosen.keep.page_count + chosen.alias.page_count - suggestion.shared_pages)} · ${t.wikiTagCenterSharedPages} ${String(suggestion.shared_pages)} · ${chosen.alias.label} ${t.wikiTagCenterAliasSuffix}`}
          </div>
        </div>
      )}
      <div className="iw-actions">
        <button type="button" className="iw-btn" onClick={onBack}>{t.wikiTagCenterBack}</button>
        <button
          type="button"
          className="iw-btn iw-btn-primary"
          disabled={busy || chosen === null}
          onClick={chosen === null ? undefined : () => { onCreateMerge(chosen.keep.id, chosen.alias.id) }}
        >
          {t.wikiTagCenterCreateProposal}
        </button>
      </div>
    </article>
  )
}

/** The home view: continue reading, pinned tags, recent topics and pending batches. */
function WikiHomeReader({
  recent,
  tags,
  pinned,
  proposals,
  t,
  onContinue,
  onOpenTag,
  onOpenTagCenter,
  onOpenProposal,
  onOpenInbox,
}: {
  readonly recent: readonly RecentDocument[]
  readonly tags: readonly WikiTagSummary[]
  readonly pinned: readonly string[]
  readonly proposals: readonly WikiProposal[]
  readonly t: Messages
  readonly onContinue: (entry: RecentDocument) => void
  readonly onOpenTag: (tagId: string) => void
  readonly onOpenTagCenter: () => void
  readonly onOpenProposal: (id: string) => void
  readonly onOpenInbox: () => void
}): ReactNode {
  const latest = recent[0]
  const otherRecent = recent.slice(1, HOME_RECENT_LIMIT + 1)
  const pinnedTags = tags.filter(tag => pinned.includes(tag.id))
  return (
    <article className="iw-wiki-home">
      <h2 className="iw-read-title">{t.wikiHome}</h2>
      {proposals.length === 0 ? null : (
        <section className="iw-wiki-home-section">
          <div className="iw-wiki-proposal-head">
            <span className="iw-chip iw-chip-warn">
              {`${t.wikiHomePending}（${String(proposals.length)}）`}
            </span>
            <span className="iw-spacer" />
            {proposals.slice(0, 1).map(proposal => (
              <button
                key={proposal.batch.id}
                type="button"
                className="iw-btn"
                onClick={() => { onOpenProposal(proposal.batch.id) }}
              >
                {t.wikiHomePendingOpen}
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="iw-wiki-home-section">
        <div className="iw-section-title">{t.wikiContinueReading}</div>
        {latest === undefined ? (
          <div className="iw-hint">{t.wikiHomeNoRecent}</div>
        ) : (
          <div className="iw-wiki-continue-card">
            <div className="iw-wiki-proposal-head">
              <span className="iw-wiki-proposal-action">{latest.title}</span>
              {latest.scroll_top > 0 ? (
                <span className="iw-chip">{t.wikiResumePosition}</span>
              ) : null}
            </div>
            {latest.summary === '' ? null : <div className="iw-row-meta">{latest.summary}</div>}
            {latest.tags.length === 0 ? null : (
              <div className="iw-row-meta">
                {latest.tags.map(tagId => `# ${tagLabel(tagId, tags)}`).join(' ')}
              </div>
            )}
            <div className="iw-actions">
              <button
                type="button"
                className="iw-btn iw-btn-primary"
                onClick={() => { onContinue(latest) }}
              >
                {t.wikiContinueReadingAction}
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="iw-wiki-home-section">
        <div className="iw-section-title">{t.wikiInboxHomeTitle}</div>
        <p className="iw-hint">{t.wikiInboxHomeHint}</p>
        <div className="iw-actions">
          <button type="button" className="iw-btn iw-btn-primary" onClick={onOpenInbox}>
            {t.wikiInboxHomeAction}
          </button>
        </div>
      </section>
      <section className="iw-wiki-home-section">
        <div className="iw-section-title iw-wiki-section-head">
          <span>{t.wikiMyTags}</span>
          <button type="button" className="iw-btn iw-btn-quiet" onClick={onOpenTagCenter}>
            {t.wikiAllTags}
          </button>
        </div>
        {pinnedTags.length === 0 ? (
          <div className="iw-hint">{t.wikiHomeNoPinnedTags}</div>
        ) : (
          <div className="iw-wiki-home-tags">
            {pinnedTags.map(tag => (
              <button
                key={tag.id}
                type="button"
                className="iw-wiki-home-tag"
                onClick={() => { onOpenTag(tag.id) }}
              >
                <span className="iw-row-title">{tag.label}</span>
                <span className="iw-row-meta">{tagMeta(tag, t)}</span>
              </button>
            ))}
          </div>
        )}
      </section>
      {otherRecent.length === 0 ? null : (
        <section className="iw-wiki-home-section">
          <div className="iw-section-title">
            {`${t.wikiRecentTopics}（${String(otherRecent.length)}）`}
          </div>
          {otherRecent.map(entry => (
            <button
              key={entry.id}
              type="button"
              className="iw-row iw-wiki-doc-row"
              onClick={() => { onContinue(entry) }}
            >
              <span className="iw-row-title">{entry.title}</span>
              {entry.summary === '' ? null : <span className="iw-row-meta">{entry.summary}</span>}
              <span className="iw-row-meta">{`${t.wikiOpenedAt} ${entry.opened_at}`}</span>
            </button>
          ))}
        </section>
      )}
    </article>
  )
}

/** Read the current documents a proposal's non-create changes would replace. */
async function loadProposalBases(
  api: HostApi,
  proposal: WikiProposal,
): Promise<Record<string, ProposalBase | null>> {
  const targets = proposal.batch.changes
    .filter(change => change.target_id !== 'tags' && change.action !== 'create')
    .map(change => change.target_id)
  const entries = await Promise.all(targets.map(async (targetId): Promise<[string, ProposalBase | null]> => {
    try {
      const detail = await api.fetchWikiDocument(targetId)
      return [targetId, {
        record: detail.document.record,
        body: detail.document.body,
        ...(detail.document.sha256 === undefined ? {} : { sha256: detail.document.sha256 }),
      }]
    } catch {
      return [targetId, null]
    }
  }))
  return Object.fromEntries(entries)
}

/**
 * Render the v1 knowledge reader panel.
 * @param props - the injected host API, active locale id and legacy switch.
 * @returns the panel.
 */
export function WikiLibraryPanel({ api, localeId, onShowCards, openSession }: WikiLibraryPanelProps): ReactNode {
  const t = dictionaryFor(localeId)
  const [tags, setTags] = useState<readonly WikiTagSummary[]>([])
  const [tagsLoading, setTagsLoading] = useState(true)
  const [tagCenter, setTagCenter] = useState<WikiTagCenter | null>(null)
  const [tagCenterLoading, setTagCenterLoading] = useState(true)
  const [proposals, setProposals] = useState<readonly WikiProposal[]>([])
  const [pages, setPages] = useState<readonly WikiListRow[]>([])
  const [pagesLoading, setPagesLoading] = useState(true)
  const [selectedTags, setSelectedTags] = useState<readonly string[]>([])
  const [layer, setLayer] = useState<Layer>('available')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [detail, setDetail] = useState<WikiDocumentDetail | null>(null)
  const [proposalView, setProposalView] = useState<WikiProposal | null>(null)
  const [proposalBases, setProposalBases] = useState<Readonly<Record<string, ProposalBase | null>>>({})
  const [readerLoading, setReaderLoading] = useState(false)
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({})
  const [notice, setNotice] = useState<{ readonly kind: 'ok' | 'warn'; readonly text: string } | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [query, setQuery] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [searchAll, setSearchAll] = useState(false)
  const [searching, setSearching] = useState(false)
  const [found, setFound] = useState<WikiSearchResult | null>(null)
  const [candidatesOpen, setCandidatesOpen] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [pinnedTagIds, setPinnedTagIds] = useState<readonly string[]>(() => loadPinnedTagIds())
  const [recentDocs, setRecentDocs] = useState<readonly RecentDocument[]>(() => loadRecentDocuments())
  const recentRef = useRef<readonly RecentDocument[]>(recentDocs)
  const openContextRef = useRef<OpenContext>({ tags: [], layer: 'available' })
  const restoreScrollRef = useRef<number | null>(null)
  const readRef = useRef<HTMLElement | null>(null)
  const lastScrollSaveRef = useRef(0)
  const tagsSeqRef = useRef(0)
  const tagCenterSeqRef = useRef(0)
  const pagesSeqRef = useRef(0)
  const selectionSeqRef = useRef(0)
  const searchSeqRef = useRef(0)
  const lastSelectionRef = useRef<Selection | null>(null)
  const failed = Object.values(errors)[0] ?? null

  const clearError = useCallback((area: string): void => {
    setErrors((previous) => {
      if (!(area in previous)) return previous
      const next = { ...previous }
      delete next[area]
      return next
    })
  }, [])

  const reportError = useCallback((area: string, cause: unknown): void => {
    setErrors(previous => ({ ...previous, [area]: describe(cause) }))
  }, [])

  const reload = useCallback((): void => {
    setErrors({})
    setReloadToken(previous => previous + 1)
  }, [])

  const togglePinnedTag = useCallback((tagId: string): void => {
    const next = pinnedTagIds.includes(tagId)
      ? pinnedTagIds.filter(id => id !== tagId)
      : [...pinnedTagIds, tagId]
    setPinnedTagIds(next)
    savePinnedTagIds(next)
  }, [pinnedTagIds])

  useEffect(() => {
    const seq = ++tagsSeqRef.current
    setTagsLoading(true)
    clearError('tags')
    void (async () => {
      try {
        const [nextTags, nextProposals] = await Promise.all([api.fetchWikiTags(), api.fetchWikiProposals()])
        whenCurrent(tagsSeqRef, seq, () => {
          setTags(nextTags)
          setProposals(nextProposals)
        })
      } catch (cause) {
        whenCurrent(tagsSeqRef, seq, () => { reportError('tags', cause) })
      } finally {
        whenCurrent(tagsSeqRef, seq, () => { setTagsLoading(false) })
      }
    })()
  }, [api, reloadToken, clearError, reportError])

  useEffect(() => {
    const seq = ++tagCenterSeqRef.current
    setTagCenterLoading(true)
    clearError('tagCenter')
    void (async () => {
      try {
        const next = await api.fetchWikiTagCenter()
        whenCurrent(tagCenterSeqRef, seq, () => { setTagCenter(next) })
      } catch (cause) {
        whenCurrent(tagCenterSeqRef, seq, () => {
          reportError('tagCenter', cause)
          setTagCenter(null)
        })
      } finally {
        whenCurrent(tagCenterSeqRef, seq, () => { setTagCenterLoading(false) })
      }
    })()
  }, [api, reloadToken, clearError, reportError])

  useEffect(() => {
    const seq = ++pagesSeqRef.current
    setPagesLoading(true)
    clearError('pages')
    const spec = LAYER_SCOPES[layer]
    const scope: WikiSearchOptions = selectedTags.length === 0
      ? { statuses: spec.statuses, kinds: spec.kinds }
      : { tags: selectedTags, statuses: spec.statuses, kinds: spec.kinds }
    void (async () => {
      try {
        const next = await api.fetchWikiPages(scope)
        whenCurrent(pagesSeqRef, seq, () => { setPages(next) })
      } catch (cause) {
        whenCurrent(pagesSeqRef, seq, () => {
          reportError('pages', cause)
          setPages([])
        })
      } finally {
        whenCurrent(pagesSeqRef, seq, () => { setPagesLoading(false) })
      }
    })()
  }, [api, layer, selectedTags, reloadToken, clearError, reportError])

  useEffect(() => {
    const seq = ++selectionSeqRef.current
    const isNewSelection = lastSelectionRef.current !== selection
    lastSelectionRef.current = selection
    if (selection === null || selection.kind !== 'document') {
      setScrollTop(readRef.current, 0)
    }
    if (selection === null) {
      setDetail(null)
      setProposalView(null)
      setProposalBases({})
      setReaderLoading(false)
      clearError('selection')
      return
    }
    if (selection.kind === 'tagCenter' || selection.kind === 'tagCompare' || selection.kind === 'tagEdit') {
      setDetail(null)
      setProposalView(null)
      setProposalBases({})
      setReaderLoading(false)
      clearError('selection')
      return
    }
    if (selection.kind === 'migration' || selection.kind === 'inbox') {
      setDetail(null)
      setProposalView(null)
      setProposalBases({})
      setReaderLoading(false)
      clearError('selection')
      return
    }
    setReaderLoading(true)
    clearError('selection')
    void (async () => {
      try {
        if (selection.kind === 'document') {
          const loaded = await api.fetchWikiDocument(selection.id)
          whenCurrent(selectionSeqRef, seq, () => {
            const record = loaded.document.record
            if (isNewSelection) {
              const existing = recentRef.current.find(item => item.id === record.id)
              const context = openContextRef.current
              const entry: RecentDocument = {
                id: record.id,
                title: record.title,
                summary: summaryOfBody(loaded.document.body),
                tags: record.tags ?? [],
                opened_at: new Date().toISOString(),
                scroll_top: existing === undefined ? 0 : existing.scroll_top,
                scope_tags: context.tags,
                layer: context.layer,
              }
              const nextRecent = recordRecentDocument(recentRef.current, entry)
              recentRef.current = nextRecent
              setRecentDocs(nextRecent)
              saveRecentDocuments(nextRecent)
            }
            setDetail(loaded)
            setProposalView(null)
            setProposalBases({})
          })
        } else {
          const proposal = await api.fetchWikiProposal(selection.id)
          const bases = await loadProposalBases(api, proposal)
          whenCurrent(selectionSeqRef, seq, () => {
            setProposalView(proposal)
            setProposalBases(bases)
            setDetail(null)
          })
        }
      } catch (cause) {
        whenCurrent(selectionSeqRef, seq, () => {
          reportError('selection', cause)
          setDetail(null)
          setProposalView(null)
          setProposalBases({})
        })
      } finally {
        whenCurrent(selectionSeqRef, seq, () => { setReaderLoading(false) })
      }
    })()
  }, [api, selection, reloadToken, clearError, reportError])

  useEffect(() => {
    if (selection === null || selection.kind !== 'document' || detail === null) return
    const top = restoreScrollRef.current
    if (top === null) return
    restoreScrollRef.current = null
    setScrollTop(readRef.current, top)
  }, [detail, selection])

  useEffect(() => () => {
    saveRecentDocuments(recentRef.current)
  }, [selection])

  const resetSearch = useCallback((): void => {
    searchSeqRef.current += 1
    setQuery('')
    setSubmitted('')
    setFound(null)
    setCandidatesOpen(false)
    setSearching(false)
    clearError('search')
  }, [clearError])

  const toggleTag = useCallback((id: string): void => {
    setSelectedTags(previous => previous.includes(id)
      ? previous.filter(tag => tag !== id)
      : [...previous, id])
    if (submitted !== '') resetSearch()
  }, [submitted, resetSearch])

  const clearTags = useCallback((): void => {
    setSelectedTags([])
    resetSearch()
  }, [resetSearch])

  const executeSearch = useCallback(async (text: string, all: boolean): Promise<void> => {
    const seq = ++searchSeqRef.current
    const trimmed = text.trim()
    if (trimmed === '') {
      setSubmitted('')
      setSearching(false)
      setFound(null)
      setCandidatesOpen(false)
      clearError('search')
      return
    }
    setSubmitted(trimmed)
    setSearching(true)
    setFound(null)
    setCandidatesOpen(false)
    clearError('search')
    try {
      const spec = LAYER_SCOPES.available
      const scope: WikiSearchOptions = {
        statuses: spec.statuses,
        kinds: spec.kinds,
        limit: SEARCH_LIMIT,
        ...(all || selectedTags.length === 0 ? {} : { tags: selectedTags }),
      }
      const result = await api.fetchWikiSearch(trimmed, scope)
      whenCurrent(searchSeqRef, seq, () => { setFound(result) })
    } catch (cause) {
      whenCurrent(searchSeqRef, seq, () => { reportError('search', cause) })
    } finally {
      whenCurrent(searchSeqRef, seq, () => { setSearching(false) })
    }
  }, [api, selectedTags, clearError, reportError])

  const toggleSearchScope = useCallback((): void => {
    const next = !searchAll
    setSearchAll(next)
    if (submitted !== '') void executeSearch(submitted, next)
  }, [executeSearch, searchAll, submitted])

  const openDocument = useCallback((id: string, context?: OpenContext): void => {
    const scope = context ?? { tags: selectedTags, layer }
    openContextRef.current = scope
    const saved = recentRef.current.find(item => item.id === id)
    restoreScrollRef.current = saved === undefined ? 0 : saved.scroll_top
    setReaderLoading(true)
    setDetail(null)
    setProposalView(null)
    setSelection({ kind: 'document', id })
  }, [layer, selectedTags])

  const openRecent = useCallback((entry: RecentDocument): void => {
    setSelectedTags(entry.scope_tags)
    setLayer(entry.layer)
    resetSearch()
    openDocument(entry.id, { tags: entry.scope_tags, layer: entry.layer })
  }, [openDocument, resetSearch])

  const openPinnedTag = useCallback((tagId: string): void => {
    setSelectedTags([tagId])
    setLayer('available')
    resetSearch()
  }, [resetSearch])

  const goHome = useCallback((): void => {
    setRecentDocs([...recentRef.current])
    setSelection(null)
  }, [])

  const handleReadScroll = useCallback((top: number): void => {
    if (selection === null || selection.kind !== 'document') return
    const next = updateRecentScroll(recentRef.current, selection.id, top)
    recentRef.current = next
    const now = Date.now()
    if (now - lastScrollSaveRef.current < SCROLL_SAVE_MS) return
    lastScrollSaveRef.current = now
    saveRecentDocuments(next)
  }, [selection])

  const openProposal = useCallback((id: string): void => {
    setReaderLoading(true)
    setDetail(null)
    setProposalView(null)
    setSelection({ kind: 'proposal', id })
  }, [])

  const showTagSelection = useCallback((next: TagSelection): void => {
    setReaderLoading(false)
    setDetail(null)
    setProposalView(null)
    setSelection(next)
  }, [])

  const openTagCenter = useCallback((): void => {
    showTagSelection({ kind: 'tagCenter' })
  }, [showTagSelection])

  const openMigration = useCallback((): void => {
    setReaderLoading(false)
    setDetail(null)
    setProposalView(null)
    setProposalBases({})
    setSelection({ kind: 'migration' })
  }, [])

  const openInbox = useCallback((): void => {
    setReaderLoading(false)
    setDetail(null)
    setProposalView(null)
    setProposalBases({})
    setSelection({ kind: 'inbox' })
  }, [])

  const handleMigrationDecided = useCallback((text: string): void => {
    setNotice({ kind: 'ok', text })
    reload()
  }, [reload])

  const openTagCompare = useCallback((compare: TagCenterCompareState): void => {
    showTagSelection({ kind: 'tagCompare', compare })
  }, [showTagSelection])

  const openTagEdit = useCallback((tagId: string): void => {
    showTagSelection({ kind: 'tagEdit', tagId })
  }, [showTagSelection])

  const createMergeProposal = useCallback(async (keepId: string, mergeId: string): Promise<void> => {
    setActionBusy(true)
    try {
      const created = await api.createWikiTagMerge(keepId, mergeId)
      setNotice({ kind: 'ok', text: `${t.wikiTagCenterProposalCreated} ${created.batch.id}` })
      openProposal(created.batch.id)
      reload()
    } catch (cause) {
      reportError('action', cause)
    } finally {
      setActionBusy(false)
    }
  }, [api, openProposal, reload, t, reportError])

  const createUpdateProposal = useCallback(async (
    tagId: string,
    label: string,
    aliases: readonly string[],
  ): Promise<void> => {
    setActionBusy(true)
    try {
      const created = await api.createWikiTagUpdate(tagId, label, aliases)
      setNotice({ kind: 'ok', text: `${t.wikiTagCenterUpdateCreated} ${created.batch.id}` })
      openProposal(created.batch.id)
      reload()
    } catch (cause) {
      reportError('action', cause)
    } finally {
      setActionBusy(false)
    }
  }, [api, openProposal, reload, t, reportError])

  const createUnmergeProposal = useCallback(async (mergeId: string): Promise<void> => {
    setActionBusy(true)
    try {
      const result = await api.createWikiTagUnmerge(mergeId)
      const skipped = result.skipped.length === 0
        ? ''
        : ` · ${t.wikiTagCenterUnmergeSkipped} ${String(result.skipped.length)}`
      setNotice({
        kind: 'ok',
        text: `${t.wikiTagCenterUnmergeCreated} ${result.proposal.batch.id}${skipped}`,
      })
      openProposal(result.proposal.batch.id)
      reload()
    } catch (cause) {
      reportError('action', cause)
    } finally {
      setActionBusy(false)
    }
  }, [api, openProposal, reload, t, reportError])

  const confirmProposal = useCallback(async (
    id: string,
    decisions: readonly BatchDecision[],
    documents: readonly BatchDocument[],
  ): Promise<void> => {
    setActionBusy(true)
    try {
      const result = await api.confirmWikiProposal(
        id,
        new Date().toISOString(),
        decisions,
        documents.length === 0 ? undefined : documents,
      )
      setNotice({
        kind: 'ok',
        text: `${t.wikiProposalConfirmed} ${result.batch_id} · ${String(result.documents.length)} ${t.wikiCommittedDocs}`,
      })
      goHome()
      reload()
    } catch (cause) {
      reportError('action', cause)
    } finally {
      setActionBusy(false)
    }
  }, [api, goHome, reload, t, reportError])

  const rejectProposal = useCallback(async (id: string, decisions: readonly BatchDecision[]): Promise<void> => {
    setActionBusy(true)
    try {
      const result = await api.rejectWikiProposal(id, decisions)
      setNotice({ kind: 'warn', text: `${t.wikiProposalRejected} ${result.id}` })
      goHome()
      reload()
    } catch (cause) {
      reportError('action', cause)
    } finally {
      setActionBusy(false)
    }
  }, [api, goHome, reload, t, reportError])

  return (
    <div className="iw-root">
      <style>{libraryStyles()}</style>
      <header className="iw-head">
        <span className="iw-title">{t.panel}</span>
        <span className="iw-spacer" />
        {tagsLoading ? null : <Chip label={t.wikiTags} value={tags.length} />}
        {proposals.length === 0 ? null : <Chip label={t.wikiProposal} value={proposals.length} />}
        {actionBusy ? <span className="iw-chip">{t.wikiApplying}</span> : null}
        <button type="button" className="iw-btn iw-btn-quiet" disabled={actionBusy} onClick={reload}>
          {t.refresh}
        </button>
        <button type="button" className="iw-btn iw-btn-quiet" onClick={onShowCards}>
          {t.switchToCards}
        </button>
      </header>
      {failed === null ? null : (
        <div className="iw-error" role="alert">
          <span className="iw-error-text">{t.failed}：{failed}</span>
          <button type="button" className="iw-btn" onClick={reload}>{t.retry}</button>
        </div>
      )}
      {notice === null ? null : (
        <div className="iw-head iw-banner" role="status">
          <span className={notice.kind === 'ok' ? 'iw-chip iw-chip-ok' : 'iw-chip iw-chip-warn'}>{notice.text}</span>
          <span className="iw-spacer" />
          <button type="button" className="iw-btn iw-btn-quiet" onClick={() => { setNotice(null) }}>
            {t.dismiss}
          </button>
        </div>
      )}
      <div className="iw-body">
        <nav className="iw-tree">
          <div className="iw-tree-pin">
            <div className="iw-search">
              <input
                className="iw-input"
                type="search"
                value={query}
                placeholder={t.wikiSearchPlaceholder}
                aria-label={t.search}
                onChange={(event) => { setQuery(event.target.value) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void executeSearch(query, searchAll)
                }}
              />
              <button
                type="button"
                className="iw-btn"
                disabled={searching}
                onClick={() => { void executeSearch(query, searchAll) }}
              >
                {t.searchRun}
              </button>
              {submitted === '' ? null : (
                <button type="button" className="iw-btn iw-btn-quiet" onClick={resetSearch}>{t.wikiSearchClear}</button>
              )}
            </div>
            <div className="iw-wiki-search-scope">
              <span className="iw-chip">
                {`${t.wikiSearchScope}：${searchAll || selectedTags.length === 0 ? t.wikiScopeAll : tagLabels(selectedTags, tags)}`}
              </span>
              {selectedTags.length === 0 ? null : (
                <button type="button" className="iw-btn iw-btn-quiet" onClick={toggleSearchScope}>
                  {searchAll ? t.wikiLimitToTag : t.wikiExpandToLibrary}
                </button>
              )}
            </div>
          </div>
          <div className="iw-tree-scroll">
            <section className="iw-section">
              <button
                type="button"
                className={selection === null
                  ? 'iw-row iw-row-line iw-row-flat iw-row-selected'
                  : 'iw-row iw-row-line iw-row-flat'}
                onClick={goHome}
              >
                <span className="iw-row-title">{t.wikiHome}</span>
              </button>
              <button
                type="button"
                className={selection?.kind === 'tagCenter'
                  || selection?.kind === 'tagCompare'
                  || selection?.kind === 'tagEdit'
                  ? 'iw-row iw-row-line iw-row-flat iw-row-selected'
                  : 'iw-row iw-row-line iw-row-flat'}
                onClick={() => { openTagCenter() }}
              >
                <span className="iw-row-title">{t.wikiTagCenter}</span>
                <span className="iw-row-meta">{tagCenterMeta(tagCenter, t)}</span>
              </button>
              <button
                type="button"
                className={selection?.kind === 'migration'
                  ? 'iw-row iw-row-line iw-row-flat iw-row-selected'
                  : 'iw-row iw-row-line iw-row-flat'}
                onClick={openMigration}
              >
                <span className="iw-row-title">{t.wikiMigration}</span>
              </button>
              <button
                type="button"
                className={selection?.kind === 'inbox'
                  ? 'iw-row iw-row-line iw-row-flat iw-row-selected'
                  : 'iw-row iw-row-line iw-row-flat'}
                onClick={openInbox}
              >
                <span className="iw-row-title">{t.wikiInbox}</span>
              </button>
            </section>
            {proposals.length === 0 ? null : (
              <section className="iw-section">
                <div className="iw-section-title">{`${t.wikiProposal}（${String(proposals.length)}）`}</div>
                {proposals.map(proposal => (
                  <button
                    key={proposal.batch.id}
                    type="button"
                    className={selection?.kind === 'proposal' && selection.id === proposal.batch.id
                      ? 'iw-row iw-row-line iw-row-flat iw-row-selected'
                      : 'iw-row iw-row-line iw-row-flat'}
                    onClick={() => { openProposal(proposal.batch.id) }}
                  >
                    <span className="iw-row-title">{proposal.batch.id}</span>
                    <span className="iw-row-meta">
                      {`${t[BATCH_KIND_LABELS[proposal.batch.kind]]} · ${String(proposal.batch.changes.length)} ${t.wikiChangeCount}`}
                    </span>
                  </button>
                ))}
              </section>
            )}
            <section className="iw-section">
              <div className="iw-section-title iw-wiki-section-head">
                <span>{t.wikiTags}</span>
                {selectedTags.length === 0 ? null : (
                  <button type="button" className="iw-btn iw-btn-quiet" onClick={clearTags}>{t.wikiTagClear}</button>
                )}
              </div>
              {tagsLoading ? (
                <div className="iw-empty">{t.loading}</div>
              ) : tags.length === 0 ? (
                <div className="iw-empty">{t.wikiTagsEmpty}</div>
              ) : tags.map(tag => (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={selectedTags.includes(tag.id)}
                  className={selectedTags.includes(tag.id)
                    ? 'iw-row iw-row-line iw-row-flat iw-row-selected'
                    : 'iw-row iw-row-line iw-row-flat'}
                  onClick={() => { toggleTag(tag.id) }}
                >
                  <span className="iw-row-title">{tag.label}</span>
                  <span className="iw-row-meta">{tagMeta(tag, t)}</span>
                </button>
              ))}
            </section>
            {selectedTags.length === 0 ? null : (
              <div className="iw-wiki-tag-scope">
                <span className="iw-chip">{`${t.wikiTagScope}：${tagLabels(selectedTags, tags)}`}</span>
              </div>
            )}
            {submitted === '' ? (
              <section className="iw-section">
                <div className="iw-section-title">{`${t.wikiPages}（${String(pages.length)}）`}</div>
                <div className="iw-wiki-layer-tabs">
                  {(Object.keys(LAYER_LABELS) as Layer[]).map(entry => (
                    <button
                      key={entry}
                      type="button"
                      aria-pressed={layer === entry}
                      className={layer === entry ? 'iw-wiki-layer-tab iw-wiki-layer-active' : 'iw-wiki-layer-tab'}
                      onClick={() => { setLayer(entry) }}
                    >
                      {t[LAYER_LABELS[entry]]}
                    </button>
                  ))}
                </div>
                {pagesLoading ? (
                  <div className="iw-empty">{t.loading}</div>
                ) : pages.length === 0 ? (
                  <div className="iw-empty">{t.wikiPagesEmpty}</div>
                ) : pages.map(row => (
                  <button
                    key={row.id}
                    type="button"
                    className={selection?.kind === 'document' && selection.id === row.id
                      ? 'iw-row iw-wiki-doc-row iw-row-selected'
                      : 'iw-row iw-wiki-doc-row'}
                    onClick={() => { openDocument(row.id) }}
                  >
                    <span className="iw-row-title">{row.title}</span>
                    <span className="iw-row-meta">{row.summary}</span>
                    {row.status === 'available'
                      ? null
                      : <span className="iw-chip iw-chip-warn">{t[STATUS_LABELS[row.status]]}</span>}
                  </button>
                ))}
              </section>
            ) : (
              <section className="iw-section">
                <div className="iw-section-title">
                  {`${t.wikiSearchResults}（${found === null ? '0' : String(found.hits.length)}）`}
                </div>
                {searching ? <div className="iw-searching" role="status">{t.wikiSearching}</div> : null}
                {found === null ? null : <div className="iw-hint">{scopeText(found.scope, tags, t)}</div>}
                {found !== null && found.hits.length === 0
                  ? <div className="iw-empty">{t.wikiSearchNoHits}</div>
                  : null}
                {found === null ? null : found.hits.map(hit => (
                  <WikiHitRow
                    key={hit.id}
                    hit={hit}
                    tags={tags}
                    t={t}
                    selected={selection?.kind === 'document' && selection.id === hit.id}
                    onOpen={(id) => { openDocument(id, { tags: found.scope.tags, layer: 'available' }) }}
                  />
                ))}
                {found === null || found.candidate_count === 0 ? null : (
                  <div className="iw-wiki-candidates">
                    <button
                      type="button"
                      className="iw-btn iw-btn-quiet"
                      aria-expanded={candidatesOpen}
                      onClick={() => { setCandidatesOpen(open => !open) }}
                    >
                      {`${t.wikiCandidates}（${String(found.candidate_count)}）`}
                    </button>
                    {candidatesOpen ? found.candidates.map(hit => (
                      <WikiHitRow
                        key={hit.id}
                        hit={hit}
                        tags={tags}
                        t={t}
                        selected={selection?.kind === 'document' && selection.id === hit.id}
                        onOpen={(id) => { openDocument(id, { tags: found.scope.tags, layer: layerForRow(hit) }) }}
                      />
                    )) : null}
                  </div>
                )}
              </section>
            )}
          </div>
        </nav>
        <main
          className="iw-read"
          ref={readRef}
          aria-busy={readerLoading}
          onScroll={(event) => { handleReadScroll(event.currentTarget.scrollTop) }}
        >
          {selection === null ? (
            <WikiHomeReader
              recent={recentDocs}
              tags={tags}
              pinned={pinnedTagIds}
              proposals={proposals}
              t={t}
              onContinue={openRecent}
              onOpenTag={openPinnedTag}
              onOpenTagCenter={openTagCenter}
              onOpenProposal={openProposal}
              onOpenInbox={openInbox}
            />
          ) : selection.kind === 'inbox' ? (
            <InboxReader api={api} t={t} onOpenSession={openSession} />
          ) : selection.kind === 'migration' ? (
            <MigrationReview
              api={api}
              t={t}
              onDecided={handleMigrationDecided}
              onOpenProposal={openProposal}
            />
          ) : selection.kind === 'tagCenter' || selection.kind === 'tagCompare' || selection.kind === 'tagEdit' ? (
            tagCenterLoading ? (
              <div className="iw-hint">{t.loading}</div>
            ) : tagCenter === null ? (
              <div className="iw-hint">{t.wikiMissing}</div>
            ) : selection.kind === 'tagCenter' ? (
              <TagCenterReader
                center={tagCenter}
                t={t}
                busy={actionBusy}
                pinned={pinnedTagIds}
                onTogglePin={togglePinnedTag}
                onCompare={(suggestion) => {
                  openTagCompare({
                    suggestion,
                    pair: [
                      usageFor(suggestion.tag_ids[0], tagCenter),
                      usageFor(suggestion.tag_ids[1], tagCenter),
                    ],
                  })
                }}
                onEdit={openTagEdit}
                onUnmerge={(mergeId) => { void createUnmergeProposal(mergeId) }}
              />
            ) : selection.kind === 'tagCompare' ? (
              <TagCenterCompare
                key={`${selection.compare.suggestion.tag_ids[0]}-${selection.compare.suggestion.tag_ids[1]}`}
                pair={selection.compare.pair}
                suggestion={selection.compare.suggestion}
                t={t}
                busy={actionBusy}
                onBack={openTagCenter}
                onCreateMerge={(keepId, mergeId) => { void createMergeProposal(keepId, mergeId) }}
              />
            ) : (
              <TagCenterEdit
                key={selection.tagId}
                tag={usageFor(selection.tagId, tagCenter)}
                t={t}
                busy={actionBusy}
                onBack={openTagCenter}
                onSubmit={(tagId, label, aliases) => { void createUpdateProposal(tagId, label, aliases) }}
              />
            )
          ) : readerLoading ? (
            <div className="iw-hint">{t.loading}</div>
          ) : selection.kind === 'proposal' ? (
            proposalView === null ? (
              <div className="iw-hint">{t.wikiMissing}</div>
            ) : (
              <ProposalReader
                key={proposalView.batch.id}
                proposal={proposalView}
                bases={proposalBases}
                t={t}
                busy={actionBusy}
                onConfirm={(decisions, documents) => { void confirmProposal(proposalView.batch.id, decisions, documents) }}
                onReject={(decisions) => { void rejectProposal(proposalView.batch.id, decisions) }}
              />
            )
          ) : detail === null ? (
            <div className="iw-hint">{t.wikiMissing}</div>
          ) : (
            <WikiDocumentReader detail={detail} tags={tags} t={t} onOpen={openDocument} />
          )}
        </main>
      </div>
    </div>
  )
}
