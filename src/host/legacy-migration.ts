/**
 * Read-only migration inventory for the legacy patent-workbench SQLite databases.
 *
 * The two active workbench databases are independent sources: neither overrides
 * the other. Every original knowledge record is preserved with its database
 * label, raw tag JSON, timestamps and file link status; identical bodies are
 * grouped once for review without deleting either source record. Drafts, recall
 * logs and task memories are exported as separate archive streams and never
 * become knowledge entries. This module opens source databases read-only and
 * writes archive files only under the caller's output directory.
 *
 * @module dsh-ip-wiki/host/legacy-migration
 */
import { createHash } from 'node:crypto'
import { closeSync, constants as fsConstants, fstatSync, openSync, readFileSync, readdirSync, readSync, statSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { URL, fileURLToPath } from 'node:url'
import { TextDecoder } from 'node:util'
import { asCardStatus, asCardType } from '../shared/card'
import { isMap, numberField, parseFrontmatter, textField, textList, type Frontmatter } from '../shared/frontmatter'

/** One legacy workbench database to scan. */
export interface LegacyMigrationDatabase {
  readonly name: string
  readonly path: string
}

/** One current card-library root to scan read-only. */
export interface LegacyCardLibrary {
  readonly name: string
  readonly root: string
}

/** Input options for scanning legacy workbench databases and current card libraries. */
export interface LegacyMigrationOptions {
  readonly databases?: readonly LegacyMigrationDatabase[]
  readonly cardLibraries?: readonly LegacyCardLibrary[]
  readonly generatedAt?: string
}

/** Error raised when a source cannot be opened or does not match the expected schema. */
export class LegacyMigrationError extends Error {
  readonly sourceName: string | undefined

  constructor(message: string, sourceName?: string) {
    super(sourceName === undefined ? message : `${sourceName}：${message}`)
    this.name = 'LegacyMigrationError'
    this.sourceName = sourceName
  }
}

/** Largest linked file read during scanning; larger files keep only their size. */
export const LEGACY_FILE_LINK_READ_LIMIT_BYTES = 1_048_576

/** Number of characters kept from the start of a readable text file link. */
export const LEGACY_FILE_LINK_PREVIEW_CHARS = 2_000

/** Outcome of the bounded, read-only check of one legacy file link. */
export type LegacyFileLinkCheckStatus =
  | 'ok'
  | 'missing'
  | 'unreadable'
  | 'not-file'
  | 'too-large'
  | 'binary'
  | 'invalid-path'

/** Bounded read-only snapshot of the file behind one legacy link. */
export interface LegacyFileLinkCheck {
  readonly status: LegacyFileLinkCheckStatus
  readonly size_bytes: number | null
  readonly sha256: string | null
  readonly preview: string
  readonly truncated: boolean
}

/** Original file link path, whether it still exists on this machine, and its bounded content check. */
export interface LegacyFileLink {
  readonly path: string
  readonly status: 'present' | 'missing'
  readonly check?: LegacyFileLinkCheck
}

/** Recall usage of one original record inside its own database. */
export interface LegacyRecallUsage {
  readonly hit_count: number
  readonly cited_count: number
  readonly last_hit_at: string | null
  readonly last_cited_at: string | null
}

/** Card-library metadata preserved next to one scanned card body. */
export interface LegacyCardRecord {
  readonly path: string
  readonly type: string
  readonly status: string
  readonly domain_l1: string
  readonly domain_l2: string
  readonly concept: string
  readonly jurisdiction: string
  readonly confidence: number | null
  readonly quality: number | null
  readonly version: number | null
  readonly generated_by: string
  readonly source_kind: string
  readonly source_path: string
  readonly source_quote: string
  readonly source_retrieved_at: string
  readonly wiki_path: string
  readonly related_concepts: readonly string[]
  readonly law_refs: readonly string[]
  readonly wiki_links: readonly string[]
  readonly from_id: string
  readonly superseded_by: string
  readonly needs_review: boolean
}

/** One original `knowledge_entries` row kept exactly as it came from its database. */
export interface LegacyMigrationEntryOriginal {
  readonly database: string
  readonly id: string
  readonly kind_code: string
  readonly title: string
  readonly content_md: string
  readonly tags: readonly string[]
  readonly tags_json: string
  readonly source_task_id: string | null
  readonly source_session_id: string | null
  readonly source_review_id: string | null
  readonly created_at: string
  readonly updated_at: string
  readonly superseded_by_id: string | null
  readonly valid_until: string | null
  readonly matter_id: string | null
  readonly file_link: LegacyFileLink | null
  readonly usage: LegacyRecallUsage
  /** Present when this original came from the current card library. */
  readonly card?: LegacyCardRecord
}

/** Deterministic review flags derived from legacy data without merging anything. */
export type LegacyMigrationFlag =
  | 'duplicate_content'
  | 'same_title_different_content'
  | 'missing_source_file'
  | 'case_bound'
  | 'superseded'
  | 'time_bounded'

/** One canonical body grouped across every database that contains it. */
export interface LegacyMigrationEntry {
  readonly content_sha256: string
  readonly title: string
  readonly tags: readonly string[]
  readonly originals: readonly LegacyMigrationEntryOriginal[]
  readonly flags: readonly LegacyMigrationFlag[]
  readonly hit_count: number
  readonly cited_count: number
  readonly last_used_at: string | null
  readonly latest_updated_at: string
  readonly review_state: 'pending'
}

/** Summary counts for one read-only source database or card library. */
export interface LegacyMigrationSourceSummary {
  readonly name: string
  readonly path: string
  readonly entry_count: number
  readonly distinct_content_count: number
  readonly draft_count: number
  readonly knowledge_draft_count: number
  readonly abandoned_draft_count: number
  readonly recall_log_count: number
  readonly task_memory_count: number
  /** Present for card-library sources; omitted for workbench databases. */
  readonly kind?: 'card_library'
  readonly card_status_counts?: Readonly<Record<string, number>>
}

/** Group of original records whose body is byte-for-byte identical. */
export interface LegacyMigrationDuplicateGroup {
  readonly content_sha256: string
  readonly title: string
  readonly originals: readonly { readonly database: string; readonly id: string }[]
}

/** Group of different bodies that share the same normalized title. */
export interface LegacyMigrationTitleGroup {
  readonly title: string
  readonly content_sha256s: readonly string[]
}

/** Old tag with the number of canonical entries carrying it. Tags are never rewritten. */
export interface LegacyMigrationTagSummary {
  readonly tag: string
  readonly entry_count: number
}

/** Non-fatal data problem preserved as a warning while scanning. */
export interface LegacyMigrationWarning {
  readonly source: string
  readonly code: 'invalid-tags' | 'invalid-usage' | 'invalid-card'
  readonly record_id: string | number
  readonly message: string
}

/** One `task_drafts` row kept in the separate draft archive. */
export interface LegacyDraftRecord {
  readonly database: string
  readonly id: string
  readonly kind_code: string
  readonly session_id: string | null
  readonly payload_json: string
  readonly status_code: string
  readonly created_at: string
  readonly updated_at: string
  readonly deferred_at: string | null
  readonly defer_count: number
  readonly notified_at: string | null
  readonly rejection_reason: string | null
  readonly rejected_at: string | null
  readonly rejection_count: number
  readonly created_by: string | null
}

/** One `knowledge_recall_log` row kept in the separate usage-history archive. */
export interface LegacyRecallLogRecord {
  readonly database: string
  readonly id: number
  readonly session_id: string | null
  readonly task_id: string | null
  readonly trigger_code: string
  readonly query: string
  readonly terms_json: string
  readonly hits_json: string
  readonly matched: number
  readonly dropped_by_score: number
  readonly dropped_by_limit: number
  readonly dropped_as_seen: number
  readonly injected: number
  readonly skipped_reason: string | null
  readonly cited_ids_json: string
  readonly created_at: string
}

/** One `task_memories` row kept in the separate case-material archive. */
export interface LegacyTaskMemoryRecord {
  readonly database: string
  readonly id: string
  readonly root_task_id: string
  readonly task_id: string
  readonly kind: string
  readonly content: string
  readonly source_session_id: string | null
  readonly created_at: string
  readonly updated_at: string
}

/** Compact review inventory without the raw history streams. */
export interface LegacyMigrationInventory {
  readonly schema_version: 1
  readonly generated_at: string
  readonly sources: readonly LegacyMigrationSourceSummary[]
  readonly entries: readonly LegacyMigrationEntry[]
  readonly duplicate_content_groups: readonly LegacyMigrationDuplicateGroup[]
  readonly same_title_groups: readonly LegacyMigrationTitleGroup[]
  readonly tag_summaries: readonly LegacyMigrationTagSummary[]
  readonly warnings: readonly LegacyMigrationWarning[]
}

/** Raw legacy rows that are archived separately from knowledge entries. */
export interface LegacyMigrationArchive {
  readonly drafts: readonly LegacyDraftRecord[]
  readonly recall_logs: readonly LegacyRecallLogRecord[]
  readonly task_memories: readonly LegacyTaskMemoryRecord[]
}

/** Scan result: the review inventory plus the separate raw archive streams. */
export interface LegacyMigrationScan {
  readonly inventory: LegacyMigrationInventory
  readonly archive: LegacyMigrationArchive
}

/** One file written by the archive exporter. */
export interface LegacyMigrationArchiveFile {
  readonly path: string
  readonly bytes: number
  readonly sha256: string
}

/** Manifest of a written migration archive. */
export interface LegacyMigrationArchiveManifest {
  readonly schema_version: 1
  readonly generated_at: string
  readonly files: readonly LegacyMigrationArchiveFile[]
  readonly counts: {
    readonly entries: number
    readonly drafts: number
    readonly recall_logs: number
    readonly task_memories: number
  }
}

interface LegacyEntryRow {
  readonly id: string
  readonly kind_code: string
  readonly title: string
  readonly content_md: string
  readonly tags_json: string
  readonly source_task_id: string | null
  readonly source_session_id: string | null
  readonly created_at: string
  readonly updated_at: string
  readonly source_review_id: string | null
  readonly file_link: string | null
  readonly superseded_by_id: string | null
  readonly valid_until: string | null
  readonly matter_id: string | null
}

interface DraftRow {
  readonly id: string
  readonly kind_code: string
  readonly session_id: string | null
  readonly payload_json: string
  readonly status_code: string
  readonly created_at: string
  readonly updated_at: string
  readonly deferred_at: string | null
  readonly defer_count: number
  readonly notified_at: string | null
  readonly rejection_reason: string | null
  readonly rejected_at: string | null
  readonly rejection_count: number
  readonly created_by: string | null
}

interface RecallLogRow {
  readonly id: number
  readonly session_id: string | null
  readonly task_id: string | null
  readonly trigger_code: string
  readonly query: string
  readonly terms_json: string
  readonly hits_json: string
  readonly matched: number
  readonly dropped_by_score: number
  readonly dropped_by_limit: number
  readonly dropped_as_seen: number
  readonly injected: number
  readonly skipped_reason: string | null
  readonly cited_ids_json: string
  readonly created_at: string
}

interface TaskMemoryRow {
  readonly id: string
  readonly root_task_id: string
  readonly task_id: string
  readonly kind: string
  readonly content: string
  readonly source_session_id: string | null
  readonly created_at: string
  readonly updated_at: string
}

interface MutableUsage {
  hit_count: number
  cited_count: number
  last_hit_at: string | null
  last_cited_at: string | null
}

interface ScannedOriginal {
  readonly content_sha256: string
  readonly original: LegacyMigrationEntryOriginal
}

interface ContentBucket {
  readonly content_sha256: string
  readonly title: string
  readonly title_key: string
  readonly originals: readonly LegacyMigrationEntryOriginal[]
}

interface MutableArchive {
  readonly drafts: LegacyDraftRecord[]
  readonly recall_logs: LegacyRecallLogRecord[]
  readonly task_memories: LegacyTaskMemoryRecord[]
}

const ENTRY_COLUMNS = [
  'id', 'kind_code', 'title', 'content_md', 'tags_json', 'source_task_id',
  'source_session_id', 'created_at', 'updated_at', 'source_review_id',
  'file_link', 'superseded_by_id', 'valid_until', 'matter_id',
] as const

const DRAFT_COLUMNS = [
  'id', 'kind_code', 'session_id', 'payload_json', 'status_code', 'created_at',
  'updated_at', 'deferred_at', 'defer_count', 'notified_at', 'rejection_reason',
  'rejected_at', 'rejection_count', 'created_by',
] as const

const RECALL_COLUMNS = [
  'id', 'session_id', 'task_id', 'trigger_code', 'query', 'terms_json',
  'hits_json', 'matched', 'dropped_by_score', 'dropped_by_limit',
  'dropped_as_seen', 'injected', 'skipped_reason', 'cited_ids_json', 'created_at',
] as const

const MEMORY_COLUMNS = [
  'id', 'root_task_id', 'task_id', 'kind', 'content', 'source_session_id',
  'created_at', 'updated_at',
] as const

const EMPTY_USAGE: LegacyRecallUsage = {
  hit_count: 0,
  cited_count: 0,
  last_hit_at: null,
  last_cited_at: null,
}

function sha256Of(content: string): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`
}

function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/gu, ' ')
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function timestamp(value: string | null): number {
  if (value === null) return 0
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

function maxIso(current: string | null, candidate: string | null): string | null {
  if (candidate === null) return current
  if (current === null) return candidate
  return Date.parse(candidate) > Date.parse(current) ? candidate : current
}

function validateSources(
  databases: readonly LegacyMigrationDatabase[],
  cardLibraries: readonly LegacyCardLibrary[],
): { readonly databases: readonly LegacyMigrationDatabase[]; readonly cardLibraries: readonly LegacyCardLibrary[] } {
  if (databases.length === 0 && cardLibraries.length === 0) {
    throw new LegacyMigrationError('至少需要一个旧工作台数据库或卡片库')
  }
  const names = new Set<string>()
  const normalizedDatabases: LegacyMigrationDatabase[] = []
  for (const database of databases) {
    const name = database.name.trim()
    const path = database.path.trim()
    if (name === '' || path === '') throw new LegacyMigrationError('数据库名称与路径不能为空')
    if (names.has(name)) throw new LegacyMigrationError(`数据库名称重复：${name}`)
    names.add(name)
    normalizedDatabases.push({ name, path })
  }
  const normalizedCards: LegacyCardLibrary[] = []
  for (const library of cardLibraries) {
    const name = library.name.trim()
    const root = library.root.trim()
    if (name === '' || root === '') throw new LegacyMigrationError('卡片库名称与根目录不能为空')
    if (names.has(name)) throw new LegacyMigrationError(`卡片库名称重复：${name}`)
    let info
    try {
      info = statSync(root)
    } catch {
      throw new LegacyMigrationError(`卡片库目录不存在或无法读取：${root}`, name)
    }
    if (!info.isDirectory()) throw new LegacyMigrationError(`卡片库路径不是目录：${root}`, name)
    names.add(name)
    normalizedCards.push({ name, root: resolve(root) })
  }
  return { databases: normalizedDatabases, cardLibraries: normalizedCards }
}

function withReadOnlyDatabase<T>(database: LegacyMigrationDatabase, run: (db: DatabaseSync) => T): T {
  let db: DatabaseSync
  try {
    db = new DatabaseSync(database.path, { readOnly: true })
  } catch (error) {
    throw new LegacyMigrationError(`无法只读打开数据库：${(error as Error).message}`, database.name)
  }
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    return run(db)
  } finally {
    db.close()
  }
}

function readRows<T>(
  database: LegacyMigrationDatabase,
  db: DatabaseSync,
  table: string,
  columns: readonly string[],
): T[] {
  try {
    return db.prepare(`SELECT ${columns.join(', ')} FROM ${table} ORDER BY id`).all() as unknown as T[]
  } catch (error) {
    throw new LegacyMigrationError(
      `表 ${table} 读取失败（若旧工作台正在写入，请先关闭旧工作台或复制数据库后再扫描）：${(error as Error).message}`,
      database.name,
    )
  }
}

function parseStringArray(json: string): readonly string[] | undefined {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(value)) return undefined
  return value.every((item): item is string => typeof item === 'string') ? value : undefined
}

function parseHitIds(json: string): readonly string[] | undefined {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(value)) return undefined
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return undefined
    const id = (item as Record<string, unknown>)['id']
    if (typeof id !== 'string') return undefined
    ids.push(id)
  }
  return ids
}

function recordUsage(
  map: Map<string, MutableUsage>,
  ids: readonly string[],
  createdAt: string,
  kind: 'hit' | 'cited',
): void {
  for (const id of new Set(ids)) {
    const current = map.get(id) ?? { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null }
    if (kind === 'hit') {
      current.hit_count += 1
      current.last_hit_at = maxIso(current.last_hit_at, createdAt)
    } else {
      current.cited_count += 1
      current.last_cited_at = maxIso(current.last_cited_at, createdAt)
    }
    map.set(id, current)
  }
}

function emptyFileCheck(status: LegacyFileLinkCheckStatus, sizeBytes: number | null = null): LegacyFileLinkCheck {
  return { status, size_bytes: sizeBytes, sha256: null, preview: '', truncated: false }
}

function resolveFileLinkPath(raw: string): string | null {
  if (raw.startsWith('file://')) {
    try {
      const url = new URL(raw)
      if (url.hostname !== '' && url.hostname !== 'localhost') return null
      return fileURLToPath(url)
    } catch {
      return null
    }
  }
  return isAbsolute(raw) ? resolve(raw) : null
}

function binaryFileCheck(bytes: Buffer, sha256: string): LegacyFileLinkCheck {
  return { status: 'binary', size_bytes: bytes.byteLength, sha256, preview: '', truncated: false }
}

type FileLinkRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'not-file' }
  | { readonly kind: 'too-large'; readonly size: number }
  | { readonly kind: 'ok'; readonly bytes: Buffer }

function readFileLinkBytes(resolved: string): FileLinkRead {
  let fd: number
  try {
    fd = openSync(resolved, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' }
    return { kind: 'unreadable' }
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) return { kind: 'not-file' }
    const buffer = Buffer.alloc(LEGACY_FILE_LINK_READ_LIMIT_BYTES + 1)
    let total = 0
    while (total < buffer.length) {
      const count = readSync(fd, buffer, total, buffer.length - total, null)
      if (count === 0) break
      total += count
    }
    if (total > LEGACY_FILE_LINK_READ_LIMIT_BYTES) {
      return { kind: 'too-large', size: Math.max(info.size, total) }
    }
    return { kind: 'ok', bytes: buffer.subarray(0, total) }
  } finally {
    closeSync(fd)
  }
}

function fileLink(path: string | null): LegacyFileLink | null {
  if (path === null) return null
  const resolved = resolveFileLinkPath(path)
  if (resolved === null) return { path, status: 'missing', check: emptyFileCheck('invalid-path') }
  const read = readFileLinkBytes(resolved)
  if (read.kind === 'missing') return { path, status: 'missing', check: emptyFileCheck('missing') }
  if (read.kind === 'unreadable') return { path, status: 'present', check: emptyFileCheck('unreadable') }
  if (read.kind === 'not-file') return { path, status: 'present', check: emptyFileCheck('not-file') }
  if (read.kind === 'too-large') return { path, status: 'present', check: emptyFileCheck('too-large', read.size) }
  const bytes = read.bytes
  const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  if (bytes.includes(0)) return { path, status: 'present', check: binaryFileCheck(bytes, sha256) }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { path, status: 'present', check: binaryFileCheck(bytes, sha256) }
  }
  const truncated = text.length > LEGACY_FILE_LINK_PREVIEW_CHARS
  const preview = truncated ? text.slice(0, LEGACY_FILE_LINK_PREVIEW_CHARS) : text
  return {
    path,
    status: 'present',
    check: { status: 'ok', size_bytes: bytes.byteLength, sha256, preview, truncated },
  }
}

function scanSource(
  database: LegacyMigrationDatabase,
  warnings: LegacyMigrationWarning[],
  archive: MutableArchive,
): { readonly summary: LegacyMigrationSourceSummary; readonly originals: readonly ScannedOriginal[] } {
  return withReadOnlyDatabase(database, (db) => {
    const entryRows = readRows<LegacyEntryRow>(database, db, 'knowledge_entries', ENTRY_COLUMNS)
    const recallRows = readRows<RecallLogRow>(database, db, 'knowledge_recall_log', RECALL_COLUMNS)
    const draftRows = readRows<DraftRow>(database, db, 'task_drafts', DRAFT_COLUMNS)
    const memoryRows = readRows<TaskMemoryRow>(database, db, 'task_memories', MEMORY_COLUMNS)

    const usageByEntryId = new Map<string, MutableUsage>()
    for (const log of recallRows) {
      archive.recall_logs.push({ database: database.name, ...log })
      const hits = parseHitIds(log.hits_json)
      if (hits === undefined) {
        warnings.push({
          source: database.name,
          code: 'invalid-usage',
          record_id: log.id,
          message: 'hits_json 不是有效的 [{id}] 数组',
        })
      } else {
        recordUsage(usageByEntryId, hits, log.created_at, 'hit')
      }
      const cited = parseStringArray(log.cited_ids_json)
      if (cited === undefined) {
        warnings.push({
          source: database.name,
          code: 'invalid-usage',
          record_id: log.id,
          message: 'cited_ids_json 不是有效的字符串数组',
        })
      } else {
        recordUsage(usageByEntryId, cited, log.created_at, 'cited')
      }
    }

    for (const draft of draftRows) archive.drafts.push({ database: database.name, ...draft })
    for (const memory of memoryRows) archive.task_memories.push({ database: database.name, ...memory })

    const originals: ScannedOriginal[] = []
    const distinctContent = new Set<string>()
    for (const row of entryRows) {
      const contentSha = sha256Of(row.content_md)
      distinctContent.add(contentSha)
      const tags = parseStringArray(row.tags_json)
      if (tags === undefined) {
        warnings.push({
          source: database.name,
          code: 'invalid-tags',
          record_id: row.id,
          message: 'tags_json 不是有效的字符串数组',
        })
      }
      const original: LegacyMigrationEntryOriginal = {
        database: database.name,
        id: row.id,
        kind_code: row.kind_code,
        title: row.title,
        content_md: row.content_md,
        tags: tags ?? [],
        tags_json: row.tags_json,
        source_task_id: row.source_task_id,
        source_session_id: row.source_session_id,
        source_review_id: row.source_review_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        superseded_by_id: row.superseded_by_id,
        valid_until: row.valid_until,
        matter_id: row.matter_id,
        file_link: fileLink(row.file_link),
        usage: usageByEntryId.get(row.id) ?? EMPTY_USAGE,
      }
      originals.push({ content_sha256: contentSha, original })
    }

    return {
      summary: {
        name: database.name,
        path: database.path,
        entry_count: entryRows.length,
        distinct_content_count: distinctContent.size,
        draft_count: draftRows.length,
        knowledge_draft_count: draftRows.filter(draft => draft.kind_code === 'knowledge').length,
        abandoned_draft_count: draftRows.filter(draft => draft.status_code === 'abandoned').length,
        recall_log_count: recallRows.length,
        task_memory_count: memoryRows.length,
      },
      originals,
    }
  })
}

function buildEntry(bucket: ContentBucket, sameTitle: boolean): LegacyMigrationEntry {
  const flags: LegacyMigrationFlag[] = []
  if (bucket.originals.length > 1) flags.push('duplicate_content')
  if (sameTitle) flags.push('same_title_different_content')
  if (bucket.originals.some(original => original.file_link !== null && original.file_link.status === 'missing')) {
    flags.push('missing_source_file')
  }
  if (bucket.originals.some(original => original.matter_id !== null)) flags.push('case_bound')
  if (bucket.originals.some(original => original.superseded_by_id !== null)) flags.push('superseded')
  if (bucket.originals.some(original => original.valid_until !== null)) flags.push('time_bounded')
  const tags = [...new Set(bucket.originals.flatMap(original => original.tags))].sort(compareText)
  const hitCount = bucket.originals.reduce((sum, original) => sum + original.usage.hit_count, 0)
  const citedCount = bucket.originals.reduce((sum, original) => sum + original.usage.cited_count, 0)
  const lastUsedAt = bucket.originals.reduce<string | null>(
    (latest, original) => maxIso(maxIso(latest, original.usage.last_hit_at), original.usage.last_cited_at),
    null,
  )
  const latestUpdatedAt = bucket.originals.reduce(
    (latest, original) => timestamp(original.updated_at) > timestamp(latest) ? original.updated_at : latest,
    '',
  )
  return {
    content_sha256: bucket.content_sha256,
    title: bucket.title,
    tags,
    originals: bucket.originals,
    flags,
    hit_count: hitCount,
    cited_count: citedCount,
    last_used_at: lastUsedAt,
    latest_updated_at: latestUpdatedAt,
    review_state: 'pending',
  }
}

function textOrEmpty(fields: Frontmatter, key: string): string {
  return textField(fields, key) ?? ''
}

function numberOrNull(value: number | undefined): number | null {
  return value ?? null
}

function cardHeading(body: string): string {
  for (const line of body.split('\n')) {
    if (line.startsWith('# ')) return line.slice(2).trim()
  }
  return ''
}

function cardFilesUnder(dir: string, sourceName: string): string[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new LegacyMigrationError(`卡片目录读取失败：${(error as Error).message}`, sourceName)
  }
  const found: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...cardFilesUnder(full, sourceName))
      continue
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) found.push(full)
  }
  return found.sort(compareText)
}

function scanCardLibrary(
  library: LegacyCardLibrary,
  warnings: LegacyMigrationWarning[],
): { readonly summary: LegacyMigrationSourceSummary; readonly originals: readonly ScannedOriginal[] } {
  const originals: ScannedOriginal[] = []
  const distinctContent = new Set<string>()
  const statusCounts: Record<string, number> = {}
  for (const file of cardFilesUnder(join(library.root, 'cards'), library.name)) {
    const relativePath = relative(library.root, file).split(sep).join('/')
    let cardText: string
    try {
      cardText = readFileSync(file, 'utf8')
    } catch (error) {
      throw new LegacyMigrationError(`卡片文件读取失败：${relativePath}：${(error as Error).message}`, library.name)
    }
    const { fields, body: rawBody } = parseFrontmatter(cardText)
    const body = rawBody.replace(/^\r?\n/u, '')
    const rawType = textField(fields, 'type')
    const cardType = asCardType(rawType)
    if (cardType === undefined) {
      warnings.push({
        source: library.name,
        code: 'invalid-card',
        record_id: relativePath,
        message: '卡片缺少或包含未知类型',
      })
    }
    const title = textField(fields, 'title') || cardHeading(body) || basename(file).replace(/\.md$/iu, '')
    const status = asCardStatus(textField(fields, 'status'))
    const source = isMap(fields['source']) ? fields['source'] : {}
    const wikiImport = isMap(fields['wiki_import']) ? fields['wiki_import'] : {}
    const migrationMeta = isMap(fields['migration']) ? fields['migration'] : {}
    const sourcePath = textOrEmpty(source, 'path')
    const tags = [...new Set(
      [textOrEmpty(fields, 'domain_l1'), textOrEmpty(fields, 'domain_l2'), textOrEmpty(fields, 'concept')]
        .map(value => value.trim())
        .filter(value => value !== ''),
    )]
    const card: LegacyCardRecord = {
      path: relativePath,
      type: rawType ?? '',
      status,
      domain_l1: textOrEmpty(fields, 'domain_l1'),
      domain_l2: textOrEmpty(fields, 'domain_l2'),
      concept: textOrEmpty(fields, 'concept'),
      jurisdiction: textOrEmpty(fields, 'jurisdiction'),
      confidence: numberOrNull(numberField(fields, 'confidence')),
      quality: numberOrNull(numberField(fields, 'quality')),
      version: numberOrNull(numberField(fields, 'version')),
      generated_by: textOrEmpty(fields, 'generated_by'),
      source_kind: textOrEmpty(source, 'kind'),
      source_path: sourcePath,
      source_quote: textOrEmpty(source, 'quote'),
      source_retrieved_at: textOrEmpty(source, 'retrieved_at'),
      wiki_path: textOrEmpty(wikiImport, 'wiki_path'),
      related_concepts: textList(fields, 'related_concepts'),
      law_refs: textList(fields, 'law_refs'),
      wiki_links: textList(fields, 'wiki_links'),
      from_id: textOrEmpty(migrationMeta, 'from_id'),
      superseded_by: textOrEmpty(fields, 'superseded_by'),
      needs_review: fields['needs_review'] === true,
    }
    const contentSha = sha256Of(body)
    distinctContent.add(contentSha)
    statusCounts[status] = (statusCounts[status] ?? 0) + 1
    const original: LegacyMigrationEntryOriginal = {
      database: library.name,
      id: textField(fields, 'id') || relativePath,
      kind_code: cardType ?? 'unknown',
      title,
      content_md: body,
      tags,
      tags_json: JSON.stringify(tags),
      source_task_id: null,
      source_session_id: null,
      source_review_id: null,
      created_at: textOrEmpty(fields, 'created_at'),
      updated_at: textOrEmpty(fields, 'updated_at'),
      superseded_by_id: card.superseded_by === '' ? null : card.superseded_by,
      valid_until: null,
      matter_id: null,
      file_link: sourcePath === '' ? null : fileLink(sourcePath),
      usage: EMPTY_USAGE,
      card,
    }
    originals.push({ content_sha256: contentSha, original })
  }
  return {
    summary: {
      name: library.name,
      path: library.root,
      entry_count: originals.length,
      distinct_content_count: distinctContent.size,
      draft_count: 0,
      knowledge_draft_count: 0,
      abandoned_draft_count: 0,
      recall_log_count: 0,
      task_memory_count: 0,
      kind: 'card_library',
      card_status_counts: statusCounts,
    },
    originals,
  }
}

/**
 * Scan all given legacy databases and current card libraries read-only into a review inventory and raw archive streams.
 * @param options - source database/card-library labels and paths plus an optional deterministic timestamp.
 * @returns canonical entries grouped by exact body, flags, tag counts, warnings and raw archive rows.
 * @throws {LegacyMigrationError} when a source is missing, unreadable or lacks expected tables/columns.
 */
export function scanLegacyMigration(options: LegacyMigrationOptions): LegacyMigrationScan {
  const validated = validateSources(options.databases ?? [], options.cardLibraries ?? [])
  const generatedAt = options.generatedAt ?? new Date().toISOString()
  const warnings: LegacyMigrationWarning[] = []
  const archive: MutableArchive = { drafts: [], recall_logs: [], task_memories: [] }
  const summaries: LegacyMigrationSourceSummary[] = []
  const allOriginals: ScannedOriginal[] = []

  for (const database of validated.databases) {
    const scanned = scanSource(database, warnings, archive)
    summaries.push(scanned.summary)
    allOriginals.push(...scanned.originals)
  }
  for (const library of validated.cardLibraries) {
    const scanned = scanCardLibrary(library, warnings)
    summaries.push(scanned.summary)
    allOriginals.push(...scanned.originals)
  }

  const contentGroups = new Map<string, ScannedOriginal[]>()
  for (const scanned of allOriginals) {
    const bucket = contentGroups.get(scanned.content_sha256)
    if (bucket === undefined) contentGroups.set(scanned.content_sha256, [scanned])
    else bucket.push(scanned)
  }

  const buckets: ContentBucket[] = [...contentGroups.entries()].map(([contentSha, group]) => {
    const latest = group.reduce(
      (best, current) => timestamp(current.original.updated_at) > timestamp(best.original.updated_at) ? current : best,
    )
    return {
      content_sha256: contentSha,
      title: latest.original.title,
      title_key: normalizeTitle(latest.original.title),
      originals: group.map(item => item.original),
    }
  })

  const titleHashes = new Map<string, Set<string>>()
  for (const bucket of buckets) {
    const hashes = titleHashes.get(bucket.title_key)
    if (hashes === undefined) titleHashes.set(bucket.title_key, new Set([bucket.content_sha256]))
    else hashes.add(bucket.content_sha256)
  }
  const sameTitleKeys = new Set(
    [...titleHashes.entries()].filter(([, hashes]) => hashes.size > 1).map(([title]) => title),
  )

  const confirmedPriority = (entry: LegacyMigrationEntry): number => (
    entry.originals.some(original => original.card?.status === 'confirmed') ? 0 : 1
  )
  const entries = buckets
    .map(bucket => buildEntry(bucket, sameTitleKeys.has(bucket.title_key)))
    .sort((left, right) => {
      const confirmed = confirmedPriority(left) - confirmedPriority(right)
      if (confirmed !== 0) return confirmed
      const used = timestamp(right.last_used_at) - timestamp(left.last_used_at)
      if (used !== 0) return used
      const updated = timestamp(right.latest_updated_at) - timestamp(left.latest_updated_at)
      if (updated !== 0) return updated
      const byTitle = compareText(left.title, right.title)
      if (byTitle !== 0) return byTitle
      return compareText(left.content_sha256, right.content_sha256)
    })

  const duplicateContentGroups: LegacyMigrationDuplicateGroup[] = entries
    .filter(entry => entry.originals.length > 1)
    .map(entry => ({
      content_sha256: entry.content_sha256,
      title: entry.title,
      originals: entry.originals.map(original => ({ database: original.database, id: original.id })),
    }))

  const sameTitleGroups: LegacyMigrationTitleGroup[] = [...titleHashes.entries()]
    .filter(([, hashes]) => hashes.size > 1)
    .map(([title, hashes]) => ({ title, content_sha256s: [...hashes].sort(compareText) }))
    .sort((left, right) => compareText(left.title, right.title))

  const tagCounts = new Map<string, number>()
  for (const entry of entries) {
    for (const tag of entry.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
  }
  const tagSummaries: LegacyMigrationTagSummary[] = [...tagCounts.entries()]
    .map(([tag, entry_count]) => ({ tag, entry_count }))
    .sort((left, right) => right.entry_count - left.entry_count || compareText(left.tag, right.tag))

  return {
    inventory: {
      schema_version: 1,
      generated_at: generatedAt,
      sources: summaries,
      entries,
      duplicate_content_groups: duplicateContentGroups,
      same_title_groups: sameTitleGroups,
      tag_summaries: tagSummaries,
      warnings,
    },
    archive: {
      drafts: archive.drafts,
      recall_logs: archive.recall_logs,
      task_memories: archive.task_memories,
    },
  }
}

/** File names of the three archive streams below the archive directory. */
export const LEGACY_ARCHIVE_STREAM_FILES = {
  drafts: 'drafts.jsonl',
  recallLogs: 'recall-logs.jsonl',
  taskMemories: 'task-memories.jsonl',
} as const

/**
 * Serialize one archive stream as JSON Lines, one record per line.
 * @param rows - archive rows in scan order.
 * @returns the exact UTF-8 text written to the stream file.
 */
export function legacyArchiveJsonLines(rows: readonly unknown[]): string {
  return rows.map(row => `${JSON.stringify(row)}\n`).join('')
}

/**
 * Write one scan to an output directory as inventory JSON, raw JSONL streams and a hashed manifest.
 * @param scan - result of {@link scanLegacyMigration}.
 * @param outDir - directory to create or overwrite archive files in.
 * @returns manifest listing each written file's relative path, byte count and SHA-256.
 */
export async function writeLegacyMigrationArchive(
  scan: LegacyMigrationScan,
  outDir: string,
): Promise<LegacyMigrationArchiveManifest> {
  await mkdir(join(outDir, 'archive'), { recursive: true })
  const contents: readonly { readonly path: string; readonly content: string }[] = [
    { path: 'inventory.json', content: `${JSON.stringify(scan.inventory, null, 2)}\n` },
    { path: `archive/${LEGACY_ARCHIVE_STREAM_FILES.drafts}`, content: legacyArchiveJsonLines(scan.archive.drafts) },
    { path: `archive/${LEGACY_ARCHIVE_STREAM_FILES.recallLogs}`, content: legacyArchiveJsonLines(scan.archive.recall_logs) },
    { path: `archive/${LEGACY_ARCHIVE_STREAM_FILES.taskMemories}`, content: legacyArchiveJsonLines(scan.archive.task_memories) },
  ]
  const files: LegacyMigrationArchiveFile[] = []
  for (const item of contents) {
    const target = join(outDir, item.path)
    const temporary = `${target}.tmp`
    await writeFile(temporary, item.content, 'utf8')
    await rename(temporary, target)
    files.push({
      path: item.path,
      bytes: Buffer.byteLength(item.content, 'utf8'),
      sha256: sha256Of(item.content),
    })
  }
  const manifest: LegacyMigrationArchiveManifest = {
    schema_version: 1,
    generated_at: scan.inventory.generated_at,
    files,
    counts: {
      entries: scan.inventory.entries.length,
      drafts: scan.archive.drafts.length,
      recall_logs: scan.archive.recall_logs.length,
      task_memories: scan.archive.task_memories.length,
    },
  }
  const manifestTarget = join(outDir, 'manifest.json')
  const manifestTemporary = `${manifestTarget}.tmp`
  await writeFile(manifestTemporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await rename(manifestTemporary, manifestTarget)
  return manifest
}
