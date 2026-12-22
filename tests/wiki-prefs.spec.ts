// @vitest-environment jsdom
/** The client-only UI preference store for pinned tags, recent documents and reading positions. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_RECENT_DOCUMENTS,
  PINNED_TAGS_KEY,
  RECENT_DOCS_KEY,
  loadPinnedTagIds,
  loadRecentDocuments,
  parsePinnedTagIds,
  parseRecentDocuments,
  recordRecentDocument,
  savePinnedTagIds,
  saveRecentDocuments,
  updateRecentScroll,
  type RecentDocument,
} from '../src/client/wiki-prefs'

function memoryStorage(initial: Readonly<Record<string, string>> = {}): {
  readonly storage: Storage
  readonly writes: readonly { readonly key: string; readonly value: string }[]
} {
  const values = new Map(Object.entries(initial))
  const writes: { readonly key: string; readonly value: string }[] = []
  const storage: Storage = {
    get length() { return values.size },
    clear() { values.clear() },
    getItem(key) { return values.get(key) ?? null },
    key(index) { return [...values.keys()][index] ?? null },
    removeItem(key) { values.delete(key) },
    setItem(key, next) {
      values.set(key, next)
      writes.push({ key, value: next })
    },
  }
  return { storage, writes }
}

function throwingStorage(): Storage {
  return {
    get length(): number { throw new Error('denied') },
    clear() { throw new Error('denied') },
    getItem() { throw new Error('denied') },
    key() { throw new Error('denied') },
    removeItem() { throw new Error('denied') },
    setItem() { throw new Error('denied') },
  }
}

function recentEntry(over: Partial<RecentDocument> = {}): RecentDocument {
  return {
    id: 'kp_A',
    title: '创造性判断的三步法',
    summary: '判断显而易见需要三步法。',
    tags: ['tg_creative'],
    opened_at: '2026-12-22T08:00:00.000Z',
    scroll_top: 120,
    scope_tags: ['tg_creative'],
    layer: 'available',
    ...over,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('the pinned tag preference store', () => {
  it('parses stored JSON and drops invalid or duplicate ids', () => {
    expect(parsePinnedTagIds(null)).toEqual([])
    expect(parsePinnedTagIds('not json')).toEqual([])
    expect(parsePinnedTagIds('{"ids":["tg_a"]}')).toEqual([])
    expect(parsePinnedTagIds('["tg_a", 2, "", "tg_b", "tg_a", null]')).toEqual(['tg_a', 'tg_b'])
  })

  it('loads and saves pinned ids through the provided storage', () => {
    const { storage, writes } = memoryStorage({ [PINNED_TAGS_KEY]: '["tg_old"]' })
    expect(loadPinnedTagIds(storage)).toEqual(['tg_old'])
    savePinnedTagIds(['tg_a', 'tg_a', 'tg_b'], storage)
    expect(writes).toEqual([{ key: PINNED_TAGS_KEY, value: '["tg_a","tg_b"]' }])
    expect(loadPinnedTagIds(storage)).toEqual(['tg_a', 'tg_b'])
    expect(loadPinnedTagIds(memoryStorage().storage)).toEqual([])
  })

  it('falls back quietly when storage is missing or throws', () => {
    const throwing = throwingStorage()
    expect(loadPinnedTagIds(throwing)).toEqual([])
    expect(() => { savePinnedTagIds(['tg_a'], throwing) }).not.toThrow()
    expect(loadPinnedTagIds(null)).toEqual([])
    expect(() => { savePinnedTagIds(['tg_a'], null) }).not.toThrow()
  })

  it('uses browser localStorage by default and tolerates a missing or blocked window', () => {
    expect(loadPinnedTagIds()).toEqual([])
    savePinnedTagIds(['tg_browser', 'tg_browser'])
    expect(window.localStorage.getItem(PINNED_TAGS_KEY)).toBe('["tg_browser"]')
    expect(loadPinnedTagIds()).toEqual(['tg_browser'])
    window.localStorage.removeItem(PINNED_TAGS_KEY)

    vi.stubGlobal('window', undefined)
    expect(loadPinnedTagIds()).toEqual([])
    expect(() => { savePinnedTagIds(['tg_a']) }).not.toThrow()

    vi.stubGlobal('window', { get localStorage(): Storage { throw new Error('blocked') } })
    expect(loadPinnedTagIds()).toEqual([])
    expect(() => { savePinnedTagIds(['tg_a']) }).not.toThrow()
  })
})

describe('the recent document and reading position preference store', () => {
  it('parses recent documents and drops malformed entries or duplicate ids', () => {
    expect(parseRecentDocuments(null)).toEqual([])
    expect(parseRecentDocuments('not json')).toEqual([])
    expect(parseRecentDocuments('{"recent":[]}')).toEqual([])
    const valid = recentEntry()
    const malformed: unknown[] = [
      null,
      'text',
      [],
      {},
      { ...valid, id: 1 },
      { ...valid, id: '' },
      { ...valid, title: 2 },
      { ...valid, title: '' },
      { ...valid, summary: 2 },
      { ...valid, opened_at: 2 },
      { ...valid, opened_at: '' },
      { ...valid, scroll_top: '120' },
      { ...valid, scroll_top: -1 },
      { ...valid, layer: 1 },
      { ...valid, layer: 'other' },
      { ...valid, tags: 'tg' },
      { ...valid, tags: ['tg_a', 2] },
      { ...valid, scope_tags: 'tg' },
      { ...valid, scope_tags: [1] },
    ]
    const stored = JSON.stringify([
      ...malformed,
      valid,
      recentEntry({
        id: 'kp_B',
        title: '答复策略',
        tags: ['tg_reply', 'tg_reply', ''],
        scope_tags: [],
      }),
      recentEntry({ id: 'kp_A', title: '重复条目' }),
    ])
    expect(parseRecentDocuments(stored)).toEqual([
      valid,
      recentEntry({
        id: 'kp_B',
        title: '答复策略',
        tags: ['tg_reply'],
        scope_tags: [],
      }),
    ])
  })

  it('caps the stored and parsed recent documents', () => {
    const many = Array.from(
      { length: MAX_RECENT_DOCUMENTS + 2 },
      (_, index) => recentEntry({ id: `kp_${String(index)}` }),
    )
    const parsed = parseRecentDocuments(JSON.stringify(many))
    expect(parsed).toHaveLength(MAX_RECENT_DOCUMENTS)
    expect(parsed[0]?.id).toBe('kp_0')

    const { storage, writes } = memoryStorage()
    saveRecentDocuments(many, storage)
    expect(writes[0]?.value).toBe(JSON.stringify(many.slice(0, MAX_RECENT_DOCUMENTS)))
    expect(loadRecentDocuments(storage)).toEqual(many.slice(0, MAX_RECENT_DOCUMENTS))
  })

  it('records one document at the front and updates reading positions', () => {
    const first = recentEntry({ id: 'kp_A' })
    const second = recentEntry({ id: 'kp_B' })
    const third = recentEntry({ id: 'kp_C' })
    expect(recordRecentDocument([first, second], third)).toEqual([third, first, second])
    expect(recordRecentDocument([first, second], recentEntry({ id: 'kp_A', title: '新标题' }))).toEqual([
      recentEntry({ id: 'kp_A', title: '新标题' }),
      second,
    ])

    const capped = Array.from(
      { length: MAX_RECENT_DOCUMENTS },
      (_, index) => recentEntry({ id: `kp_${String(index)}` }),
    )
    const overflow = recordRecentDocument(capped, recentEntry({ id: 'kp_new' }))
    expect(overflow).toHaveLength(MAX_RECENT_DOCUMENTS)
    expect(overflow[0]?.id).toBe('kp_new')
    expect(overflow.at(-1)?.id).toBe('kp_10')

    expect(updateRecentScroll([first, second], 'kp_B', 320)).toEqual([
      first,
      { ...second, scroll_top: 320 },
    ])
    expect(updateRecentScroll([first], 'kp_B', 320)).toEqual([first])
    expect(updateRecentScroll([first], 'kp_A', -20)[0]?.scroll_top).toBe(0)
  })

  it('loads and saves recent documents through storage and falls back quietly', () => {
    const { storage, writes } = memoryStorage({ [RECENT_DOCS_KEY]: 'not json' })
    expect(loadRecentDocuments(storage)).toEqual([])
    const entry = recentEntry()
    saveRecentDocuments([entry], storage)
    expect(writes).toEqual([{ key: RECENT_DOCS_KEY, value: JSON.stringify([entry]) }])
    expect(loadRecentDocuments(storage)).toEqual([entry])
    expect(loadRecentDocuments(null)).toEqual([])
    expect(() => { saveRecentDocuments([entry], null) }).not.toThrow()
    const throwing = throwingStorage()
    expect(loadRecentDocuments(throwing)).toEqual([])
    expect(() => { saveRecentDocuments([entry], throwing) }).not.toThrow()
  })

  it('uses browser localStorage by default and tolerates a missing or blocked window', () => {
    expect(loadRecentDocuments()).toEqual([])
    saveRecentDocuments([recentEntry()])
    expect(window.localStorage.getItem(RECENT_DOCS_KEY)).toContain('"id":"kp_A"')
    expect(loadRecentDocuments()[0]?.id).toBe('kp_A')
    window.localStorage.removeItem(RECENT_DOCS_KEY)

    vi.stubGlobal('window', undefined)
    expect(loadRecentDocuments()).toEqual([])
    expect(() => { saveRecentDocuments([recentEntry()]) }).not.toThrow()

    vi.stubGlobal('window', { get localStorage(): Storage { throw new Error('blocked') } })
    expect(loadRecentDocuments()).toEqual([])
    expect(() => { saveRecentDocuments([recentEntry()]) }).not.toThrow()
  })
})
