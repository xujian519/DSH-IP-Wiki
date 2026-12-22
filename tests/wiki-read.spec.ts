/**
 * The v1 read views: real disk bodies, tag counts, scoped lists with tag
 * intersection, full-text search that keeps candidates separate, and computed
 * reverse relations.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  EvidenceRecord,
  KnowledgePageRecord,
  ModelSnapshot,
  SourceManifestRecord,
  SourceSummaryRecord,
  TagCatalogRecord,
} from '../src/host/data-model'
import {
  listWikiDocuments,
  readWikiDocument,
  readWikiLibrary,
  searchWikiDocuments,
  wikiRelations,
  wikiTagCenter,
  wikiTagSummaries,
  type WikiLibrary,
} from '../src/host/wiki-read'
import { fileSha256 } from '../src/host/record-runtime'

const fixtureRoot = process.cwd()
const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function fixture<T>(name: string): T {
  return parseYaml(readFileSync(join(fixtureRoot, 'tests/fixtures/data-model', name), 'utf8')) as T
}

function document(metadata: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(metadata)}---\n${body}`
}

async function write(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

const RAW_ASSET = 'sample judgment asset\n'
const RAW_EXTRACTED_TEXT = [
  '确定最接近的现有技术后，应当依据区别特征在要求保护的发明中所能达到的技术效果，重新确定发明实际解决的技术问题。',
  '判断要求保护的技术方案是否显而易见，需要把要求保护的技术方案与最接近的现有技术进行比较。',
].join('\n')

const CATALOG: TagCatalogRecord = {
  schema_version: 1,
  tags: [
    { id: 'tg_creative', label: '创造性', aliases: ['创造性判断'], status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
    { id: 'tg_method', label: '方法', status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
    { id: 'tg_other', label: '其他', status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
    { id: 'tg_old', label: '旧标签', status: 'merged', merged_into: 'tg_creative', merged_at: '2026-12-22T18:10:00+08:00' },
  ],
}

function pageBase(overrides: Partial<KnowledgePageRecord>): KnowledgePageRecord {
  return {
    ...fixture<KnowledgePageRecord>('knowledge-page.yaml'),
    relations: [],
    tags: ['tg_creative'],
    ...overrides,
  }
}

async function setupWiki(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-read-'))
  temporaryRoots.push(root)
  const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
  const summary = fixture<SourceSummaryRecord>('source-summary.yaml')
  await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
  await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
  await write(root, 'Raw/sources/src_01JABC/extracted/page-text.txt', RAW_EXTRACTED_TEXT)
  await write(root, 'Wiki/tags.yaml', stringifyYaml(CATALOG))

  const pages: KnowledgePageRecord[] = [
    pageBase({
      id: 'kp_01JABC',
      title: '创造性判断',
      aliases: ['创造性三步法'],
      tags: ['tg_creative', 'tg_method'],
      updated_at: '2026-12-22T16:50:00+08:00',
    }),
    pageBase({
      id: 'kp_01JOTHER',
      title: '技术启示',
      aliases: [],
      updated_at: '2026-12-22T16:40:00+08:00',
      relations: [{ id: 'rel_BACK', type: 'limits', target_id: 'kp_01JABC', rationale: '反向关系' }],
    }),
    pageBase({
      id: 'kp_01JTIE',
      title: '另一页',
      aliases: [],
      tags: ['tg_other'],
      updated_at: '2026-12-22T16:40:00+08:00',
    }),
    pageBase({
      id: 'kp_01JNOTAG',
      title: '无标签页',
      aliases: [],
      updated_at: '2026-12-22T16:30:00+08:00',
    }),
    pageBase({
      id: 'kp_01JDRAFT',
      title: '技术启示草稿',
      aliases: [],
      status: 'draft',
      updated_at: '2026-12-22T17:00:00+08:00',
    }),
    pageBase({
      id: 'kp_01JNR',
      title: '待复核页',
      aliases: [],
      status: 'needs_review',
      updated_at: '2026-12-22T16:10:00+08:00',
    }),
  ]
  const tagless = pages[3]
  if (tagless !== undefined) delete tagless.tags

  const bodies: Record<string, string> = {
    kp_01JABC: '\n# 创造性判断\n\n## 当前认识\n\n判断显而易见需要依次核对三步法。\n',
    kp_01JOTHER: '\n# 技术启示\n\n技术启示是第二步。\n',
    kp_01JTIE: '\n# 另一页\n\n另一份可用知识。\n',
    kp_01JNOTAG: '\n\n# 只有标题\n',
    kp_01JDRAFT: '\n# 技术启示草稿\n\n三步法的草稿记录。\n',
    kp_01JNR: '\n# 待复核\n\n三步法待复核。\n',
  }
  for (const page of pages) {
    await write(root, `Wiki/pages/${page.id}.md`, document(page as unknown as Record<string, unknown>, bodies[page.id] ?? ''))
  }
  const summaryRecord = {
    ...summary,
    updated_at: '2026-12-22T16:20:00+08:00',
    tags: ['tg_creative'],
  }
  await write(
    root,
    'Wiki/sources/ss_01JABC.md',
    document(summaryRecord as unknown as Record<string, unknown>, '\n# 来源摘要\n\n三步法的来源整理。\n'),
  )
  return root
}

describe('reading the v1 Wiki library', () => {
  it('returns the snapshot and every page or summary body from disk', async () => {
    const root = await setupWiki()
    const library = await readWikiLibrary(root)
    expect(library.snapshot.knowledgePages).toHaveLength(6)
    expect(library.snapshot.sourceSummaries).toHaveLength(1)
    const documentById = new Map(library.documents.map(item => [item.record.id, item]))
    expect(documentById.get('kp_01JABC')?.body).toContain('判断显而易见需要依次核对三步法。')
    expect(documentById.get('ss_01JABC')?.body).toContain('三步法的来源整理。')
    expect(documentById.get('kp_01JABC')?.record.status).toBe('available')
  })

  it('derives needs_review in both the snapshot and its document when Raw is tampered', async () => {
    const root = await setupWiki()
    await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', 'tampered')
    const degraded = await readWikiLibrary(root)
    expect(degraded.snapshot.knowledgePages.find(page => page.id === 'kp_01JABC')?.status).toBe('needs_review')
    expect(degraded.snapshot.sourceSummaries[0]?.status).toBe('needs_review')
    expect(degraded.documents.find(item => item.record.id === 'kp_01JABC')?.record.status).toBe('needs_review')
    expect(degraded.documents.find(item => item.record.id === 'kp_01JABC')?.body).toContain('三步法')

    await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
    const restored = await readWikiLibrary(root)
    expect(restored.snapshot.knowledgePages.find(page => page.id === 'kp_01JABC')?.status).toBe('available')
  })

  it('derives needs_review when a web_anchor fails against the saved HTML snapshot and recovers when fixed', async () => {
    const root = await setupWiki()
    const quote = '确定最接近的现有技术后，应当依据区别特征在要求保护的发明中所能达到的技术效果，重新确定发明实际解决的技术问题。'
    const manifest = fixture<SourceManifestRecord>('source-manifest.yaml')
    const pageRecord = pageBase({
      id: 'kp_01JABC',
      title: '创造性判断',
      aliases: ['创造性三步法'],
      tags: ['tg_creative', 'tg_method'],
      updated_at: '2026-12-22T16:50:00+08:00',
    })
    const evidence = pageRecord.evidence[0] as EvidenceRecord
    evidence.locator = { web_anchor: '#quote-1' }
    await write(root, 'Wiki/pages/kp_01JABC.md', document(pageRecord as unknown as Record<string, unknown>, '\n# 创造性判断\n\n三步法。\n'))
    const withHtml = async (html: string): Promise<void> => {
      await write(root, 'Raw/sources/src_01JABC/assets/page.html', html)
      const files = manifest.files.filter(file => file.asset_id !== 'as_PAGE')
      files.push({
        asset_id: 'as_PAGE',
        path: 'sources/src_01JABC/assets/page.html',
        media_type: 'text/html',
        bytes: Buffer.byteLength(html),
        sha256: fileSha256(html),
      })
      await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml({ ...manifest, files }))
    }

    await withHtml(`<div id="outside">${quote}</div>`)
    const missingAnchor = await readWikiLibrary(root)
    expect(missingAnchor.snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.status).toBe('needs_review')
    expect(missingAnchor.documents.find(item => item.record.id === 'kp_01JABC')?.record.status).toBe('needs_review')
    expect(missingAnchor.snapshot.sourceSummaries[0]?.status).toBe('available')

    await withHtml(`<div id="quote-1"><p>${quote}</p></div>`)
    const restored = await readWikiLibrary(root)
    expect(restored.snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.status).toBe('available')
  })

  it('counts active tags by knowledge-page status in catalog order', async () => {
    const root = await setupWiki()
    const { snapshot } = await readWikiLibrary(root)
    const tags = wikiTagSummaries(snapshot)
    expect(tags.map(tag => tag.id)).toEqual(['tg_creative', 'tg_method', 'tg_other'])
    expect(tags[0]).toEqual({
      id: 'tg_creative',
      label: '创造性',
      aliases: ['创造性判断'],
      counts: { draft: 1, available: 2, needs_review: 1, superseded: 0, archived: 0 },
    })
    expect(tags[1]?.aliases).toEqual([])
    expect(tags[1]?.counts.available).toBe(1)
  })

  it('lists available knowledge pages by recent update, with tag intersection and layer scope', async () => {
    const root = await setupWiki()
    const library = await readWikiLibrary(root)
    const listed = listWikiDocuments(library)
    expect(listed.map(row => row.id)).toEqual(['kp_01JABC', 'kp_01JOTHER', 'kp_01JTIE', 'kp_01JNOTAG'])
    expect(listed[0]?.summary).toBe('判断显而易见需要依次核对三步法。')
    expect(listed[3]?.summary).toBe('')
    expect(listed[3]?.tags).toEqual([])

    const creative = listWikiDocuments(library, { tags: ['tg_creative'] })
    expect(creative.map(row => row.id)).toEqual(['kp_01JABC', 'kp_01JOTHER'])
    expect(listWikiDocuments(library, { tags: ['tg_creative', 'tg_method'] }).map(row => row.id)).toEqual(['kp_01JABC'])
    expect(listWikiDocuments(library, { tags: ['tg_missing'] })).toEqual([])
    expect(listWikiDocuments(library, { statuses: ['draft'] }).map(row => row.id)).toEqual(['kp_01JDRAFT'])
    expect(listWikiDocuments(library, { kinds: ['source_summary'] }).map(row => row.id)).toEqual(['ss_01JABC'])
  })
})

describe('searching the v1 Wiki library', () => {
  it('returns formal hits inside the tag scope and keeps candidates separate', async () => {
    const root = await setupWiki()
    const library = await readWikiLibrary(root)
    const result = searchWikiDocuments(library, '三步法', { tags: ['tg_creative'] })
    expect(result.hits.map(hit => hit.id)).toEqual(['kp_01JABC'])
    expect(result.hits[0]?.matched).toEqual(['alias', 'body'])
    expect(result.candidates.map(hit => hit.id)).toEqual(['kp_01JDRAFT', 'ss_01JABC', 'kp_01JNR'])
    expect(result.candidate_count).toBe(3)
    expect(result.scope).toEqual({ tags: ['tg_creative'], statuses: ['available'], kinds: ['knowledge_page'] })

    const methodOnly = searchWikiDocuments(library, '三步法', { tags: ['tg_method'] })
    expect(methodOnly.hits.map(hit => hit.id)).toEqual(['kp_01JABC'])
    expect(methodOnly.candidates).toEqual([])
    expect(methodOnly.candidate_count).toBe(0)

    const expanded = searchWikiDocuments(library, '三步法', { tags: ['tg_creative'], statuses: ['available', 'draft'] })
    expect(expanded.hits.map(hit => hit.id)).toEqual(['kp_01JABC', 'kp_01JDRAFT'])
    expect(expanded.candidates.map(hit => hit.id)).toEqual(['ss_01JABC', 'kp_01JNR'])
  })

  it('returns nothing for a blank query and reports the effective scope', async () => {
    const root = await setupWiki()
    const library = await readWikiLibrary(root)
    const result = searchWikiDocuments(library, '   ')
    expect(result).toEqual({
      query: '   ',
      scope: { tags: [], statuses: ['available'], kinds: ['knowledge_page'] },
      hits: [],
      candidates: [],
      candidate_count: 0,
    })
  })

  it('ranks exact titles and aliases first, then partial titles, then body and evidence', () => {
    const base = fixture<KnowledgePageRecord>('knowledge-page.yaml')
    function evidenceFor(quote: string): EvidenceRecord {
      return {
        id: 'ev_01JABC',
        source_id: 'src_01JABC',
        role: 'supports',
        quote,
        quote_sha256: 'sha256:x',
        locator: { page: 1, paragraph: 1 },
      }
    }
    function page(id: string, overrides: Partial<KnowledgePageRecord>): KnowledgePageRecord {
      return {
        ...base,
        id,
        evidence: [evidenceFor('没有关键词的引文。')],
        relations: [],
        tags: [],
        ...overrides,
      }
    }
    const docs = [
      {
        record: page('kp_EXACT', { title: '三步法', aliases: [] }),
        body: '\n# 主题\n\n没有关键词的正文。\n',
      },
      {
        record: page('kp_PARTIAL', { title: '三步法的步骤', aliases: [], updated_at: '2026-12-22T16:10:00+08:00' }),
        body: '\n# 主题\n\n没有关键词的正文。\n',
      },
      {
        record: page('kp_BODY', {
          title: '其他主题',
          aliases: [],
          updated_at: '2026-12-22T16:20:00+08:00',
        }),
        body: `\n${'前'.repeat(60)}三步法${'后'.repeat(100)}\n`,
      },
      {
        record: page('kp_EVIDENCE', {
          title: '证据页',
          aliases: [],
          updated_at: '2026-12-22T16:30:00+08:00',
          evidence: [evidenceFor(`${'引'.repeat(50)}三步法${'文'.repeat(100)}`)],
        }),
        body: '\n# 证据页\n\n没有关键词的正文。\n',
      },
      {
        record: page('kp_SHORT', { title: '短正文', aliases: [], updated_at: '2026-12-22T16:05:00+08:00' }),
        body: '\n三步法短正文\n',
      },
      {
        record: page('kp_ALIAS', { title: '别名页', aliases: ['创造性三步法'], updated_at: '2026-12-22T16:01:00+08:00' }),
        body: '\n没有关键词的正文。\n',
      },
      {
        record: page('kp_REGEX', { title: '符号页', aliases: [], updated_at: '2026-12-22T16:02:00+08:00' }),
        body: '\n括号（三步法）与符号 a.b。\n',
      },
    ]
    const snapshot = { sourceManifests: [], sourceSummaries: [], knowledgePages: docs.map(doc => doc.record), tagCatalog: { schema_version: 1 as const, tags: [] } }
    const library: WikiLibrary = { snapshot, documents: docs }

    const ranked = searchWikiDocuments(library, '三步法')
    expect(ranked.hits.map(hit => hit.id)).toEqual([
      'kp_EXACT', 'kp_PARTIAL', 'kp_ALIAS', 'kp_EVIDENCE', 'kp_BODY', 'kp_SHORT', 'kp_REGEX',
    ])
    expect(ranked.hits[0]?.snippet).toBe('')
    expect(ranked.hits[1]?.snippet).toBe('')
    expect(ranked.hits[3]?.snippet).toMatch(/^….*三步法.*…$/u)
    expect(ranked.hits[4]?.snippet).toMatch(/^….*三步法.*…$/u)
    expect(ranked.hits[5]?.snippet).toBe('三步法短正文')
    expect(ranked.hits[5]?.matched).toEqual(['body'])

    const exactAlias = searchWikiDocuments(library, '创造性三步法')
    expect(exactAlias.hits.map(hit => hit.id)).toEqual(['kp_ALIAS'])
    expect(exactAlias.hits[0]?.matched).toEqual(['alias'])
    expect(exactAlias.hits[0]?.snippet).toBe('')

    const literalDot = searchWikiDocuments(library, 'a.b')
    expect(literalDot.hits.map(hit => hit.id)).toEqual(['kp_REGEX'])
    expect(literalDot.hits[0]?.snippet).toBe('括号（三步法）与符号 a.b。')

    const limited = searchWikiDocuments(library, '三步法', { limit: 2 })
    expect(limited.hits.map(hit => hit.id)).toEqual(['kp_EXACT', 'kp_PARTIAL'])
  })

  it('requires every whitespace-separated term across fields', () => {
    const base = fixture<KnowledgePageRecord>('knowledge-page.yaml')
    const record = {
      ...base,
      id: 'kp_COMBO',
      title: '创造性总论',
      aliases: [],
      tags: [],
      relations: [],
    }
    const other = {
      ...base,
      id: 'kp_HALF',
      title: '创造性半页',
      aliases: [],
      tags: [],
      relations: [],
    }
    const library: WikiLibrary = {
      snapshot: {
        sourceManifests: [],
        sourceSummaries: [],
        knowledgePages: [record, other],
        tagCatalog: { schema_version: 1, tags: [] },
      },
      documents: [
        { record, body: '\n这里是三步法说明。\n' },
        { record: other, body: '\n没有另一半。\n' },
      ],
    }
    const result = searchWikiDocuments(library, '创造性 三步法')
    expect(result.hits.map(hit => hit.id)).toEqual(['kp_COMBO'])
    expect(result.hits[0]?.matched).toEqual(['title', 'body'])
    expect(result.hits[0]?.snippet).toBe('这里是三步法说明。')
  })
})

describe('search result bounds', () => {
  it('caps formal hits at fifty when no explicit limit is supplied', () => {
    const base = fixture<KnowledgePageRecord>('knowledge-page.yaml')
    const pages = Array.from({ length: 55 }, (_, index) => ({
      ...base,
      id: `kp_LIMIT${String(index)}`,
      title: `命中 ${String(index)}`,
      aliases: [],
      tags: [],
      relations: [],
    }))
    const library: WikiLibrary = {
      snapshot: {
        sourceManifests: [],
        sourceSummaries: [],
        knowledgePages: pages,
        tagCatalog: { schema_version: 1, tags: [] },
      },
      documents: pages.map(record => ({ record, body: '' })),
    }
    const result = searchWikiDocuments(library, '命中')
    expect(result.hits).toHaveLength(50)
  })
})

describe('tags and relations over snapshots', () => {
  it('ignores unknown tag references and counts tagless pages without error', () => {
    const base = fixture<KnowledgePageRecord>('knowledge-page.yaml')
    const page = { ...base, id: 'kp_01JABC', tags: ['tg_missing'], relations: [] } as KnowledgePageRecord
    const tagless = { ...base, id: 'kp_01JXYZ', relations: [] } as KnowledgePageRecord
    delete tagless.tags
    const snapshot: ModelSnapshot = {
      sourceManifests: [],
      sourceSummaries: [],
      knowledgePages: [page, tagless],
      tagCatalog: {
        schema_version: 1,
        tags: [{ id: 'tg_creative', label: '创造性', status: 'active', created_at: '2026-12-22T10:00:00+08:00' }],
      },
    }
    expect(wikiTagSummaries(snapshot)[0]?.counts.available).toBe(0)
  })

  it('reads one document body with both relation directions', async () => {
    const root = await setupWiki()
    const library = await readWikiLibrary(root)
    const page = readWikiDocument(library, 'kp_01JABC')
    expect(page?.document.body).toContain('三步法')
    expect(page?.relations.incoming.map(edge => edge.source.id)).toEqual(['kp_01JOTHER'])
    expect(page?.relations.outgoing).toEqual([])
    const summary = readWikiDocument(library, 'ss_01JABC')
    expect(summary?.document.record.record_type).toBe('source_summary')
    expect(summary?.relations).toEqual({ outgoing: [], incoming: [] })
    expect(readWikiDocument(library, 'kp_NOWHERE')).toBeUndefined()
  })

  it('computes reverse relations from records read off disk', async () => {
    const root = await setupWiki()
    const { snapshot } = await readWikiLibrary(root)
    const relations = wikiRelations(snapshot, 'kp_01JABC')
    expect(relations?.outgoing).toEqual([])
    expect(relations?.incoming.map(edge => edge.source.id)).toEqual(['kp_01JOTHER'])
    expect(relations?.incoming[0]?.relation.target_id).toBe('kp_01JABC')
    expect(wikiRelations(snapshot, 'ss_01JABC')?.outgoing).toEqual([])
  })

  it('computes outgoing, incoming and summary relations and skips missing targets', () => {
    const base = fixture<KnowledgePageRecord>('knowledge-page.yaml')
    const summaryBase = fixture<SourceSummaryRecord>('source-summary.yaml')
    const target = { ...base, id: 'kp_TARGET', title: '目标页', relations: [] } as KnowledgePageRecord
    const source = {
      ...base,
      id: 'kp_SOURCE',
      title: '来源页',
      relations: [
        { id: 'rel_BAD', type: 'related', target_id: 'kp_MISSING' },
        { id: 'rel_GOOD', type: 'related', target_id: 'kp_TARGET' },
      ],
    } as KnowledgePageRecord
    const summary = {
      ...summaryBase,
      id: 'ss_SOURCE',
      title: '来源摘要',
      relations: [{ id: 'rel_SUMMARY', type: 'related', target_id: 'kp_TARGET' }],
    } as SourceSummaryRecord
    const snapshot: ModelSnapshot = {
      sourceManifests: [],
      sourceSummaries: [summary],
      knowledgePages: [source, target],
      tagCatalog: { schema_version: 1, tags: [] },
    }
    const sourceRelations = wikiRelations(snapshot, 'kp_SOURCE')
    expect(sourceRelations?.outgoing.map(edge => edge.relation.id)).toEqual(['rel_GOOD'])
    expect(sourceRelations?.outgoing[0]?.target.title).toBe('目标页')
    expect(sourceRelations?.incoming).toEqual([])

    const targetRelations = wikiRelations(snapshot, 'kp_TARGET')
    expect(targetRelations?.outgoing).toEqual([])
    expect(targetRelations?.incoming.map(edge => edge.source.id).sort()).toEqual(['kp_SOURCE', 'ss_SOURCE'])
    expect(targetRelations?.incoming.find(edge => edge.source.id === 'ss_SOURCE')?.source.record_type).toBe('source_summary')

    const summaryRelations = wikiRelations(snapshot, 'ss_SOURCE')
    expect(summaryRelations?.outgoing.map(edge => edge.relation.id)).toEqual(['rel_SUMMARY'])
    expect(summaryRelations?.incoming).toEqual([])
    expect(wikiRelations(snapshot, 'kp_NOWHERE')).toBeUndefined()
  })
})

describe('tag center usage, merge suggestions and merged history', () => {
  it('derives tag usage, representative pages, merged history and deterministic suggestions', () => {
    const NOW = '2026-12-22T10:00:00+08:00'
    const summaryBase = fixture<SourceSummaryRecord>('source-summary.yaml')
    const summary = (id: string, tags: string[]) => ({
      record: { ...summaryBase, id, title: `摘要 ${id}`, tags, relations: [] } as SourceSummaryRecord,
      body: '\n摘要正文。\n',
    })
    const documents: WikiLibrary['documents'] = [
      {
        record: pageBase({ id: 'kp_A', title: 'A 页', tags: ['tg_a', 'tg_b'], status: 'available', updated_at: '2026-12-22T16:50:00+08:00' }),
        body: '\n# A\n\n正文 A。\n',
      },
      {
        record: pageBase({ id: 'kp_B', title: 'B 页', tags: ['tg_a'], status: 'draft', updated_at: '2026-12-22T17:00:00+08:00' }),
        body: '\n# B\n\n正文 B。\n',
      },
      {
        record: pageBase({ id: 'kp_C', title: 'C 页', tags: ['tg_a', 'tg_b'], status: 'available', updated_at: '2026-12-22T16:40:00+08:00' }),
        body: '\n# C\n\n正文 C。\n',
      },
      {
        record: pageBase({ id: 'kp_D', title: 'D 页', tags: ['tg_a'], status: 'needs_review', updated_at: '2026-12-22T16:30:00+08:00' }),
        body: '\n# D\n\n正文 D。\n',
      },
      {
        record: pageBase({ id: 'kp_F', title: 'F 页', tags: ['tg_c', 'tg_d'], status: 'available', updated_at: '2026-12-22T16:10:00+08:00' }),
        body: '\n# F\n\n正文 F。\n',
      },
      {
        record: pageBase({ id: 'kp_G', title: 'G 页', tags: ['tg_e', 'tg_f'], status: 'available', updated_at: '2026-12-22T16:05:00+08:00' }),
        body: '\n# G\n\n正文 G。\n',
      },
      {
        record: pageBase({ id: 'kp_H', title: 'H 页', tags: ['tg_g', 'tg_h'], status: 'available', updated_at: '2026-12-22T16:04:00+08:00' }),
        body: '\n# H\n\n正文 H。\n',
      },
      {
        record: pageBase({ id: 'kp_UNKNOWN', title: '未知标签页', tags: ['tg_unknown'], status: 'available', updated_at: '2026-12-22T16:02:00+08:00' }),
        body: '\n# UNKNOWN\n\n正文。\n',
      },
      summary('ss_1', ['tg_a']),
      summary('ss_2', ['tg_a', 'tg_c']),
    ]
    const snapshot: ModelSnapshot = {
      sourceManifests: [],
      sourceSummaries: documents
        .filter(document => document.record.record_type === 'source_summary')
        .map(document => document.record as SourceSummaryRecord),
      knowledgePages: documents
        .filter(document => document.record.record_type === 'knowledge_page')
        .map(document => document.record as KnowledgePageRecord),
      tagCatalog: {
        schema_version: 1,
        tags: [
          { id: 'tg_a', label: '创造性', aliases: ['传统观点'], status: 'active', created_at: NOW },
          { id: 'tg_b', label: '创造性判断', status: 'active', created_at: NOW },
          { id: 'tg_c', label: '权利要求解释', aliases: ['权项解释'], status: 'active', created_at: NOW },
          { id: 'tg_d', label: '权项解释', status: 'active', created_at: NOW },
          { id: 'tg_e', label: '审查意见', status: 'active', created_at: NOW },
          { id: 'tg_f', label: '答复', aliases: ['审查意见'], status: 'active', created_at: NOW },
          { id: 'tg_g', label: '单一性', aliases: ['共用别名'], status: 'active', created_at: NOW },
          { id: 'tg_h', label: '分案', aliases: ['共用别名'], status: 'active', created_at: NOW },
          { id: 'tg_l', label: '创造性三步法', status: 'active', created_at: NOW },
          { id: 'tg_single', label: '权', status: 'active', created_at: NOW },
          { id: 'tg_old', label: '旧创造', aliases: ['旧名'], status: 'merged', merged_into: 'tg_a', merged_at: '2026-12-22T18:00:00+08:00' },
          { id: 'tg_broken', label: '断链旧标签', status: 'merged', merged_into: 'tg_missing', merged_at: '2026-12-22T18:05:00+08:00' },
        ],
      },
    }
    const center = wikiTagCenter({ snapshot, documents })

    expect(center.tags.map(tag => tag.id)).toEqual([
      'tg_a', 'tg_b', 'tg_c', 'tg_d', 'tg_e', 'tg_f', 'tg_g', 'tg_h', 'tg_l', 'tg_single',
    ])
    const creative = center.tags.find(tag => tag.id === 'tg_a')
    expect(creative).toMatchObject({
      label: '创造性',
      aliases: ['传统观点'],
      counts: { draft: 1, available: 2, needs_review: 1, superseded: 0, archived: 0 },
      page_count: 4,
      source_count: 2,
      recent_used_at: '2026-12-22T17:00:00+08:00',
    })
    expect(creative?.sample_pages.map(item => item.id)).toEqual(['kp_B', 'kp_A', 'kp_C'])
    expect(creative?.sample_pages[0]).toMatchObject({
      status: 'draft',
      summary: '正文 B。',
      updated_at: '2026-12-22T17:00:00+08:00',
    })

    const single = center.tags.find(tag => tag.id === 'tg_single')
    expect(single).toMatchObject({
      page_count: 0,
      source_count: 0,
      recent_used_at: null,
      sample_pages: [],
      counts: { draft: 0, available: 0, needs_review: 0, superseded: 0, archived: 0 },
    })

    expect(center.merged).toEqual([
      {
        id: 'tg_old',
        label: '旧创造',
        aliases: ['旧名'],
        merged_into: 'tg_a',
        merged_into_label: '创造性',
        merged_at: '2026-12-22T18:00:00+08:00',
      },
      {
        id: 'tg_broken',
        label: '断链旧标签',
        aliases: [],
        merged_into: 'tg_missing',
        merged_into_label: 'tg_missing',
        merged_at: '2026-12-22T18:05:00+08:00',
      },
    ])
    expect(center.suggestions).toEqual([
      { tag_ids: ['tg_a', 'tg_b'], reason: 'label_contains', shared_pages: 2 },
      { tag_ids: ['tg_a', 'tg_l'], reason: 'label_contains', shared_pages: 0 },
      { tag_ids: ['tg_c', 'tg_d'], reason: 'alias_match', shared_pages: 1 },
      { tag_ids: ['tg_e', 'tg_f'], reason: 'alias_match', shared_pages: 1 },
      { tag_ids: ['tg_g', 'tg_h'], reason: 'alias_match', shared_pages: 1 },
    ])

    expect(wikiTagCenter({
      snapshot: {
        sourceManifests: [],
        sourceSummaries: [],
        knowledgePages: [],
        tagCatalog: { schema_version: 1, tags: [] },
      },
      documents: [],
    })).toEqual({ tags: [], merged: [], suggestions: [] })
  })
})
