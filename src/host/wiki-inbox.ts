/**
 * Material Inbox: immutable Raw writes and their runtime item records.
 *
 * Importing a text or Markdown material writes one immutable Raw source
 * (`Raw/sources/src_inb…/assets/original.*`, `extracted/content.txt` and
 * `source.yaml`) and one runtime record under `.dsh-ip-wiki/inbox/`. Material
 * identity follows the content hash: importing the same body again reuses the
 * existing Raw source and only adds a new item record marked `duplicate`.
 * Items move between `received` and `discussing`; nothing here writes Wiki
 * pages, proposals or versions.
 *
 * @module dsh-ip-wiki/host/wiki-inbox
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import {
  canonicalQuote,
  type Confidentiality,
  type OriginKind,
  type SourceManifestRecord,
  type SourceOriginRecord,
  type SourceType,
} from './data-model'
import { inside } from './library'
import { fileSha256, parseYamlRecord, validateRecord } from './record-runtime'

/** Inbox processing stage: waiting to organize or being discussed. */
export type InboxStage = 'received' | 'discussing'

/** Every stage an inbox item may carry. */
export const INBOX_STAGES: readonly InboxStage[] = ['received', 'discussing']

/** Origin kinds the Inbox accepts; legacy migration exports are not imported here. */
export const INBOX_ORIGIN_KINDS: readonly OriginKind[] = ['file', 'url', 'clip']

/** Largest accepted material body in UTF-8 bytes. */
export const MAX_INBOX_MATERIAL_BYTES = 2 * 1024 * 1024

const INBOX_DIR = '.dsh-ip-wiki/inbox'
const INBOX_ID_PATTERN = /^inb_[0-9a-f]{32}$/u
const SOURCE_ID_PATTERN = /^src_[0-9A-Za-z]+$/u

/** Error raised when one Inbox request or record cannot be read or applied. */
export class WikiInboxError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WikiInboxError'
  }
}

/** One material item shown in the Inbox, assembled from its runtime record and Raw source. */
export interface InboxItem {
  readonly schema_version: 1
  readonly id: string
  readonly source_id: string
  readonly stage: InboxStage
  readonly duplicate: boolean
  readonly title: string
  readonly source_type: SourceType
  readonly confidentiality: Confidentiality
  readonly content_sha256: string
  readonly captured_at: string
  readonly imported_at: string
  readonly media_type: string
  readonly bytes: number
  readonly origin: SourceOriginRecord
}

/** One inbox item with its Raw source manifest and original text. */
export interface WikiInboxDetail {
  readonly item: InboxItem
  readonly source: SourceManifestRecord
  readonly content: string
}

/** Request to import one text or Markdown material into Raw. */
export interface WikiInboxMaterialRequest {
  readonly title: string
  readonly source_type: SourceType
  readonly confidentiality: Confidentiality
  readonly text: string
  readonly origin: SourceOriginRecord
  readonly captured_at?: string
}

/** Request to move one inbox item to another processing stage. */
export interface WikiInboxStageRequest {
  readonly id: string
  readonly stage: InboxStage
}

/** Request to remove one inbox runtime record while keeping its Raw source. */
export interface WikiInboxRemoveRequest {
  readonly id: string
}

/** Identifiers of the removed inbox runtime record and its retained Raw source. */
export interface WikiInboxRemoveResult {
  readonly id: string
  readonly source_id: string
}

/** One Raw source readable as UTF-8 text for similarity checks. */
export interface WikiRawSourceText {
  readonly source_id: string
  readonly title: string
  readonly sha256: string
  readonly text: string
}

/** The durable runtime record written under `.dsh-ip-wiki/inbox/`. */
interface StoredInboxItem {
  readonly schema_version: 1
  readonly id: string
  readonly source_id: string
  readonly stage: InboxStage
  readonly duplicate: boolean
  readonly imported_at: string
  readonly origin: SourceOriginRecord
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return true
}

function isText(value: unknown): value is string {
  return typeof value === 'string'
}

function isInboxStage(value: unknown): value is InboxStage {
  return INBOX_STAGES.some(stage => stage === value)
}

function isInboxOriginKind(value: unknown): value is OriginKind {
  return INBOX_ORIGIN_KINDS.some(kind => kind === value)
}

async function readOptional(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID().replace(/-/gu, '')}.tmp`
  await writeFile(temporary, content)
  await rename(temporary, path)
}

async function writeRawFile(root: string, relativePath: string, content: string): Promise<void> {
  const path = inside(root, 'Raw', ...relativePath.split('/'))
  const existing = await readOptional(path)
  if (existing !== undefined) {
    if (!existing.equals(Buffer.from(content, 'utf8'))) {
      throw new WikiInboxError(`Raw 来源文件已存在且内容不同：Raw/${relativePath}`)
    }
    return
  }
  await writeAtomic(path, content)
}

function httpUrl(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') throw new WikiInboxError('链接不能为空')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new WikiInboxError(`链接无效：${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WikiInboxError(`只支持 http 或 https 链接：${trimmed}`)
  }
  return parsed.toString()
}

interface MaterialFormat {
  readonly origin: SourceOriginRecord
  readonly extension: string
  readonly mediaType: string
}

function materialFormat(origin: SourceOriginRecord): MaterialFormat {
  if (origin.kind === 'file') {
    const name = (origin.supplied_name ?? '').trim()
    if (name === '') throw new WikiInboxError('文件来源必须提供文件名')
    if (name.includes('/') || name.includes('\\')) throw new WikiInboxError(`文件名不能包含路径：${name}`)
    const lower = name.toLowerCase()
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      return { origin: { kind: 'file', supplied_name: name }, extension: '.md', mediaType: 'text/markdown' }
    }
    if (lower.endsWith('.txt')) {
      return { origin: { kind: 'file', supplied_name: name }, extension: '.txt', mediaType: 'text/plain' }
    }
    throw new WikiInboxError(`只支持文本或 Markdown 材料：${name}`)
  }
  if (origin.kind === 'url') {
    return { origin: { kind: 'url', url: httpUrl(origin.url ?? '') }, extension: '.txt', mediaType: 'text/plain' }
  }
  if (origin.kind === 'clip') {
    const link = origin.url
    const normalized = link === undefined ? undefined : httpUrl(link)
    return {
      origin: { kind: 'clip', ...(normalized === undefined ? {} : { url: normalized }) },
      extension: '.txt',
      mediaType: 'text/plain',
    }
  }
  throw new WikiInboxError(`收件箱不接受该来源类型：${origin.kind}`)
}

function parseSourceManifestBytes(bytes: Buffer, sourceId: string): SourceManifestRecord {
  try {
    const parsed = parseYamlRecord(bytes.toString('utf8'))
    validateRecord('sourceManifest', parsed)
    const manifest = parsed as SourceManifestRecord
    if (manifest.id !== sourceId) throw new WikiInboxError(`来源清单标识与目录不一致：${sourceId}`)
    return manifest
  } catch (error) {
    throw new WikiInboxError(`来源清单无效：${sourceId}：${(error as Error).message}`)
  }
}

function inboxItemOf(stored: StoredInboxItem, manifest: SourceManifestRecord): InboxItem {
  const asset = manifest.files[0] as SourceManifestRecord['files'][number]
  return {
    schema_version: 1,
    id: stored.id,
    source_id: stored.source_id,
    stage: stored.stage,
    duplicate: stored.duplicate,
    title: manifest.title,
    source_type: manifest.source_type,
    confidentiality: manifest.confidentiality,
    content_sha256: asset.sha256,
    captured_at: manifest.captured_at,
    imported_at: stored.imported_at,
    media_type: asset.media_type,
    bytes: asset.bytes,
    origin: stored.origin,
  }
}

function parseStoredOrigin(value: unknown, id: string): SourceOriginRecord {
  if (!isRecord(value)) throw new WikiInboxError(`收件箱记录来源信息损坏：${id}`)
  const kind = value['kind']
  const suppliedName = value['supplied_name']
  const link = value['url']
  const checks = [
    isInboxOriginKind(kind),
    suppliedName === undefined || isText(suppliedName),
    link === undefined || isText(link),
  ]
  if (checks.some(ok => !ok)) throw new WikiInboxError(`收件箱记录来源信息损坏：${id}`)
  const originKind = kind as OriginKind
  return {
    kind: originKind,
    ...(isText(suppliedName) ? { supplied_name: suppliedName } : {}),
    ...(isText(link) ? { url: link } : {}),
  }
}

function parseStoredInboxItem(text: string, expectedId: string): StoredInboxItem {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new WikiInboxError(`收件箱记录不是有效 JSON：${expectedId}`)
  }
  if (!isRecord(raw)) throw new WikiInboxError(`收件箱记录损坏：${expectedId}`)
  const sourceId = raw['source_id']
  const checks = [
    raw['schema_version'] === 1,
    raw['id'] === expectedId,
    isText(sourceId) && SOURCE_ID_PATTERN.test(sourceId),
    isInboxStage(raw['stage']),
    typeof raw['duplicate'] === 'boolean',
    isText(raw['imported_at']) && !Number.isNaN(Date.parse(raw['imported_at'])),
  ]
  if (checks.some(ok => !ok)) throw new WikiInboxError(`收件箱记录损坏：${expectedId}`)
  return {
    schema_version: 1,
    id: expectedId,
    source_id: sourceId as string,
    stage: raw['stage'] as InboxStage,
    duplicate: raw['duplicate'] as boolean,
    imported_at: raw['imported_at'] as string,
    origin: parseStoredOrigin(raw['origin'], expectedId),
  }
}

async function readSourceManifest(root: string, sourceId: string): Promise<SourceManifestRecord> {
  const bytes = await readOptional(inside(root, 'Raw', 'sources', sourceId, 'source.yaml'))
  if (bytes === undefined) throw new WikiInboxError(`来源清单缺失：${sourceId}`)
  return parseSourceManifestBytes(bytes, sourceId)
}

async function readSourceContent(root: string, manifest: SourceManifestRecord): Promise<string> {
  const asset = manifest.files[0] as SourceManifestRecord['files'][number]
  const path = inside(root, 'Raw', ...asset.path.split('/'))
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch {
    throw new WikiInboxError(`来源文件缺失或不可读：${asset.path}`)
  }
  if (bytes.byteLength !== asset.bytes || fileSha256(bytes) !== asset.sha256) {
    throw new WikiInboxError(`来源文件与清单不一致：${asset.path}`)
  }
  return bytes.toString('utf8')
}

async function readStoredInboxItem(root: string, id: string): Promise<StoredInboxItem> {
  if (!INBOX_ID_PATTERN.test(id)) throw new WikiInboxError(`收件箱条目 ID 无效：${id}`)
  const bytes = await readOptional(inside(root, ...INBOX_DIR.split('/'), `${id}.json`))
  if (bytes === undefined) throw new WikiInboxError(`收件箱条目不存在：${id}`)
  return parseStoredInboxItem(bytes.toString('utf8'), id)
}

async function inboxItemNames(root: string): Promise<string[]> {
  try {
    const entries = await readdir(inside(root, ...INBOX_DIR.split('/')))
    return entries.filter(name => name.endsWith('.json'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

function compareText(left: string, right: string): number {
  return Number(left > right) - Number(left < right)
}

let inboxTail: Promise<void> = Promise.resolve()

async function exclusiveInbox<T>(task: () => Promise<T>): Promise<T> {
  const previous = inboxTail
  let release!: () => void
  inboxTail = previous.then(() => new Promise<void>((resolve) => { release = resolve }))
  await previous
  try {
    return await task()
  } finally {
    release()
  }
}

async function rawSourceNames(root: string): Promise<string[]> {
  try {
    const entries = await readdir(inside(root, 'Raw', 'sources'), { withFileTypes: true })
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort(compareText)
  } catch {
    return []
  }
}

function manifestAsset(manifest: SourceManifestRecord): SourceManifestRecord['files'][number] {
  return manifest.files[0] as SourceManifestRecord['files'][number]
}

function assertManifestMatchesContent(
  manifest: SourceManifestRecord,
  contentSha: string,
  bytes: number,
  sourceId: string,
): void {
  const asset = manifestAsset(manifest)
  if (asset.sha256 !== contentSha || asset.bytes !== bytes) {
    throw new WikiInboxError(`Raw 来源已存在但与正文不一致：${sourceId}`)
  }
}

async function findRawSourceByContent(
  root: string,
  contentSha: string,
  bytes: number,
): Promise<SourceManifestRecord | undefined> {
  for (const name of await rawSourceNames(root)) {
    const manifestBytes = await readOptional(inside(root, 'Raw', 'sources', name, 'source.yaml'))
    if (manifestBytes === undefined) continue
    let manifest: SourceManifestRecord
    try {
      manifest = parseSourceManifestBytes(manifestBytes, name)
    } catch {
      continue
    }
    const asset = manifestAsset(manifest)
    if (asset.sha256 === contentSha && asset.bytes === bytes) return manifest
  }
  return undefined
}

/**
 * List Raw sources whose first asset can be read as UTF-8 text for similarity
 * comparison. A source with a corrupt manifest, a missing or mismatched asset,
 * a binary body or an asset above the inbox material limit is skipped instead
 * of failing the scan.
 * @param root - library root.
 * @returns the readable source texts, in source id order.
 */
export async function listRawSourceTexts(root: string): Promise<WikiRawSourceText[]> {
  const sources: WikiRawSourceText[] = []
  for (const name of await rawSourceNames(root)) {
    const manifestBytes = await readOptional(inside(root, 'Raw', 'sources', name, 'source.yaml'))
    if (manifestBytes === undefined) continue
    let manifest: SourceManifestRecord
    try {
      manifest = parseSourceManifestBytes(manifestBytes, name)
    } catch {
      continue
    }
    const asset = manifestAsset(manifest)
    if (asset.bytes > MAX_INBOX_MATERIAL_BYTES) continue
    const bytes = await readOptional(inside(root, 'Raw', ...asset.path.split('/')))
    if (bytes === undefined) continue
    if (bytes.byteLength !== asset.bytes || fileSha256(bytes) !== asset.sha256) continue
    if (bytes.includes(0)) continue
    sources.push({
      source_id: manifest.id,
      title: manifest.title,
      sha256: asset.sha256,
      text: bytes.toString('utf8'),
    })
  }
  return sources
}

async function ensureDuplicateFiles(root: string, manifest: SourceManifestRecord, text: string): Promise<void> {
  await writeRawFile(root, manifestAsset(manifest).path, text)
  const rawText = Buffer.from(text, 'utf8')
  for (const extracted of manifest.extracted_text ?? []) {
    const path = inside(root, 'Raw', ...extracted.path.split('/'))
    const existing = await readOptional(path)
    if (existing === undefined) {
      if (extracted.extractor !== 'raw-text') throw new WikiInboxError(`来源抽取文本缺失：${extracted.path}`)
      await writeRawFile(root, extracted.path, text)
      continue
    }
    if (extracted.extractor === 'raw-text' && !existing.equals(rawText)) {
      throw new WikiInboxError(`来源抽取文本与正文不一致：${extracted.path}`)
    }
  }
}

async function importWikiInboxMaterialUnlocked(root: string, request: WikiInboxMaterialRequest): Promise<InboxItem> {
  const title = request.title.trim()
  if (title === '') throw new WikiInboxError('材料标题不能为空')
  if (canonicalQuote(request.text) === '') throw new WikiInboxError('材料正文不能为空')
  const bytes = Buffer.byteLength(request.text, 'utf8')
  if (bytes > MAX_INBOX_MATERIAL_BYTES) {
    throw new WikiInboxError(`材料正文超过 ${String(MAX_INBOX_MATERIAL_BYTES)} 字节上限`)
  }
  const capturedMs = request.captured_at === undefined ? Date.now() : Date.parse(request.captured_at)
  if (Number.isNaN(capturedMs)) throw new WikiInboxError('captured_at 不是有效时间')
  const capturedAt = new Date(capturedMs).toISOString()
  const format = materialFormat(request.origin)
  const contentSha = fileSha256(request.text)
  const hashHex = contentSha.slice('sha256:'.length)
  const sourceId = `src_inb${hashHex.slice(0, 24)}`
  const assetId = `as_inb${hashHex.slice(0, 24)}`
  const base = `sources/${sourceId}`
  const sourcePath = inside(root, 'Raw', 'sources', sourceId, 'source.yaml')
  const existingBytes = await readOptional(sourcePath)
  let duplicate = false
  let manifest: SourceManifestRecord
  if (existingBytes !== undefined) {
    manifest = parseSourceManifestBytes(existingBytes, sourceId)
    assertManifestMatchesContent(manifest, contentSha, bytes, sourceId)
    duplicate = true
  } else {
    const existing = await findRawSourceByContent(root, contentSha, bytes)
    if (existing !== undefined) {
      manifest = existing
      duplicate = true
    } else {
      manifest = {
        schema_version: 1,
        id: sourceId,
        source_type: request.source_type,
        title,
        captured_at: capturedAt,
        confidentiality: request.confidentiality,
        origin: format.origin,
        files: [{
          asset_id: assetId,
          path: `${base}/assets/original${format.extension}`,
          media_type: format.mediaType,
          bytes,
          sha256: contentSha,
        }],
        extracted_text: [{
          path: `${base}/extracted/content.txt`,
          extractor: 'raw-text',
          extractor_version: '1',
        }],
      }
      validateRecord('sourceManifest', manifest)
      await writeRawFile(root, `${base}/assets/original${format.extension}`, request.text)
      await writeRawFile(root, `${base}/extracted/content.txt`, request.text)
      await writeRawFile(root, `${base}/source.yaml`, stringifyYaml(manifest))
    }
  }
  if (duplicate) await ensureDuplicateFiles(root, manifest, request.text)
  const stored: StoredInboxItem = {
    schema_version: 1,
    id: `inb_${randomUUID().replace(/-/gu, '')}`,
    source_id: manifest.id,
    stage: 'received',
    duplicate,
    imported_at: new Date().toISOString(),
    origin: format.origin,
  }
  await writeAtomic(
    inside(root, ...INBOX_DIR.split('/'), `${stored.id}.json`),
    `${JSON.stringify(stored, null, 2)}\n`,
  )
  return inboxItemOf(stored, manifest)
}

/**
 * Import one material into Raw and append its Inbox runtime record.
 * @param root - library root.
 * @param request - validated material metadata, text and origin.
 * @returns the new inbox item, with `duplicate` set when the Raw source already existed.
 */
export async function importWikiInboxMaterial(root: string, request: WikiInboxMaterialRequest): Promise<InboxItem> {
  return exclusiveInbox(() => importWikiInboxMaterialUnlocked(root, request))
}

/**
 * List every inbox item, newest import first.
 * @param root - library root.
 * @returns the item summaries.
 */
export async function listWikiInboxItems(root: string): Promise<InboxItem[]> {
  const names = await inboxItemNames(root)
  const items: InboxItem[] = []
  for (const name of names) {
    const id = name.slice(0, -'.json'.length)
    const stored = await readStoredInboxItem(root, id)
    const manifest = await readSourceManifest(root, stored.source_id)
    items.push(inboxItemOf(stored, manifest))
  }
  return items.sort((left, right) => {
    const diff = Date.parse(right.imported_at) - Date.parse(left.imported_at)
    return diff === 0 ? compareText(left.id, right.id) : diff
  })
}

/**
 * Read one inbox item with its Raw source manifest and original text.
 * @param root - library root.
 * @param id - the inbox item id.
 * @returns the detail, or `undefined` when the id is invalid or the item is absent.
 */
export async function readWikiInboxItem(root: string, id: string): Promise<WikiInboxDetail | undefined> {
  if (!INBOX_ID_PATTERN.test(id)) return undefined
  const bytes = await readOptional(inside(root, ...INBOX_DIR.split('/'), `${id}.json`))
  if (bytes === undefined) return undefined
  const stored = parseStoredInboxItem(bytes.toString('utf8'), id)
  const source = await readSourceManifest(root, stored.source_id)
  const content = await readSourceContent(root, source)
  return { item: inboxItemOf(stored, source), source, content }
}

async function setWikiInboxStageUnlocked(root: string, request: WikiInboxStageRequest): Promise<InboxItem> {
  if (!isInboxStage(request.stage)) throw new WikiInboxError(`收件箱阶段无效：${String(request.stage)}`)
  const stored = await readStoredInboxItem(root, request.id)
  const manifest = await readSourceManifest(root, stored.source_id)
  const next: StoredInboxItem = { ...stored, stage: request.stage }
  await writeAtomic(
    inside(root, ...INBOX_DIR.split('/'), `${next.id}.json`),
    `${JSON.stringify(next, null, 2)}\n`,
  )
  return inboxItemOf(next, manifest)
}

/**
 * Move one inbox item between `received` and `discussing`.
 * @param root - library root.
 * @param request - the item id and target stage.
 * @returns the updated item.
 */
export async function setWikiInboxStage(root: string, request: WikiInboxStageRequest): Promise<InboxItem> {
  return exclusiveInbox(() => setWikiInboxStageUnlocked(root, request))
}

async function removeWikiInboxItemUnlocked(
  root: string,
  request: WikiInboxRemoveRequest,
): Promise<WikiInboxRemoveResult | undefined> {
  if (!INBOX_ID_PATTERN.test(request.id)) return undefined
  const path = inside(root, ...INBOX_DIR.split('/'), `${request.id}.json`)
  const bytes = await readOptional(path)
  if (bytes === undefined) return undefined
  const stored = parseStoredInboxItem(bytes.toString('utf8'), request.id)
  await rm(path, { force: true })
  return { id: stored.id, source_id: stored.source_id }
}

/**
 * Remove one inbox runtime record. Its immutable Raw source stays in place, so
 * other records sharing the source and a later re-import are unaffected.
 * @param root - library root.
 * @param request - the inbox item id to remove.
 * @returns the removed record and its Raw source id, or `undefined` when the id is invalid or absent.
 */
export async function removeWikiInboxItem(
  root: string,
  request: WikiInboxRemoveRequest,
): Promise<WikiInboxRemoveResult | undefined> {
  return exclusiveInbox(() => removeWikiInboxItemUnlocked(root, request))
}
