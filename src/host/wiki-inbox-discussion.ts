/**
 * Start a real DSH discussion session for one material inbox item.
 *
 * The Host creates a new DSH session with the knowledge library root as its
 * working directory, sends one opening prompt that names the material and its
 * Raw source, and only then moves the inbox item to `discussing`. Nothing here
 * writes `Wiki/` or `Raw/`; the proposal flow stays with the agent tools and
 * the existing confirmation routes.
 *
 * @module dsh-ip-wiki/host/wiki-inbox-discussion
 */
import { randomUUID } from 'node:crypto'
import {
  WikiInboxError,
  readWikiInboxItem,
  setWikiInboxStage,
  type InboxItem,
  type WikiInboxDetail,
} from './wiki-inbox'

/** Largest excerpt of the original material embedded in the opening prompt, in characters. */
export const INBOX_DISCUSSION_PROMPT_CHARS = 4_000

/** Request to create one DSH session for an inbox discussion. */
export interface InboxSessionCreateRequest {
  readonly cwd: string
}

/** One text part of the opening prompt. */
export interface InboxSessionPromptPart {
  readonly type: 'text'
  readonly text: string
}

/** Request to admit one opening prompt into a DSH session inbox. */
export interface InboxSessionPromptRequest {
  readonly requestId: string
  readonly sessionId: string
  readonly mode: 'queue'
  readonly content: readonly InboxSessionPromptPart[]
}

/** Structural slice of DSH's session controller this service needs. */
export interface InboxSessionControllerLike {
  create(request: InboxSessionCreateRequest): Promise<{ readonly sessionId: string }>
  prompt(request: InboxSessionPromptRequest, signal: AbortSignal): Promise<{ readonly accepted: boolean }>
}

/** One inbox item and the DSH session created to discuss it. */
export interface WikiInboxDiscussion {
  readonly item: InboxItem
  readonly session_id: string
}

/** Collaborators the discussion starter needs. */
export interface InboxDiscussionDeps {
  /** Resolve the live session controller on demand; absent compositions stay loadable. */
  readonly sessionController: () => InboxSessionControllerLike | undefined
  /** Mint one prompt request id per start; defaults to a random UUID. */
  readonly newRequestId?: () => string
}

/** Service that starts DSH discussion sessions for inbox items. */
export interface InboxDiscussionService {
  /**
   * Create a DSH session for one inbox item, send its opening prompt and mark it `discussing`.
   * @param root - library root, used as the session working directory.
   * @param id - the inbox item id.
   * @returns the updated item and the new session id, or `undefined` when the item is absent.
   */
  start(root: string, id: string): Promise<WikiInboxDiscussion | undefined>
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Build the opening prompt sent into a new discussion session.
 * @param detail - the inbox item with its Raw source and original text.
 * @returns the prompt naming the material, its Raw path and the excerpt.
 */
export function inboxDiscussionPrompt(detail: WikiInboxDetail): string {
  const sourcePath = `Raw/sources/${detail.item.source_id}/extracted/content.txt`
  const excerpt = detail.content.length > INBOX_DISCUSSION_PROMPT_CHARS
    ? `${detail.content.slice(0, INBOX_DISCUSSION_PROMPT_CHARS)}\n（原文已截断，完整内容见 ${sourcePath}）`
    : detail.content
  return [
    `开始整理材料《${detail.item.title}》。`,
    `来源 ID：${detail.item.source_id}`,
    `收件箱条目：${detail.item.id}`,
    `原文位置（相对知识库根）：${sourcePath}`,
    '',
    '请先阅读材料，用少量要点和我讨论关键收获，以及建议新建或更新的 Wiki 页面与标签。',
    '未经我确认，不要写入 Wiki/、修改 Raw/ 或提交提案；我同意后请用 ip_wiki_v1_propose 生成待确认提案，由我确认。',
    '',
    '材料原文：',
    excerpt,
  ].join('\n')
}

/**
 * Create the inbox discussion starter.
 * @param deps - the session controller resolver and prompt id factory.
 * @returns the service used by the inbox route.
 */
export function createInboxDiscussionService(deps: InboxDiscussionDeps): InboxDiscussionService {
  return {
    async start(root, id) {
      const detail = await readWikiInboxItem(root, id)
      if (detail === undefined) return undefined
      const sessions = deps.sessionController()
      if (sessions === undefined) {
        throw new WikiInboxError('DSH 会话服务不可用：当前组合缺少 sessionController')
      }
      let created: { readonly sessionId: string }
      try {
        created = await sessions.create({ cwd: root })
      } catch (cause) {
        throw new WikiInboxError(`创建 DSH 讨论会话失败：${messageOf(cause)}`)
      }
      if (typeof created.sessionId !== 'string' || created.sessionId === '') {
        throw new WikiInboxError('DSH 会话没有返回有效的会话 ID')
      }
      const requestId = (deps.newRequestId ?? randomUUID)()
      let receipt: { readonly accepted: boolean }
      try {
        receipt = await sessions.prompt({
          requestId,
          sessionId: created.sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: inboxDiscussionPrompt(detail) }],
        }, new AbortController().signal)
      } catch (cause) {
        throw new WikiInboxError(`发送讨论开场提示失败：${messageOf(cause)}`)
      }
      if (receipt.accepted !== true) {
        throw new WikiInboxError('DSH 会话没有接受开场提示')
      }
      const item = await setWikiInboxStage(root, { id, stage: 'discussing' })
      return { item, session_id: created.sessionId }
    },
  }
}
