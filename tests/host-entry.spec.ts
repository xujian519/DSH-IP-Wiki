/** The host entry: what it mounts, what it validates, and the loud failure a missing service gets. */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { apply, inject, name, resolveLibraryRoot } from '../src/index'
import { importWikiInboxMaterial } from '../src/host/wiki-inbox'
import { GUIDANCE_NAME, GUIDANCE_ORDER, guidance } from '../src/host/guidance'
import { GUARD_HEADER, ROUTE_PREFIX } from '../src/shared/wire'
import { missingService } from '../src/missing-service'
import { makeLibrary } from './fixtures'

/** One route the stub Web server was asked to serve. */
interface StubRoute {
  readonly kind: string
  readonly path: string
  readonly handler: unknown
}

/** One prompt section the stub registry was asked to contribute. */
interface StubSection {
  readonly name: string
  readonly order: number
  readonly text: string
  readonly stable?: boolean
}

/** A Cordis context stub that records what the plugin mounts. */
function stubContext(options: {
  readonly omit?: readonly string[]
  readonly sessionController?: unknown
} = {}): {
  readonly ctx: Context
  readonly routes: StubRoute[]
  readonly sections: StubSection[]
  readonly tools: { name: string }[]
  readonly labels: string[]
  readonly disposers: (() => void)[]
  readonly disposed: string[]
} {
  const omitted = new Set(options.omit ?? [])
  const routes: StubRoute[] = []
  const sections: StubSection[] = []
  const tools: { name: string }[] = []
  const labels: string[] = []
  const disposers: (() => void)[] = []
  const disposed: string[] = []
  const services: Record<string, unknown> = {
    webServer: {
      register: (route: StubRoute) => {
        routes.push(route)
        return () => { disposed.push('route') }
      },
    },
    systemPrompt: {
      section: (section: StubSection) => {
        sections.push(section)
        return () => { disposed.push('guidance') }
      },
    },
    tools: {
      register: (tool: { name: string }) => {
        tools.push(tool)
        return () => { disposed.push(`tool:${tool.name}`) }
      },
    },
    ...(options.sessionController === undefined ? {} : { sessionController: options.sessionController }),
  }
  const ctx = {
    get: (key: string) => (omitted.has(key) ? undefined : services[key]),
    effect: (factory: () => (() => void) | undefined, label: string) => {
      labels.push(label)
      const dispose = factory()
      if (dispose !== undefined) disposers.push(dispose)
      return () => {}
    },
  } as unknown as Context
  return { ctx, routes, sections, tools, labels, disposers, disposed }
}

describe('the plugin identity', () => {
  it('declares its name and the services it cannot mount without', () => {
    expect(name).toBe('dsh-ip-wiki')
    expect(inject).toEqual(['webServer', 'systemPrompt', 'tools'])
  })

  it('names the missing service in one sentence', () => {
    expect(missingService('webServer')).toContain('no "webServer"')
  })
})

describe('resolveLibraryRoot', () => {
  it('accepts an absolute path', () => {
    expect(resolveLibraryRoot({ libraryRoot: '/lib' })).toBe('/lib')
  })

  it('refuses an absent root', () => {
    expect(() => resolveLibraryRoot({})).toThrow(/libraryRoot is required/u)
  })

  it('refuses a blank root', () => {
    expect(() => resolveLibraryRoot({ libraryRoot: '   ' })).toThrow(/libraryRoot is required/u)
  })

  it('refuses a relative root', () => {
    expect(() => resolveLibraryRoot({ libraryRoot: 'lib' })).toThrow(/must be an absolute path/u)
  })

  it('refuses a root with surrounding blanks', () => {
    expect(() => resolveLibraryRoot({ libraryRoot: ' /lib ' })).toThrow(/must be an absolute path/u)
  })
})

describe('apply', () => {
  it('registers the routes, the retrieval tools, and the guidance, and its effects dispose', async () => {
    const fixture = await makeLibrary()
    const stub = stubContext()
    apply(stub.ctx, { libraryRoot: fixture.root })
    expect(stub.routes).toHaveLength(1)
    expect(stub.routes[0]?.kind).toBe('prefix')
    expect(stub.routes[0]?.path).toBe(ROUTE_PREFIX)
    expect(stub.tools.map(tool => tool.name)).toEqual([
      'ip_wiki_search', 'ip_wiki_get', 'ip_wiki_cite', 'ip_wiki_draft', 'ip_wiki_review', 'ip_wiki_confirm', 'ip_wiki_lint',
      'ip_wiki_v1_search', 'ip_wiki_v1_read', 'ip_wiki_v1_propose', 'ip_wiki_v1_review',
    ])
    expect(stub.sections).toHaveLength(1)
    expect(stub.sections[0]).toMatchObject({
      name: GUIDANCE_NAME,
      order: GUIDANCE_ORDER,
      stable: true,
    })
    expect(stub.sections[0]?.text).toContain(fixture.root)
    expect(stub.labels).toEqual([
      'dsh-ip-wiki: vector warmup',
      'dsh-ip-wiki: library routes',
      'dsh-ip-wiki: retrieval tools',
      'dsh-ip-wiki: guidance',
    ])
    for (const dispose of stub.disposers) dispose()
    expect(stub.disposed).toEqual([
      'route',
      'tool:ip_wiki_search',
      'tool:ip_wiki_get',
      'tool:ip_wiki_cite',
      'tool:ip_wiki_draft',
      'tool:ip_wiki_review',
      'tool:ip_wiki_confirm',
      'tool:ip_wiki_lint',
      'tool:ip_wiki_v1_search',
      'tool:ip_wiki_v1_read',
      'tool:ip_wiki_v1_propose',
      'tool:ip_wiki_v1_review',
      'guidance',
    ])
    await fixture.dispose()
  })

  it('mounts with semantic retrieval off when the row configures none', async () => {
    const fixture = await makeLibrary()
    const stub = stubContext()
    apply(stub.ctx, { libraryRoot: fixture.root, minScore: 0.4 })
    expect(stub.routes).toHaveLength(1)
    await fixture.dispose()
  })

  it('answers search through the route it registered', async () => {
    const fixture = await makeLibrary()
    const stub = stubContext()
    apply(stub.ctx, { libraryRoot: fixture.root })
    const handler = stub.routes[0]?.handler as (req: IncomingMessage, res: ServerResponse) => Promise<void>
    const answers: unknown[] = []
    const res = {
      writeHead: () => {},
      end: (body: string) => { answers.push(JSON.parse(body) as unknown) },
    } as unknown as ServerResponse
    const request = (url: string): IncomingMessage => ({
      headers: { [GUARD_HEADER]: '1' },
      method: 'GET',
      url,
    } as unknown as IncomingMessage)
    await handler(request(`/dsh-ip-wiki/search?q=${encodeURIComponent('三步法')}`), res)
    await handler(request('/dsh-ip-wiki/search-status'), res)
    expect(answers[0]).toMatchObject({ query: '三步法', mode: 'keyword' })
    expect(answers[1]).toEqual({
      semantic: false,
      reason: '未配置 embedding（config.embedding 缺失）',
      embedModel: '',
      warmed: 0,
      total: 0,
    })
    await fixture.dispose()
  })

  it('answers the draft routes through the handler it registered', async () => {
    const fixture = await makeLibrary()
    const stub = stubContext()
    apply(stub.ctx, { libraryRoot: fixture.root })
    const handler = stub.routes[0]?.handler as (req: IncomingMessage, res: ServerResponse) => Promise<void>
    const answers: unknown[] = []
    const res = {
      writeHead: () => {},
      end: (body: string) => { answers.push(JSON.parse(body) as unknown) },
    } as unknown as ServerResponse
    const request = (method: string, url: string, body = '{"id":"missing"}'): IncomingMessage => ({
      headers: { [GUARD_HEADER]: '1' },
      method,
      url,
      [Symbol.asyncIterator]: async function* requestBody() { yield body },
    } as unknown as IncomingMessage)
    await handler(request('POST', '/dsh-ip-wiki/index/rebuild'), res)
    await handler(request('GET', '/dsh-ip-wiki/lint?failOn=critical'), res)
    await handler(request('GET', '/dsh-ip-wiki/drafts'), res)
    await handler(request('GET', '/dsh-ip-wiki/draft?id=missing'), res)
    await handler(request('POST', '/dsh-ip-wiki/draft/confirm'), res)
    await handler(request('POST', '/dsh-ip-wiki/draft/discard'), res)
    await handler(request('POST', '/dsh-ip-wiki/draft/revert'), res)
    await handler(request('POST', '/dsh-ip-wiki/card/delete', '{"path":"cards/rule/rule-1.md"}'), res)
    expect(answers[0]).toMatchObject({ totalCards: 2, path: 'index/card-index.json' })
    expect(answers[1]).toMatchObject({ failOn: 'critical', scanned: 2 })
    expect(answers[2]).toEqual({ drafts: [] })
    expect(answers[3]).toEqual({ error: 'no draft missing' })
    expect(answers[4]).toEqual({ error: 'dsh-ip-wiki: no draft missing' })
    expect(answers[5]).toEqual({ error: 'dsh-ip-wiki: no draft missing' })
    expect(answers[6]).toEqual({ error: 'dsh-ip-wiki: no draft missing' })
    // The deletion route reaches the card on disk and reports what is left.
    expect(answers[7]).toMatchObject({ path: 'cards/rule/rule-1.md', title: '创造性判断的三步法', totalCards: 1 })
    await fixture.dispose()
  })

  it('wires the v1 wiki routes through the handler it registered', async () => {
    const fixture = await makeLibrary()
    const stub = stubContext()
    apply(stub.ctx, { libraryRoot: fixture.root })
    const handler = stub.routes[0]?.handler as (req: IncomingMessage, res: ServerResponse) => Promise<void>
    const answers: unknown[] = []
    const res = {
      writeHead: () => {},
      end: (body: string) => { answers.push(JSON.parse(body) as unknown) },
    } as unknown as ServerResponse
    const request = (method: string, url: string, body = ''): IncomingMessage => ({
      headers: { [GUARD_HEADER]: '1' },
      method,
      url,
      [Symbol.asyncIterator]: async function* requestBody() { if (body !== '') yield body },
    } as unknown as IncomingMessage)
    await handler(request('GET', '/dsh-ip-wiki/wiki/snapshot'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/proposals'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/proposal?id=missing'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/proposal', '{"batch":{},"documents":[]}'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/proposal/confirm', '{"id":"bt_missing","confirmed_at":"2026-12-22T16:50:00+08:00"}'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/proposal/reject', '{"id":"bt_missing"}'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/tags'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/pages'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/search?q=x'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/document?id=kp_missing'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/tag-center'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/tag/merge', '{"keep_tag_id":"tg_missing","merge_tag_id":"tg_b"}'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/tag/update', '{"tag_id":"tg_missing","label":"新名","aliases":[]}'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/tag/unmerge', '{"merge_tag_id":"tg_missing"}'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/migration'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/migration/entry?sha=sha256:missing'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/migration/decide', '{"content_sha256":"sha256:missing","destination":"defer"}'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/migration/reopen', '{"content_sha256":"sha256:missing"}'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/migration/archive?stream=drafts'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/inbox'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/inbox/item?id=missing'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/inbox/material', '{"title":"","source_type":"article","confidentiality":"internal","text":"x","origin":{"kind":"clip"}}'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/inbox/stage', '{"id":"inb_0123456789abcdef0123456789abcdef","stage":"discussing"}'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/inbox/remove', '{"id":"inb_0123456789abcdef0123456789abcdef"}'), res)
    await handler(request('GET', '/dsh-ip-wiki/wiki/inbox/neighbors?id=missing'), res)
    await handler(request('POST', '/dsh-ip-wiki/wiki/inbox/discuss', '{"id":"missing"}'), res)
    expect(answers[0]).toEqual({ sourceManifests: [], sourceSummaries: [], knowledgePages: [], tagCatalog: { schema_version: 1, tags: [] } })
    expect(answers[1]).toEqual({ proposals: [] })
    expect(answers[2]).toEqual({ error: 'no proposal missing' })
    expect((answers[3] as { issues: Array<{ code: string }> }).issues.map(item => item.code)).toContain('schema-invalid')
    expect((answers[4] as { issues: Array<{ code: string }> }).issues.map(item => item.code)).toContain('proposal-not-found')
    expect((answers[5] as { issues: Array<{ code: string }> }).issues.map(item => item.code)).toContain('proposal-not-found')
    expect(answers[6]).toEqual({ tags: [] })
    expect(answers[7]).toEqual({ pages: [] })
    expect(answers[8]).toEqual({
      query: 'x',
      scope: { tags: [], statuses: ['available'], kinds: ['knowledge_page'] },
      hits: [],
      candidates: [],
      candidate_count: 0,
    })
    expect(answers[9]).toEqual({ error: 'no document kp_missing' })
    expect(answers[10]).toEqual({ tags: [], merged: [], suggestions: [] })
    expect((answers[11] as { issues: Array<{ code: string }> }).issues.map(item => item.code))
      .toContain('tag-merge-invalid')
    expect((answers[12] as { issues: Array<{ code: string }> }).issues.map(item => item.code))
      .toContain('tag-update-invalid')
    expect((answers[13] as { issues: Array<{ code: string }> }).issues.map(item => item.code))
      .toContain('tag-unmerge-invalid')
    expect(answers[14]).toEqual({ error: '尚未导入迁移清单' })
    expect(answers[15]).toEqual({ error: 'no migration entry sha256:missing' })
    expect(answers[16]).toEqual({ error: '尚未导入迁移清单' })
    expect(answers[17]).toEqual({ error: '尚未导入迁移清单' })
    expect(answers[18]).toEqual({ error: '尚未导入迁移清单' })
    expect(answers[19]).toEqual({ items: [] })
    expect(answers[20]).toEqual({ error: 'no inbox item missing' })
    expect(answers[21]).toEqual({ error: '材料标题不能为空' })
    expect(answers[22]).toEqual({ error: '收件箱条目不存在：inb_0123456789abcdef0123456789abcdef' })
    expect(answers[23]).toEqual({ error: 'no inbox item inb_0123456789abcdef0123456789abcdef' })
    expect(answers[24]).toEqual({ error: 'no inbox item missing' })
    expect(answers[25]).toEqual({ error: 'no inbox item missing' })
    await fixture.dispose()
  })

  it('starts an inbox discussion session through the registered handler', async () => {
    const fixture = await makeLibrary()
    const calls: { method: string; request: unknown }[] = []
    const sessionController = {
      async create(request: unknown) {
        calls.push({ method: 'create', request })
        return { sessionId: 'sess-tw' }
      },
      async prompt(request: unknown) {
        calls.push({ method: 'prompt', request })
        return { accepted: true }
      },
    }
    const stub = stubContext({ sessionController })
    apply(stub.ctx, { libraryRoot: fixture.root })
    const item = await importWikiInboxMaterial(fixture.root, {
      title: '粘贴判决',
      source_type: 'judgment',
      confidentiality: 'internal',
      text: '判决正文第一段。',
      origin: { kind: 'clip' },
    })
    const handler = stub.routes[0]?.handler as (req: IncomingMessage, res: ServerResponse) => Promise<void>
    const answers: unknown[] = []
    const res = {
      writeHead: () => {},
      end: (body: string) => { answers.push(JSON.parse(body) as unknown) },
    } as unknown as ServerResponse
    const req = {
      headers: { [GUARD_HEADER]: '1' },
      method: 'POST',
      url: '/dsh-ip-wiki/wiki/inbox/discuss',
      [Symbol.asyncIterator]: async function* requestBody() {
        yield JSON.stringify({ id: item.id })
      },
    } as unknown as IncomingMessage
    await handler(req, res)
    expect(answers[0]).toMatchObject({
      item: { id: item.id, stage: 'discussing' },
      session_id: 'sess-tw',
    })
    expect(calls[0]).toEqual({ method: 'create', request: { cwd: fixture.root } })
    expect(calls[1]).toMatchObject({
      method: 'prompt',
      request: { sessionId: 'sess-tw', mode: 'queue' },
    })
    await fixture.dispose()
  })

  it('fails loud when the composition has no Web server', () => {
    expect(() => { apply(stubContext({ omit: ['webServer'] }).ctx, { libraryRoot: '/lib' }) })
      .toThrow(/no "webServer"/u)
  })

  it('fails loud when the composition has no prompt registry', () => {
    expect(() => { apply(stubContext({ omit: ['systemPrompt'] }).ctx, { libraryRoot: '/lib' }) })
      .toThrow(/no "systemPrompt"/u)
  })

  it('fails loud when the composition has no tool registry', () => {
    expect(() => { apply(stubContext({ omit: ['tools'] }).ctx, { libraryRoot: '/lib' }) })
      .toThrow(/no "tools"/u)
  })

  it('fails loud when the row carries no library root', () => {
    expect(() => { apply(stubContext().ctx) }).toThrow(/libraryRoot is required/u)
  })
})

describe('guidance', () => {
  it('names the root, the card kinds, and the confirmation rule', () => {
    const text = guidance('/lib')
    expect(text).toContain('/lib')
    expect(text).toContain('概念卡')
    expect(text).toContain('草稿')
    expect(text).toContain('IP 知识库')
    expect(text).toContain('ip_wiki_v1_propose')
  })
})
