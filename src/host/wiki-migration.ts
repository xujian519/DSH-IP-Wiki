/**
 * Migration review and landing rules for the legacy workbench inventory.
 *
 * The read-only scan finds canonical entries and raw archive rows. This module
 * imports that inventory into the target library's hidden migration directory,
 * derives review groups and entry details from it, and records one explicit
 * destination per entry:
 *
 * - `independent` writes one immutable Raw source for the old body and commits
 *   an available knowledge page through the normal batch transaction;
 * - `merge` writes the same Raw source and creates one pending proposal that
 *   appends the old body and evidence to an existing knowledge page;
 * - `history` keeps the original body in the migration archive only;
 * - `defer` records a waiting decision that may be replaced later.
 *
 * Source databases are never opened here; the inventory must already have been
 * scanned read-only by `legacy-migration.ts`.
 *
 * @module dsh-ip-wiki/host/wiki-migration
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import {
  canonicalQuote,
  quoteSha256,
  type ChangeBatchChange,
  type ChangeBatchRecord,
  type EvidenceRecord,
  type KnowledgePageRecord,
  type MigrationOriginalRecord,
  type MigrationRecord,
  type SourceManifestRecord,
} from './data-model'
import { inside } from './library'
import { currentSchemaSnapshot, fileSha256, parseMarkdownRecord, validateRecord } from './record-runtime'
import {
  LEGACY_ARCHIVE_STREAM_FILES,
  legacyArchiveJsonLines,
  type LegacyFileLinkCheck,
  type LegacyMigrationArchive,
  type LegacyMigrationArchiveFile,
  type LegacyMigrationEntry,
  type LegacyMigrationEntryOriginal,
  type LegacyMigrationFlag,
  type LegacyMigrationInventory,
  type LegacyMigrationWarning,
} from './legacy-migration'
import { readWikiLibrary } from './wiki-read'
import {
  commitWikiBatch,
  createWikiProposal,
  readStoredWikiFile,
  readWikiProposal,
  recoverPendingBatchCommits,
  rejectWikiProposal,
  revisionIdFor,
  type BatchCommitResult,
  type WikiProposal,
} from './wiki-store'

/** Where a person decided one legacy entry should go. */
export type LegacyMigrationDestination = 'independent' | 'merge' | 'history' | 'defer'

const DESTINATIONS: readonly LegacyMigrationDestination[] = ['independent', 'merge', 'history', 'defer']

const MIGRATION_DIR = '.dsh-ip-wiki/migration'
const INVENTORY_PATH = `${MIGRATION_DIR}/inventory.json`
const DECISIONS_PATH = `${MIGRATION_DIR}/decisions.json`
const ARCHIVE_DIR = `${MIGRATION_DIR}/archive`
const ARCHIVE_MANIFEST_PATH = `${ARCHIVE_DIR}/manifest.json`
const SHA_PATTERN = /^sha256:[0-9a-f]{64}$/u

/** Error raised when the migration inventory or a decision cannot be read or applied. */
export class WikiMigrationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WikiMigrationError'
  }
}

/** The inventory imported into one library, pinned to one stable source batch id. */
export interface StoredLegacyMigrationInventory {
  readonly schema_version: 1
  readonly source_batch: string
  readonly imported_at: string
  readonly inventory: LegacyMigrationInventory
}

/** One recorded destination for one canonical legacy entry. */
export interface LegacyMigrationDecision {
  readonly content_sha256: string
  readonly destination: LegacyMigrationDestination
  readonly decided_at: string
  readonly page_id?: string
  readonly source_id?: string
  readonly batch_id?: string
  readonly proposal_id?: string
  readonly target_id?: string
}

/** Summary of one original file link recorded during the scan. */
export interface LegacyMigrationFileLinkSummary {
  readonly database: string
  readonly path: string
  readonly status: 'present' | 'missing'
  readonly check?: LegacyFileLinkCheck
}

/** One entry as shown in the review list, without the full original bodies. */
export interface LegacyMigrationEntrySummary {
  readonly content_sha256: string
  readonly title: string
  readonly tags: readonly string[]
  readonly flags: readonly LegacyMigrationFlag[]
  readonly hit_count: number
  readonly cited_count: number
  readonly last_used_at: string | null
  readonly latest_updated_at: string
  readonly original_count: number
  readonly databases: readonly string[]
  readonly kind_codes: readonly string[]
  readonly file_links: readonly LegacyMigrationFileLinkSummary[]
  /** Card statuses carried by card-library originals, sorted. */
  readonly card_statuses: readonly string[]
  readonly decision: LegacyMigrationDecision | null
}

/** One old-tag group with total and still-pending entry counts. */
export interface LegacyMigrationTagGroup {
  readonly tag: string
  readonly entry_count: number
  readonly pending_count: number
}

/** One source-database group with total and still-pending entry counts. */
export interface LegacyMigrationSourceGroup {
  readonly database: string
  readonly entry_count: number
  readonly pending_count: number
}

/** Counts of the imported archive streams kept separate from knowledge entries. */
export interface LegacyMigrationArchiveSummary {
  readonly source_batch: string
  readonly imported_at: string
  readonly draft_count: number
  readonly recall_log_count: number
  readonly task_memory_count: number
}

/** Result of importing the archive streams into a library. */
export type LegacyMigrationArchiveImportResult = LegacyMigrationArchiveSummary

/** The three separate legacy archive streams stored below the hidden archive directory. */
export const LEGACY_MIGRATION_ARCHIVE_STREAMS = ['drafts', 'recall_logs', 'task_memories'] as const

/** One legacy archive stream name. */
export type LegacyMigrationArchiveStream = (typeof LEGACY_MIGRATION_ARCHIVE_STREAMS)[number]

/** Default page size when an archive stream reader names no limit. */
export const LEGACY_MIGRATION_ARCHIVE_DEFAULT_LIMIT = 25

/** Largest page size an archive stream reader accepts. */
export const LEGACY_MIGRATION_ARCHIVE_MAX_LIMIT = 100

/** One archive row normalized for browsing, with the exact JSONL line kept alongside. */
export interface LegacyMigrationArchiveBrowseRow {
  readonly database: string
  readonly id: string
  readonly headline: string
  readonly meta: string
  readonly body: string
  readonly raw: string
}

/** One verified page of rows read from a library's stored archive stream. */
export interface LegacyMigrationArchivePage {
  readonly source_batch: string
  readonly stream: LegacyMigrationArchiveStream
  readonly total: number
  readonly offset: number
  readonly limit: number
  readonly rows: readonly LegacyMigrationArchiveBrowseRow[]
}

/** Paging options for reading one archive stream. */
export interface LegacyMigrationArchivePageOptions {
  readonly offset?: number
  readonly limit?: number
}

/** Outcome of copying a library's stored archive files into an output directory. */
export interface LegacyMigrationArchiveExportResult extends LegacyMigrationArchiveSummary {
  readonly files: readonly LegacyMigrationArchiveFile[]
}

/** Review overview: progress, groups and per-entry summaries. */
export interface LegacyMigrationReview {
  readonly source_batch: string
  readonly imported_at: string
  readonly generated_at: string
  readonly total: number
  readonly pending: number
  readonly decided: number
  readonly deferred: number
  readonly warnings: readonly LegacyMigrationWarning[]
  readonly tag_groups: readonly LegacyMigrationTagGroup[]
  readonly source_groups: readonly LegacyMigrationSourceGroup[]
  readonly entries: readonly LegacyMigrationEntrySummary[]
  /** Present when archive streams matching the stored inventory were imported. */
  readonly archive?: LegacyMigrationArchiveSummary
}

/** One entry with every original record body and its current decision. */
export interface LegacyMigrationEntryDetail {
  readonly source_batch: string
  readonly entry: LegacyMigrationEntry
  readonly decision: LegacyMigrationDecision | null
  /** Whether the merge proposal named by the decision is still pending. */
  readonly proposal_pending: boolean
  /** Whether the recorded final decision can be undone back to pending. */
  readonly reopenable: boolean
}

/** Request to record one entry's destination. */
export interface LegacyMigrationDecisionRequest {
  readonly content_sha256: string
  readonly destination: LegacyMigrationDestination
  readonly target_id?: string
  readonly decided_at?: string
}

/** Outcome of recording a destination, including the write it produced. */
export interface LegacyMigrationDecisionResult {
  readonly decision: LegacyMigrationDecision
  readonly proposal?: WikiProposal
  readonly commit?: BatchCommitResult
}

/** Request to undo one recorded final destination and return the entry to pending. */
export interface LegacyMigrationReopenRequest {
  readonly content_sha256: string
  readonly reopened_at?: string
}

/** Outcome of undoing a final destination. */
export interface LegacyMigrationReopenResult {
  readonly content_sha256: string
  readonly reopened_at: string
  /** Whether a still-pending merge proposal was rejected while undoing. */
  readonly rejected_proposal: boolean
}

/** Result of importing an inventory into a library. */
export interface LegacyMigrationImportResult {
  readonly source_batch: string
  readonly imported_at: string
  readonly entry_count: number
}

interface StoredLegacyMigrationArchive {
  readonly schema_version: 1
  readonly source_batch: string
  readonly imported_at: string
  readonly counts: {
    readonly drafts: number
    readonly recall_logs: number
    readonly task_memories: number
  }
  readonly files: readonly LegacyMigrationArchiveFile[]
}

interface MutableGroupCount {
  entry_count: number
  pending_count: number
}

let migrationTail: Promise<void> = Promise.resolve()

async function exclusiveMigration<T>(task: () => Promise<T>): Promise<T> {
  const previous = migrationTail
  let release!: () => void
  migrationTail = previous.then(() => new Promise<void>((resolve) => { release = resolve }))
  await previous
  try {
    return await task()
  } finally {
    release()
  }
}

function compareText(left: string, right: string): number {
  return Number(left > right) - Number(left < right)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDestination(value: string): value is LegacyMigrationDestination {
  return DESTINATIONS.some(item => item === value)
}

function shaHex(contentSha256: string): string {
  return contentSha256.slice('sha256:'.length)
}

function migrationId(prefix: string, contentSha256: string): string {
  return `${prefix}${shaHex(contentSha256).slice(0, 24)}`
}

function markdownWithFrontmatter(metadata: unknown, body: string): string {
  return `---\n${stringifyYaml(metadata)}---\n${body}`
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

function parseJsonFile(bytes: Buffer, what: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new WikiMigrationError(`${what}文件不是有效 JSON`)
  }
}

function isoOr(value: string, fallback: string): string {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString()
}

function parseDateTime(value: string, what: string): string {
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) throw new WikiMigrationError(`${what} 不是有效时间：${value}`)
  return new Date(parsed).toISOString()
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== null)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalJson(item)])
  }
  return value
}

function sourceBatchFor(inventory: LegacyMigrationInventory): string {
  const normalized: Record<string, unknown> = { ...inventory }
  Reflect.deleteProperty(normalized, 'generated_at')
  normalized['entries'] = [...inventory.entries].sort((left, right) => compareText(left.content_sha256, right.content_sha256))
  normalized['sources'] = [...inventory.sources].sort((left, right) => compareText(left.name, right.name))
  normalized['warnings'] = [...inventory.warnings].sort((left, right) =>
    compareText(left.source, right.source)
    || compareText(left.code, right.code)
    || compareText(String(left.record_id), String(right.record_id))
    || compareText(left.message, right.message))
  const digest = createHash('sha256').update(JSON.stringify(canonicalJson(normalized)), 'utf8').digest('hex')
  return `mig_${digest.slice(0, 12)}`
}

function contentDigest(content: string): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`
}

function assertOriginal(value: unknown, contentSha256: string): void {
  if (!isRecord(value)) throw new WikiMigrationError(`迁移清单原始记录不是对象：${contentSha256}`)
  if (typeof value['database'] !== 'string' || value['database'] === '') {
    throw new WikiMigrationError(`迁移清单原始记录缺少来源库：${contentSha256}`)
  }
  if (typeof value['content_md'] !== 'string') {
    throw new WikiMigrationError(`迁移清单原始记录缺少正文：${contentSha256}`)
  }
  if (contentDigest(value['content_md']) !== contentSha256) {
    throw new WikiMigrationError(`迁移清单原始记录正文哈希不一致：${contentSha256}`)
  }
}

function assertInventory(inventory: LegacyMigrationInventory): void {
  if (!isRecord(inventory) || inventory['schema_version'] !== 1) {
    throw new WikiMigrationError('迁移清单不符合 v1 结构')
  }
  const entries: unknown = inventory['entries']
  const sources: unknown = inventory['sources']
  const warnings: unknown = inventory['warnings']
  if (!Array.isArray(entries) || !Array.isArray(sources) || !Array.isArray(warnings)) {
    throw new WikiMigrationError('迁移清单不符合 v1 结构')
  }
  const seen = new Set<string>()
  for (const entry of entries as readonly LegacyMigrationEntry[]) {
    if (!isRecord(entry) || !SHA_PATTERN.test(entry.content_sha256)) {
      throw new WikiMigrationError(`迁移清单包含无效正文哈希：${String((entry as { content_sha256?: unknown } | null)?.content_sha256)}`)
    }
    if (seen.has(entry.content_sha256)) {
      throw new WikiMigrationError(`迁移清单包含重复正文哈希：${entry.content_sha256}`)
    }
    if (typeof entry.title !== 'string' || entry.title.trim() === '') {
      throw new WikiMigrationError(`迁移清单条目缺少标题：${entry.content_sha256}`)
    }
    if (!Array.isArray(entry.originals) || entry.originals.length === 0) {
      throw new WikiMigrationError(`迁移清单条目缺少原始记录：${entry.content_sha256}`)
    }
    for (const original of entry.originals as readonly unknown[]) assertOriginal(original, entry.content_sha256)
    seen.add(entry.content_sha256)
  }
}

async function readStoredInventory(root: string): Promise<StoredLegacyMigrationInventory | undefined> {
  const bytes = await readOptional(inside(root, ...INVENTORY_PATH.split('/')))
  if (bytes === undefined) return undefined
  const parsed = parseJsonFile(bytes, '迁移清单')
  if (
    !isRecord(parsed)
    || parsed['schema_version'] !== 1
    || typeof parsed['source_batch'] !== 'string'
    || typeof parsed['imported_at'] !== 'string'
    || !isRecord(parsed['inventory'])
  ) {
    throw new WikiMigrationError('迁移清单文件结构无效')
  }
  assertInventory(parsed['inventory'] as unknown as LegacyMigrationInventory)
  return parsed as unknown as StoredLegacyMigrationInventory
}

async function readDecisions(root: string): Promise<LegacyMigrationDecision[]> {
  const bytes = await readOptional(inside(root, ...DECISIONS_PATH.split('/')))
  if (bytes === undefined) return []
  const parsed = parseJsonFile(bytes, '迁移决定')
  if (!isRecord(parsed) || parsed['schema_version'] !== 1 || !Array.isArray(parsed['decisions'])) {
    throw new WikiMigrationError('迁移决定文件结构无效')
  }
  return parsed['decisions'] as LegacyMigrationDecision[]
}

async function writeDecisions(root: string, decisions: readonly LegacyMigrationDecision[]): Promise<void> {
  const content = `${JSON.stringify({ schema_version: 1, decisions }, null, 2)}\n`
  await writeAtomic(inside(root, ...DECISIONS_PATH.split('/')), content)
}

function assertArchiveStream(rows: unknown, name: string): void {
  if (!Array.isArray(rows)) throw new WikiMigrationError(`迁移归档 ${name} 不是数组`)
  for (let index = 0; index < rows.length; index += 1) {
    const row: unknown = rows[index]
    if (!isRecord(row) || typeof row['database'] !== 'string' || row['database'] === '') {
      throw new WikiMigrationError(`迁移归档 ${name}[${String(index)}] 缺少来源库`)
    }
  }
}

function assertLegacyMigrationArchive(archive: LegacyMigrationArchive): void {
  if (!isRecord(archive)) throw new WikiMigrationError('迁移归档不符合 v1 结构')
  assertArchiveStream(archive.drafts, 'drafts')
  assertArchiveStream(archive.recall_logs, 'recall_logs')
  assertArchiveStream(archive.task_memories, 'task_memories')
}

function sameArchiveFiles(
  left: readonly LegacyMigrationArchiveFile[],
  right: readonly LegacyMigrationArchiveFile[],
): boolean {
  return left.length === right.length && left.every((file, index) => {
    const other = right[index]
    return other !== undefined && file.path === other.path && file.bytes === other.bytes && file.sha256 === other.sha256
  })
}

function sameArchiveCounts(
  left: StoredLegacyMigrationArchive['counts'],
  right: StoredLegacyMigrationArchive['counts'],
): boolean {
  return left.drafts === right.drafts && left.recall_logs === right.recall_logs && left.task_memories === right.task_memories
}

function isArchiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isArchiveFile(value: unknown): value is LegacyMigrationArchiveFile {
  if (!isRecord(value)) return false
  if (typeof value['path'] !== 'string' || typeof value['bytes'] !== 'number' || typeof value['sha256'] !== 'string') return false
  if (!Number.isInteger(value['bytes']) || value['bytes'] < 0 || !SHA_PATTERN.test(value['sha256'])) return false
  return (Object.values(LEGACY_ARCHIVE_STREAM_FILES) as readonly string[]).includes(value['path'])
}

function archiveSummary(stored: StoredLegacyMigrationArchive): LegacyMigrationArchiveSummary {
  return {
    source_batch: stored.source_batch,
    imported_at: stored.imported_at,
    draft_count: stored.counts.drafts,
    recall_log_count: stored.counts.recall_logs,
    task_memory_count: stored.counts.task_memories,
  }
}

async function readStoredArchive(root: string): Promise<StoredLegacyMigrationArchive | undefined> {
  const bytes = await readOptional(inside(root, ...ARCHIVE_MANIFEST_PATH.split('/')))
  if (bytes === undefined) return undefined
  const parsed = parseJsonFile(bytes, '迁移归档清单')
  if (
    !isRecord(parsed)
    || parsed['schema_version'] !== 1
    || typeof parsed['source_batch'] !== 'string'
    || !/^mig_[0-9a-f]{12}$/u.test(parsed['source_batch'])
    || typeof parsed['imported_at'] !== 'string'
    || !isRecord(parsed['counts'])
    || !isArchiveCount(parsed['counts']['drafts'])
    || !isArchiveCount(parsed['counts']['recall_logs'])
    || !isArchiveCount(parsed['counts']['task_memories'])
    || !Array.isArray(parsed['files'])
    || !parsed['files'].every(isArchiveFile)
  ) {
    throw new WikiMigrationError('迁移归档清单文件结构无效')
  }
  const paths = parsed['files'].map((file: LegacyMigrationArchiveFile) => file.path)
  if (new Set(paths).size !== paths.length || Object.values(LEGACY_ARCHIVE_STREAM_FILES).some(path => !paths.includes(path))) {
    throw new WikiMigrationError('迁移归档清单缺少或重复文件项')
  }
  return parsed as unknown as StoredLegacyMigrationArchive
}

type ArchiveCountKey = keyof StoredLegacyMigrationArchive['counts']

const ARCHIVE_STREAM_DETAILS: Readonly<Record<LegacyMigrationArchiveStream, {
  readonly file: string
  readonly count: ArchiveCountKey
}>> = {
  drafts: { file: LEGACY_ARCHIVE_STREAM_FILES.drafts, count: 'drafts' },
  recall_logs: { file: LEGACY_ARCHIVE_STREAM_FILES.recallLogs, count: 'recall_logs' },
  task_memories: { file: LEGACY_ARCHIVE_STREAM_FILES.taskMemories, count: 'task_memories' },
}

interface ParsedArchiveRow {
  readonly raw: string
  readonly record: Record<string, unknown>
}

interface LoadedArchiveStream {
  readonly bytes: Buffer
  readonly rows: readonly ParsedArchiveRow[]
}

function isArchiveStream(value: string): value is LegacyMigrationArchiveStream {
  return LEGACY_MIGRATION_ARCHIVE_STREAMS.some(item => item === value)
}

function archiveText(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return ''
}

function archiveParts(parts: readonly string[]): string {
  return parts.filter(part => part !== '').join(' · ')
}

function archiveBrowseRow(
  stream: LegacyMigrationArchiveStream,
  raw: string,
  record: Record<string, unknown>,
): LegacyMigrationArchiveBrowseRow {
  const database = archiveText(record, 'database')
  const id = archiveText(record, 'id')
  if (stream === 'drafts') {
    return {
      database,
      id,
      headline: archiveParts([archiveText(record, 'kind_code'), archiveText(record, 'status_code')]),
      meta: archiveParts([archiveText(record, 'created_at'), archiveText(record, 'updated_at')]),
      body: archiveText(record, 'payload_json'),
      raw,
    }
  }
  if (stream === 'recall_logs') {
    const matched = archiveText(record, 'matched')
    const injected = archiveText(record, 'injected')
    return {
      database,
      id,
      headline: archiveText(record, 'trigger_code'),
      meta: archiveParts([
        archiveText(record, 'created_at'),
        ...(matched === '' ? [] : [`matched ${matched}`]),
        ...(injected === '' ? [] : [`injected ${injected}`]),
        archiveText(record, 'skipped_reason'),
      ]),
      body: archiveText(record, 'query'),
      raw,
    }
  }
  return {
    database,
    id,
    headline: archiveParts([archiveText(record, 'kind'), archiveText(record, 'task_id')]),
    meta: archiveParts([archiveText(record, 'created_at'), archiveText(record, 'updated_at')]),
    body: archiveText(record, 'content'),
    raw,
  }
}

async function loadArchiveStream(
  root: string,
  stored: StoredLegacyMigrationArchive,
  stream: LegacyMigrationArchiveStream,
): Promise<LoadedArchiveStream> {
  const detail = ARCHIVE_STREAM_DETAILS[stream]
  // readStoredArchive requires exactly the three stream files, so the entry exists here.
  const file = stored.files.find(item => item.path === detail.file) as LegacyMigrationArchiveFile
  const bytes = await readOptional(inside(root, ...ARCHIVE_DIR.split('/'), detail.file))
  if (bytes === undefined) throw new WikiMigrationError(`迁移归档文件缺失：${detail.file}`)
  if (bytes.byteLength !== file.bytes || fileSha256(bytes) !== file.sha256) {
    throw new WikiMigrationError(`迁移归档文件与清单不一致：${detail.file}`)
  }
  const text = bytes.toString('utf8')
  const lines = text === '' ? [] : text.replace(/\n$/u, '').split('\n')
  if (lines.length !== stored.counts[detail.count]) {
    throw new WikiMigrationError(`迁移归档计数与清单不一致：${detail.file}`)
  }
  const rows = lines.map((raw, index): ParsedArchiveRow => {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new WikiMigrationError(`迁移归档文件不是有效 JSONL：${detail.file} 第 ${String(index + 1)} 行`)
    }
    if (!isRecord(parsed) || typeof parsed['database'] !== 'string' || parsed['database'] === '') {
      throw new WikiMigrationError(`迁移归档文件第 ${String(index + 1)} 行缺少来源库：${detail.file}`)
    }
    return { raw, record: parsed }
  })
  return { bytes, rows }
}

async function archiveStreamsVerifiable(root: string, stored: StoredLegacyMigrationArchive): Promise<boolean> {
  try {
    for (const stream of LEGACY_MIGRATION_ARCHIVE_STREAMS) await loadArchiveStream(root, stored, stream)
    return true
  } catch {
    return false
  }
}

function bumpGroup(map: Map<string, MutableGroupCount>, name: string, pending: boolean): void {
  const current = map.get(name) ?? { entry_count: 0, pending_count: 0 }
  current.entry_count += 1
  if (pending) current.pending_count += 1
  map.set(name, current)
}

function firstOriginal(entry: LegacyMigrationEntry): LegacyMigrationEntryOriginal {
  // assertInventory rejects entries without originals before they reach this point.
  return entry.originals[0] as LegacyMigrationEntryOriginal
}

function legacyOriginalRecords(entry: LegacyMigrationEntry): MigrationOriginalRecord[] {
  return entry.originals.map(original => ({
    database: original.database,
    kind: original.kind_code,
    original_id: original.id,
    tags: [...new Set(original.tags)],
  }))
}

function migrationRecordFor(
  stored: StoredLegacyMigrationInventory,
  entry: LegacyMigrationEntry,
  decidedAt: string,
): MigrationRecord {
  return {
    system: 'patent-workbench',
    source_batch: stored.source_batch,
    original_records: legacyOriginalRecords(entry),
    imported_at: decidedAt,
  }
}

async function writeRawFile(root: string, relativePath: string, content: string): Promise<void> {
  const path = inside(root, 'Raw', ...relativePath.split('/'))
  const existing = await readOptional(path)
  if (existing !== undefined) {
    if (!existing.equals(Buffer.from(content, 'utf8'))) {
      throw new WikiMigrationError(`迁移来源文件已存在且内容不同：Raw/${relativePath}`)
    }
    return
  }
  await writeAtomic(path, content)
}

async function ensureLegacySource(
  root: string,
  stored: StoredLegacyMigrationInventory,
  entry: LegacyMigrationEntry,
): Promise<{ readonly sourceId: string; readonly content: string; readonly evidence: EvidenceRecord }> {
  const title = entry.title.trim()
  const original = firstOriginal(entry)
  const content = original.content_md
  if (canonicalQuote(content) === '') {
    throw new WikiMigrationError(`旧条目缺少正文，不能生成知识页：${entry.content_sha256}`)
  }
  const sourceId = migrationId('src_mig', entry.content_sha256)
  const assetId = migrationId('as_mig', entry.content_sha256)
  const evidenceId = migrationId('ev_mig', entry.content_sha256)
  const base = `sources/${sourceId}`
  const capturedAt = isoOr(entry.latest_updated_at, isoOr(original.created_at, stored.imported_at))
  const manifest: SourceManifestRecord = {
    schema_version: 1,
    id: sourceId,
    source_type: 'note',
    title,
    captured_at: capturedAt,
    confidentiality: 'confidential',
    origin: {
      kind: 'review_export',
      original_ref: `legacy-migration:${stored.source_batch}:${entry.content_sha256}`,
      accessed_at: capturedAt,
    },
    files: [{
      asset_id: assetId,
      path: `${base}/assets/original.md`,
      media_type: 'text/markdown',
      bytes: Buffer.byteLength(content, 'utf8'),
      sha256: fileSha256(content),
    }],
    extracted_text: [{
      path: `${base}/extracted/content.txt`,
      extractor: 'legacy-content-md',
      extractor_version: '1',
    }],
  }
  validateRecord('sourceManifest', manifest)
  await writeRawFile(root, `${base}/assets/original.md`, content)
  await writeRawFile(root, `${base}/extracted/content.txt`, content)
  await writeRawFile(root, `${base}/source.yaml`, stringifyYaml(manifest))
  return {
    sourceId,
    content,
    evidence: {
      id: evidenceId,
      source_id: sourceId,
      role: 'supports',
      quote: content,
      quote_sha256: quoteSha256(content),
      locator: { start_char: 0, end_char: Array.from(content).length },
    },
  }
}

async function commitIndependentEntry(
  root: string,
  stored: StoredLegacyMigrationInventory,
  entry: LegacyMigrationEntry,
  decidedAt: string,
): Promise<{ readonly decision: LegacyMigrationDecision; readonly commit: BatchCommitResult }> {
  const source = await ensureLegacySource(root, stored, entry)
  const pageId = migrationId('kp_mig', entry.content_sha256)
  const batchId = migrationId('bt_mig', entry.content_sha256)
  const title = entry.title.trim()
  const buildRecord = (timestamp: string): KnowledgePageRecord => ({
    schema_version: 1,
    id: pageId,
    record_type: 'knowledge_page',
    title,
    status: 'available',
    confidentiality: 'confidential',
    scope: { jurisdictions: [], procedures: [] },
    evidence: [source.evidence],
    created_at: timestamp,
    updated_at: timestamp,
    migration: migrationRecordFor(stored, entry, timestamp),
  })
  const contentFor = (timestamp: string): string =>
    markdownWithFrontmatter(buildRecord(timestamp), `# ${title}\n\n${source.content}\n`)
  await recoverPendingBatchCommits(root)
  const existing = await readOptional(inside(root, 'Wiki', 'pages', `${pageId}.md`))
  if (existing !== undefined) {
    const parsed = parseMarkdownRecord(existing.toString('utf8'))
    validateRecord('knowledgePage', parsed.metadata)
    const existingRecord = parsed.metadata as KnowledgePageRecord
    const recoveredAt = existingRecord.updated_at
    const expected = contentFor(recoveredAt)
    if (fileSha256(existing) !== fileSha256(expected)) {
      throw new WikiMigrationError(`迁移知识页已存在且内容不同：${pageId}`)
    }
    const batchBytes = await readOptional(inside(root, '.dsh-ip-wiki', 'batches', `${batchId}.json`))
    if (batchBytes === undefined) {
      throw new WikiMigrationError(`迁移知识页已存在但缺少提交批次：${pageId}`)
    }
    const afterSha = fileSha256(existing)
    return {
      decision: {
        content_sha256: entry.content_sha256,
        destination: 'independent',
        decided_at: recoveredAt,
        page_id: pageId,
        source_id: source.sourceId,
        batch_id: batchId,
      },
      commit: {
        batch_id: batchId,
        documents: [{
          target_id: pageId,
          path: `Wiki/pages/${pageId}.md`,
          revision_id: revisionIdFor(pageId, afterSha),
        }],
      },
    }
  }
  const content = contentFor(decidedAt)
  const afterSha = fileSha256(content)
  const changeId = migrationId('chg_mig', entry.content_sha256)
  const batch: ChangeBatchRecord = {
    schema_version: 1,
    id: batchId,
    status: 'committed',
    kind: 'migration',
    source_ids: [source.sourceId],
    schema_snapshot: currentSchemaSnapshot(),
    confidentiality: 'confidential',
    created_at: decidedAt,
    confirmed_at: decidedAt,
    changes: [{
      id: changeId,
      action: 'create',
      target_id: pageId,
      risk: 'key',
      before_sha256: null,
      after_sha256: afterSha,
      reason: `迁入旧工作台条目：${title}`,
    }],
    decisions: [{ change_id: changeId, decision: 'accepted', decided_at: decidedAt }],
  }
  const commit = await commitWikiBatch(root, { batch, documents: [{ target_id: pageId, content }] })
  return {
    decision: {
      content_sha256: entry.content_sha256,
      destination: 'independent',
      decided_at: decidedAt,
      page_id: pageId,
      source_id: source.sourceId,
      batch_id: commit.batch_id,
    },
    commit,
  }
}

function mergeProposalMatches(existing: WikiProposal, targetId: string, sourceId: string): boolean {
  const change = existing.batch.changes[0] as ChangeBatchChange
  const checks = [
    change.action === 'merge',
    change.target_id === targetId,
    existing.batch.kind === 'migration',
    existing.batch.source_ids?.includes(sourceId) === true,
  ]
  return checks.every(Boolean)
}

async function createMergeEntryProposal(
  root: string,
  stored: StoredLegacyMigrationInventory,
  entry: LegacyMigrationEntry,
  targetId: string,
  decidedAt: string,
): Promise<{ readonly decision: LegacyMigrationDecision; readonly proposal: WikiProposal }> {
  const target = await readStoredWikiFile(root, targetId)
  if (target === undefined || target.record.record_type !== 'knowledge_page') {
    throw new WikiMigrationError(`合并目标页面不存在：${targetId}`)
  }
  const record = target.record
  if (record.status === 'archived' || record.status === 'superseded') {
    throw new WikiMigrationError(`合并目标页面状态不可合并：${record.status}`)
  }
  const source = await ensureLegacySource(root, stored, entry)
  if (record.evidence.some(item => item.id === source.evidence.id)) {
    throw new WikiMigrationError(`目标页面已有同一迁移证据：${source.evidence.id}`)
  }
  const originals = legacyOriginalRecords(entry)
  const migration: MigrationRecord = record.migration === undefined
    ? {
        system: 'patent-workbench',
        source_batch: stored.source_batch,
        original_records: originals,
        imported_at: decidedAt,
      }
    : {
        ...record.migration,
        original_records: [...record.migration.original_records, ...originals],
      }
  const afterRecord: KnowledgePageRecord = {
    ...record,
    confidentiality: 'confidential',
    evidence: [...record.evidence, source.evidence],
    updated_at: decidedAt,
    migration,
  }
  const title = entry.title.trim()
  const afterBody = `${target.body.trimEnd()}\n\n## ${title}\n\n${source.content}\n`
  const content = markdownWithFrontmatter(afterRecord, afterBody)
  const afterSha = fileSha256(content)
  const beforeSha = fileSha256(target.bytes)
  const baseProposalId = migrationId('bt_mig', entry.content_sha256)
  const baseChangeId = migrationId('chg_mig', entry.content_sha256)
  let attempt = 1
  let candidate: { readonly proposalId: string; readonly changeId: string; readonly existing?: WikiProposal } | undefined
  while (candidate === undefined) {
    const suffix = attempt === 1 ? '' : `r${String(attempt)}`
    const proposalId = `${baseProposalId}${suffix}`
    const changeId = `${baseChangeId}${suffix}`
    const existing = await readWikiProposal(root, proposalId)
    if (existing !== undefined) {
      if (!mergeProposalMatches(existing, targetId, source.sourceId)) {
        throw new WikiMigrationError(`迁移提案 ID 冲突：${proposalId}`)
      }
      candidate = { proposalId, changeId, existing }
    } else if (await readOptional(inside(root, '.dsh-ip-wiki', 'batches', `${proposalId}.json`)) === undefined) {
      candidate = { proposalId, changeId }
    } else {
      attempt += 1
    }
  }
  const proposalId = candidate.proposalId
  let proposal: WikiProposal
  if (candidate.existing !== undefined) {
    proposal = candidate.existing
  } else {
    const batch: ChangeBatchRecord = {
      schema_version: 1,
      id: proposalId,
      status: 'pending',
      kind: 'migration',
      source_ids: [source.sourceId],
      schema_snapshot: currentSchemaSnapshot(),
      confidentiality: 'confidential',
      created_at: decidedAt,
      changes: [{
        id: candidate.changeId,
        action: 'merge',
        target_id: targetId,
        risk: 'key',
        before_sha256: beforeSha,
        after_sha256: afterSha,
        reason: `合并旧工作台条目：${title}`,
      }],
    }
    proposal = await createWikiProposal(root, { batch, documents: [{ target_id: targetId, content }] })
  }
  return {
    decision: {
      content_sha256: entry.content_sha256,
      destination: 'merge',
      decided_at: decidedAt,
      proposal_id: proposalId,
      target_id: targetId,
      source_id: source.sourceId,
    },
    proposal,
  }
}

/**
 * Import a scanned inventory into a library's hidden migration directory.
 * Importing the same inventory again is a no-op; replacing a different
 * inventory is refused once any decision has been recorded.
 */
export async function importLegacyMigrationInventory(
  root: string,
  inventory: LegacyMigrationInventory,
  options: { readonly importedAt?: string } = {},
): Promise<LegacyMigrationImportResult> {
  return exclusiveMigration(async () => {
    assertInventory(inventory)
    const sourceBatch = sourceBatchFor(inventory)
    const existing = await readStoredInventory(root)
    if (existing !== undefined) {
      if (existing.source_batch === sourceBatch) {
        return {
          source_batch: existing.source_batch,
          imported_at: existing.imported_at,
          entry_count: existing.inventory.entries.length,
        }
      }
      const decisions = await readDecisions(root)
      if (decisions.length > 0) {
        throw new WikiMigrationError('已有迁入决定，不能替换迁移清单')
      }
    }
    const importedAt = parseDateTime(
      options.importedAt ?? inventory.generated_at,
      'importedAt',
    )
    const stored: StoredLegacyMigrationInventory = {
      schema_version: 1,
      source_batch: sourceBatch,
      imported_at: importedAt,
      inventory,
    }
    await writeAtomic(inside(root, ...INVENTORY_PATH.split('/')), `${JSON.stringify(stored, null, 2)}\n`)
    return { source_batch: sourceBatch, imported_at: importedAt, entry_count: inventory.entries.length }
  })
}

/**
 * Import the separate legacy archive streams into a library's hidden migration directory.
 * The streams stay raw JSONL files under `.dsh-ip-wiki/migration/archive/` with a hashed
 * manifest; they never become knowledge pages or proposals. Re-importing identical streams
 * for the same inventory is a no-op; replacing different streams is refused once any
 * decision exists.
 */
export async function importLegacyMigrationArchive(
  root: string,
  archive: LegacyMigrationArchive,
  options: { readonly importedAt?: string } = {},
): Promise<LegacyMigrationArchiveImportResult> {
  return exclusiveMigration(async () => {
    assertLegacyMigrationArchive(archive)
    const storedInventory = await readStoredInventory(root)
    if (storedInventory === undefined) {
      throw new WikiMigrationError('尚未导入迁移清单，不能导入迁移归档')
    }
    const streams = [
      { path: LEGACY_ARCHIVE_STREAM_FILES.drafts, content: legacyArchiveJsonLines(archive.drafts) },
      { path: LEGACY_ARCHIVE_STREAM_FILES.recallLogs, content: legacyArchiveJsonLines(archive.recall_logs) },
      { path: LEGACY_ARCHIVE_STREAM_FILES.taskMemories, content: legacyArchiveJsonLines(archive.task_memories) },
    ]
    const files: LegacyMigrationArchiveFile[] = streams.map(stream => ({
      path: stream.path,
      bytes: Buffer.byteLength(stream.content, 'utf8'),
      sha256: fileSha256(stream.content),
    }))
    const counts = {
      drafts: archive.drafts.length,
      recall_logs: archive.recall_logs.length,
      task_memories: archive.task_memories.length,
    }
    const existing = await readStoredArchive(root)
    if (
      existing !== undefined
      && existing.source_batch === storedInventory.source_batch
      && sameArchiveFiles(existing.files, files)
      && sameArchiveCounts(existing.counts, counts)
    ) {
      if (await archiveStreamsVerifiable(root, existing)) return archiveSummary(existing)
    } else if (existing !== undefined) {
      const decisions = await readDecisions(root)
      if (decisions.length > 0) throw new WikiMigrationError('已有迁入决定，不能替换迁移归档')
    }
    const importedAt = parseDateTime(options.importedAt ?? storedInventory.imported_at, 'importedAt')
    const stored: StoredLegacyMigrationArchive = {
      schema_version: 1,
      source_batch: storedInventory.source_batch,
      imported_at: importedAt,
      counts,
      files,
    }
    for (const stream of streams) {
      await writeAtomic(inside(root, ...ARCHIVE_DIR.split('/'), stream.path), stream.content)
    }
    await writeAtomic(inside(root, ...ARCHIVE_MANIFEST_PATH.split('/')), `${JSON.stringify(stored, null, 2)}\n`)
    return archiveSummary(stored)
  })
}

/**
 * Read one verified page from a library's stored legacy archive stream.
 * @param root - library root holding the hidden migration archive.
 * @param stream - which archive stream to page through.
 * @param options - zero-based offset and page size.
 * @returns the page, or `undefined` when no migration inventory was imported.
 */
export async function readLegacyMigrationArchivePage(
  root: string,
  stream: LegacyMigrationArchiveStream,
  options: LegacyMigrationArchivePageOptions = {},
): Promise<LegacyMigrationArchivePage | undefined> {
  return exclusiveMigration(async () => {
    if (!isArchiveStream(stream)) throw new WikiMigrationError(`未知迁移归档流：${String(stream)}`)
    const offset = options.offset ?? 0
    if (!Number.isInteger(offset) || offset < 0) throw new WikiMigrationError('迁移归档分页偏移必须是非负整数')
    const limit = options.limit ?? LEGACY_MIGRATION_ARCHIVE_DEFAULT_LIMIT
    if (!Number.isInteger(limit) || limit < 1 || limit > LEGACY_MIGRATION_ARCHIVE_MAX_LIMIT) {
      throw new WikiMigrationError(`迁移归档分页大小必须在 1 到 ${String(LEGACY_MIGRATION_ARCHIVE_MAX_LIMIT)} 之间`)
    }
    const storedInventory = await readStoredInventory(root)
    if (storedInventory === undefined) return undefined
    const stored = await readStoredArchive(root)
    if (stored === undefined) throw new WikiMigrationError('尚未导入迁移归档')
    if (stored.source_batch !== storedInventory.source_batch) {
      throw new WikiMigrationError('迁移归档与当前迁移清单批次不一致')
    }
    const loaded = await loadArchiveStream(root, stored, stream)
    return {
      source_batch: stored.source_batch,
      stream,
      total: loaded.rows.length,
      offset,
      limit,
      rows: loaded.rows
        .slice(offset, offset + limit)
        .map(item => archiveBrowseRow(stream, item.raw, item.record)),
    }
  })
}

/**
 * Copy a library's stored archive files into an output directory after verifying them.
 * @param root - library root holding the hidden migration archive.
 * @param outDir - output directory that receives the four archive files.
 * @returns the archive summary and the verified file entries.
 */
export async function exportLegacyMigrationArchive(
  root: string,
  outDir: string,
): Promise<LegacyMigrationArchiveExportResult> {
  return exclusiveMigration(async () => {
    const storedInventory = await readStoredInventory(root)
    if (storedInventory === undefined) throw new WikiMigrationError('尚未导入迁移清单，不能导出迁移归档')
    const stored = await readStoredArchive(root)
    if (stored === undefined) throw new WikiMigrationError('尚未导入迁移归档')
    if (stored.source_batch !== storedInventory.source_batch) {
      throw new WikiMigrationError('迁移归档与当前迁移清单批次不一致')
    }
    for (const stream of LEGACY_MIGRATION_ARCHIVE_STREAMS) {
      const loaded = await loadArchiveStream(root, stored, stream)
      await writeAtomic(join(outDir, ARCHIVE_STREAM_DETAILS[stream].file), loaded.bytes)
    }
    const manifestBytes = await readFile(inside(root, ...ARCHIVE_MANIFEST_PATH.split('/')))
    await writeAtomic(join(outDir, 'manifest.json'), manifestBytes)
    return { ...archiveSummary(stored), files: stored.files }
  })
}

/** Modern review overview with group counts and per-entry decisions, or `undefined` when not imported. */
export async function readLegacyMigrationReview(root: string): Promise<LegacyMigrationReview | undefined> {
  return exclusiveMigration(async () => {
    const stored = await readStoredInventory(root)
    if (stored === undefined) return undefined
    const decisions = await readDecisions(root)
    const storedArchive = await readStoredArchive(root)
    const decisionByHash = new Map(decisions.map(decision => [decision.content_sha256, decision]))
    const tagCounts = new Map<string, MutableGroupCount>()
    const sourceCounts = new Map<string, MutableGroupCount>()
    let pending = 0
    let decided = 0
    let deferred = 0
    const entries: LegacyMigrationEntrySummary[] = []
    for (const entry of stored.inventory.entries) {
      const existing = decisionByHash.get(entry.content_sha256)
      const decision = existing ?? null
      const isPending = decision === null || decision.destination === 'defer'
      if (isPending) pending += 1
      if (decision !== null && decision.destination === 'defer') deferred += 1
      if (decision !== null && decision.destination !== 'defer') decided += 1
      for (const tag of entry.tags) bumpGroup(tagCounts, tag, isPending)
      const databases = [...new Set(entry.originals.map(original => original.database))].sort(compareText)
      for (const database of databases) bumpGroup(sourceCounts, database, isPending)
      entries.push({
        content_sha256: entry.content_sha256,
        title: entry.title,
        tags: [...entry.tags],
        flags: [...entry.flags],
        hit_count: entry.hit_count,
        cited_count: entry.cited_count,
        last_used_at: entry.last_used_at,
        latest_updated_at: entry.latest_updated_at,
        original_count: entry.originals.length,
        databases,
        kind_codes: [...new Set(entry.originals.map(original => original.kind_code))].sort(compareText),
        file_links: entry.originals.flatMap(original => original.file_link === null
          ? []
          : [{
              database: original.database,
              path: original.file_link.path,
              status: original.file_link.status,
              ...(original.file_link.check === undefined ? {} : { check: original.file_link.check }),
            }]),
        card_statuses: [...new Set(entry.originals.flatMap(original => (
          original.card === undefined ? [] : [original.card.status]
        )))].sort(compareText),
        decision,
      })
    }
    const tagGroups: LegacyMigrationTagGroup[] = [...tagCounts.entries()]
      .map(([tag, counts]) => ({ tag, ...counts }))
      .sort((left, right) => right.entry_count - left.entry_count || compareText(left.tag, right.tag))
    const sourceGroups: LegacyMigrationSourceGroup[] = [...sourceCounts.entries()]
      .map(([database, counts]) => ({ database, ...counts }))
      .sort((left, right) => right.entry_count - left.entry_count || compareText(left.database, right.database))
    return {
      source_batch: stored.source_batch,
      imported_at: stored.imported_at,
      generated_at: stored.inventory.generated_at,
      total: entries.length,
      pending,
      decided,
      deferred,
      warnings: stored.inventory.warnings,
      tag_groups: tagGroups,
      source_groups: sourceGroups,
      entries,
      ...(storedArchive === undefined || storedArchive.source_batch !== stored.source_batch
        ? {}
        : { archive: archiveSummary(storedArchive) }),
    }
  })
}

/** Whether the legacy evidence already sits on the merge target page. */
async function mergeLanded(root: string, decision: LegacyMigrationDecision): Promise<boolean> {
  const library = await readWikiLibrary(root)
  const target = library.documents.find(document => document.record.id === decision.target_id)
  if (target === undefined) return false
  const evidenceId = migrationId('ev_mig', decision.content_sha256)
  return target.record.evidence.some(item => item.id === evidenceId)
}

/** Read one full entry with every original body, or `undefined` when absent. */
export async function readLegacyMigrationEntry(
  root: string,
  contentSha256: string,
): Promise<LegacyMigrationEntryDetail | undefined> {
  return exclusiveMigration(async () => {
    const stored = await readStoredInventory(root)
    if (stored === undefined) return undefined
    const entry = stored.inventory.entries.find(item => item.content_sha256 === contentSha256)
    if (entry === undefined) return undefined
    const decisions = await readDecisions(root)
    const decision = decisions.find(item => item.content_sha256 === contentSha256) ?? null
    let proposalPending = false
    let reopenable = false
    if (decision !== null) {
      if (decision.destination === 'history') {
        reopenable = true
      } else if (decision.destination === 'merge') {
        const proposalId = decision.proposal_id
        proposalPending = proposalId !== undefined && await readWikiProposal(root, proposalId) !== undefined
        reopenable = proposalPending || !(await mergeLanded(root, decision))
      }
    }
    return {
      source_batch: stored.source_batch,
      entry,
      decision,
      proposal_pending: proposalPending,
      reopenable,
    }
  })
}

/**
 * Record one explicit destination for one canonical entry.
 *
 * `independent` and `merge` write an immutable Raw source for the old body;
 * `independent` then commits one available knowledge page through the normal
 * batch transaction, while `merge` creates one pending proposal and leaves the
 * target page untouched until a person confirms that proposal.
 */
export async function decideLegacyMigrationEntry(
  root: string,
  request: LegacyMigrationDecisionRequest,
): Promise<LegacyMigrationDecisionResult> {
  return exclusiveMigration(async () => {
    if (!isDestination(request.destination)) {
      throw new WikiMigrationError(`未知迁移去向：${String(request.destination)}`)
    }
    const stored = await readStoredInventory(root)
    if (stored === undefined) throw new WikiMigrationError('尚未导入迁移清单')
    const entry = stored.inventory.entries.find(item => item.content_sha256 === request.content_sha256)
    if (entry === undefined) throw new WikiMigrationError(`迁移条目不存在：${request.content_sha256}`)
    const decisions = await readDecisions(root)
    const existing = decisions.find(item => item.content_sha256 === request.content_sha256)
    if (existing !== undefined && existing.destination !== 'defer') {
      if (existing.destination !== request.destination) {
        throw new WikiMigrationError(`该条目已有迁移去向：${existing.destination}`)
      }
      if (
        existing.destination === 'merge'
        && existing.target_id !== String(request.target_id ?? '').trim()
      ) {
        throw new WikiMigrationError(`该条目已有合并去向指向其他目标：${String(existing.target_id)}，请先撤销`)
      }
      return { decision: existing }
    }
    const decidedAt = request.decided_at === undefined
      ? new Date().toISOString()
      : parseDateTime(request.decided_at, 'decided_at')
    let decision: LegacyMigrationDecision
    let proposal: WikiProposal | undefined
    let commit: BatchCommitResult | undefined
    if (request.destination === 'independent') {
      const result = await commitIndependentEntry(root, stored, entry, decidedAt)
      decision = result.decision
      commit = result.commit
    } else if (request.destination === 'merge') {
      const targetId = (request.target_id ?? '').trim()
      if (targetId === '') throw new WikiMigrationError('合并去向需要 target_id')
      const result = await createMergeEntryProposal(root, stored, entry, targetId, decidedAt)
      decision = result.decision
      proposal = result.proposal
    } else {
      decision = {
        content_sha256: entry.content_sha256,
        destination: request.destination,
        decided_at: decidedAt,
      }
    }
    const next = decisions.filter(item => item.content_sha256 !== entry.content_sha256)
    next.push(decision)
    await writeDecisions(root, next)
    return {
      decision,
      ...(proposal === undefined ? {} : { proposal }),
      ...(commit === undefined ? {} : { commit }),
    }
  })
}

/**
 * Undo one recorded final destination so the entry can be decided again.
 *
 * History decisions only remove their record. Merge decisions withdraw a
 * still-pending proposal by rejecting it, and remain refused once the target
 * page carries the migration evidence. Independent pages are already committed
 * with immutable versions and cannot be undone here.
 */
export async function reopenLegacyMigrationEntry(
  root: string,
  request: LegacyMigrationReopenRequest,
): Promise<LegacyMigrationReopenResult> {
  return exclusiveMigration(async () => {
    const stored = await readStoredInventory(root)
    if (stored === undefined) throw new WikiMigrationError('尚未导入迁移清单')
    const entry = stored.inventory.entries.find(item => item.content_sha256 === request.content_sha256)
    if (entry === undefined) throw new WikiMigrationError(`迁移条目不存在：${request.content_sha256}`)
    const decisions = await readDecisions(root)
    const existing = decisions.find(item => item.content_sha256 === request.content_sha256)
    if (existing === undefined || existing.destination === 'defer') {
      throw new WikiMigrationError('该条目尚无可撤销的迁入决定')
    }
    if (existing.destination === 'independent') {
      throw new WikiMigrationError('独立知识页已落盘，不能撤销')
    }
    const reopenedAt = request.reopened_at === undefined
      ? new Date().toISOString()
      : parseDateTime(request.reopened_at, 'reopened_at')
    let rejectedProposal = false
    if (existing.destination === 'merge') {
      const proposalId = existing.proposal_id
      if (proposalId !== undefined && await readWikiProposal(root, proposalId) !== undefined) {
        await rejectWikiProposal(root, proposalId)
        rejectedProposal = true
      } else if (await mergeLanded(root, existing)) {
        throw new WikiMigrationError(`合并提案已确认，不能撤销：${existing.content_sha256}`)
      }
    }
    await writeDecisions(root, decisions.filter(item => item.content_sha256 !== entry.content_sha256))
    return {
      content_sha256: entry.content_sha256,
      reopened_at: reopenedAt,
      rejected_proposal: rejectedProposal,
    }
  })
}
