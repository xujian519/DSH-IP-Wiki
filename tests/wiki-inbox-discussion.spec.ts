/** Starting real DSH discussion sessions for material inbox items. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  WikiInboxError,
  importWikiInboxMaterial,
  readWikiInboxItem,
  type WikiInboxMaterialRequest,
} from '../src/host/wiki-inbox'
import {
  INBOX_DISCUSSION_PROMPT_CHARS,
  createInboxDiscussionService,
  inboxDiscussionPrompt,
  type InboxSessionControllerLike,
  type InboxSessionCreateRequest,
  type InboxSessionPromptRequest,
} from '../src/host/wiki-inbox-discussion'

const BASE: WikiInboxMaterialRequest = {
  title: '粘贴判决',
  source_type: 'judgment',
  confidentiality: 'internal',
  text: '判决正文第一段。',
  origin: { kind: 'clip' },
  captured_at: '2026-12-22T16:00:00+08:00',
}

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-inbox-discuss-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

interface Recorded {
  readonly creates: InboxSessionCreateRequest[]
  readonly prompts: InboxSessionPromptRequest[]
}

function recordingSessions(): { readonly controller: InboxSessionControllerLike; readonly recorded: Recorded } {
  const recorded: Recorded = { creates: [], prompts: [] }
  return {
    recorded,
    controller: {
      async create(request) {
        recorded.creates.push(request)
        return { sessionId: 'sess-1' }
      },
      async prompt(request) {
        recorded.prompts.push(request)
        return { accepted: true }
      },
    },
  }
}

async function expectInboxError(promise: Promise<unknown>, message: string | RegExp): Promise<void> {
  await expect(promise).rejects.toThrow(WikiInboxError)
  await expect(promise).rejects.toThrow(message)
}

describe('inboxDiscussionPrompt', () => {
  it('names the material, its Raw path and the original text', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const detail = await readWikiInboxItem(root, item.id)
    if (detail === undefined) throw new Error('expected imported inbox detail')
    const prompt = inboxDiscussionPrompt(detail)
    expect(prompt).toContain('《粘贴判决》')
    expect(prompt).toContain(item.source_id)
    expect(prompt).toContain(item.id)
    expect(prompt).toContain(`Raw/sources/${item.source_id}/extracted/content.txt`)
    expect(prompt).toContain('判决正文第一段。')
    expect(prompt).not.toContain('原文已截断')
  })

  it('truncates long text at the prompt excerpt limit', async () => {
    const text = `${'甲'.repeat(INBOX_DISCUSSION_PROMPT_CHARS)}TAIL`
    const item = await importWikiInboxMaterial(root, { ...BASE, title: '长材料', text })
    const detail = await readWikiInboxItem(root, item.id)
    if (detail === undefined) throw new Error('expected imported inbox detail')
    const prompt = inboxDiscussionPrompt(detail)
    expect(prompt).toContain('原文已截断')
    expect(prompt).toContain(`Raw/sources/${item.source_id}/extracted/content.txt`)
    expect(prompt).not.toContain('TAIL')
  })
})

describe('createInboxDiscussionService', () => {
  it('creates a session in the library root, sends the opening prompt and marks the item discussing', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const { controller, recorded } = recordingSessions()
    const service = createInboxDiscussionService({
      sessionController: () => controller,
      newRequestId: () => 'req-fixed',
    })
    const result = await service.start(root, item.id)
    expect(result).toMatchObject({
      session_id: 'sess-1',
      item: { id: item.id, source_id: item.source_id, stage: 'discussing' },
    })
    expect(recorded.creates).toEqual([{ cwd: root }])
    expect(recorded.prompts).toHaveLength(1)
    expect(recorded.prompts[0]).toMatchObject({
      requestId: 'req-fixed',
      sessionId: 'sess-1',
      mode: 'queue',
    })
    expect(recorded.prompts[0]?.content).toHaveLength(1)
    const part = recorded.prompts[0]?.content[0]
    expect(part?.type).toBe('text')
    expect(part?.text).toContain('判决正文第一段。')
    expect(part?.text).toContain(`《${BASE.title}》`)
    expect((await readWikiInboxItem(root, item.id))?.item.stage).toBe('discussing')

    expect(await service.start(root, 'missing')).toBeUndefined()
    expect(recorded.creates).toHaveLength(1)
  })

  it('generates a prompt request id when none is supplied', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const { controller, recorded } = recordingSessions()
    const service = createInboxDiscussionService({ sessionController: () => controller })
    await service.start(root, item.id)
    expect(recorded.prompts[0]?.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
  })

  it('fails with a clear error when the composition has no session controller', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const service = createInboxDiscussionService({ sessionController: () => undefined })
    await expectInboxError(service.start(root, item.id), 'DSH 会话服务不可用')
    expect((await readWikiInboxItem(root, item.id))?.item.stage).toBe('received')
  })

  it('reports session creation failures and rejects invalid session ids', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const promptCalls: InboxSessionPromptRequest[] = []
    const failureService = (create: () => Promise<{ readonly sessionId: string }>) => createInboxDiscussionService({
      sessionController: () => ({
        create,
        async prompt(request) {
          promptCalls.push(request)
          return { accepted: true }
        },
      }),
    })

    await expectInboxError(
      failureService(async () => { throw new Error('ipc down') }).start(root, item.id),
      '创建 DSH 讨论会话失败：ipc down',
    )
    await expectInboxError(
      failureService(async () => { throw 'no controller' }).start(root, item.id),
      '创建 DSH 讨论会话失败：no controller',
    )
    await expectInboxError(
      failureService(async () => ({ sessionId: '' })).start(root, item.id),
      'DSH 会话没有返回有效的会话 ID',
    )
    await expectInboxError(
      failureService(async () => ({ sessionId: undefined as unknown as string })).start(root, item.id),
      'DSH 会话没有返回有效的会话 ID',
    )
    expect(promptCalls).toHaveLength(0)
    expect((await readWikiInboxItem(root, item.id))?.item.stage).toBe('received')
  })

  it('reports prompt failures and rejected receipts without moving the stage', async () => {
    const item = await importWikiInboxMaterial(root, BASE)
    const failureService = (prompt: InboxSessionControllerLike['prompt']) => createInboxDiscussionService({
      sessionController: () => ({
        async create() {
          return { sessionId: 'sess-2' }
        },
        prompt,
      }),
    })

    await expectInboxError(
      failureService(async () => { throw new Error('network down') }).start(root, item.id),
      '发送讨论开场提示失败：network down',
    )
    await expectInboxError(
      failureService(async () => { throw 'remote refused' }).start(root, item.id),
      '发送讨论开场提示失败：remote refused',
    )
    await expectInboxError(
      failureService(async () => ({ accepted: false })).start(root, item.id),
      'DSH 会话没有接受开场提示',
    )
    expect((await readWikiInboxItem(root, item.id))?.item.stage).toBe('received')
  })
})
