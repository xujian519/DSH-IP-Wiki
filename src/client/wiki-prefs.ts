/**
 * Browser-local UI preferences for the v1 knowledge panel.
 *
 * Pinned tags, recent documents and reading positions are interface
 * preferences, not knowledge facts: the data model keeps fixed state, recent
 * use and ordering out of `Wiki/tags.yaml` and `Wiki/`. This module stores
 * them in localStorage and degrades to the panel's session state when storage
 * is missing, malformed or blocked.
 * @module dsh-ip-wiki/client/wiki-prefs
 */

/** localStorage key holding the pinned tag ids as a JSON string array. */
export const PINNED_TAGS_KEY = 'dsh-ip-wiki.pinned-tags.v1'

/** localStorage key holding recently opened documents with reading positions. */
export const RECENT_DOCS_KEY = 'dsh-ip-wiki.recent-docs.v1'

/** How many recent documents the panel keeps. */
export const MAX_RECENT_DOCUMENTS = 12

/** List layers a recent document entry can restore. */
export const RECENT_LAYERS = ['available', 'draft', 'needs_review', 'sources'] as const

/** One reading layer a recent entry restores. */
export type RecentLayer = (typeof RECENT_LAYERS)[number]

/** One recently opened document and the reading position and scope to restore. */
export interface RecentDocument {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly opened_at: string
  readonly scroll_top: number
  readonly scope_tags: readonly string[]
  readonly layer: RecentLayer
}

/** Read the browser's localStorage, or null when the environment denies it. */
function defaultStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * Parse one raw stored value into unique non-empty tag ids.
 * @param raw - the stored JSON text, or null when nothing was saved.
 * @returns the pinned tag ids; malformed values read as empty.
 */
export function parsePinnedTagIds(raw: string | null): readonly string[] {
  if (raw === null) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const ids = parsed.filter((item): item is string => typeof item === 'string' && item !== '')
    return [...new Set(ids)]
  } catch {
    return []
  }
}

/**
 * Load the pinned tag ids from one storage.
 * @param storage - the storage to read; defaults to browser localStorage.
 * @returns the pinned tag ids, or an empty list when unreadable.
 */
export function loadPinnedTagIds(storage: Storage | null = defaultStorage()): readonly string[] {
  if (storage === null) return []
  try {
    return parsePinnedTagIds(storage.getItem(PINNED_TAGS_KEY))
  } catch {
    return []
  }
}

/**
 * Save the pinned tag ids to one storage.
 * @param ids - the pinned tag ids to persist.
 * @param storage - the storage to write; defaults to browser localStorage.
 */
export function savePinnedTagIds(
  ids: readonly string[],
  storage: Storage | null = defaultStorage(),
): void {
  if (storage === null) return
  try {
    storage.setItem(PINNED_TAGS_KEY, JSON.stringify([...new Set(ids)]))
  } catch {
    // Storage can be full or blocked; the panel keeps the session-local state.
  }
}

/** Parse a unique string list, or return null when the value is not a string array. */
function parseStringList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null
  if (!value.every((item): item is string => typeof item === 'string')) return null
  return [...new Set(value.filter(item => item !== ''))]
}

/** Validate one stored recent document entry. */
function parseRecentDocument(value: unknown): RecentDocument | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const id = record['id']
  const title = record['title']
  const summary = record['summary']
  const openedAt = record['opened_at']
  const scrollTop = record['scroll_top']
  const layer = record['layer']
  const tags = parseStringList(record['tags'])
  const scopeTags = parseStringList(record['scope_tags'])
  if (typeof id !== 'string' || id === '') return null
  if (typeof title !== 'string' || title === '') return null
  if (typeof summary !== 'string') return null
  if (typeof openedAt !== 'string' || openedAt === '') return null
  if (typeof scrollTop !== 'number' || scrollTop < 0) return null
  if (typeof layer !== 'string' || !RECENT_LAYERS.includes(layer as RecentLayer)) return null
  if (tags === null || scopeTags === null) return null
  return {
    id,
    title,
    summary,
    tags,
    opened_at: openedAt,
    scroll_top: scrollTop,
    scope_tags: scopeTags,
    layer: layer as RecentLayer,
  }
}

/**
 * Parse stored recent documents, dropping malformed entries and repeated ids.
 * @param raw - the stored JSON text, or null when nothing was saved.
 * @returns the recent documents, most recent first, capped at the storage limit.
 */
export function parseRecentDocuments(raw: string | null): readonly RecentDocument[] {
  if (raw === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const entries: RecentDocument[] = []
  const seen = new Set<string>()
  for (const item of parsed) {
    const entry = parseRecentDocument(item)
    if (entry === null || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
    if (entries.length === MAX_RECENT_DOCUMENTS) break
  }
  return entries
}

/**
 * Load the recent documents from one storage.
 * @param storage - the storage to read; defaults to browser localStorage.
 * @returns the recent documents, or an empty list when unreadable.
 */
export function loadRecentDocuments(storage: Storage | null = defaultStorage()): readonly RecentDocument[] {
  if (storage === null) return []
  try {
    return parseRecentDocuments(storage.getItem(RECENT_DOCS_KEY))
  } catch {
    return []
  }
}

/**
 * Save the recent documents to one storage, capped at the storage limit.
 * @param docs - the recent documents, most recent first.
 * @param storage - the storage to write; defaults to browser localStorage.
 */
export function saveRecentDocuments(
  docs: readonly RecentDocument[],
  storage: Storage | null = defaultStorage(),
): void {
  if (storage === null) return
  try {
    storage.setItem(RECENT_DOCS_KEY, JSON.stringify(docs.slice(0, MAX_RECENT_DOCUMENTS)))
  } catch {
    // Storage can be full or blocked; the panel keeps the session-local state.
  }
}

/**
 * Put one document at the front of the recent list, replacing any earlier entry.
 * @param docs - the current recent documents.
 * @param entry - the document entry to record.
 * @returns the updated recent documents, capped at the storage limit.
 */
export function recordRecentDocument(
  docs: readonly RecentDocument[],
  entry: RecentDocument,
): readonly RecentDocument[] {
  return [entry, ...docs.filter(doc => doc.id !== entry.id)].slice(0, MAX_RECENT_DOCUMENTS)
}

/**
 * Update one document's reading position in the recent list.
 * @param docs - the current recent documents.
 * @param id - the opened document's stable id.
 * @param scrollTop - the reader pane's current scroll offset.
 * @returns the updated list with a non-negative offset.
 */
export function updateRecentScroll(
  docs: readonly RecentDocument[],
  id: string,
  scrollTop: number,
): readonly RecentDocument[] {
  const clamped = Math.max(0, scrollTop)
  return docs.map(doc => doc.id === id ? { ...doc, scroll_top: clamped } : doc)
}
