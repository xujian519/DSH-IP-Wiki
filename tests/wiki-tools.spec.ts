/** The v1 agent tools over real temporary libraries: reading, proposing, reviewing and the registry contract. */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  ChangeBatchRecord,
  KnowledgePageRecord,
  SourceManifestRecord,
  TagCatalogRecord,
} from '../src/host/data-model'
import { currentSchemaSnapshot, fileSha256 } from '../src/host/record-runtime'
import type { ToolDefinitionLike } from '../src/host/tools'
import { ipWikiV1Tools } from '../src/host/wiki-tools'
import { listWikiProposals } from '../src/host/wiki-store'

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

interface ExistingPage {
  record: KnowledgePageRecord
  content: string
}

const RAW_ASSET = 'sample judgment asset\n'
const RAW_EXTRACTED_TEXT = [
  '确定最接近的现有技术后，应当依据区别特征在要求保护的发明中所能达到的技术效果，重新确定发明实际解决的技术问题。',
  '判断要求保护的技术方案是否显而易见，需要把要求保护的技术方案与最接近的现有技术进行比较。',
].join('\n')
const EXISTING_BODY = '\n# 创造性判断\n\n当前正文。\n'

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function setupWiki(): Promise<{ root: string; page: ExistingPage; catalog: TagCatalogRecord }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-tools-'))
  temporaryRoots.push(root)
  const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
  const summary = fixture<Record<string, unknown>>('source-summary.yaml')
  const catalog = fixture<TagCatalogRecord>('tag-catalog.yaml')
  const existing = fixture<KnowledgePageRecord>('knowledge-page.yaml')
  existing.relations = [{
    id: 'rel_01JABC',
    type: 'limits',
    target_id: 'kp_01JXYZ',
    rationale: '技术启示只处理动机判断的一个环节，不替代完整顺序。',
    evidence_refs: ['ev_01JABC'],
  }]
  const other = fixture<KnowledgePageRecord>('knowledge-page.yaml')
  other.id = 'kp_01JXYZ'
  other.updated_at = '2026-12-22T16:49:00+08:00'
  other.title = '另一页'
  other.aliases = []
  other.tags = []
  other.relations = [{ id: 'rel_01JXYZ', type: 'related', target_id: 'kp_01JABC' }]
  const existingText = document(existing as unknown as Record<string, unknown>, EXISTING_BODY)
  await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
  await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
  await write(root, 'Raw/sources/src_01JABC/extracted/page-text.txt', RAW_EXTRACTED_TEXT)
  await write(root, 'Wiki/tags.yaml', stringifyYaml(catalog))
  await write(root, 'Wiki/sources/ss_01JABC.md', document(summary, '\n# 来源摘要\n'))
  await write(root, 'Wiki/pages/kp_01JABC.md', existingText)
  await write(root, 'Wiki/pages/kp_01JXYZ.md', document(other as unknown as Record<string, unknown>, '\n# 另一页\n'))
  return { root, page: { record: existing, content: existingText }, catalog }
}

function changedText(existing: ExistingPage, title: string, body = '\n# 创造性判断\n\n当前正文。\n'): string {
  const record = { ...existing.record, title, updated_at: '2026-12-22T17:00:00+08:00' } as KnowledgePageRecord
  return document(record as unknown as Record<string, unknown>, body)
}

function toolNamed(tools: readonly ToolDefinitionLike[], name: string): ToolDefinitionLike {
  const found = tools.find(tool => tool.name === name)
  if (found === undefined) throw new Error(`no tool named ${name}`)
  return found
}

function rendered(tool: ToolDefinitionLike, value: unknown): string {
  return tool.output.render({}, value).map(block => block.text).join('\n')
}

function textOf(value: unknown): string {
  return (value as { text: string }).text
}

describe('the v1 tool definitions', () => {
  it('declares the four tools in order with object-only parameters', async () => {
    const { root } = await setupWiki()
    const tools = ipWikiV1Tools({ libraryRoot: root })
    expect(tools.map(tool => tool.name)).toEqual([
      'ip_wiki_v1_search', 'ip_wiki_v1_read', 'ip_wiki_v1_propose', 'ip_wiki_v1_review',
    ])
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(10)
      expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false })
    }
  })

  it('returns exactly the text value each tool declares', async () => {
    const { root, page: existing } = await setupWiki()
    const tools = ipWikiV1Tools({ libraryRoot: root })
    const text = changedText(existing, '契约调用', '\n# 创造性判断\n\n契约正文。\n')
    const calls: Readonly<Record<string, unknown>> = {
      ip_wiki_v1_search: { query: '创造性' },
      ip_wiki_v1_read: { action: 'document', id: 'kp_01JABC' },
      ip_wiki_v1_propose: {
        batch: {
          id: 'bt_01JCONTRACT',
          confidentiality: 'public',
          changes: [{ id: 'chg_CONTRACT', action: 'update', target_id: 'kp_01JABC', reason: '契约调用' }],
        },
        documents: [{ target_id: 'kp_01JABC', content: text }],
      },
      ip_wiki_v1_review: { action: 'list' },
    }
    for (const tool of tools) {
      expect(tool.output.schema).toEqual({
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      })
      const value = await tool.execute(calls[tool.name])
      expect(Object.keys(value as Record<string, unknown>)).toEqual(['text'])
      expect(typeof textOf(value)).toBe('string')
      expect(textOf(value)).not.toBe('')
      expect(rendered(tool, value)).toBe(textOf(value))
    }
  })
})

describe('ip_wiki_v1_search', () => {
  it('renders formal hits, scope and out-of-scope candidates', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_search')
    const text = textOf(await tool.execute({ query: '创造性' }))
    expect(text).toContain('查询：创造性｜标签：不限；状态：available；类型：知识页')
    expect(text).toContain('正式命中 1 条：')
    expect(text).toContain('创造性判断（kp_01JABC｜可用｜知识页｜命中：title/alias/body）｜标签：tg_creative')
    expect(text).toContain('范围外候选 1 条')
    expect(text).toContain('ss_01JABC')
    expect(text).toContain('用 ip_wiki_v1_read(action="document", id="…")')
  })

  it('caps how many out-of-scope candidates are rendered into model text', async () => {
    const { root, page: existing } = await setupWiki()
    for (let index = 0; index < 21; index += 1) {
      const draft = {
        ...existing.record,
        id: `kp_DR${String(index).padStart(2, '0')}`,
        title: `候选 ${String(index)}`,
        aliases: [],
        status: 'draft',
        tags: [],
        relations: [],
        updated_at: '2026-12-22T16:40:00+08:00',
      }
      await write(root, `Wiki/pages/${draft.id}.md`, document(draft as unknown as Record<string, unknown>, '\n# 候选\n\n创造性正文。\n'))
    }
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_search')
    const text = textOf(await tool.execute({ query: '创造性' }))
    // 21 drafts plus the available source summary are out of scope.
    expect(text).toContain('范围外候选 22 条')
    expect(text).toContain('其余 2 条候选已省略')
  })

  it('filters by tags, statuses and kinds, and reports an empty answer', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_search')
    const summaries = textOf(await tool.execute({
      query: '创造性',
      tags: ['tg_creative'],
      statuses: ['available'],
      kinds: ['source_summary'],
      limit: 3,
    }))
    expect(summaries).toContain('标签：tg_creative；状态：available；类型：来源摘要')
    expect(summaries).toContain('正式命中 0 条。')
    expect(summaries).toContain('kp_01JABC')
    const empty = textOf(await tool.execute({ query: '不存在的词' }))
    expect(empty).toContain('没有命中（查询：不存在的词；')
  })

  it('renders a hit with empty tags and an empty snippet', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_search')
    const aliasOnly = textOf(await tool.execute({ query: '三步法' }))
    expect(aliasOnly).toContain('kp_01JABC')
    expect(aliasOnly).toContain('命中：alias')
    expect(aliasOnly).not.toContain('\n  ')
    const untagged = textOf(await tool.execute({ query: '另一页' }))
    expect(untagged).toContain('另一页（kp_01JXYZ｜可用｜知识页｜命中：title/body）')
    expect(untagged).not.toContain('｜标签：tg_')
  })

  it('refuses a missing query and unknown status or kind values', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_search')
    await expect(tool.execute({})).rejects.toThrow('ip_wiki_v1_search: query 必填')
    await expect(tool.execute({ query: 'x', statuses: ['bogus'] })).rejects.toThrow('ip_wiki_v1_search: statuses 包含未知值：bogus')
    await expect(tool.execute({ query: 'x', kinds: ['bogus'] })).rejects.toThrow('ip_wiki_v1_search: kinds 包含未知值：bogus')
  })
})

describe('ip_wiki_v1_read', () => {
  it('reads a document with metadata, evidence, relations and body', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_read')
    const text = textOf(await tool.execute({ action: 'document', id: 'kp_01JABC' }))
    expect(text).toContain('# 创造性判断')
    expect(text).toContain('ID：kp_01JABC｜类型：知识页｜状态：可用｜保密：public')
    expect(text).toContain('标签：tg_creative')
    expect(text).toContain('- ev_01JABC｜supports｜src_01JABC｜')
    expect(text).toContain('- 出：limits → 另一页（kp_01JXYZ）｜技术启示只处理动机判断的一个环节')
    expect(text).toContain('- 入：另一页（kp_01JXYZ）→ related')
    expect(text).toContain('当前正文。')

    const other = textOf(await tool.execute({ action: 'document', id: 'kp_01JXYZ' }))
    expect(other).toContain('标签：（无）')
    expect(other).toContain('- 出：related → 创造性判断（kp_01JABC）')
    expect(other).toContain('- 入：创造性判断（kp_01JABC）→ limits｜技术启示只处理动机判断的一个环节')
  })

  it('reads a source summary with no relations and its source id', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_read')
    const text = textOf(await tool.execute({ action: 'document', id: 'ss_01JABC' }))
    expect(text).toContain('类型：来源摘要')
    expect(text).toContain('来源：src_01JABC')
    expect(text).toContain('关系：\n（无）')
  })

  it('lists tags and scoped pages, truncating past the limit', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_read')
    const tags = textOf(await tool.execute({ action: 'tags' }))
    expect(tags).toContain('活动标签 1 个：')
    expect(tags).toContain('创造性（tg_creative）｜可用 1｜待复核 0｜草稿 0')

    const pages = textOf(await tool.execute({ action: 'pages', limit: 1 }))
    expect(pages).toContain('共 2 条：')
    expect(pages).toContain('创造性判断（kp_01JABC')
    expect(pages).toContain('…（还有 1 条）')

    const filtered = textOf(await tool.execute({
      action: 'pages',
      tags: ['tg_creative'],
      statuses: ['available'],
      kinds: ['knowledge_page'],
    }))
    expect(filtered).toContain('共 1 条：')
    expect(filtered).not.toContain('另一页')

    const summaries = textOf(await tool.execute({ action: 'pages', kinds: ['source_summary'], limit: 50 }))
    expect(summaries).toContain('ss_01JABC')
    const empty = textOf(await tool.execute({ action: 'pages', statuses: ['draft'] }))
    expect(empty).toBe('当前范围没有页面。')
  })

  it('refuses an unknown action, a missing id and a missing document', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_read')
    await expect(tool.execute({})).rejects.toThrow('ip_wiki_v1_read: action 必须是 document / pages / tags 之一')
    await expect(tool.execute({ action: 'bogus' })).rejects.toThrow('ip_wiki_v1_read: action 必须是')
    await expect(tool.execute({ action: 'document' })).rejects.toThrow('ip_wiki_v1_read: action=document 需要 id')
    await expect(tool.execute({ action: 'document', id: 'kp_MISSING' })).rejects.toThrow('ip_wiki_v1_read: 库里没有这篇文档：kp_MISSING')
    await expect(tool.execute({ action: 'pages', statuses: ['bogus'] })).rejects.toThrow('ip_wiki_v1_read: statuses 包含未知值：bogus')
    await expect(tool.execute({ action: 'pages', kinds: ['bogus'] })).rejects.toThrow('ip_wiki_v1_read: kinds 包含未知值：bogus')
  })
})

describe('ip_wiki_v1_propose', () => {
  it('stores a pending proposal with server-derived hashes and leaves Wiki untouched', async () => {
    const { root, page: existing } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_propose')
    const after = changedText(existing, '工具改名')
    const text = textOf(await tool.execute({
      batch: {
        id: 'bt_01JTOOL',
        kind: 'ingest',
        confidentiality: 'public',
        source_ids: ['src_01JABC'],
        created_at: '2026-12-22T16:45:00+08:00',
        changes: [{ id: 'chg_RETITLE', action: 'retitle', target_id: 'kp_01JABC', risk: 'low', reason: '工具改名' }],
      },
      documents: [{ target_id: 'kp_01JABC', content: after }],
    }))
    expect(text).toContain('已生成待确认提案 bt_01JTOOL（尚未写库）')
    expect(text).toContain('变更 1 项：')
    expect(text).toContain('- chg_RETITLE｜retitle｜风险 low｜目标 kp_01JABC｜工具改名')
    expect(text).toContain('正文 1 份：kp_01JABC')

    const stored = JSON.parse(await readFile(join(root, '.dsh-ip-wiki/proposals/bt_01JTOOL/batch.json'), 'utf8')) as ChangeBatchRecord
    expect(stored).toMatchObject({
      schema_version: 1,
      id: 'bt_01JTOOL',
      status: 'pending',
      kind: 'ingest',
      source_ids: ['src_01JABC'],
      schema_snapshot: currentSchemaSnapshot(),
      confidentiality: 'public',
      created_at: '2026-12-22T16:45:00+08:00',
    })
    const change = stored.changes[0]
    expect(change?.before_sha256).toBe(fileSha256(existing.content))
    expect(change?.after_sha256).toBe(fileSha256(after))
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)
  })

  it('derives ids, manual kind, timestamp, key risk and a null before hash for a new page', async () => {
    const { root, page: existing } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_propose')
    const fresh = { ...existing.record, id: 'kp_01JNEW', title: '新页', tags: [], relations: [] } as KnowledgePageRecord
    const content = document(fresh as unknown as Record<string, unknown>, '\n# 新页\n\n当前正文。\n')
    const text = textOf(await tool.execute({
      batch: { confidentiality: 'public', changes: [{ action: 'create', target_id: 'kp_01JNEW', reason: '新增' }] },
      documents: [{ target_id: 'kp_01JNEW', content }],
    }))
    expect(text).toContain('已生成待确认提案 bt_')
    const proposals = await listWikiProposals(root)
    expect(proposals).toHaveLength(1)
    const batch = proposals[0]?.batch as ChangeBatchRecord
    expect(batch.id).toMatch(/^bt_[0-9A-Za-z]+$/u)
    expect(batch.kind).toBe('manual')
    expect(Date.parse(batch.created_at)).toBeGreaterThan(0)
    const change = batch.changes[0]
    expect(change?.id).toMatch(/^chg_[0-9A-Za-z]+$/u)
    expect(change?.risk).toBe('key')
    expect(change?.before_sha256).toBeNull()
    expect(change?.after_sha256).toBe(fileSha256(content))
    await expect(stat(join(root, 'Wiki/pages/kp_01JNEW.md'))).rejects.toThrow()
  })

  it('reports a missing document for a proposed change through the store validation', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_propose')
    await expect(tool.execute({
      batch: {
        id: 'bt_01JNODOC',
        confidentiality: 'public',
        changes: [{ id: 'chg_NODOC', action: 'update', target_id: 'kp_01JABC', reason: '缺正文' }],
      },
      documents: [],
    })).rejects.toThrow(/document-missing/u)
  })

  it('refuses malformed proposal arguments with field names', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_propose')
    const base = { confidentiality: 'public', changes: [] }
    await expect(tool.execute({})).rejects.toThrow('batch 必须是对象')
    await expect(tool.execute(null)).rejects.toThrow('batch 必须是对象')
    await expect(tool.execute({ batch: 'bad', documents: [] })).rejects.toThrow('batch 必须是对象')
    await expect(tool.execute({ batch: { ...base, changes: 'bad' }, documents: [] })).rejects.toThrow('batch.changes 必须是数组')
    await expect(tool.execute({ batch: { ...base, changes: ['bad'] }, documents: [] })).rejects.toThrow('batch.changes[0] 必须是对象')
    await expect(tool.execute({ batch: { ...base, changes: [{}] }, documents: [] })).rejects.toThrow('batch.changes[0].action 必须是')
    await expect(tool.execute({ batch: { ...base, changes: [{ action: 'bogus' }] }, documents: [] }))
      .rejects.toThrow('batch.changes[0].action 必须是')
    await expect(tool.execute({ batch: { ...base, changes: [{ action: 'update' }] }, documents: [] }))
      .rejects.toThrow('batch.changes[0].target_id 必填')
    await expect(tool.execute({ batch: { ...base, changes: [{ action: 'update', target_id: 'kp_01JABC' }] }, documents: [] }))
      .rejects.toThrow('batch.changes[0].reason 必填')
    await expect(tool.execute({
      batch: { changes: [], confidentiality: 'bogus' },
      documents: [],
    })).rejects.toThrow('batch.confidentiality 必须是')
    await expect(tool.execute({
      batch: { confidentiality: 'public', changes: [], kind: 'bogus' },
      documents: [],
    })).rejects.toThrow('batch.kind 必须是')
    await expect(tool.execute({
      batch: { confidentiality: 'public', changes: [{ action: 'update', target_id: 'kp_01JABC', reason: 'x', risk: 'medium' }] },
      documents: [],
    })).rejects.toThrow('batch.changes[0].risk 必须是')
    await expect(tool.execute({ batch: base })).rejects.toThrow('documents 必填，必须是数组')
    await expect(tool.execute({ batch: base, documents: 'bad' })).rejects.toThrow('documents 必须是数组')
    await expect(tool.execute({ batch: base, documents: ['bad'] })).rejects.toThrow('documents[0] 必须是对象')
    await expect(tool.execute({ batch: base, documents: [[]] })).rejects.toThrow('documents[0] 必须是对象')
    await expect(tool.execute({ batch: base, documents: [{}] })).rejects.toThrow('documents[0].target_id 必填')
    await expect(tool.execute({ batch: base, documents: [{ target_id: 'kp_01JABC' }] })).rejects.toThrow('documents[0].content 必须是字符串')
  })
})

describe('ip_wiki_v1_review', () => {
  async function proposeRetitle(
    root: string,
    existing: ExistingPage,
    id: string,
    changeId: string,
    title: string,
  ): Promise<void> {
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_propose')
    await tool.execute({
      batch: {
        id,
        kind: 'manual',
        confidentiality: 'public',
        changes: [{ id: changeId, action: 'retitle', target_id: 'kp_01JABC', risk: 'low', reason: '改名' }],
      },
      documents: [{ target_id: 'kp_01JABC', content: changedText(existing, title) }],
    })
  }

  it('renders an empty list and a populated list', async () => {
    const { root, page: existing } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_review')
    expect(textOf(await tool.execute({ action: 'list' }))).toBe('没有待确认提案。')
    await proposeRetitle(root, existing, 'bt_01JLIST', 'chg_LIST', '列表标题')
    const text = textOf(await tool.execute({ action: 'list' }))
    expect(text).toContain('待确认提案 1 份：')
    expect(text).toContain('- bt_01JLIST｜类型 manual｜变更 1 项｜创建于 ')
  })

  it('views an updated proposal with a body diff and a created proposal without one', async () => {
    const { root, page: existing } = await setupWiki()
    const tools = ipWikiV1Tools({ libraryRoot: root })
    const propose = toolNamed(tools, 'ip_wiki_v1_propose')
    const review = toolNamed(tools, 'ip_wiki_v1_review')
    const after = changedText(existing, '差异标题', '\n# 创造性判断\n\n新的正文。\n\n新增一段。\n')
    await propose.execute({
      batch: {
        id: 'bt_01JVIEW',
        confidentiality: 'public',
        changes: [{ id: 'chg_VIEW', action: 'update', target_id: 'kp_01JABC', reason: '正文更新' }],
      },
      documents: [{ target_id: 'kp_01JABC', content: after }],
    })
    const text = textOf(await review.execute({ action: 'view', id: 'bt_01JVIEW' }))
    expect(text).toContain('提案 bt_01JVIEW（状态 pending｜类型 manual｜保密 public｜创建于 ')
    expect(text).toContain('- chg_VIEW｜update｜风险 key｜目标 kp_01JABC｜正文更新')
    expect(text).toContain('正文：kp_01JABC')
    expect(text).toContain('差异：+')
    expect(text).toContain('+新增一段。')
    expect(text).toContain('-当前正文。')

    const fresh = { ...existing.record, id: 'kp_01JNEW', title: '新页', tags: [], relations: [] } as KnowledgePageRecord
    const freshText = document(fresh as unknown as Record<string, unknown>, '\n# 新页\n\n当前正文。\n')
    await propose.execute({
      batch: {
        id: 'bt_01JVIEWNEW',
        confidentiality: 'public',
        changes: [{ id: 'chg_VIEWNEW', action: 'create', target_id: 'kp_01JNEW', reason: '新建' }],
      },
      documents: [{ target_id: 'kp_01JNEW', content: freshText }],
    })
    const createdView = textOf(await review.execute({ action: 'view', id: 'bt_01JVIEWNEW' }))
    expect(createdView).toContain('正文：kp_01JNEW')
    expect(createdView).toContain('+# 新页')
    expect(createdView).not.toContain('existing')
  })

  it('views a tag catalog proposal and truncates a preview past the line cap', async () => {
    const { root, page: existing, catalog } = await setupWiki()
    const tools = ipWikiV1Tools({ libraryRoot: root })
    const propose = toolNamed(tools, 'ip_wiki_v1_propose')
    const review = toolNamed(tools, 'ip_wiki_v1_review')
    const extended: TagCatalogRecord = {
      schema_version: 1,
      tags: [
        ...catalog.tags,
        { id: 'tg_tool', label: '工具标签', status: 'active', created_at: '2026-12-22T17:00:00+08:00' },
      ],
    }
    await propose.execute({
      batch: {
        id: 'bt_01JTAGS',
        confidentiality: 'public',
        changes: [{ id: 'chg_TAGS', action: 'tag_catalog_change', target_id: 'tags', risk: 'low', reason: '新增标签' }],
      },
      documents: [{ target_id: 'tags', content: stringifyYaml(extended) }],
    })
    const tagsView = textOf(await review.execute({ action: 'view', id: 'bt_01JTAGS' }))
    expect(tagsView).toContain('正文：tags')
    expect(tagsView).toContain('tg_tool')

    const body = `\n# 长正文\n\n${Array.from({ length: 150 }, (_, index) => `第 ${String(index + 1)} 行`).join('\n')}\n`
    await propose.execute({
      batch: {
        id: 'bt_01JLONG',
        confidentiality: 'public',
        changes: [{ id: 'chg_LONG', action: 'update', target_id: 'kp_01JABC', reason: '长正文' }],
      },
      documents: [{ target_id: 'kp_01JABC', content: changedText(existing, '长正文', body) }],
    })
    const longView = textOf(await review.execute({ action: 'view', id: 'bt_01JLONG' }))
    expect(longView).toContain('…（还有 ')
  })

  it('refuses an unknown action, a missing id and a missing proposal', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_review')
    await expect(tool.execute({})).rejects.toThrow('ip_wiki_v1_review: action 必须是 list / view / confirm / reject 之一')
    await expect(tool.execute({ action: 'bogus' })).rejects.toThrow('ip_wiki_v1_review: action 必须是')
    await expect(tool.execute({ action: 'view' })).rejects.toThrow('ip_wiki_v1_review: action=view 需要 id')
    await expect(tool.execute({ action: 'view', id: 'bt_MISSING' })).rejects.toThrow('ip_wiki_v1_review: 没有这份待确认提案：bt_MISSING')
    await expect(tool.execute({ action: 'confirm', id: 'bt_MISSING' })).rejects.toThrow(/proposal-not-found/u)
  })

  it('confirms a low-risk proposal without decisions and records the current time', async () => {
    const { root, page: existing } = await setupWiki()
    const tools = ipWikiV1Tools({ libraryRoot: root })
    await proposeRetitle(root, existing, 'bt_01JLOW', 'chg_LOW', '低风险改名')
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T16:50:00.000Z'))
    try {
      const text = textOf(await toolNamed(tools, 'ip_wiki_v1_review').execute({ action: 'confirm', id: 'bt_01JLOW' }))
      expect(text).toContain('✅ 已确认提案 bt_01JLOW：写入 1 份（Wiki/pages/kp_01JABC.md@rv_')
      expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(changedText(existing, '低风险改名'))
      const batch = JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JLOW.json'), 'utf8')) as ChangeBatchRecord
      expect(batch.status).toBe('committed')
      expect(batch.confirmed_at).toBe('2026-12-22T16:50:00.000Z')
    } finally {
      vi.useRealTimers()
    }
  })

  it('confirms a key change with an explicit modified decision and revised document', async () => {
    const { root, page: existing } = await setupWiki()
    const tools = ipWikiV1Tools({ libraryRoot: root })
    const propose = toolNamed(tools, 'ip_wiki_v1_propose')
    const review = toolNamed(tools, 'ip_wiki_v1_review')
    const proposed = changedText(existing, '提案标题', '\n# 创造性判断\n\n提案正文。\n')
    const revised = changedText(existing, '人改写后的标题', '\n# 创造性判断\n\n人改写后的正文。\n')
    await propose.execute({
      batch: {
        id: 'bt_01JKEY',
        confidentiality: 'public',
        changes: [{ id: 'chg_UPDATE', action: 'update', target_id: 'kp_01JABC', reason: '正文更新' }],
      },
      documents: [{ target_id: 'kp_01JABC', content: proposed }],
    })
    const text = textOf(await review.execute({
      action: 'confirm',
      id: 'bt_01JKEY',
      confirmed_at: '2026-12-22T16:50:00+08:00',
      decisions: [{
        change_id: 'chg_UPDATE',
        decision: 'modified',
        decided_at: '2026-12-22T16:51:00+08:00',
        note: '调整措辞',
      }],
      documents: [{ target_id: 'kp_01JABC', content: revised }],
    }))
    expect(text).toContain('✅ 已确认提案 bt_01JKEY：写入 1 份')
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(revised)
    const batch = JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JKEY.json'), 'utf8')) as ChangeBatchRecord
    expect(batch.confirmed_at).toBe('2026-12-22T16:50:00+08:00')
    expect(batch.decisions).toEqual([{
      change_id: 'chg_UPDATE',
      decision: 'modified',
      decided_at: '2026-12-22T16:51:00+08:00',
      note: '调整措辞',
    }])
  })

  it('rejects proposals with defaulted decisions and without decisions', async () => {
    const { root, page: existing } = await setupWiki()
    const tools = ipWikiV1Tools({ libraryRoot: root })
    await proposeRetitle(root, existing, 'bt_01JREJ1', 'chg_REJ1', '退回一')
    await proposeRetitle(root, existing, 'bt_01JREJ2', 'chg_REJ2', '退回二')
    const review = toolNamed(tools, 'ip_wiki_v1_review')
    const withDecisions = textOf(await review.execute({
      action: 'reject',
      id: 'bt_01JREJ1',
      decisions: [{ change_id: 'chg_REJ1', decision: 'rejected' }],
    }))
    expect(withDecisions).toContain('提案 bt_01JREJ1 已拒绝（状态 rejected，决定 1 项）')
    const batch = JSON.parse(await readFile(join(root, '.dsh-ip-wiki/batches/bt_01JREJ1.json'), 'utf8')) as ChangeBatchRecord
    expect(batch.status).toBe('rejected')
    expect(batch.decisions?.[0]?.decided_at).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
    expect(batch.decisions?.[0]?.note).toBeUndefined()

    const withoutDecisions = textOf(await review.execute({ action: 'reject', id: 'bt_01JREJ2' }))
    expect(withoutDecisions).toContain('提案 bt_01JREJ2 已拒绝（状态 rejected，决定 0 项）')
    expect(await listWikiProposals(root)).toEqual([])
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)
  })

  it('refuses malformed decision lists with field names', async () => {
    const { root } = await setupWiki()
    const tool = toolNamed(ipWikiV1Tools({ libraryRoot: root }), 'ip_wiki_v1_review')
    const at = { action: 'reject', id: 'bt_X' }
    await expect(tool.execute({ ...at, decisions: 'bad' })).rejects.toThrow('decisions 必须是数组')
    await expect(tool.execute({ ...at, decisions: ['bad'] })).rejects.toThrow('decisions[0] 必须是对象')
    await expect(tool.execute({ ...at, decisions: [{}] })).rejects.toThrow('decisions[0].change_id 必填')
    await expect(tool.execute({ ...at, decisions: [{ change_id: ' ', decision: 'rejected' }] }))
      .rejects.toThrow('decisions[0].change_id 必填')
    await expect(tool.execute({ ...at, decisions: [{ change_id: 'chg_X' }] }))
      .rejects.toThrow('decisions[0].decision 必须是 accepted / modified / rejected 之一')
    await expect(tool.execute({ ...at, decisions: [{ change_id: 'chg_X', decision: 'maybe' }] }))
      .rejects.toThrow('decisions[0].decision 必须是 accepted / modified / rejected 之一')
  })
})
