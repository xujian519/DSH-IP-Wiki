/** Semantic near-duplicate hints: local embedding comparison and graceful degradation. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import type { SourceManifestRecord } from '../src/host/data-model'
import { cosine, resolveEmbeddingPlan, type EmbeddingConfig } from '../src/host/embeddings'
import { fileSha256 } from '../src/host/record-runtime'
import {
  MAX_INBOX_MATERIAL_BYTES,
  WikiInboxError,
  importWikiInboxMaterial,
  listRawSourceTexts,
  type WikiInboxMaterialRequest,
} from '../src/host/wiki-inbox'
import {
  INBOX_NEAR_DUPLICATE_COSINE,
  INBOX_NEAR_DUPLICATE_LIMIT,
  createInboxNeighborService,
} from '../src/host/wiki-inbox-neighbors'
import type { Fetcher } from '../src/shared/wire'

let root = ''
let keyDir = ''
let keyFile = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-neighbors-'))
  keyDir = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-neighbors-key-'))
  keyFile = join(keyDir, 'config.json')
  await writeFile(keyFile, JSON.stringify({ apiKey: 'secret' }))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(keyDir, { recursive: true, force: true })
})

function material(title: string, text: string): WikiInboxMaterialRequest {
  return {
    title,
    source_type: 'article',
    confidentiality: 'internal',
    text,
    origin: { kind: 'clip' },
    captured_at: '2026-12-22T16:00:00+08:00',
  }
}

function planFor(overrides: EmbeddingConfig = {}) {
  return resolveEmbeddingPlan({ baseUrl: 'http://127.0.0.1:9999', apiKeyFile: keyFile, ...overrides })
}

function manifestFor(sourceId: string, title: string, bytes: number, sha256: string): SourceManifestRecord {
  return {
    schema_version: 1,
    id: sourceId,
    source_type: 'note',
    title,
    captured_at: '2026-12-22T08:00:00.000Z',
    confidentiality: 'internal',
    origin: { kind: 'clip' },
    files: [{
      asset_id: `as_${sourceId.slice('src_'.length)}`,
      path: `sources/${sourceId}/assets/original.txt`,
      media_type: 'text/plain',
      bytes,
      sha256,
    }],
  }
}

async function writeFileAt(relativePath: string, content: string | Buffer): Promise<void> {
  const path = join(root, ...relativePath.split('/'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function writeRawSource(sourceId: string, title: string, text: string): Promise<void> {
  const bytes = Buffer.from(text, 'utf8')
  const manifest = manifestFor(sourceId, title, bytes.byteLength, fileSha256(bytes))
  await writeFileAt(`Raw/sources/${sourceId}/source.yaml`, stringifyYaml(manifest))
  await writeFileAt(`Raw/sources/${sourceId}/assets/original.txt`, bytes)
}

function endpoint(answer: (texts: readonly string[], call: number) => unknown): {
  readonly fetchImpl: Fetcher
  readonly calls: string[][]
} {
  const calls: string[][] = []
  const fetchImpl: Fetcher = async (_url, init) => {
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
    const texts = Array.isArray(body['input']) ? body['input'].map(String) : []
    calls.push(texts)
    const result = answer(texts, calls.length)
    if (result instanceof Error) throw result
    if (result === 'http-error') {
      return { ok: false, status: 500, json: async () => ({ error: 'boom' }) }
    }
    return { ok: true, status: 200, json: async () => result }
  }
  return { fetchImpl, calls }
}

function markerVector(text: string): number[] {
  if (text.includes('乙改写')) return [0.96, 0.28]
  if (text.includes('甲类')) return [1, 0]
  if (text.includes('无关')) return [0, 1]
  return [0.7, 0.7]
}

function markerAnswer(texts: readonly string[]): unknown {
  return { data: texts.map(text => ({ embedding: markerVector(text) })) }
}

describe('the inbox near-duplicate check', () => {
  it('reports near-duplicate Raw sources with scores and inbox links, and caches vectors', async () => {
    const first = await importWikiInboxMaterial(root, material('材料甲', '甲类技术方案的侵权判断。'))
    const similar = await importWikiInboxMaterial(root, material('材料乙', '乙改写：甲类技术方案的侵权判断。'))
    const duplicate = await importWikiInboxMaterial(root, material('材料乙副本', '乙改写：甲类技术方案的侵权判断。'))
    await importWikiInboxMaterial(root, material('材料丙', '无关的许可合同条款。'))
    await writeRawSource('src_migD', '迁移来源', '乙改写：迁移来源的侵权判断。')
    const stub = endpoint(markerAnswer)
    const service = createInboxNeighborService({ plan: planFor(), fetchImpl: stub.fetchImpl })

    const result = await service.check(root, first.id)
    expect(result).toMatchObject({ available: true, reason: '', threshold: INBOX_NEAR_DUPLICATE_COSINE })
    const expected = cosine([1, 0], [0.96, 0.28])
    expect(result?.candidates).toHaveLength(2)
    expect(result?.candidates[0]).toMatchObject({
      source_id: similar.source_id,
      title: '材料乙',
      score: expected,
    })
    expect(new Set(result?.candidates[0]?.inbox_item_ids)).toEqual(new Set([similar.id, duplicate.id]))
    expect(result?.candidates[1]).toMatchObject({
      source_id: 'src_migD',
      title: '迁移来源',
      inbox_item_ids: [],
    })
    expect(stub.calls).toHaveLength(2)
    expect(stub.calls[0]).toEqual(['材料甲\n甲类技术方案的侵权判断。'])
    expect(stub.calls[1]).toHaveLength(3)
    expect(new Set(stub.calls[1])).toEqual(new Set([
      '材料乙\n乙改写：甲类技术方案的侵权判断。',
      '材料丙\n无关的许可合同条款。',
      '迁移来源\n乙改写：迁移来源的侵权判断。',
    ]))

    const second = await service.check(root, similar.id)
    expect(stub.calls).toHaveLength(2)
    expect(second?.candidates.map(candidate => candidate.source_id)).toEqual(['src_migD', first.source_id])
    expect(second?.candidates[0]?.score).toBeCloseTo(1, 6)
    expect(second?.candidates[1]).toMatchObject({ title: '材料甲', inbox_item_ids: [first.id] })
  })

  it('applies threshold and limit overrides after sorting ties by source id', async () => {
    const target = await importWikiInboxMaterial(root, material('目标', '甲类技术方案。'))
    await writeRawSource('src_zzz', '候选二', '甲类技术方案。')
    await writeRawSource('src_aaa', '候选一', '甲类技术方案。')
    await writeRawSource('src_mmm', '低相似', '低相似正文。')
    const stub = endpoint(texts => ({
      data: texts.map(text => ({ embedding: text.includes('低相似') ? [0, 1] : [1, 0] })),
    }))
    const filtered = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: stub.fetchImpl,
      threshold: 0.99,
    }).check(root, target.id)
    expect(filtered?.threshold).toBe(0.99)
    expect(filtered?.candidates.map(candidate => candidate.source_id)).toEqual(['src_aaa', 'src_zzz'])
    const limited = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: stub.fetchImpl,
      limit: 1,
    }).check(root, target.id)
    expect(limited?.candidates.map(candidate => candidate.source_id)).toEqual(['src_aaa'])
  })

  it('caps candidates at the default limit', async () => {
    const target = await importWikiInboxMaterial(root, material('目标', '甲类技术方案。'))
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      await writeRawSource(`src_cap${name}`, `候选${name}`, '甲类技术方案。')
    }
    const stub = endpoint(texts => ({ data: texts.map(() => ({ embedding: [1, 0] })) }))
    const result = await createInboxNeighborService({ plan: planFor(), fetchImpl: stub.fetchImpl }).check(root, target.id)
    expect(result?.candidates).toHaveLength(INBOX_NEAR_DUPLICATE_LIMIT)
  })

  it('embeds only the leading characters of a material', async () => {
    const longText = `甲类${'长'.repeat(1300)}`
    const target = await importWikiInboxMaterial(root, material('长材料', longText))
    const other = await importWikiInboxMaterial(root, material('另一材料', '甲类短正文。'))
    const stub = endpoint(texts => ({ data: texts.map(() => ({ embedding: [1, 0] })) }))
    const result = await createInboxNeighborService({ plan: planFor(), fetchImpl: stub.fetchImpl }).check(root, target.id)
    expect(stub.calls[0]?.[0]).toHaveLength(1200)
    expect(stub.calls[0]?.[0]).toBe(`长材料\n${longText}`.slice(0, 1200))
    expect(result?.candidates.map(candidate => candidate.source_id)).toEqual([other.source_id])
  })

  it('keeps only the candidates the endpoint answered for', async () => {
    const target = await importWikiInboxMaterial(root, material('目标', '甲类正文。'))
    await writeRawSource('src_aaa', '候选一', '甲类候选一。')
    await writeRawSource('src_zzz', '候选二', '甲类候选二。')
    const stub = endpoint((texts, call) => (
      call === 1
        ? { data: [{ embedding: [1, 0] }] }
        : { data: texts.slice(0, 1).map(() => ({ embedding: [1, 0] })) }
    ))
    const result = await createInboxNeighborService({ plan: planFor(), fetchImpl: stub.fetchImpl }).check(root, target.id)
    expect(result?.available).toBe(true)
    expect(result?.candidates.map(candidate => candidate.source_id)).toEqual(['src_aaa'])
  })

  it('reports why semantic checks are unavailable without calling the endpoint', async () => {
    const target = await importWikiInboxMaterial(root, material('材料', '正文。'))
    const stub = endpoint(markerAnswer)
    const disabled = await createInboxNeighborService({
      plan: resolveEmbeddingPlan(undefined),
      fetchImpl: stub.fetchImpl,
    }).check(root, target.id)
    expect(disabled).toEqual({
      available: false,
      reason: '未配置 embedding（config.embedding 缺失）',
      threshold: INBOX_NEAR_DUPLICATE_COSINE,
      candidates: [],
    })
    const missingKey = join(keyDir, 'missing.json')
    const noKey = await createInboxNeighborService({
      plan: resolveEmbeddingPlan({ apiKeyFile: missingKey }),
      fetchImpl: stub.fetchImpl,
    }).check(root, target.id)
    expect(noKey).toEqual({
      available: false,
      reason: `未读到本地 API key：${missingKey}`,
      threshold: INBOX_NEAR_DUPLICATE_COSINE,
      candidates: [],
    })
    expect(stub.calls).toHaveLength(0)
  })

  it('degrades cleanly when embedding answers fail or run short', async () => {
    const target = await importWikiInboxMaterial(root, material('材料', '甲类正文。'))
    await importWikiInboxMaterial(root, material('其他', '乙改写：甲类正文。'))
    const failing = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: endpoint(() => 'http-error').fetchImpl,
    }).check(root, target.id)
    expect(failing).toMatchObject({ available: false, candidates: [] })
    expect(failing?.reason).toContain('嵌入调用失败：')
    expect(failing?.reason).toContain('/v1/embeddings answered HTTP 500')
    const thrown = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: endpoint(() => new Error('连接被拒绝')).fetchImpl,
    }).check(root, target.id)
    expect(thrown?.reason).toBe('嵌入调用失败：连接被拒绝')
    const nonError = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: endpoint(() => { throw 'raw failure' }).fetchImpl,
    }).check(root, target.id)
    expect(nonError?.reason).toBe('嵌入调用失败：raw failure')
    const malformed = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: endpoint(() => ({ data: 'nope' })).fetchImpl,
    }).check(root, target.id)
    expect(malformed?.reason).toBe('嵌入调用失败：dsh-ip-wiki: /v1/embeddings answered without a data list')
    const empty = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: endpoint(() => ({ data: [] })).fetchImpl,
    }).check(root, target.id)
    expect(empty).toMatchObject({ available: false, reason: '嵌入服务没有返回查询向量', candidates: [] })
    const candidateFails = await createInboxNeighborService({
      plan: planFor(),
      fetchImpl: endpoint((texts, call) => (call === 1 ? markerAnswer(texts) : 'http-error')).fetchImpl,
    }).check(root, target.id)
    expect(candidateFails).toMatchObject({ available: false, candidates: [] })
    expect(candidateFails?.reason).toContain('/v1/embeddings answered HTTP 500')
  })

  it('returns undefined for an absent inbox item and rejects a corrupt record', async () => {
    const stub = endpoint(markerAnswer)
    const service = createInboxNeighborService({ plan: planFor(), fetchImpl: stub.fetchImpl })
    expect(await service.check(root, 'inb_short')).toBeUndefined()
    expect(await service.check(root, 'inb_00000000000000000000000000000000')).toBeUndefined()
    const corrupt = 'inb_0123456789abcdef0123456789abcdef'
    await writeFileAt(`.dsh-ip-wiki/inbox/${corrupt}.json`, '{broken')
    await expect(service.check(root, corrupt)).rejects.toThrow(WikiInboxError)
    expect(stub.calls).toHaveLength(0)
  })
})

describe('listRawSourceTexts', () => {
  it('lists readable Raw source texts and skips unusable sources', async () => {
    await writeRawSource('src_ok', '可用来源', '可用正文。')
    await mkdir(join(root, 'Raw', 'sources', 'src_nomanifest'), { recursive: true })
    await writeFileAt('Raw/sources/src_corrupt/source.yaml', 'schema_version: 1\nid: src_corrupt\n')
    const large = manifestFor('src_large', '超大来源', MAX_INBOX_MATERIAL_BYTES + 1, fileSha256('x'))
    await writeFileAt('Raw/sources/src_large/source.yaml', stringifyYaml(large))
    const missing = manifestFor('src_missing', '缺失来源', 3, fileSha256('abc'))
    await writeFileAt('Raw/sources/src_missing/source.yaml', stringifyYaml(missing))
    const shortBytes = Buffer.from('ab', 'utf8')
    const short = manifestFor('src_short', '长度不符', 3, fileSha256(shortBytes))
    await writeFileAt('Raw/sources/src_short/source.yaml', stringifyYaml(short))
    await writeFileAt('Raw/sources/src_short/assets/original.txt', shortBytes)
    const wrongHash = manifestFor('src_hash', '哈希不符', 3, fileSha256('abd'))
    await writeFileAt('Raw/sources/src_hash/source.yaml', stringifyYaml(wrongHash))
    await writeFileAt('Raw/sources/src_hash/assets/original.txt', 'abc')
    const binaryBytes = Buffer.from([0x61, 0x00, 0x62])
    const binary = manifestFor('src_binary', '二进制来源', binaryBytes.byteLength, fileSha256(binaryBytes))
    await writeFileAt('Raw/sources/src_binary/source.yaml', stringifyYaml(binary))
    await writeFileAt('Raw/sources/src_binary/assets/original.txt', binaryBytes)

    expect(await listRawSourceTexts(root)).toEqual([{
      source_id: 'src_ok',
      title: '可用来源',
      sha256: fileSha256('可用正文。'),
      text: '可用正文。',
    }])
  })
})
