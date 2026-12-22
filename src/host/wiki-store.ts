/**
 * File-backed v1 Wiki storage, pending proposals and confirmed batch publication.
 *
 * Raw is read-only here. Pending proposals keep a batch and its full after-images
 * under `.dsh-ip-wiki/proposals/` without writing `Wiki/`; confirmation turns one
 * into a committed batch. A confirmed batch is first checked as a complete
 * after-snapshot, then its exact bytes, immutable versions and batch record are
 * staged behind a durable journal. Applying that journal is repeatable: before
 * the journal exists nothing in the canonical tree has changed, and after it
 * exists an interrupted commit can be completed from the staged bytes.
 *
 * @module dsh-ip-wiki/host/wiki-store
 */
import { createHash, randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import {
  isConfidentialityAtLeast,
  validateModelSnapshot,
  type ActiveTagRecord,
  type BatchDecision,
  type ChangeBatchChange,
  type ChangeBatchRecord,
  type Confidentiality,
  type KnowledgePageRecord,
  type ModelSnapshot,
  type RelationRecord,
  type SourceManifestRecord,
  type SourceSummaryRecord,
  type TagCatalogRecord,
} from './data-model'
import { inside } from './library'
import {
  ModelValidationError,
  currentSchemaSnapshot,
  fileSha256,
  parseMarkdownRecord,
  parseYamlRecord,
  validateRecord,
  type DurableRecordDefinition,
} from './record-runtime'
import { createTraceabilityCache, findUnverifiedEvidence } from './traceability'

const BATCHES_DIR = '.dsh-ip-wiki/batches'
const VERSIONS_DIR = '.dsh-ip-wiki/versions'
const TRANSACTIONS_DIR = '.dsh-ip-wiki/transactions'
const PROPOSALS_DIR = '.dsh-ip-wiki/proposals'
const BATCH_ID_PATTERN = /^bt_[0-9A-Za-z]+$/u
const TAG_CATALOG_TARGET = 'tags'
const TAG_CATALOG_ACTION = 'tag_catalog_change'
const TAG_CATALOG_PATH = 'Wiki/tags.yaml'

export interface WikiStoreIssue {
  readonly code: string
  readonly path: string
  readonly message: string
  readonly recordId?: string
  readonly file?: string
}

export class WikiStoreValidationError extends Error {
  readonly issues: readonly WikiStoreIssue[]

  constructor(issues: readonly WikiStoreIssue[]) {
    super(issues.map(issue => `${issue.code} ${issue.path}: ${issue.message}`).join('; '))
    this.name = 'WikiStoreValidationError'
    this.issues = issues
  }
}

export interface BatchDocument {
  readonly target_id: string
  readonly content: string
}

export interface CommitBatchRequest {
  readonly batch: ChangeBatchRecord
  readonly documents: readonly BatchDocument[]
}

export interface WikiProposalRequest {
  readonly batch: ChangeBatchRecord
  readonly documents: readonly BatchDocument[]
}

export interface WikiProposalChangeDraft {
  readonly id?: string
  readonly action: ChangeBatchChange['action']
  readonly target_id: string
  readonly risk?: ChangeBatchChange['risk']
  readonly reason: string
}

/** A compact proposal input; identity, hashes and schema fields are derived by the store. */
export interface WikiProposalDraft {
  readonly id?: string
  readonly kind?: ChangeBatchRecord['kind']
  readonly source_ids?: readonly string[]
  readonly confidentiality: ChangeBatchRecord['confidentiality']
  readonly created_at?: string
  readonly changes: readonly WikiProposalChangeDraft[]
}

export interface WikiProposal {
  readonly batch: ChangeBatchRecord
  readonly documents: readonly BatchDocument[]
}

/** What a tag merge proposal needs: two active tags and an optional stable timestamp. */
export interface WikiTagMergeRequest {
  readonly keep_tag_id: string
  readonly merge_tag_id: string
  readonly created_at?: string
}

/** What an active tag update proposal needs: its id, new label, aliases and optional timestamp. */
export interface WikiTagUpdateRequest {
  readonly tag_id: string
  readonly label: string
  readonly aliases: readonly string[]
  readonly created_at?: string
}

/** Why one page from a merge batch was left alone by the reverse proposal. */
export type WikiTagUnmergeSkipReason = 'modified_after_merge' | 'missing_current' | 'missing_before_version'

export interface WikiTagUnmergeSkip {
  readonly target_id: string
  readonly reason: WikiTagUnmergeSkipReason
}

/** What a tag unmerge proposal needs: the currently merged tag and an optional timestamp. */
export interface WikiTagUnmergeRequest {
  readonly merge_tag_id: string
  readonly created_at?: string
}

export interface WikiTagUnmergeResult {
  readonly proposal: WikiProposal
  readonly skipped: readonly WikiTagUnmergeSkip[]
}

export interface ConfirmWikiProposalRequest {
  readonly confirmed_at: string
  readonly decisions?: readonly BatchDecision[]
  readonly documents?: readonly BatchDocument[]
}

export interface RejectWikiProposalRequest {
  readonly decisions?: readonly BatchDecision[]
}

export interface CommittedDocument {
  readonly target_id: string
  readonly path: string
  readonly revision_id: string
  readonly previous_revision_id?: string
}

export interface BatchCommitResult {
  readonly batch_id: string
  readonly documents: readonly CommittedDocument[]
}

export interface StoredWikiDocument {
  readonly record: KnowledgePageRecord | SourceSummaryRecord
  readonly body: string
  /** SHA-256 of the exact Markdown file bytes, matching batch change hashes. */
  readonly sha256?: string
}

export interface WikiDocumentSnapshot {
  readonly snapshot: ModelSnapshot
  readonly documents: readonly StoredWikiDocument[]
}

interface LoadedWiki {
  readonly snapshot: ModelSnapshot
  readonly files: ReadonlyMap<string, {
    readonly path: string
    readonly bytes: Buffer
    readonly body: string
    readonly record: KnowledgePageRecord | SourceSummaryRecord
  }>
  readonly tagsBytes: Buffer | undefined
  /** Source directories whose manifest is unreadable; reads derive needs_review for their records. */
  readonly brokenSources: ReadonlySet<string>
}

interface PlannedChangeBase {
  readonly change: ChangeBatchChange
  readonly content: Buffer
  readonly path: string
  readonly requiresKey: boolean
  readonly actionProblem: string | undefined
}

interface PlannedRecordDocument extends PlannedChangeBase {
  readonly kind: 'record'
  readonly target_id: string
  readonly record: KnowledgePageRecord | SourceSummaryRecord
}

interface PlannedTagCatalogDocument extends PlannedChangeBase {
  readonly kind: 'tag_catalog'
  readonly target_id: typeof TAG_CATALOG_TARGET
  readonly record: TagCatalogRecord
}

type PlannedDocument = PlannedRecordDocument | PlannedTagCatalogDocument

interface JournalOperation {
  relative_path: string
  before_sha256: string | null
  after_sha256: string
  staged_path: string
  before_staged_path: string | null
}

interface CommitJournal {
  schema_version: 1
  batch_id: string
  status: 'applying'
  operations: JournalOperation[]
  commit: {
    relative_path: string
    after_sha256: string
    staged_path: string
  }
}

function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || value.includes('\\')) return false
  return value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

function parseJournal(text: string, transactionPath: string): CommitJournal {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    fail([issue('invalid-journal', transactionPath, '提交恢复日志不是有效 JSON')])
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    fail([issue('invalid-journal', transactionPath, '提交恢复日志必须是对象')])
  }
  const parsed = raw as Partial<CommitJournal>
  const commit = parsed.commit
  const operations = parsed.operations
  const commitRecord = typeof commit === 'object' && commit !== null && !Array.isArray(commit)
    ? commit as Record<string, unknown>
    : undefined
  if (
    parsed.schema_version !== 1
    || parsed.status !== 'applying'
    || typeof parsed.batch_id !== 'string'
    || !Array.isArray(operations)
    || commitRecord === undefined
    || typeof commitRecord['relative_path'] !== 'string'
    || typeof commitRecord['after_sha256'] !== 'string'
    || typeof commitRecord['staged_path'] !== 'string'
    || !operations.every(operation => (
      typeof operation === 'object'
      && operation !== null
      && typeof operation.relative_path === 'string'
      && (operation.before_sha256 === null || typeof operation.before_sha256 === 'string')
      && typeof operation.after_sha256 === 'string'
      && typeof operation.staged_path === 'string'
      && (operation.before_staged_path === null || typeof operation.before_staged_path === 'string')
    ))
  ) {
    fail([issue('invalid-journal', transactionPath, '提交恢复日志缺少必要字段')])
  }
  const journal = parsed as CommitJournal
  const journalPaths = [
    journal.commit.relative_path,
    journal.commit.staged_path,
    ...journal.operations.flatMap(operation => [
      operation.relative_path,
      operation.staged_path,
      ...(operation.before_staged_path === null ? [] : [operation.before_staged_path]),
    ]),
  ]
  if (!journalPaths.every(isSafeRelativePath)) {
    fail([issue('invalid-journal', transactionPath, '提交恢复日志包含不安全的库内路径')])
  }
  return journal
}

let workTail: Promise<void> = Promise.resolve()

async function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const previous = workTail
  let release!: () => void
  workTail = previous.then(() => new Promise<void>((resolve) => { release = resolve }))
  await previous
  try {
    return await task()
  } finally {
    release()
  }
}

function issue(code: string, path: string, message: string, recordId?: string): WikiStoreIssue {
  return {
    code,
    path,
    message,
    ...(recordId === undefined ? {} : { recordId }),
  }
}

function fail(issues: readonly WikiStoreIssue[]): never {
  throw new WikiStoreValidationError(issues)
}

function fromRecordError(error: unknown, file?: string): WikiStoreValidationError {
  const issues = (error as ModelValidationError).issues.map(item => ({
    code: item.code,
    path: item.path,
    message: item.message,
    ...(file === undefined ? {} : { file }),
  }))
  return new WikiStoreValidationError(issues)
}

function fromDocumentError(error: unknown, targetId: string): WikiStoreValidationError {
  const converted = fromRecordError(error, `documents/${targetId}`)
  return new WikiStoreValidationError(converted.issues.map(item => ({
    ...item,
    recordId: targetId,
    message: `${targetId}：${item.message}`,
  })))
}

function validateWithSchema(definition: DurableRecordDefinition, value: unknown): void {
  try {
    validateRecord(definition, value)
  } catch (error) {
    throw fromRecordError(error)
  }
}

async function directoryEntries(root: string, relativePath: string): Promise<Dirent[]> {
  try {
    return (await readdir(inside(root, ...relativePath.split('/')), { withFileTypes: true }))
      .sort((left, right) => left.name.localeCompare(right.name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  }
}

async function readOptional(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

async function writeAtomic(path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  await writeFile(temporary, content)
  await rename(temporary, path)
}

async function markdownRecord(root: string, relativePath: string, definition: DurableRecordDefinition): Promise<{
  readonly metadata: unknown
  readonly body: string
  readonly bytes: Buffer
}> {
  const bytes = await readFile(inside(root, ...relativePath.split('/')))
  try {
    const parsed = parseMarkdownRecord(bytes.toString('utf8'))
    validateRecord(definition, parsed.metadata)
    return { metadata: parsed.metadata, body: parsed.body, bytes }
  } catch (error) {
    throw fromRecordError(error, relativePath)
  }
}

async function yamlRecord(root: string, relativePath: string, definition: DurableRecordDefinition): Promise<unknown> {
  const text = (await readFile(inside(root, ...relativePath.split('/')))).toString('utf8')
  try {
    const parsed = parseYamlRecord(text)
    validateRecord(definition, parsed)
    return parsed
  } catch (error) {
    throw fromRecordError(error, relativePath)
  }
}

async function loadRecoveredWiki(
  root: string,
  options: { readonly tolerateBrokenSources?: boolean } = {},
): Promise<LoadedWiki> {
  await recoverUnlocked(root)
  return loadWiki(root, options)
}

async function loadWiki(root: string, options: { readonly tolerateBrokenSources?: boolean } = {}): Promise<LoadedWiki> {
  const sourceManifests: SourceManifestRecord[] = []
  const brokenSources = new Set<string>()
  for (const entry of await directoryEntries(root, 'Raw/sources')) {
    if (!entry.isDirectory()) continue
    const relativePath = `Raw/sources/${entry.name}/source.yaml`
    if (options.tolerateBrokenSources === true) {
      try {
        sourceManifests.push(await yamlRecord(root, relativePath, 'sourceManifest') as SourceManifestRecord)
      } catch {
        brokenSources.add(entry.name)
      }
      continue
    }
    sourceManifests.push(await yamlRecord(root, relativePath, 'sourceManifest') as SourceManifestRecord)
  }

  const sourceSummaries: SourceSummaryRecord[] = []
  const knowledgePages: KnowledgePageRecord[] = []
  const files = new Map<string, {
    path: string
    bytes: Buffer
    body: string
    record: KnowledgePageRecord | SourceSummaryRecord
  }>()
  for (const collection of ['Wiki/sources', 'Wiki/pages'] as const) {
    for (const entry of await directoryEntries(root, collection)) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const relativePath = `${collection}/${entry.name}`
      const definition = collection === 'Wiki/sources' ? 'sourceSummary' : 'knowledgePage'
      const parsed = await markdownRecord(root, relativePath, definition)
      const record = parsed.metadata as KnowledgePageRecord | SourceSummaryRecord
      if (definition === 'sourceSummary') sourceSummaries.push(record as SourceSummaryRecord)
      else knowledgePages.push(record as KnowledgePageRecord)
      files.set(record.id, {
        path: relativePath,
        bytes: parsed.bytes,
        body: parsed.body,
        record,
      })
    }
  }

  const tagsBytes = await readOptional(inside(root, 'Wiki', 'tags.yaml'))
  let tagCatalog: TagCatalogRecord
  if (tagsBytes === undefined) {
    tagCatalog = { schema_version: 1, tags: [] } as TagCatalogRecord
  } else {
    try {
      const parsed = parseYamlRecord(tagsBytes.toString('utf8'))
      validateRecord('tagCatalog', parsed)
      tagCatalog = parsed as TagCatalogRecord
    } catch (error) {
      throw fromRecordError(error, 'Wiki/tags.yaml')
    }
  }

  const snapshot: ModelSnapshot = { sourceManifests, sourceSummaries, knowledgePages, tagCatalog }
  const crossIssues = validateModelSnapshot(snapshot, { missingSources: brokenSources })
  if (crossIssues.length > 0) {
    fail(crossIssues.map(item => issue(item.code, item.path, item.message, item.recordId)))
  }
  return { snapshot, files, tagsBytes, brokenSources }
}

async function recoverUnlocked(root: string): Promise<number> {
  let recovered = 0
  for (const entry of await directoryEntries(root, TRANSACTIONS_DIR)) {
    if (!entry.isDirectory()) continue
    const transactionPath = `${TRANSACTIONS_DIR}/${entry.name}`
    const journalBytes = await readOptional(inside(root, ...transactionPath.split('/'), 'journal.json'))
    if (journalBytes === undefined) {
      await rm(inside(root, ...transactionPath.split('/')), { recursive: true, force: true })
      continue
    }
    const journal = parseJournal(journalBytes.toString('utf8'), transactionPath)
    const committedPath = inside(root, ...journal.commit.relative_path.split('/'))
    const committed = await readOptional(committedPath)
    if (committed === undefined) {
      await rollbackJournal(root, journal)
    } else if (fileSha256(committed) === journal.commit.after_sha256) {
      await applyOperations(root, journal)
    } else {
      fail([issue('recovery-conflict', journal.commit.relative_path, '批次记录与提交日志不一致，未覆盖')])
    }
    await rm(inside(root, ...transactionPath.split('/')), { recursive: true, force: true })
    recovered += 1
  }
  return recovered
}

async function verifiedStaged(root: string, relativePath: string, expectedSha256: string): Promise<{
  readonly path: string
  readonly bytes: Buffer
}> {
  const path = inside(root, ...relativePath.split('/'))
  const bytes = await readOptional(path)
  if (bytes === undefined || fileSha256(bytes) !== expectedSha256) {
    fail([issue('recovery-conflict', relativePath, '暂存文件缺失或与确认哈希不一致')])
  }
  return { path, bytes }
}

async function applyOperations(root: string, journal: CommitJournal): Promise<void> {
  for (const operation of journal.operations) {
    const destination = inside(root, ...operation.relative_path.split('/'))
    const existing = await readOptional(destination)
    if (existing !== undefined) {
      const currentHash = fileSha256(existing)
      if (currentHash === operation.after_sha256) continue
      if (operation.before_sha256 === null || currentHash !== operation.before_sha256) {
        fail([issue('recovery-conflict', operation.relative_path, '恢复时发现无法识别的文件内容，未覆盖')])
      }
    } else if (operation.before_sha256 !== null) {
      fail([issue('recovery-conflict', operation.relative_path, '恢复时发现原文件缺失，未继续写入')])
    }

    const staged = await verifiedStaged(root, operation.staged_path, operation.after_sha256)
    await mkdir(dirname(destination), { recursive: true })
    await rename(staged.path, destination)
  }
}

async function rollbackJournal(root: string, journal: CommitJournal): Promise<void> {
  for (const operation of [...journal.operations].reverse()) {
    const destination = inside(root, ...operation.relative_path.split('/'))
    const existing = await readOptional(destination)
    if (existing === undefined) {
      if (operation.before_sha256 === null) continue
      fail([issue('recovery-conflict', operation.relative_path, '回滚时发现原文件缺失，未继续写入')])
    }
    const currentHash = fileSha256(existing)
    if (currentHash === operation.before_sha256) continue
    if (currentHash !== operation.after_sha256) {
      fail([issue('recovery-conflict', operation.relative_path, '回滚时发现无法识别的文件内容，未覆盖')])
    }
    if (operation.before_sha256 === null) {
      await rm(destination, { force: true })
      continue
    }
    if (operation.before_staged_path === null) {
      fail([issue('recovery-conflict', operation.relative_path, '回滚日志缺少前版备份路径')])
    }
    const before = await verifiedStaged(root, operation.before_staged_path, operation.before_sha256)
    await writeAtomic(destination, before.bytes)
  }
}

async function publishJournal(root: string, transactionPath: string, journal: CommitJournal): Promise<void> {
  try {
    await applyOperations(root, journal)
    const stagedCommit = await verifiedStaged(root, journal.commit.staged_path, journal.commit.after_sha256)
    const commitPath = inside(root, ...journal.commit.relative_path.split('/'))
    await mkdir(dirname(commitPath), { recursive: true })
    await rename(stagedCommit.path, commitPath)
  } catch (error) {
    await rollbackJournal(root, journal)
    await rm(inside(root, ...transactionPath.split('/')), { recursive: true, force: true })
    throw error
  }
  await rm(inside(root, ...transactionPath.split('/')), { recursive: true, force: true })
}

/** Complete any journaled commit before the caller reads or starts another one. */
export async function recoverPendingBatchCommits(root: string): Promise<number> {
  return exclusive(() => recoverUnlocked(root))
}

function scopeNeedsReview(record: KnowledgePageRecord | SourceSummaryRecord): boolean {
  const scope = record.scope
  if (scope === undefined) return false
  if ((scope.uncertainty ?? '').trim() !== '') return true
  const effectiveTo = scope.effective_to
  if (effectiveTo === undefined || effectiveTo === null) return false
  return Date.parse(`${effectiveTo}T23:59:59.999Z`) < Date.now()
}

async function deriveReadSnapshot(root: string, snapshot: ModelSnapshot): Promise<{
  readonly snapshot: ModelSnapshot
  readonly degraded: ReadonlySet<string>
}> {
  const manifests = new Map(snapshot.sourceManifests.map(source => [source.id, source]))
  const degraded = new Set<string>()
  const cache = createTraceabilityCache()
  for (const record of [...snapshot.knowledgePages, ...snapshot.sourceSummaries]) {
    if (record.status !== 'available') continue
    if (scopeNeedsReview(record) || (await findUnverifiedEvidence(root, manifests, record, cache)).length > 0) {
      degraded.add(record.id)
    }
  }
  if (degraded.size === 0) return { snapshot, degraded }
  return {
    snapshot: {
      ...snapshot,
      knowledgePages: snapshot.knowledgePages.map(page => (
        degraded.has(page.id) ? { ...page, status: 'needs_review' as const } : page
      )),
      sourceSummaries: snapshot.sourceSummaries.map(summary => (
        degraded.has(summary.id) ? { ...summary, status: 'needs_review' as const } : summary
      )),
    },
    degraded,
  }
}

async function readWikiStateUnlocked(root: string): Promise<WikiDocumentSnapshot> {
  const loaded = await loadRecoveredWiki(root, { tolerateBrokenSources: true })
  const derived = await deriveReadSnapshot(root, loaded.snapshot)
  const documents = [...loaded.files.values()].map(file => ({
    record: derived.degraded.has(file.record.id)
      ? { ...file.record, status: 'needs_review' as const }
      : file.record,
    body: file.body,
    sha256: fileSha256(file.bytes),
  }))
  return { snapshot: derived.snapshot, documents }
}

/** Read the current persistent model; pending journals are recovered first. */
export async function readWikiSnapshot(root: string): Promise<ModelSnapshot> {
  return exclusive(async () => (await readWikiStateUnlocked(root)).snapshot)
}

/**
 * Read the snapshot together with every page and source summary body.
 * Interrupted commits are recovered first and unverified records keep the same
 * read-time `needs_review` status in both the snapshot and the documents.
 */
export async function readWikiDocuments(root: string): Promise<WikiDocumentSnapshot> {
  return exclusive(() => readWikiStateUnlocked(root))
}

/**
 * Read one stored page or summary together with its exact file bytes.
 * Proposal builders use this so their `before` hash and `after` snapshot come
 * from the same read.
 */
export async function readStoredWikiFile(root: string, targetId: string): Promise<{
  readonly bytes: Buffer
  readonly record: KnowledgePageRecord | SourceSummaryRecord
  readonly body: string
} | undefined> {
  return exclusive(async () => {
    const loaded = await loadRecoveredWiki(root)
    const file = loaded.files.get(targetId)
    return file === undefined ? undefined : { bytes: file.bytes, record: file.record, body: file.body }
  })
}

function sortedStrings(values: readonly string[]): readonly string[] {
  return [...values].sort((left, right) => left.localeCompare(right))
}

function normalizedRelations(
  relations: readonly RelationRecord[] | undefined,
): readonly RelationRecord[] {
  return [...relations ?? []].sort((left, right) => left.id.localeCompare(right.id))
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== null)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalValue(item)])
  }
  return value
}

function normalizedScope(scope: Record<string, unknown> | undefined): unknown {
  if (scope === undefined) return undefined
  return {
    ...scope,
    jurisdictions: sortedStrings(scope['jurisdictions'] as readonly string[]),
    procedures: sortedStrings(scope['procedures'] as readonly string[]),
  }
}

function coreFields(record: KnowledgePageRecord | SourceSummaryRecord): string {
  const fields = record as unknown as Record<string, unknown>
  return JSON.stringify(canonicalValue({
    schema_version: fields['schema_version'],
    id: record.id,
    record_type: record.record_type,
    status: record.status,
    confidentiality: record.confidentiality,
    scope: normalizedScope(fields['scope'] as Record<string, unknown> | undefined),
    source_id: fields['source_id'],
    evidence: [...record.evidence].sort((left, right) => left.id.localeCompare(right.id)),
    migration: fields['migration'],
  }))
}

function keyFields(record: KnowledgePageRecord | SourceSummaryRecord): string {
  return JSON.stringify([
    coreFields(record),
    canonicalValue(normalizedRelations(record.relations).filter(relation => relation.type !== 'related')),
  ])
}

function actionMismatch(
  action: Exclude<ChangeBatchChange['action'], 'create' | 'tag_catalog_change'>,
  before: KnowledgePageRecord | SourceSummaryRecord,
  after: KnowledgePageRecord | SourceSummaryRecord,
  beforeBody: string,
  afterBody: string,
): string | undefined {
  const titleChanged = before.title !== after.title
  const aliasesChanged = JSON.stringify(sortedStrings(before.aliases ?? [])) !== JSON.stringify(sortedStrings(after.aliases ?? []))
  const tagsChanged = JSON.stringify(sortedStrings(before.tags ?? [])) !== JSON.stringify(sortedStrings(after.tags ?? []))
  const relationsChanged = JSON.stringify(canonicalValue(normalizedRelations(before.relations)))
    !== JSON.stringify(canonicalValue(normalizedRelations(after.relations)))
  const bodyChanged = beforeBody !== afterBody
  const coreChanged = coreFields(before) !== coreFields(after)
  switch (action) {
    case 'update':
    case 'merge':
      return undefined
    case 'archive':
      return after.status === 'archived' ? undefined : 'archive 变更必须把状态改为 archived'
    case 'retitle':
      if (!titleChanged && !aliasesChanged) return 'retitle 变更必须修改标题或别名'
      if (coreChanged || bodyChanged || tagsChanged || relationsChanged) return 'retitle 变更只能修改标题、别名和时间'
      return undefined
    case 'tag_change':
      if (!tagsChanged) return 'tag_change 变更必须修改标签'
      if (coreChanged || bodyChanged || titleChanged || aliasesChanged || relationsChanged) return 'tag_change 变更只能修改标签和时间'
      return undefined
    case 'relation_change':
      if (!relationsChanged) return 'relation_change 变更必须修改关系'
      if (coreChanged || bodyChanged || titleChanged || aliasesChanged || tagsChanged) return 'relation_change 变更只能修改关系和时间'
      return undefined
  }
}

function definitionFor(targetId: string): { definition: DurableRecordDefinition; collection: string } {
  if (targetId.startsWith('kp_')) {
    return { definition: 'knowledgePage', collection: 'Wiki/pages' }
  }
  return { definition: 'sourceSummary', collection: 'Wiki/sources' }
}

function tagCatalogChangeProblem(
  before: TagCatalogRecord,
  after: TagCatalogRecord,
): string | undefined {
  const beforeById = new Map(before.tags.map(tag => [tag.id, tag]))
  const afterById = new Map(after.tags.map(tag => [tag.id, tag]))
  for (const [id, previous] of beforeById) {
    const next = afterById.get(id)
    if (next === undefined) return `标签不能从目录中删除：${id}`
    if (previous.status === 'active' && next.status === 'active' && next.created_at !== previous.created_at) {
      return `标签创建时间不可修改：${id}`
    }
    if (previous.status === 'merged' && next.status === 'merged' && next.merged_into !== previous.merged_into) {
      return `已合并标签的合并目标不可直接修改，请先恢复再合并：${id}`
    }
  }
  return undefined
}

function revivedMergedTagProblem(
  before: TagCatalogRecord,
  after: TagCatalogRecord,
  files: ReadonlyMap<string, { readonly record: KnowledgePageRecord | SourceSummaryRecord }>,
): string | undefined {
  for (const previous of before.tags) {
    if (previous.status !== 'merged') continue
    const next = after.tags.find(tag => tag.id === previous.id)
    if (next?.status !== 'active') continue
    const keepId = previous.merged_into
    const stillLinked = [...files.values()].some(file =>
      (file.record.tags ?? []).includes(keepId) || (file.record.tags ?? []).includes(previous.id))
    if (stillLinked) return `已合并标签仍有页面指向合并目标，请用撤销合并提案恢复：${previous.id}`
  }
  return undefined
}

function validateBatchIdentity(batch: ChangeBatchRecord): void {
  validateWithSchema('changeBatch', batch)
  if (batch.schema_snapshot !== currentSchemaSnapshot()) {
    fail([issue('schema-snapshot-mismatch', 'schema_snapshot', '批次依据的 Schema 不是当前版本')])
  }
}

function validateCommittedBatchShape(batch: ChangeBatchRecord): void {
  validateBatchIdentity(batch)
  if (batch.status !== 'committed') {
    fail([issue('batch-not-committed', 'status', '只有 committed 批次可以提交')])
  }
}

function indexChanges(batch: ChangeBatchRecord, issues: WikiStoreIssue[]): Map<string, ChangeBatchChange> {
  const changesById = new Map<string, ChangeBatchChange>()
  const seenTargets = new Set<string>()
  for (const change of batch.changes) {
    if (changesById.has(change.id)) {
      issues.push(issue('duplicate-change-id', 'changes', `变更 ID 重复：${change.id}`, change.target_id))
    } else {
      changesById.set(change.id, change)
    }
    if (seenTargets.has(change.target_id)) {
      issues.push(issue('duplicate-change-target', 'changes', `同一批次重复修改目标：${change.target_id}`, change.target_id))
    } else {
      seenTargets.add(change.target_id)
    }
  }
  return changesById
}

function decisionMapFor(
  batch: ChangeBatchRecord,
  changesById: ReadonlyMap<string, ChangeBatchChange>,
  issues: WikiStoreIssue[],
): Map<string, BatchDecision['decision']> {
  const decisionByChange = new Map<string, BatchDecision['decision']>()
  for (const decision of batch.decisions ?? []) {
    if (!changesById.has(decision.change_id)) {
      issues.push(issue('unknown-decision-target', 'decisions', `决定指向不存在的变更：${decision.change_id}`))
    } else if (decisionByChange.has(decision.change_id)) {
      issues.push(issue('duplicate-decision', 'decisions', `同一变更出现多条决定：${decision.change_id}`))
    } else {
      decisionByChange.set(decision.change_id, decision.decision)
    }
  }
  return decisionByChange
}

function effectiveChanges(batch: ChangeBatchRecord, documents: readonly BatchDocument[], requireDecisions: boolean): {
  changes: ChangeBatchChange[]
  documentById: Map<string, BatchDocument>
} {
  const issues: WikiStoreIssue[] = []
  const changesById = indexChanges(batch, issues)
  const decisionByChange = decisionMapFor(batch, changesById, issues)

  const changes: ChangeBatchChange[] = []
  for (const change of batch.changes) {
    const decision = decisionByChange.get(change.id)
    if (requireDecisions && change.risk === 'key' && decision === undefined) {
      issues.push(issue('key-change-not-decided', 'changes', `关键变化必须逐项决定：${change.id}`, change.target_id))
      continue
    }
    if (decision === 'rejected') continue
    changes.push(change)
  }
  if (issues.length > 0) fail(issues)
  if (changes.length === 0) {
    issues.push(issue('empty-batch', 'changes', '没有获准提交的变更'))
  }

  const documentById = new Map<string, BatchDocument>()
  for (const document of documents) {
    if (documentById.has(document.target_id)) {
      issues.push(issue('duplicate-document', 'documents', `同一目标提供了多份正文：${document.target_id}`, document.target_id))
    } else {
      documentById.set(document.target_id, document)
    }
  }
  const effectiveIds = new Set(changes.map(change => change.target_id))
  for (const document of documents) {
    if (!effectiveIds.has(document.target_id)) {
      issues.push(issue('unexpected-document', 'documents', `正文不属于获准提交的变更：${document.target_id}`, document.target_id))
    }
  }
  for (const change of changes) {
    if (!documentById.has(change.target_id)) {
      issues.push(issue('document-missing', 'documents', `获准变更缺少后的完整正文：${change.target_id}`, change.target_id))
    }
  }
  if (issues.length > 0) fail(issues)
  return { changes, documentById }
}

async function planCommit(
  root: string,
  loaded: LoadedWiki,
  batch: ChangeBatchRecord,
  afterDocuments: readonly BatchDocument[],
  requireDecisions: boolean,
): Promise<{
  documents: PlannedDocument[]
}> {
  const issues: WikiStoreIssue[] = []
  const selected = effectiveChanges(batch, afterDocuments, requireDecisions)
  const sourceById = new Map(loaded.snapshot.sourceManifests.map(source => [source.id, source]))
  for (const sourceId of batch.source_ids ?? []) {
    const source = sourceById.get(sourceId)
    if (source === undefined) {
      issues.push(issue('unknown-batch-source', 'source_ids', `批次引用了不存在的来源：${sourceId}`))
    } else if (!isConfidentialityAtLeast(batch.confidentiality, source.confidentiality)) {
      issues.push(issue('batch-confidentiality-insufficient', 'confidentiality', `批次保密等级低于来源：${sourceId}`, sourceId))
    }
  }

  const documents: PlannedDocument[] = []
  for (const change of selected.changes) {
    const sourceDocument = selected.documentById.get(change.target_id) as BatchDocument
    const content = Buffer.from(sourceDocument.content, 'utf8')
    if (change.target_id === TAG_CATALOG_TARGET) {
      if (change.action !== TAG_CATALOG_ACTION) {
        issues.push(issue('action-mismatch', 'action', `target_id ${TAG_CATALOG_TARGET} 必须使用 ${TAG_CATALOG_ACTION} 动作：${change.id}`, change.target_id))
        continue
      }
      let catalog: TagCatalogRecord
      try {
        const parsed = parseYamlRecord(sourceDocument.content)
        validateRecord('tagCatalog', parsed)
        catalog = parsed as TagCatalogRecord
      } catch (error) {
        issues.push(...fromDocumentError(error, change.target_id).issues)
        continue
      }
      if (fileSha256(content) !== change.after_sha256) {
        issues.push(issue('after-hash-mismatch', 'after_sha256', `确认正文哈希与批次不一致：${change.target_id}`, change.target_id))
        continue
      }
      const beforeBytes = loaded.tagsBytes
      if (change.before_sha256 === null) {
        if (beforeBytes !== undefined) {
          issues.push(issue('before-hash-mismatch', 'before_sha256', `标签目录已存在，不能使用空前版哈希：${change.target_id}`, change.target_id))
          continue
        }
      } else {
        if (beforeBytes === undefined) {
          issues.push(issue('before-hash-mismatch', 'before_sha256', `当前没有可更新的标签目录：${change.target_id}`, change.target_id))
          continue
        }
        if (fileSha256(beforeBytes) !== change.before_sha256) {
          issues.push(issue('before-hash-mismatch', 'before_sha256', `当前标签目录哈希与确认前不一致：${change.target_id}`, change.target_id))
          continue
        }
        if (fileSha256(beforeBytes) === fileSha256(content)) {
          issues.push(issue('no-op-change', 'after_sha256', `确认后的标签目录与当前相同：${change.target_id}`, change.target_id))
          continue
        }
      }
      const catalogProblem = tagCatalogChangeProblem(loaded.snapshot.tagCatalog, catalog)
      if (catalogProblem !== undefined) {
        issues.push(issue('tag-catalog-invalid', 'tagCatalog', `${catalogProblem}：${change.id}`, change.target_id))
        continue
      }
      const reviveProblem = batch.kind === 'rollback'
        ? undefined
        : revivedMergedTagProblem(loaded.snapshot.tagCatalog, catalog, loaded.files)
      if (reviveProblem !== undefined) {
        issues.push(issue('tag-catalog-invalid', 'tagCatalog', `${reviveProblem}：${change.id}`, change.target_id))
        continue
      }
      documents.push({
        kind: 'tag_catalog',
        target_id: TAG_CATALOG_TARGET,
        change,
        record: catalog,
        content,
        path: TAG_CATALOG_PATH,
        requiresKey: false,
        actionProblem: undefined,
      })
      continue
    }

    const action = change.action
    if (action === TAG_CATALOG_ACTION) {
      issues.push(issue('action-mismatch', 'action', `${TAG_CATALOG_ACTION} 变更只能修改标签目录：${change.id}`, change.target_id))
      continue
    }
    const target = definitionFor(change.target_id)
    let record: KnowledgePageRecord | SourceSummaryRecord
    let body: string
    try {
      const parsed = parseMarkdownRecord(sourceDocument.content)
      validateRecord(target.definition, parsed.metadata)
      record = parsed.metadata as KnowledgePageRecord | SourceSummaryRecord
      body = parsed.body
    } catch (error) {
      issues.push(...fromDocumentError(error, change.target_id).issues)
      continue
    }
    if (record.id !== change.target_id) {
      issues.push(issue('document-id-mismatch', 'id', `正文身份与变更目标不一致：${change.target_id}`, change.target_id))
      continue
    }
    if (fileSha256(content) !== change.after_sha256) {
      issues.push(issue('after-hash-mismatch', 'after_sha256', `确认正文哈希与批次不一致：${change.target_id}`, change.target_id))
      continue
    }
    if (!isConfidentialityAtLeast(batch.confidentiality, record.confidentiality)) {
      issues.push(issue('batch-confidentiality-insufficient', 'confidentiality', `批次保密等级低于页面：${change.target_id}`, change.target_id))
    }

    const existing = loaded.files.get(change.target_id)
    if (change.before_sha256 === null) {
      if (action !== 'create') {
        issues.push(issue('invalid-before-image', 'before_sha256', '只有 create 变更可以使用空前版哈希', change.target_id))
        continue
      }
      const path = `${target.collection}/${change.target_id}.md`
      if (existing !== undefined || await readOptional(inside(root, ...path.split('/'))) !== undefined) {
        issues.push(issue('current-file-conflict', 'before_sha256', `create 目标已有文件：${change.target_id}`, change.target_id))
        continue
      }
      documents.push({ kind: 'record', target_id: record.id, change, record, content, path, requiresKey: true, actionProblem: undefined })
      continue
    }

    if (action === 'create' || existing === undefined) {
      issues.push(issue('before-hash-mismatch', 'before_sha256', `当前没有可更新的页面：${change.target_id}`, change.target_id))
      continue
    }
    if (fileSha256(existing.bytes) !== change.before_sha256) {
      issues.push(issue('before-hash-mismatch', 'before_sha256', `当前页面哈希与确认前不一致：${change.target_id}`, change.target_id))
      continue
    }
    if (fileSha256(content) === fileSha256(existing.bytes)) {
      issues.push(issue('no-op-change', 'after_sha256', `确认后的正文与当前正文相同：${change.target_id}`, change.target_id))
      continue
    }
    const beforeBody = parseMarkdownRecord(existing.bytes.toString('utf8')).body
    const requiresKey = keyFields(existing.record) !== keyFields(record) || beforeBody !== body
    const actionProblem = actionMismatch(action, existing.record, record, beforeBody, body)
    documents.push({ kind: 'record', target_id: record.id, change, record, content, path: existing.path, requiresKey, actionProblem })
  }
  if (issues.length > 0) fail(issues)
  const actionIssues = documents.flatMap(document => document.actionProblem === undefined
    ? []
    : [issue('action-mismatch', 'action', `${document.actionProblem}：${document.change.id}`, document.change.target_id)])
  if (actionIssues.length > 0) fail(actionIssues)
  const understated = documents.filter(document => document.requiresKey && document.change.risk === 'low')
  if (understated.length > 0) {
    fail(understated.map(document => issue('risk-understated', 'risk', `服务端判定为关键变化，不能声明为 low：${document.change.id}`, document.change.target_id)))
  }

  const plannedPages = new Map<string, KnowledgePageRecord>()
  const plannedSummaries = new Map<string, SourceSummaryRecord>()
  let tagCatalog = loaded.snapshot.tagCatalog
  for (const document of documents) {
    if (document.kind === 'tag_catalog') {
      tagCatalog = document.record
      continue
    }
    if (document.record.record_type === 'knowledge_page') plannedPages.set(document.record.id, document.record)
    else plannedSummaries.set(document.record.id, document.record)
  }
  const pages = loaded.snapshot.knowledgePages.map(page => plannedPages.get(page.id) ?? page)
  const summaries = loaded.snapshot.sourceSummaries.map(summary => plannedSummaries.get(summary.id) ?? summary)
  for (const [id, page] of plannedPages) if (!loaded.files.has(id)) pages.push(page)
  for (const [id, summary] of plannedSummaries) if (!loaded.files.has(id)) summaries.push(summary)
  const snapshot: ModelSnapshot = {
    sourceManifests: loaded.snapshot.sourceManifests,
    sourceSummaries: summaries,
    knowledgePages: pages,
    tagCatalog,
  }
  const crossIssues = validateModelSnapshot(snapshot)
  if (crossIssues.length > 0) {
    fail(crossIssues.map(item => issue(item.code, item.path, item.message, item.recordId)))
  }
  const manifests = new Map(loaded.snapshot.sourceManifests.map(source => [source.id, source]))
  const traceabilityIssues: WikiStoreIssue[] = []
  const traceabilityCache = createTraceabilityCache()
  for (const document of documents) {
    if (document.kind !== 'record' || document.record.status !== 'available') continue
    for (const problem of await findUnverifiedEvidence(root, manifests, document.record, traceabilityCache)) {
      traceabilityIssues.push(issue(
        'evidence-unverified',
        'evidence',
        `${problem.message}（证据 ${problem.evidenceId} / 来源 ${problem.sourceId}）`,
        document.record.id,
      ))
    }
  }
  if (traceabilityIssues.length > 0) fail(traceabilityIssues)
  return { documents }
}

/** Deterministic immutable revision id for one page and exact content hash. */
export function revisionIdFor(targetId: string, contentSha256: string): string {
  return `rv_${createHash('sha256').update(`${targetId}\u0000${contentSha256}`, 'utf8').digest('hex').slice(0, 24)}`
}

function versionFileExtension(targetId: string): string {
  return targetId === TAG_CATALOG_TARGET ? '.yaml' : '.md'
}

function versionRelativePath(targetId: string, sha256: string): string {
  return `${VERSIONS_DIR}/${targetId}/${revisionIdFor(targetId, sha256)}${versionFileExtension(targetId)}`
}

function existingBytesFor(loaded: LoadedWiki, targetId: string): Buffer | undefined {
  return targetId === TAG_CATALOG_TARGET ? loaded.tagsBytes : loaded.files.get(targetId)?.bytes
}

async function ensureVersion(root: string, targetId: string, sha256: string, content: Buffer): Promise<void> {
  const relativePath = `${VERSIONS_DIR}/${targetId}/${revisionIdFor(targetId, sha256)}${versionFileExtension(targetId)}`
  const path = inside(root, ...relativePath.split('/'))
  const existing = await readOptional(path)
  if (existing !== undefined && fileSha256(existing) !== sha256) {
    fail([issue('version-conflict', relativePath, '不可变版本位置已有不同内容')])
  }
  if (existing === undefined) await writeAtomic(path, content)
}

async function stageCommit(root: string, transactionPath: string, loaded: LoadedWiki, plan: readonly PlannedDocument[], batch: ChangeBatchRecord): Promise<CommitJournal> {
  const operations: JournalOperation[] = []
  for (const [index, document] of plan.entries()) {
    const afterSha = fileSha256(document.content)
    const before = existingBytesFor(loaded, document.target_id)
    if (before !== undefined) await ensureVersion(root, document.target_id, fileSha256(before), before)
    await ensureVersion(root, document.target_id, afterSha, document.content)

    const stagedPath = `${transactionPath}/staged/after-${String(index)}.md`
    await writeAtomic(inside(root, ...stagedPath.split('/')), document.content)
    let beforePath: string | null = null
    if (before !== undefined) {
      beforePath = `${transactionPath}/staged/before-${String(index)}.md`
      await writeAtomic(inside(root, ...beforePath.split('/')), before)
    }
    operations.push({
      relative_path: document.path,
      before_sha256: document.change.before_sha256,
      after_sha256: afterSha,
      staged_path: stagedPath,
      before_staged_path: beforePath,
    })
  }
  const batchBytes = Buffer.from(`${JSON.stringify(batch, null, 2)}\n`, 'utf8')
  const stagedCommit = `${transactionPath}/staged/batch.json`
  await writeAtomic(inside(root, ...stagedCommit.split('/')), batchBytes)
  const journal: CommitJournal = {
    schema_version: 1,
    batch_id: batch.id,
    status: 'applying',
    operations,
    commit: {
      relative_path: `${BATCHES_DIR}/${batch.id}.json`,
      after_sha256: fileSha256(batchBytes),
      staged_path: stagedCommit,
    },
  }
  await writeAtomic(inside(root, ...transactionPath.split('/'), 'journal.json'), JSON.stringify(journal))
  return journal
}

/** Validate and publish one confirmed batch as a recoverable file transaction. */
export async function commitWikiBatch(root: string, request: CommitBatchRequest): Promise<BatchCommitResult> {
  return exclusive(async () => {
    validateCommittedBatchShape(request.batch)
    const batchPath = inside(root, ...BATCHES_DIR.split('/'), `${request.batch.id}.json`)
    if (await readOptional(batchPath) !== undefined) {
      fail([issue('batch-exists', 'id', `批次已提交，不能覆盖：${request.batch.id}`, request.batch.id)])
    }
    const loaded = await loadRecoveredWiki(root)
    const planned = await planCommit(root, loaded, request.batch, request.documents, true)
    const transactionPath = `${TRANSACTIONS_DIR}/${request.batch.id}`
    await mkdir(inside(root, ...transactionPath.split('/'), 'staged'), { recursive: true })
    const journal = await stageCommit(root, transactionPath, loaded, planned.documents, request.batch)
    await publishJournal(root, transactionPath, journal)

    return {
      batch_id: request.batch.id,
      documents: planned.documents.map((document) => {
        const before = existingBytesFor(loaded, document.target_id)
        const afterSha = fileSha256(document.content)
        return {
          target_id: document.target_id,
          path: document.path,
          revision_id: revisionIdFor(document.target_id, afterSha),
          ...(before === undefined ? {} : { previous_revision_id: revisionIdFor(document.target_id, fileSha256(before)) }),
        }
      }),
    }
  })
}

function validatePendingProposalShape(batch: ChangeBatchRecord): void {
  validateBatchIdentity(batch)
  const issues: WikiStoreIssue[] = []
  if (batch.status !== 'pending') {
    issues.push(issue('proposal-not-pending', 'status', '待确认提案必须是 pending 批次'))
  }
  if ((batch.decisions ?? []).length > 0) {
    issues.push(issue('proposal-decisions-present', 'decisions', '待确认提案不能携带人的决定'))
  }
  if (issues.length > 0) fail(issues)
}

function proposalDocumentFileName(targetId: string): string {
  return targetId === TAG_CATALOG_TARGET ? 'tags.yaml' : `${targetId}.md`
}

function parseStoredProposalBatch(bytes: Buffer, relativePath: string): ChangeBatchRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    fail([issue('proposal-corrupt', relativePath, '提案批次不是有效 JSON')])
  }
  try {
    validateRecord('changeBatch', parsed)
  } catch (error) {
    throw fromRecordError(error, relativePath)
  }
  return parsed as ChangeBatchRecord
}

function parseStoredBatchRecord(bytes: Buffer, relativePath: string): ChangeBatchRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    fail([issue('batch-corrupt', relativePath, '批次记录不是有效 JSON')])
  }
  try {
    validateRecord('changeBatch', parsed)
  } catch (error) {
    throw fromRecordError(error, relativePath)
  }
  return parsed as ChangeBatchRecord
}

async function readCommittedBatches(root: string): Promise<ChangeBatchRecord[]> {
  const batches: ChangeBatchRecord[] = []
  for (const entry of await directoryEntries(root, BATCHES_DIR)) {
    if (!/^bt_[0-9A-Za-z]+\.json$/u.test(entry.name)) continue
    const relativePath = `${BATCHES_DIR}/${entry.name}`
    const bytes = await readFile(inside(root, ...relativePath.split('/')))
    const batch = parseStoredBatchRecord(bytes, relativePath)
    if (batch.status === 'committed') batches.push(batch)
  }
  return batches.sort((left, right) =>
    Date.parse(right.created_at) - Date.parse(left.created_at) || right.id.localeCompare(left.id))
}

async function readCatalogVersion(root: string, sha256: string): Promise<TagCatalogRecord | undefined> {
  const relativePath = versionRelativePath(TAG_CATALOG_TARGET, sha256)
  const bytes = await readOptional(inside(root, ...relativePath.split('/')))
  if (bytes === undefined || fileSha256(bytes) !== sha256) return undefined
  try {
    const parsed = parseYamlRecord(bytes.toString('utf8'))
    validateRecord('tagCatalog', parsed)
    return parsed as TagCatalogRecord
  } catch (error) {
    throw fromRecordError(error, relativePath)
  }
}

function isMergedIntoTarget(catalog: TagCatalogRecord | undefined, tagId: string, keepId: string): boolean {
  const tag = catalog?.tags.find(item => item.id === tagId)
  return tag?.status === 'merged' && tag.merged_into === keepId
}

async function readStoredProposal(root: string, batchId: string): Promise<WikiProposal | undefined> {
  if (!BATCH_ID_PATTERN.test(batchId)) return undefined
  const proposalRelative = `${PROPOSALS_DIR}/${batchId}`
  const batchBytes = await readOptional(inside(root, ...proposalRelative.split('/'), 'batch.json'))
  if (batchBytes === undefined) return undefined
  const batch = parseStoredProposalBatch(batchBytes, `${proposalRelative}/batch.json`)
  if (batch.id !== batchId) {
    fail([issue('proposal-corrupt', `${proposalRelative}/batch.json`, `提案批次 ID 与目录不一致：${batchId}`, batchId)])
  }
  if (batch.status !== 'pending') {
    fail([issue('proposal-corrupt', `${proposalRelative}/batch.json`, `提案目录只能保存 pending 批次：${batchId}`, batchId)])
  }
  const markerPath = inside(root, ...BATCHES_DIR.split('/'), `${batchId}.json`)
  if (await readOptional(markerPath) !== undefined) return undefined
  const documents: BatchDocument[] = []
  for (const change of batch.changes) {
    const relative = `${proposalRelative}/documents/${proposalDocumentFileName(change.target_id)}`
    const bytes = await readOptional(inside(root, ...relative.split('/')))
    if (bytes === undefined) {
      fail([issue('proposal-corrupt', relative, `提案缺少正文：${change.target_id}`, change.target_id)])
    }
    if (fileSha256(bytes) !== change.after_sha256) {
      fail([issue('proposal-corrupt', relative, `提案正文哈希与批次不一致：${change.target_id}`, change.target_id)])
    }
    documents.push({ target_id: change.target_id, content: bytes.toString('utf8') })
  }
  return { batch, documents }
}

async function storeProposalUnlocked(
  root: string,
  batch: ChangeBatchRecord,
  documents: readonly BatchDocument[],
): Promise<WikiProposal> {
  const batchPath = inside(root, ...BATCHES_DIR.split('/'), `${batch.id}.json`)
  if (await readOptional(batchPath) !== undefined) {
    fail([issue('batch-exists', 'id', `批次已存在，不能覆盖：${batch.id}`, batch.id)])
  }
  const proposalDir = inside(root, ...PROPOSALS_DIR.split('/'), batch.id)
  const proposalBatchPath = inside(root, ...PROPOSALS_DIR.split('/'), batch.id, 'batch.json')
  if (await readOptional(proposalBatchPath) !== undefined) {
    fail([issue('proposal-exists', 'id', `待确认提案已存在：${batch.id}`, batch.id)])
  }
  await rm(proposalDir, { recursive: true, force: true })
  await mkdir(proposalDir, { recursive: true })
  for (const document of documents) {
    const documentPath = inside(root, ...PROPOSALS_DIR.split('/'), batch.id, 'documents', proposalDocumentFileName(document.target_id))
    await writeAtomic(documentPath, document.content)
  }
  await writeAtomic(proposalBatchPath, `${JSON.stringify(batch, null, 2)}\n`)
  return { batch, documents }
}

/** Store a pending proposal and its full after-images without touching Wiki. */
export async function createWikiProposal(root: string, request: WikiProposalRequest): Promise<WikiProposal> {
  return exclusive(async () => {
    validatePendingProposalShape(request.batch)
    const loaded = await loadRecoveredWiki(root)
    await planCommit(root, loaded, request.batch, request.documents, false)
    return storeProposalUnlocked(root, request.batch, request.documents)
  })
}

async function storeDraftProposal(
  root: string,
  loaded: LoadedWiki,
  draft: WikiProposalDraft,
  documents: readonly BatchDocument[],
): Promise<WikiProposal> {
  const documentByTarget = new Map(documents.map(document => [document.target_id, document]))
  const changes: ChangeBatchChange[] = draft.changes.map((change) => {
    const before = existingBytesFor(loaded, change.target_id)
    const content = documentByTarget.get(change.target_id)?.content
    return {
      id: change.id ?? `chg_${randomUUID().replace(/-/gu, '')}`,
      action: change.action,
      target_id: change.target_id,
      risk: change.risk ?? 'key',
      before_sha256: before === undefined ? null : fileSha256(before),
      after_sha256: fileSha256(content ?? ''),
      reason: change.reason,
    }
  })
  const batch: ChangeBatchRecord = {
    schema_version: 1,
    id: draft.id ?? `bt_${randomUUID().replace(/-/gu, '')}`,
    status: 'pending',
    kind: draft.kind ?? 'manual',
    ...(draft.source_ids === undefined ? {} : { source_ids: [...draft.source_ids] }),
    schema_snapshot: currentSchemaSnapshot(),
    confidentiality: draft.confidentiality,
    created_at: draft.created_at ?? new Date().toISOString(),
    changes,
  }
  validatePendingProposalShape(batch)
  await planCommit(root, loaded, batch, documents, false)
  return storeProposalUnlocked(root, batch, documents)
}

/**
 * Build a pending proposal from a compact draft: ids, timestamps, the schema
 * snapshot and the exact before/after file hashes are derived here, never by the
 * caller, then stored through the same preflight as `createWikiProposal`.
 */
export async function createWikiProposalFromDraft(
  root: string,
  draft: WikiProposalDraft,
  documents: readonly BatchDocument[],
): Promise<WikiProposal> {
  return exclusive(async () => {
    const loaded = await loadRecoveredWiki(root)
    return storeDraftProposal(root, loaded, draft, documents)
  })
}

function tagLabelKeyFor(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

function uniqueAliases(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

function markdownWithFrontmatter(metadata: unknown, body: string): string {
  return `---\n${stringifyYaml(metadata)}---\n${body}`
}

function highestConfidentiality(records: readonly { readonly confidentiality: Confidentiality }[]): Confidentiality {
  let highest: Confidentiality = 'public'
  for (const record of records) {
    if (isConfidentialityAtLeast(record.confidentiality, highest)) highest = record.confidentiality
  }
  return highest
}

/**
 * Build a pending merge proposal for two active tags.
 *
 * The keep tag gains the merged tag's label and aliases; the merged tag turns
 * into a `merged` catalog record; every page and source summary carrying the
 * merged tag is rewritten to the keep tag in the same after-snapshot. Nothing
 * is written to `Wiki/` until the proposal is confirmed.
 */
export async function createTagMergeProposal(
  root: string,
  request: WikiTagMergeRequest,
): Promise<WikiProposal> {
  return exclusive(async () => {
    const loaded = await loadRecoveredWiki(root)
    const catalog = loaded.snapshot.tagCatalog
    const keep = catalog.tags.find(tag => tag.id === request.keep_tag_id)
    if (keep === undefined) {
      fail([issue('tag-merge-invalid', 'keep_tag_id', `保留标签不存在：${request.keep_tag_id}`, request.keep_tag_id)])
    }
    if (keep.status !== 'active') {
      fail([issue('tag-merge-invalid', 'keep_tag_id', `保留标签不是活动标签：${request.keep_tag_id}`, request.keep_tag_id)])
    }
    const merge = catalog.tags.find(tag => tag.id === request.merge_tag_id)
    if (merge === undefined) {
      fail([issue('tag-merge-invalid', 'merge_tag_id', `被合并标签不存在：${request.merge_tag_id}`, request.merge_tag_id)])
    }
    if (merge.status !== 'active') {
      fail([issue('tag-merge-invalid', 'merge_tag_id', `被合并标签不是活动标签：${request.merge_tag_id}`, request.merge_tag_id)])
    }
    if (keep.id === merge.id) {
      fail([issue('tag-merge-invalid', 'merge_tag_id', `不能把标签合并到自身：${keep.id}`, keep.id)])
    }

    const createdAt = request.created_at ?? new Date().toISOString()
    const keepAliases = uniqueAliases([
      ...(keep.aliases ?? []),
      merge.label,
      ...(merge.aliases ?? []),
    ].filter(alias => alias !== keep.label))
    const updatedKeep: ActiveTagRecord = { ...keep, aliases: keepAliases }
    const mergedTag: TagCatalogRecord['tags'][number] = {
      id: merge.id,
      label: merge.label,
      ...(merge.aliases === undefined ? {} : { aliases: [...merge.aliases] }),
      status: 'merged',
      merged_into: keep.id,
      merged_at: createdAt,
    }
    const nextCatalog: TagCatalogRecord = {
      schema_version: 1,
      tags: catalog.tags.map((tag) => {
        if (tag.id === keep.id) return updatedKeep
        if (tag.id === merge.id) return mergedTag
        return tag
      }),
    }
    const reason = `合并标签「${merge.label}」到「${keep.label}」`
    const documents: BatchDocument[] = [{ target_id: TAG_CATALOG_TARGET, content: stringifyYaml(nextCatalog) }]
    const changes: WikiProposalChangeDraft[] = [{
      action: TAG_CATALOG_ACTION,
      target_id: TAG_CATALOG_TARGET,
      risk: 'low',
      reason,
    }]
    const retagged: (KnowledgePageRecord | SourceSummaryRecord)[] = []
    for (const file of loaded.files.values()) {
      const currentTags = file.record.tags ?? []
      if (!currentTags.includes(merge.id)) continue
      retagged.push(file.record)
      const nextTags: string[] = []
      for (const tagId of currentTags) {
        const mapped = tagId === merge.id ? keep.id : tagId
        if (!nextTags.includes(mapped)) nextTags.push(mapped)
      }
      const nextRecord = { ...file.record, tags: nextTags, updated_at: createdAt } as KnowledgePageRecord | SourceSummaryRecord
      documents.push({ target_id: file.record.id, content: markdownWithFrontmatter(nextRecord, file.body) })
      changes.push({ action: 'tag_change', target_id: file.record.id, risk: 'low', reason })
    }

    const draft: WikiProposalDraft = {
      kind: 'manual',
      confidentiality: highestConfidentiality(retagged),
      created_at: createdAt,
      changes,
    }
    return storeDraftProposal(root, loaded, draft, documents)
  })
}

/**
 * Build a pending proposal that edits one active tag's display label and aliases.
 *
 * Only `tags.yaml` changes; pages and source summaries keep referencing the same
 * stable tag id, so renaming never merges or rewrites pages. Nothing is written
 * to `Wiki/` until the proposal is confirmed.
 */
export async function createTagUpdateProposal(
  root: string,
  request: WikiTagUpdateRequest,
): Promise<WikiProposal> {
  return exclusive(async () => {
    const loaded = await loadRecoveredWiki(root)
    const catalog = loaded.snapshot.tagCatalog
    const tag = catalog.tags.find(item => item.id === request.tag_id)
    if (tag === undefined) {
      fail([issue('tag-update-invalid', 'tag_id', `标签不存在：${request.tag_id}`, request.tag_id)])
    }
    if (tag.status !== 'active') {
      fail([issue('tag-update-invalid', 'tag_id', `标签不是活动状态：${request.tag_id}`, request.tag_id)])
    }
    const label = request.label.trim()
    if (label === '') {
      fail([issue('tag-update-invalid', 'label', '标签名称不能为空', tag.id)])
    }
    const labelKey = tagLabelKeyFor(label)
    const conflict = catalog.tags.find(item =>
      item.id !== tag.id && item.status === 'active' && tagLabelKeyFor(item.label) === labelKey)
    if (conflict !== undefined) {
      fail([issue('tag-update-invalid', 'label', `活动标签名称已存在：${conflict.label}`, tag.id)])
    }
    const aliases: string[] = []
    const aliasKeys = new Set<string>()
    for (const raw of request.aliases) {
      const alias = raw.trim()
      if (alias === '') {
        fail([issue('tag-update-invalid', 'aliases', '别名不能为空', tag.id)])
      }
      const aliasKey = tagLabelKeyFor(alias)
      if (aliasKey === labelKey) {
        fail([issue('tag-update-invalid', 'aliases', `别名不能与标签名称相同：${alias}`, tag.id)])
      }
      if (aliasKeys.has(aliasKey)) {
        fail([issue('tag-update-invalid', 'aliases', `别名重复：${alias}`, tag.id)])
      }
      aliasKeys.add(aliasKey)
      aliases.push(alias)
    }
    const currentAliases = tag.aliases ?? []
    const labelChanged = label !== tag.label
    const aliasesChanged = aliases.length !== currentAliases.length
      || aliases.some((alias, index) => alias !== currentAliases[index])
    if (!labelChanged && !aliasesChanged) {
      fail([issue('tag-update-invalid', 'label', '标签名称与别名均未修改', tag.id)])
    }

    const updated: ActiveTagRecord = {
      id: tag.id,
      label,
      ...(aliases.length === 0 ? {} : { aliases }),
      status: 'active',
      created_at: tag.created_at,
    }
    const nextCatalog: TagCatalogRecord = {
      schema_version: 1,
      tags: catalog.tags.map(item => (item.id === tag.id ? updated : item)),
    }
    const createdAt = request.created_at ?? new Date().toISOString()
    const reason = labelChanged
      ? `更新标签「${tag.label}」为「${label}」${aliasesChanged ? '并修改别名' : ''}`
      : `更新标签「${tag.label}」的别名`
    const draft: WikiProposalDraft = {
      kind: 'manual',
      confidentiality: 'public',
      created_at: createdAt,
      changes: [{
        action: TAG_CATALOG_ACTION,
        target_id: TAG_CATALOG_TARGET,
        risk: 'low',
        reason,
      }],
    }
    return storeDraftProposal(root, loaded, draft, [
      { target_id: TAG_CATALOG_TARGET, content: stringifyYaml(nextCatalog) },
    ])
  })
}

/**
 * Build a pending reverse proposal for one merged tag.
 *
 * The latest committed batch that merged the tag into its current target is
 * located from the batch records and immutable catalog versions. The merged
 * tag becomes active again, the target drops only the aliases that merge added,
 * and pages whose current bytes still match the merge batch are restored to
 * their pre-merge tags. Pages changed after the merge or missing usable history
 * are reported in `skipped` and left untouched. Nothing is written to `Wiki/`
 * until the proposal is confirmed.
 */
export async function createTagUnmergeProposal(
  root: string,
  request: WikiTagUnmergeRequest,
): Promise<WikiTagUnmergeResult> {
  return exclusive(async () => {
    const loaded = await loadRecoveredWiki(root)
    const currentCatalog = loaded.snapshot.tagCatalog
    const currentTag = currentCatalog.tags.find(tag => tag.id === request.merge_tag_id)
    if (currentTag === undefined) {
      fail([issue('tag-unmerge-invalid', 'merge_tag_id', `标签不存在：${request.merge_tag_id}`, request.merge_tag_id)])
    }
    if (currentTag.status !== 'merged') {
      fail([issue('tag-unmerge-invalid', 'merge_tag_id', `标签不是已合并状态：${request.merge_tag_id}`, request.merge_tag_id)])
    }
    const keep = currentCatalog.tags.find(tag => tag.id === currentTag.merged_into) as ActiveTagRecord

    let match: {
      readonly batch: ChangeBatchRecord
      readonly before: TagCatalogRecord | undefined
      readonly after: TagCatalogRecord
    } | undefined
    for (const batch of await readCommittedBatches(root)) {
      const tagsChange = batch.changes.find(change => change.target_id === TAG_CATALOG_TARGET)
      if (tagsChange === undefined) continue
      const after = await readCatalogVersion(root, tagsChange.after_sha256)
      const before = tagsChange.before_sha256 === null
        ? undefined
        : await readCatalogVersion(root, tagsChange.before_sha256)
      if (!isMergedIntoTarget(after, request.merge_tag_id, keep.id)) continue
      if (isMergedIntoTarget(before, request.merge_tag_id, keep.id)) continue
      match = { batch, before, after: after as TagCatalogRecord }
      break
    }
    if (match === undefined) {
      fail([issue(
        'tag-unmerge-invalid',
        'merge_tag_id',
        `找不到生成已合并标签的已提交合并批次：${request.merge_tag_id}`,
        request.merge_tag_id,
      )])
    }
    const beforeCatalog = match.before
    if (beforeCatalog === undefined) {
      fail([issue(
        'tag-unmerge-conflict',
        'merge_tag_id',
        `缺少合并前的标签目录版本：${request.merge_tag_id}`,
        request.merge_tag_id,
      )])
    }
    const beforeTag = beforeCatalog.tags.find(tag => tag.id === request.merge_tag_id)
    if (beforeTag?.status !== 'active') {
      fail([issue(
        'tag-unmerge-conflict',
        'merge_tag_id',
        `合并前的标签不存在或不是活动标签：${request.merge_tag_id}`,
        request.merge_tag_id,
      )])
    }
    const beforeKeep = beforeCatalog.tags.find(tag => tag.id === keep.id)
    if (beforeKeep === undefined || beforeKeep.status !== 'active') {
      fail([issue(
        'tag-unmerge-conflict',
        'keep_tag_id',
        `合并前的保留标签不存在或不是活动标签：${keep.id}`,
        keep.id,
      )])
    }
    const afterKeep = match.after.tags.find(tag => tag.id === keep.id) as ActiveTagRecord

    const beforeAliases = new Set(beforeKeep.aliases ?? [])
    const addedAliases = new Set((afterKeep.aliases ?? []).filter(alias => !beforeAliases.has(alias)))
    const restoredKeepAliases = uniqueAliases(
      (keep.aliases ?? []).filter(alias => !addedAliases.has(alias)),
    )
    const restoredKeep: ActiveTagRecord = restoredKeepAliases.length === 0
      ? { id: keep.id, label: keep.label, status: 'active', created_at: keep.created_at }
      : { ...keep, aliases: restoredKeepAliases }
    const restoredTag: ActiveTagRecord = {
      id: currentTag.id,
      label: currentTag.label,
      ...(currentTag.aliases === undefined ? {} : { aliases: [...currentTag.aliases] }),
      status: 'active',
      created_at: beforeTag.created_at,
    }
    const nextCatalog: TagCatalogRecord = {
      schema_version: 1,
      tags: currentCatalog.tags.map((tag) => {
        if (tag.id === keep.id) return restoredKeep
        if (tag.id === currentTag.id) return restoredTag
        return tag
      }),
    }

    const createdAt = request.created_at ?? new Date().toISOString()
    const baseReason = `撤销合并标签「${currentTag.label}」到「${keep.label}」`
    const skipped: WikiTagUnmergeSkip[] = []
    const restored: BatchDocument[] = []
    const pageChanges: WikiProposalChangeDraft[] = []
    const restoredRecords: (KnowledgePageRecord | SourceSummaryRecord)[] = []
    for (const change of match.batch.changes) {
      if (change.action !== 'tag_change') continue
      const targetId = change.target_id
      const current = loaded.files.get(targetId)
      if (current === undefined) {
        skipped.push({ target_id: targetId, reason: 'missing_current' })
        continue
      }
      if (fileSha256(current.bytes) !== change.after_sha256) {
        skipped.push({ target_id: targetId, reason: 'modified_after_merge' })
        continue
      }
      // tag_change always has a before image; planCommit rejects create-style null before bytes.
      const beforeSha = change.before_sha256 as string
      const beforeBytes = await readOptional(inside(root, ...versionRelativePath(targetId, beforeSha).split('/')))
      if (beforeBytes === undefined || fileSha256(beforeBytes) !== beforeSha) {
        skipped.push({ target_id: targetId, reason: 'missing_before_version' })
        continue
      }
      const beforeRecord = parseMarkdownRecord(beforeBytes.toString('utf8')).metadata as
        | KnowledgePageRecord
        | SourceSummaryRecord
      validateRecord(definitionFor(targetId).definition, beforeRecord)
      const restoredTags = beforeRecord.tags ?? []
      const nextRecord = { ...current.record, tags: restoredTags, updated_at: createdAt } as
        | KnowledgePageRecord
        | SourceSummaryRecord
      restored.push({ target_id: targetId, content: markdownWithFrontmatter(nextRecord, current.body) })
      pageChanges.push({ action: 'tag_change', target_id: targetId, risk: 'low', reason: baseReason })
      restoredRecords.push(nextRecord)
    }
    const catalogReason = skipped.length === 0
      ? baseReason
      : `${baseReason}；跳过 ${String(skipped.length)} 个冲突页面：${skipped.map(item => item.target_id).join('、')}`
    const changes: WikiProposalChangeDraft[] = [
      { action: TAG_CATALOG_ACTION, target_id: TAG_CATALOG_TARGET, risk: 'low', reason: catalogReason },
      ...pageChanges,
    ]
    const documents: BatchDocument[] = [
      { target_id: TAG_CATALOG_TARGET, content: stringifyYaml(nextCatalog) },
      ...restored,
    ]
    const draft: WikiProposalDraft = {
      kind: 'rollback',
      confidentiality: highestConfidentiality(restoredRecords),
      created_at: createdAt,
      changes,
    }
    return { proposal: await storeDraftProposal(root, loaded, draft, documents), skipped }
  })
}

/** Read one pending proposal, or `undefined` when it is absent or finalized. */
export async function readWikiProposal(root: string, batchId: string): Promise<WikiProposal | undefined> {
  return exclusive(() => readStoredProposal(root, batchId))
}

/** Every pending proposal, oldest first, with stored proposals kept intact. */
export async function listWikiProposals(root: string): Promise<WikiProposal[]> {
  return exclusive(async () => {
    const proposals: WikiProposal[] = []
    for (const entry of await directoryEntries(root, PROPOSALS_DIR)) {
      if (!entry.isDirectory() || !BATCH_ID_PATTERN.test(entry.name)) continue
      const proposal = await readStoredProposal(root, entry.name)
      if (proposal !== undefined) proposals.push(proposal)
    }
    return proposals.sort((left, right) =>
      Date.parse(left.batch.created_at) - Date.parse(right.batch.created_at) || left.batch.id.localeCompare(right.batch.id))
  })
}

/** Confirm one pending proposal, optionally applying decisions and revised wording. */
export async function confirmWikiProposal(
  root: string,
  batchId: string,
  request: ConfirmWikiProposalRequest,
): Promise<BatchCommitResult> {
  const proposal = await readWikiProposal(root, batchId)
  if (proposal === undefined) {
    fail([issue('proposal-not-found', 'id', `没有待确认提案：${batchId}`, batchId)])
  }
  const overrides = new Map<string, BatchDocument>()
  for (const document of request.documents ?? []) {
    if (overrides.has(document.target_id)) {
      fail([issue('duplicate-document', 'documents', `同一目标提供了多份正文：${document.target_id}`, document.target_id)])
    }
    overrides.set(document.target_id, document)
  }
  const decisionByChange = new Map<string, BatchDecision['decision']>()
  for (const decision of request.decisions ?? []) {
    decisionByChange.set(decision.change_id, decision.decision)
  }
  const knownTargets = new Set(proposal.batch.changes.map(change => change.target_id))
  const rejectedTargets = new Set(proposal.batch.changes
    .filter(change => decisionByChange.get(change.id) === 'rejected')
    .map(change => change.target_id))
  for (const targetId of overrides.keys()) {
    if (rejectedTargets.has(targetId)) {
      fail([issue('unexpected-document', 'documents', `正文不属于获准提交的变更：${targetId}`, targetId)])
    }
  }
  const changes = proposal.batch.changes.map((change) => {
    const override = overrides.get(change.target_id)
    if (override === undefined) return change
    const after = fileSha256(override.content)
    if (after === change.after_sha256) return change
    if (decisionByChange.get(change.id) !== 'modified') {
      fail([issue('modified-decision-required', 'decisions', `修改正文必须对应 modified 决定：${change.id}`, change.target_id)])
    }
    return { ...change, after_sha256: after }
  })
  const documents: BatchDocument[] = []
  for (const [index, change] of proposal.batch.changes.entries()) {
    if (rejectedTargets.has(change.target_id)) continue
    const override = overrides.get(change.target_id)
    const original = proposal.documents[index] as BatchDocument
    documents.push({ target_id: change.target_id, content: override === undefined ? original.content : override.content })
  }
  for (const [targetId, document] of overrides) {
    if (!knownTargets.has(targetId)) documents.push(document)
  }
  const committed: ChangeBatchRecord = {
    ...proposal.batch,
    status: 'committed',
    confirmed_at: request.confirmed_at,
    changes,
    ...(request.decisions === undefined ? {} : { decisions: [...request.decisions] }),
  }
  const result = await commitWikiBatch(root, { batch: committed, documents })
  await exclusive(async () => {
    try {
      await rm(inside(root, ...PROPOSALS_DIR.split('/'), batchId), { recursive: true, force: true })
    } catch {
      // The committed batch marker already hides the leftover copy; cleanup can be retried later.
    }
  })
  return result
}

/** Reject one pending proposal into its durable batch record and remove the pending copy. */
export async function rejectWikiProposal(
  root: string,
  batchId: string,
  request: RejectWikiProposalRequest = {},
): Promise<ChangeBatchRecord> {
  return exclusive(async () => {
    const proposal = await readStoredProposal(root, batchId)
    if (proposal === undefined) {
      fail([issue('proposal-not-found', 'id', `没有待确认提案：${batchId}`, batchId)])
    }
    const rejected: ChangeBatchRecord = {
      ...proposal.batch,
      status: 'rejected',
      ...(request.decisions === undefined ? {} : { decisions: [...request.decisions] }),
    }
    validateWithSchema('changeBatch', rejected)
    const issues: WikiStoreIssue[] = []
    const changesById = indexChanges(rejected, issues)
    decisionMapFor(rejected, changesById, issues)
    if (issues.length > 0) fail(issues)
    await writeAtomic(inside(root, ...BATCHES_DIR.split('/'), `${batchId}.json`), `${JSON.stringify(rejected, null, 2)}\n`)
    await rm(inside(root, ...PROPOSALS_DIR.split('/'), batchId), { recursive: true, force: true })
    return rejected
  })
}
