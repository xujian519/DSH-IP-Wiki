/**
 * Semantic near-duplicate hints for material inbox items.
 *
 * Exact duplicate detection compares content hashes. This check embeds one
 * material and every other readable Raw source with the same local embedding
 * endpoint the card search uses, then reports sources whose cosine similarity
 * reaches a conservative threshold. It is best effort: when embedding is not
 * configured, the key file is missing, or the endpoint fails, the result says
 * so and carries no candidates instead of failing the request. Nothing is
 * written to the library; vectors stay in process memory.
 * @module dsh-ip-wiki/host/wiki-inbox-neighbors
 */
import type { Fetcher } from '../shared/wire'
import { createEmbedder, cosine, readApiKey, type Embedder, type EmbeddingPlan } from './embeddings'
import { listRawSourceTexts, listWikiInboxItems, readWikiInboxItem } from './wiki-inbox'

/** Default cosine at or above which another Raw source is reported as a near duplicate. */
export const INBOX_NEAR_DUPLICATE_COSINE = 0.9

/** Greatest number of near-duplicate sources one check reports. */
export const INBOX_NEAR_DUPLICATE_LIMIT = 5

/** How many characters of a material the embedding model sees. */
const EMBED_CHARS = 1200

/** How many texts one embedding request carries, matching the card search batch. */
const EMBED_BATCH = 32

/** One Raw source that reached the similarity threshold. */
export interface WikiInboxNeighbor {
  readonly source_id: string
  readonly title: string
  readonly score: number
  readonly inbox_item_ids: readonly string[]
}

/** Result of one semantic near-duplicate check. */
export interface WikiInboxNeighbors {
  readonly available: boolean
  readonly reason: string
  readonly threshold: number
  readonly candidates: readonly WikiInboxNeighbor[]
}

/** Settings for the near-duplicate service. */
export interface InboxNeighborDeps {
  readonly plan: EmbeddingPlan
  readonly fetchImpl: Fetcher
  readonly threshold?: number
  readonly limit?: number
}

/** The near-duplicate checker the route calls. */
export interface InboxNeighborService {
  /**
   * Compare one inbox item against the other Raw sources.
   * @param root - library root.
   * @param id - the inbox item id.
   * @returns the check result, or `undefined` when the inbox item is absent.
   */
  check(root: string, id: string): Promise<WikiInboxNeighbors | undefined>
}

function embedText(title: string, text: string): string {
  const joined = `${title}\n${text}`
  return joined.length <= EMBED_CHARS ? joined : joined.slice(0, EMBED_CHARS)
}

function vectorKey(sourceId: string, sha256: string): string {
  return `${sourceId}|${sha256}`
}

function failureText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Build the near-duplicate checker for one library.
 * @param deps - the resolved embedding plan, fetch implementation and optional overrides.
 * @returns the service.
 */
export function createInboxNeighborService(deps: InboxNeighborDeps): InboxNeighborService {
  const threshold = deps.threshold ?? INBOX_NEAR_DUPLICATE_COSINE
  const limit = deps.limit ?? INBOX_NEAR_DUPLICATE_LIMIT
  const vectors = new Map<string, number[]>()
  let resolved: { readonly embedder: Embedder } | { readonly reason: string } | undefined

  async function embedderFor(): Promise<{ readonly embedder: Embedder } | { readonly reason: string }> {
    if (resolved !== undefined) return resolved
    if (!deps.plan.enabled) {
      resolved = { reason: deps.plan.reason }
      return resolved
    }
    const apiKey = await readApiKey(deps.plan.apiKeyFile)
    resolved = apiKey === undefined
      ? { reason: `未读到本地 API key：${deps.plan.apiKeyFile}` }
      : { embedder: createEmbedder(deps.plan, apiKey, deps.fetchImpl) }
    return resolved
  }

  return {
    async check(root, id) {
      const detail = await readWikiInboxItem(root, id)
      if (detail === undefined) return undefined
      const unavailable = (reason: string): WikiInboxNeighbors => ({
        available: false,
        reason,
        threshold,
        candidates: [],
      })
      const state = await embedderFor()
      if (!('embedder' in state)) return unavailable(state.reason)

      const targetKey = vectorKey(detail.item.source_id, detail.item.content_sha256)
      let targetVector = vectors.get(targetKey)
      if (targetVector === undefined) {
        try {
          const embedded = await state.embedder.embed([embedText(detail.item.title, detail.content)])
          targetVector = embedded[0]
          if (targetVector === undefined) return unavailable('嵌入服务没有返回查询向量')
          vectors.set(targetKey, targetVector)
        } catch (cause) {
          return unavailable(`嵌入调用失败：${failureText(cause)}`)
        }
      }

      const others = (await listRawSourceTexts(root))
        .filter(source => source.source_id !== detail.item.source_id)
      const missing = others.filter(source => !vectors.has(vectorKey(source.source_id, source.sha256)))
      try {
        for (let start = 0; start < missing.length; start += EMBED_BATCH) {
          const batch = missing.slice(start, start + EMBED_BATCH)
          const embedded = await state.embedder.embed(batch.map(source => embedText(source.title, source.text)))
          for (const [index, source] of batch.entries()) {
            const vector = embedded[index]
            if (vector === undefined) break
            vectors.set(vectorKey(source.source_id, source.sha256), vector)
          }
        }
      } catch (cause) {
        return unavailable(`嵌入调用失败：${failureText(cause)}`)
      }

      const inboxBySource = new Map<string, string[]>()
      for (const item of await listWikiInboxItems(root)) {
        const ids = inboxBySource.get(item.source_id)
        if (ids === undefined) inboxBySource.set(item.source_id, [item.id])
        else ids.push(item.id)
      }
      const candidates: WikiInboxNeighbor[] = []
      for (const source of others) {
        const vector = vectors.get(vectorKey(source.source_id, source.sha256))
        if (vector === undefined) continue
        const score = cosine(targetVector, vector)
        if (score < threshold) continue
        candidates.push({
          source_id: source.source_id,
          title: source.title,
          score,
          inbox_item_ids: inboxBySource.get(source.source_id) ?? [],
        })
      }
      candidates.sort((left, right) => (
        right.score - left.score || left.source_id.localeCompare(right.source_id)
      ))
      return { available: true, reason: '', threshold, candidates: candidates.slice(0, limit) }
    },
  }
}
