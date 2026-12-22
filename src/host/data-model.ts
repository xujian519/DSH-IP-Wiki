/**
 * Cross-record validation for the v1 durable knowledge model.
 *
 * JSON Schema checks each record's shape. This module checks facts that only
 * exist between records: references land on real active records, quotes match
 * their stored hashes, confidentiality follows evidence, and supersession agrees
 * from both sides. It never mutates the snapshot.
 *
 * @module dsh-ip-wiki/host/data-model
 */
import { createHash } from 'node:crypto'

export type Confidentiality = 'public' | 'internal' | 'confidential'
export type PageStatus = 'draft' | 'available' | 'needs_review' | 'superseded' | 'archived'
export type RelationType = 'contradicts' | 'limits' | 'supersedes' | 'related'
export type ChangeAction = 'create' | 'update' | 'merge' | 'retitle' | 'archive' | 'relation_change' | 'tag_change' | 'tag_catalog_change'
export type SourceType = 'article' | 'judgment' | 'decision' | 'statute' | 'guideline' | 'review' | 'note' | 'webpage' | 'other'
export type EvidenceRole = 'supports' | 'contradicts' | 'limits' | 'context'
export type OriginKind = 'file' | 'url' | 'clip' | 'review_export'
export type RelationState = 'open' | 'resolved'

export interface EvidenceLocator {
  page?: number
  section?: string
  paragraph?: number
  start_char?: number
  end_char?: number
  web_anchor?: string
}

export interface EvidenceRecord {
  id: string
  source_id: string
  role: EvidenceRole
  quote: string
  quote_sha256: string
  locator: EvidenceLocator
  source_description?: string
}

export interface RelationRecord {
  id: string
  type: RelationType
  target_id: string
  rationale?: string
  evidence_refs?: string[]
  state?: RelationState
  resolution_note?: string
}

export interface ScopeRecord {
  jurisdictions: string[]
  procedures: string[]
  effective_from?: string | null
  effective_to?: string | null
  uncertainty?: string
}

export interface SourceOriginRecord {
  kind: OriginKind
  supplied_name?: string
  url?: string
  original_ref?: string
  accessed_at?: string
}

export interface MigrationOriginalRecord {
  database: string
  kind: string
  original_id?: string
  tags: string[]
}

export interface MigrationRecord {
  system: string
  source_batch: string
  original_records: MigrationOriginalRecord[]
  imported_at: string
}

export interface KnowledgePageRecord {
  schema_version: 1
  id: string
  record_type: 'knowledge_page'
  title: string
  aliases?: string[]
  status: PageStatus
  confidentiality: Confidentiality
  scope: ScopeRecord
  tags?: string[]
  evidence: EvidenceRecord[]
  relations?: RelationRecord[]
  created_at: string
  updated_at: string
  migration?: MigrationRecord
}

export interface SourceSummaryRecord {
  schema_version: 1
  id: string
  record_type: 'source_summary'
  title: string
  aliases?: string[]
  status: PageStatus
  confidentiality: Confidentiality
  source_id: string
  scope?: ScopeRecord
  tags?: string[]
  evidence: EvidenceRecord[]
  relations?: RelationRecord[]
  created_at: string
  updated_at: string
  migration?: MigrationRecord
}

export interface SourceAssetRecord {
  asset_id: string
  path: string
  media_type: string
  bytes: number
  sha256: string
}

export interface ExtractedTextRecord {
  path: string
  extractor: string
  extractor_version: string
}

export interface SourceManifestRecord {
  schema_version: 1
  id: string
  source_type: SourceType
  title: string
  captured_at: string
  published_at?: string | null
  issuer?: string
  jurisdiction?: string
  confidentiality: Confidentiality
  origin: SourceOriginRecord
  capture_note?: string
  files: SourceAssetRecord[]
  extracted_text?: ExtractedTextRecord[]
  version_of?: string
}

export interface ActiveTagRecord {
  id: string
  label: string
  aliases?: string[]
  status: 'active'
  created_at: string
}

export interface MergedTagRecord {
  id: string
  label: string
  aliases?: string[]
  status: 'merged'
  merged_into: string
  merged_at: string
}

export type TagRecord = ActiveTagRecord | MergedTagRecord

export interface TagCatalogRecord {
  schema_version: 1
  tags: TagRecord[]
}

export interface ChangeBatchChange {
  id: string
  action: ChangeAction
  target_id: string
  risk: 'key' | 'low'
  before_sha256: string | null
  after_sha256: string
  reason: string
}

export interface BatchDecision {
  change_id: string
  decision: 'accepted' | 'modified' | 'rejected'
  decided_at: string
  note?: string
}

export interface ChangeBatchRecord {
  schema_version: 1
  id: string
  status: 'pending' | 'committed' | 'rejected' | 'reverted'
  kind: 'ingest' | 'lint' | 'migration' | 'manual' | 'rollback'
  source_ids?: string[]
  schema_snapshot?: string
  confidentiality: Confidentiality
  created_at: string
  confirmed_at?: string
  changes: ChangeBatchChange[]
  decisions?: BatchDecision[]
}

export interface ModelSnapshot {
  sourceManifests: SourceManifestRecord[]
  sourceSummaries: SourceSummaryRecord[]
  knowledgePages: KnowledgePageRecord[]
  tagCatalog: TagCatalogRecord
}

export type DataModelIssueCode =
  | 'duplicate-record-id'
  | 'duplicate-tag-id'
  | 'duplicate-tag-label'
  | 'invalid-tag-merge'
  | 'unknown-tag'
  | 'inactive-tag'
  | 'invalid-source-version'
  | 'unknown-source'
  | 'duplicate-active-summary'
  | 'quote-hash-mismatch'
  | 'confidentiality-insufficient'
  | 'summary-evidence-source-mismatch'
  | 'unknown-relation-target'
  | 'self-relation'
  | 'duplicate-relation-id'
  | 'duplicate-relation-edge'
  | 'unknown-evidence-ref'
  | 'supersedes-target-not-superseded'
  | 'superseded-without-supersedes'
  | 'duplicate-evidence-id'

export interface DataModelIssue {
  code: DataModelIssueCode
  recordId: string
  path: string
  message: string
}

const CONFIDENTIALITY_RANK: Readonly<Record<Confidentiality, number>> = {
  public: 0,
  internal: 1,
  confidential: 2,
}

/** Whether a record's confidentiality is at least as strict as its evidence. */
export function isConfidentialityAtLeast(actual: Confidentiality, required: Confidentiality): boolean {
  return CONFIDENTIALITY_RANK[actual] >= CONFIDENTIALITY_RANK[required]
}

/** Produce the text form whose SHA-256 is stored with an evidence quote. */
export function canonicalQuote(text: string): string {
  return text.normalize('NFC').replace(/\r\n?/gu, '\n').replace(/\s+/gu, ' ').trim()
}

/** Hash an evidence quote after canonical newline and whitespace handling. */
export function quoteSha256(text: string): string {
  return `sha256:${createHash('sha256').update(canonicalQuote(text), 'utf8').digest('hex')}`
}

function tagLabelKey(label: string): string {
  return label.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

function addIssue(issues: DataModelIssue[], code: DataModelIssueCode, recordId: string, path: string, message: string): void {
  issues.push({ code, recordId, path, message })
}

/** What a read path may tolerate while still reporting cross-record issues. */
export interface ModelSnapshotValidationOptions {
  /** Source IDs whose Raw manifest is unreadable; reads degrade their records to needs_review. */
  readonly missingSources?: ReadonlySet<string>
}

/**
 * Validate all cross-record invariants in one already shape-valid snapshot.
 *
 * @param snapshot - raw sources, source summaries, knowledge pages and the tag catalog.
 * @param options - optional read-path tolerances for unreadable source manifests.
 * @returns deterministic issues in input traversal order; an empty array means valid.
 */
export function validateModelSnapshot(
  snapshot: ModelSnapshot,
  options: ModelSnapshotValidationOptions = {},
): DataModelIssue[] {
  const issues: DataModelIssue[] = []
  const tagById = new Map<string, TagRecord>()
  const activeLabels = new Map<string, string>()

  for (const [index, tag] of snapshot.tagCatalog.tags.entries()) {
    if (tagById.has(tag.id)) {
      addIssue(issues, 'duplicate-tag-id', tag.id, `tags[${index}].id`, `标签 ID 重复：${tag.id}`)
    } else {
      tagById.set(tag.id, tag)
    }
    if (tag.status === 'active') {
      const key = tagLabelKey(tag.label)
      const existing = activeLabels.get(key)
      if (existing === undefined) activeLabels.set(key, tag.id)
      else addIssue(issues, 'duplicate-tag-label', tag.id, `tags[${index}].label`, `活动标签名称重复：${tag.label}（已有 ${existing}）`)
    }
  }

  for (const [index, tag] of snapshot.tagCatalog.tags.entries()) {
    if (tag.status !== 'merged') continue
    const target = tagById.get(tag.merged_into)
    if (target === undefined || target.status !== 'active') {
      addIssue(issues, 'invalid-tag-merge', tag.id, `tags[${index}].merged_into`, `合并目标必须是存在的活动标签：${tag.merged_into}`)
    }
  }

  const recordIds = new Set<string>()
  const sourceById = new Map<string, SourceManifestRecord>()
  const pageById = new Map<string, KnowledgePageRecord>()

  function registerRecord(id: string): void {
    if (recordIds.has(id)) addIssue(issues, 'duplicate-record-id', id, 'id', `记录 ID 重复：${id}`)
    else recordIds.add(id)
  }

  for (const source of snapshot.sourceManifests) {
    registerRecord(source.id)
    if (!sourceById.has(source.id)) sourceById.set(source.id, source)
  }
  for (const page of snapshot.knowledgePages) {
    registerRecord(page.id)
    if (!pageById.has(page.id)) pageById.set(page.id, page)
  }
  for (const summary of snapshot.sourceSummaries) registerRecord(summary.id)

  for (const source of snapshot.sourceManifests) {
    if (source.version_of === undefined) continue
    if (source.version_of === source.id || !sourceById.has(source.version_of)) {
      addIssue(issues, 'invalid-source-version', source.id, 'version_of', `来源版本必须指向另一份已存在的来源：${source.version_of}`)
    }
  }

  const activeSummaryBySource = new Map<string, string>()
  for (const [index, summary] of snapshot.sourceSummaries.entries()) {
    if (!sourceById.has(summary.source_id) && !options.missingSources?.has(summary.source_id)) {
      addIssue(issues, 'unknown-source', summary.id, 'source_id', `来源摘要指向不存在的来源：${summary.source_id}`)
    }
    if (summary.status === 'available') {
      const existing = activeSummaryBySource.get(summary.source_id)
      if (existing === undefined) activeSummaryBySource.set(summary.source_id, summary.id)
      else addIssue(issues, 'duplicate-active-summary', summary.id, `source_summaries[${index}]`, `同一来源已有可用摘要 ${existing}`)
    }
  }

  const incomingSupersedes = new Set<string>()

  function validateReferences(
    record: KnowledgePageRecord | SourceSummaryRecord,
    expectedSourceId: string | undefined,
  ): void {
    for (const [index, tagId] of (record.tags ?? []).entries()) {
      const tag = tagById.get(tagId)
      if (tag === undefined) addIssue(issues, 'unknown-tag', record.id, `tags[${index}]`, `引用了不存在的标签：${tagId}`)
      else if (tag.status !== 'active') addIssue(issues, 'inactive-tag', record.id, `tags[${index}]`, `页面必须引用合并后的活动标签，不能引用 ${tagId}`)
    }

    const evidenceIds = new Set<string>()
    for (const [index, evidence] of record.evidence.entries()) {
      if (evidenceIds.has(evidence.id)) {
        addIssue(issues, 'duplicate-evidence-id', record.id, `evidence[${index}].id`, `同一页面内证据 ID 重复：${evidence.id}`)
      } else {
        evidenceIds.add(evidence.id)
      }
      const source = sourceById.get(evidence.source_id)
      if (source === undefined) {
        if (!options.missingSources?.has(evidence.source_id)) {
          addIssue(issues, 'unknown-source', record.id, `evidence[${index}].source_id`, `证据指向不存在的来源：${evidence.source_id}`)
        }
      } else {
        if (expectedSourceId !== undefined && evidence.source_id !== expectedSourceId) {
          addIssue(issues, 'summary-evidence-source-mismatch', record.id, `evidence[${index}].source_id`, '来源摘要的证据必须属于它所摘要的来源')
        }
        if (!isConfidentialityAtLeast(record.confidentiality, source.confidentiality)) {
          addIssue(issues, 'confidentiality-insufficient', record.id, 'confidentiality', `页面保密等级低于来源 ${source.id}`)
        }
      }
      if (quoteSha256(evidence.quote) !== evidence.quote_sha256) {
        addIssue(issues, 'quote-hash-mismatch', record.id, `evidence[${index}].quote_sha256`, '引文哈希与引文不一致')
      }
    }

    const relationIds = new Set<string>()
    const relationEdges = new Set<string>()
    for (const [index, relation] of (record.relations ?? []).entries()) {
      if (relationIds.has(relation.id)) {
        addIssue(issues, 'duplicate-relation-id', record.id, `relations[${index}].id`, `同一页面内关系 ID 重复：${relation.id}`)
      } else {
        relationIds.add(relation.id)
      }
      const edge = `${relation.type}\u0000${relation.target_id}`
      if (relationEdges.has(edge)) {
        addIssue(issues, 'duplicate-relation-edge', record.id, `relations[${index}]`, `同一页面重复声明了关系：${relation.type} → ${relation.target_id}`)
      } else {
        relationEdges.add(edge)
      }

      const target = pageById.get(relation.target_id)
      if (target === undefined) {
        addIssue(issues, 'unknown-relation-target', record.id, `relations[${index}].target_id`, `关系指向不存在的知识页：${relation.target_id}`)
      } else if (target.id === record.id) {
        addIssue(issues, 'self-relation', record.id, `relations[${index}].target_id`, '知识页不能与自己建立页面关系')
      }
      for (const [refIndex, evidenceId] of (relation.evidence_refs ?? []).entries()) {
        if (!evidenceIds.has(evidenceId)) {
          addIssue(issues, 'unknown-evidence-ref', record.id, `relations[${index}].evidence_refs[${refIndex}]`, `关系引用了本页不存在的证据：${evidenceId}`)
        }
      }
      if (relation.type === 'supersedes' && target !== undefined) {
        incomingSupersedes.add(target.id)
        if (target.status !== 'superseded') {
          addIssue(issues, 'supersedes-target-not-superseded', record.id, `relations[${index}].target_id`, `被替代页面 ${target.id} 的状态必须是 superseded`)
        }
      }
    }
  }

  for (const summary of snapshot.sourceSummaries) validateReferences(summary, summary.source_id)
  for (const page of snapshot.knowledgePages) validateReferences(page, undefined)

  for (const page of snapshot.knowledgePages) {
    if (page.status === 'superseded' && !incomingSupersedes.has(page.id)) {
      addIssue(issues, 'superseded-without-supersedes', page.id, 'status', '页面标记为已替代，但没有其他页面声明 supersedes 关系')
    }
  }

  return issues
}
