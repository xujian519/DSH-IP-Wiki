/**
 * The v1 agent-facing tools: search and read the validated Wiki library, draft
 * pending proposals whose hashes are derived by the store, and list/view/confirm/
 * reject those proposals. Confirming or rejecting stays an explicit tool action,
 * matching the legacy review tool, while proposals remain invisible to formal
 * reads until confirmed.
 * @module dsh-ip-wiki/host/wiki-tools
 */
import { diffCounts, diffLines } from '../shared/diff'
import type { BatchDecision, ChangeAction, ChangeBatchRecord, Confidentiality, PageStatus } from './data-model'
import { parseMarkdownRecord } from './record-runtime'
import { enumArg, limitArg, listArg, stringArg, TEXT_OUTPUT, type ToolDefinitionLike } from './tools'
import {
  listWikiDocuments,
  readWikiDocument,
  readWikiLibrary,
  searchWikiDocuments,
  wikiTagSummaries,
  type WikiDocumentDetail,
  type WikiLibrary,
  type WikiListRow,
  type WikiRecordKind,
  type WikiRelations,
  type WikiSearchHit,
  type WikiSearchResult,
  type WikiTagSummary,
} from './wiki-read'
import {
  confirmWikiProposal,
  createWikiProposalFromDraft,
  listWikiProposals,
  readWikiProposal,
  rejectWikiProposal,
  type BatchDocument,
  type ConfirmWikiProposalRequest,
  type WikiProposal,
  type WikiProposalDraft,
} from './wiki-store'

const SEARCH_TOOL = 'ip_wiki_v1_search'
const READ_TOOL = 'ip_wiki_v1_read'
const PROPOSE_TOOL = 'ip_wiki_v1_propose'
const REVIEW_TOOL = 'ip_wiki_v1_review'

const READ_ACTIONS = ['document', 'pages', 'tags'] as const
const REVIEW_ACTIONS = ['list', 'view', 'confirm', 'reject'] as const
const PAGE_STATUSES: readonly PageStatus[] = ['draft', 'available', 'needs_review', 'superseded', 'archived']
const RECORD_KINDS: readonly WikiRecordKind[] = ['knowledge_page', 'source_summary']
const CHANGE_ACTIONS: readonly ChangeAction[] = [
  'create', 'update', 'merge', 'retitle', 'archive', 'relation_change', 'tag_change', 'tag_catalog_change',
]
const CONFIDENTIALITIES: readonly Confidentiality[] = ['public', 'internal', 'confidential']
const BATCH_KINDS: readonly ChangeBatchRecord['kind'][] = ['ingest', 'lint', 'migration', 'manual', 'rollback']
const RISKS: readonly ('key' | 'low')[] = ['key', 'low']
const DECISIONS: readonly BatchDecision['decision'][] = ['accepted', 'modified', 'rejected']

const STATUS_LABEL: Readonly<Record<PageStatus, string>> = {
  draft: '草稿',
  available: '可用',
  needs_review: '待复核',
  superseded: '已替代',
  archived: '已归档',
}

const KIND_LABEL: Readonly<Record<WikiRecordKind, string>> = {
  knowledge_page: '知识页',
  source_summary: '来源摘要',
}

/** Most preview lines one proposal view shows per body. */
const MAX_BODY_LINES = 120

/** Most out-of-scope candidates one search result renders into model text. */
const MAX_RENDERED_CANDIDATES = 20

function objectOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function propOf(args: unknown, key: string): unknown {
  const record = objectOf(args)
  return record === undefined ? undefined : record[key]
}

function requiredObjectArg(args: unknown, key: string, label: string): Record<string, unknown> {
  const object = objectOf(propOf(args, key))
  if (object === undefined) throw new Error(`${label}: ${key} 必须是对象`)
  return object
}

function optionalEnumArg<T extends string>(
  args: unknown,
  key: string,
  allowed: readonly T[],
  label: string,
): T | undefined {
  const value = propOf(args, key)
  if (value === undefined) return undefined
  const matched = allowed.find(candidate => candidate === value)
  if (matched === undefined) throw new Error(`${label} 必须是 ${allowed.join(' / ')} 之一`)
  return matched
}

function enumListArg<T extends string>(
  args: unknown,
  key: string,
  allowed: readonly T[],
  label: string,
): T[] | undefined {
  const values = listArg(args, key)
  if (values === undefined) return undefined
  return values.map((value) => {
    const matched = allowed.find(candidate => candidate === value)
    if (matched === undefined) throw new Error(`${label} 包含未知值：${value}`)
    return matched
  })
}

function documentsArg(args: unknown, label: string): BatchDocument[] | undefined {
  const value = propOf(args, 'documents')
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error(`${label}: documents 必须是数组`)
  return value.map((item, index) => {
    const object = objectOf(item)
    if (object === undefined) throw new Error(`${label}: documents[${String(index)}] 必须是对象`)
    const targetId = stringArg(object, 'target_id')
    if (targetId === undefined) {
      throw new Error(`${label}: documents[${String(index)}].target_id 必填，且必须是非空字符串`)
    }
    const content = object.content
    if (typeof content !== 'string') throw new Error(`${label}: documents[${String(index)}].content 必须是字符串`)
    return { target_id: targetId, content }
  })
}

function decisionsArg(args: unknown, label: string, now: string): BatchDecision[] | undefined {
  const value = propOf(args, 'decisions')
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error(`${label}: decisions 必须是数组`)
  return value.map((item, index) => {
    const decision = objectOf(item)
    if (decision === undefined) throw new Error(`${label}: decisions[${String(index)}] 必须是对象`)
    const changeId = stringArg(decision, 'change_id')
    if (changeId === undefined) {
      throw new Error(`${label}: decisions[${String(index)}].change_id 必填，且必须是非空字符串`)
    }
    const choice = enumArg(decision, 'decision', DECISIONS)
    if (choice === undefined) {
      throw new Error(`${label}: decisions[${String(index)}].decision 必须是 ${DECISIONS.join(' / ')} 之一`)
    }
    const rawDecidedAt = decision.decided_at
    const note = decision.note
    return {
      change_id: changeId,
      decision: choice,
      decided_at: typeof rawDecidedAt === 'string' ? rawDecidedAt : now,
      ...(typeof note === 'string' ? { note } : {}),
    }
  })
}

function draftArg(args: unknown): WikiProposalDraft {
  const raw = requiredObjectArg(args, 'batch', PROPOSE_TOOL)
  const changesRaw = propOf(raw, 'changes')
  if (!Array.isArray(changesRaw)) throw new Error(`${PROPOSE_TOOL}: batch.changes 必须是数组`)
  const changes = changesRaw.map((item, index) => {
    const change = objectOf(item)
    if (change === undefined) throw new Error(`${PROPOSE_TOOL}: batch.changes[${String(index)}] 必须是对象`)
    const action = enumArg(change, 'action', CHANGE_ACTIONS)
    if (action === undefined) {
      throw new Error(`${PROPOSE_TOOL}: batch.changes[${String(index)}].action 必须是 ${CHANGE_ACTIONS.join(' / ')} 之一`)
    }
    const targetId = stringArg(change, 'target_id')
    if (targetId === undefined) {
      throw new Error(`${PROPOSE_TOOL}: batch.changes[${String(index)}].target_id 必填，且必须是非空字符串`)
    }
    const reason = stringArg(change, 'reason')
    if (reason === undefined) {
      throw new Error(`${PROPOSE_TOOL}: batch.changes[${String(index)}].reason 必填，且必须是非空字符串`)
    }
    const id = stringArg(change, 'id')
    const risk = optionalEnumArg(change, 'risk', RISKS, `${PROPOSE_TOOL}: batch.changes[${String(index)}].risk`)
    return {
      ...(id === undefined ? {} : { id }),
      action,
      target_id: targetId,
      ...(risk === undefined ? {} : { risk }),
      reason,
    }
  })
  const confidentiality = enumArg(raw, 'confidentiality', CONFIDENTIALITIES)
  if (confidentiality === undefined) {
    throw new Error(`${PROPOSE_TOOL}: batch.confidentiality 必须是 ${CONFIDENTIALITIES.join(' / ')} 之一`)
  }
  const id = stringArg(raw, 'id')
  const kind = optionalEnumArg(raw, 'kind', BATCH_KINDS, `${PROPOSE_TOOL}: batch.kind`)
  const sourceIds = listArg(raw, 'source_ids')
  const createdAt = stringArg(raw, 'created_at')
  return {
    ...(id === undefined ? {} : { id }),
    ...(kind === undefined ? {} : { kind }),
    ...(sourceIds === undefined ? {} : { source_ids: sourceIds }),
    confidentiality,
    ...(createdAt === undefined ? {} : { created_at: createdAt }),
    changes,
  }
}

function renderRow(row: WikiListRow): string {
  const tags = row.tags.length === 0 ? '' : `｜标签：${row.tags.join('、')}`
  return `- ${row.title}（${row.id}｜${STATUS_LABEL[row.status]}｜${KIND_LABEL[row.record_type]}）${tags}\n  摘要：${row.summary}`
}

function renderSearchHit(hit: WikiSearchHit): string {
  const tags = hit.tags.length === 0 ? '' : `｜标签：${hit.tags.join('、')}`
  const snippet = hit.snippet === '' ? '' : `\n  ${hit.snippet}`
  return `- ${hit.title}（${hit.id}｜${STATUS_LABEL[hit.status]}｜${KIND_LABEL[hit.record_type]}｜命中：${hit.matched.join('/')}）${tags}${snippet}`
}

function renderWikiSearch(result: WikiSearchResult): string {
  const { scope } = result
  const scopeText = `标签：${scope.tags.length === 0 ? '不限' : scope.tags.join('、')}；状态：${scope.statuses.join('/')}；类型：${scope.kinds.map(kind => KIND_LABEL[kind]).join('/')}`
  if (result.hits.length === 0 && result.candidate_count === 0) {
    return `没有命中（查询：${result.query}；${scopeText}）。`
  }
  const lines = [`查询：${result.query}｜${scopeText}`]
  if (result.hits.length === 0) {
    lines.push('正式命中 0 条。')
  } else {
    lines.push(`正式命中 ${String(result.hits.length)} 条：`, ...result.hits.map(renderSearchHit))
  }
  if (result.candidate_count > 0) {
    const shown = result.candidates.slice(0, MAX_RENDERED_CANDIDATES)
    lines.push(`范围外候选 ${String(result.candidate_count)} 条（状态或类型不在当前范围）：`, ...shown.map(renderSearchHit))
    if (result.candidate_count > shown.length) {
      lines.push(`其余 ${String(result.candidate_count - shown.length)} 条候选已省略；请用状态或类型筛选缩小范围。`)
    }
  }
  lines.push('用 ip_wiki_v1_read(action="document", id="…") 读取命中文档。')
  return lines.join('\n')
}

function renderRelations(relations: WikiRelations): string {
  const items = [
    ...relations.outgoing.map(item => `- 出：${item.relation.type} → ${item.target.title}（${item.target.id}）${item.relation.rationale === undefined ? '' : `｜${item.relation.rationale}`}`),
    ...relations.incoming.map(item => `- 入：${item.source.title}（${item.source.id}）→ ${item.relation.type}${item.relation.rationale === undefined ? '' : `｜${item.relation.rationale}`}`),
  ]
  return ['关系：', ...(items.length === 0 ? ['（无）'] : items)].join('\n')
}

function renderDocument(detail: WikiDocumentDetail): string {
  const { record } = detail.document
  const tags = record.tags ?? []
  const lines = [
    `# ${record.title}`,
    `ID：${record.id}｜类型：${KIND_LABEL[record.record_type]}｜状态：${STATUS_LABEL[record.status]}｜保密：${record.confidentiality}`,
    `更新时间：${record.updated_at}｜标签：${tags.length === 0 ? '（无）' : tags.join('、')}`,
  ]
  if (record.record_type === 'source_summary') lines.push(`来源：${record.source_id}`)
  lines.push(
    '证据：',
    ...record.evidence.map(item => `- ${item.id}｜${item.role}｜${item.source_id}｜${item.quote}`),
    renderRelations(detail.relations),
    '',
    detail.document.body,
  )
  return lines.join('\n')
}

function renderTagSummaries(tags: readonly WikiTagSummary[]): string {
  return [
    `活动标签 ${String(tags.length)} 个：`,
    ...tags.map(tag => `- ${tag.label}（${tag.id}）｜可用 ${String(tag.counts.available)}｜待复核 ${String(tag.counts.needs_review)}｜草稿 ${String(tag.counts.draft)}`),
  ].join('\n')
}

function renderPages(rows: readonly WikiListRow[], limit: number): string {
  if (rows.length === 0) return '当前范围没有页面。'
  const shown = rows.slice(0, limit)
  const lines = [`共 ${String(rows.length)} 条：`, ...shown.map(renderRow)]
  if (rows.length > shown.length) lines.push(`…（还有 ${String(rows.length - shown.length)} 条）`)
  return lines.join('\n')
}

function previewBlock(lines: readonly string[]): string[] {
  const shown = lines.slice(0, MAX_BODY_LINES)
  return shown.length === lines.length ? shown : [...shown, `…（还有 ${String(lines.length - shown.length)} 行）`]
}

function renderProposal(proposal: WikiProposal): string {
  const { batch } = proposal
  return [
    `已生成待确认提案 ${batch.id}（尚未写库）。`,
    `状态 ${batch.status}｜类型 ${batch.kind}｜保密 ${batch.confidentiality}`,
    `变更 ${String(batch.changes.length)} 项：`,
    ...batch.changes.map(change => `- ${change.id}｜${change.action}｜风险 ${change.risk}｜目标 ${change.target_id}｜${change.reason}`),
    `正文 ${String(proposal.documents.length)} 份：${proposal.documents.map(document => document.target_id).join('、')}`,
    `查看：ip_wiki_v1_review(action="view", id="${batch.id}")；确认：action="confirm"；拒绝：action="reject"。`,
  ].join('\n')
}

function renderProposalList(proposals: readonly WikiProposal[]): string {
  if (proposals.length === 0) return '没有待确认提案。'
  return [
    `待确认提案 ${String(proposals.length)} 份：`,
    ...proposals.map(proposal => `- ${proposal.batch.id}｜类型 ${proposal.batch.kind}｜变更 ${String(proposal.batch.changes.length)} 项｜创建于 ${proposal.batch.created_at}`),
  ].join('\n')
}

function renderProposalView(proposal: WikiProposal, library: WikiLibrary): string {
  const { batch } = proposal
  const lines = [
    `提案 ${batch.id}（状态 ${batch.status}｜类型 ${batch.kind}｜保密 ${batch.confidentiality}｜创建于 ${batch.created_at}）`,
    `变更 ${String(batch.changes.length)} 项：`,
    ...batch.changes.map(change => `- ${change.id}｜${change.action}｜风险 ${change.risk}｜目标 ${change.target_id}｜${change.reason}`),
  ]
  for (const document of proposal.documents) {
    lines.push('', `正文：${document.target_id}`)
    if (document.target_id === 'tags') {
      lines.push(...previewBlock(document.content.split('\n')))
      continue
    }
    const existing = library.documents.find(item => item.record.id === document.target_id)
    const before = existing === undefined ? '' : existing.body
    const after = parseMarkdownRecord(document.content).body
    const diff = diffLines(before, after)
    const counts = diffCounts(diff)
    lines.push(`差异：+${String(counts.added)} / -${String(counts.removed)} 行`)
    lines.push(...previewBlock(diff.map(line =>
      `${line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}${line.text}`)))
  }
  return lines.join('\n')
}

/**
 * Build the v1 agent tools.
 * @param deps - the absolute library root.
 * @returns the definitions, in registration order.
 */
export function ipWikiV1Tools(deps: { readonly libraryRoot: string }): ToolDefinitionLike[] {
  const { libraryRoot } = deps
  return [
    {
      name: SEARCH_TOOL,
      description: '在 v1 IP 知识库里全文检索。默认只搜 available 知识页；标签多选取交集，'
        + '可限定状态与类型；不在当前范围内的命中单列为候选。返回稳定 ID，用于 ip_wiki_v1_read。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索词，空白分隔的多个词必须同时出现。' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签 ID；多个标签取交集。' },
          statuses: { type: 'array', items: { type: 'string', enum: [...PAGE_STATUSES] }, description: '页面状态，默认 available。' },
          kinds: { type: 'array', items: { type: 'string', enum: [...RECORD_KINDS] }, description: '记录类型，默认 knowledge_page。' },
          limit: { type: 'integer', description: '正式命中上限，默认 8，最多 50。' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const query = stringArg(args, 'query')
        if (query === undefined) throw new Error(`${SEARCH_TOOL}: query 必填，且必须是非空字符串`)
        const tags = listArg(args, 'tags')
        const statuses = enumListArg(args, 'statuses', PAGE_STATUSES, `${SEARCH_TOOL}: statuses`)
        const kinds = enumListArg(args, 'kinds', RECORD_KINDS, `${SEARCH_TOOL}: kinds`)
        const library = await readWikiLibrary(libraryRoot)
        const result = searchWikiDocuments(library, query, {
          limit: limitArg(args, 'limit'),
          ...(tags === undefined ? {} : { tags }),
          ...(statuses === undefined ? {} : { statuses }),
          ...(kinds === undefined ? {} : { kinds }),
        })
        return { text: renderWikiSearch(result) }
      },
    },
    {
      name: READ_TOOL,
      description: '读取 v1 IP 知识库：action=document 按稳定 ID 读正文、元信息、证据与双向关系；'
        + 'action=pages 按标签/状态/类型列页面；action=tags 列活动标签与计数。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...READ_ACTIONS], description: '要读取的视图。' },
          id: { type: 'string', description: 'action=document 时的稳定 ID，如 kp_… 或 ss_…。' },
          tags: { type: 'array', items: { type: 'string' }, description: 'action=pages 时的标签 ID 交集。' },
          statuses: { type: 'array', items: { type: 'string', enum: [...PAGE_STATUSES] }, description: 'action=pages 时的页面状态。' },
          kinds: { type: 'array', items: { type: 'string', enum: [...RECORD_KINDS] }, description: 'action=pages 时的记录类型。' },
          limit: { type: 'integer', description: 'action=pages 的条数上限，默认 8，最多 50。' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = enumArg(args, 'action', READ_ACTIONS)
        if (action === undefined) throw new Error(`${READ_TOOL}: action 必须是 ${READ_ACTIONS.join(' / ')} 之一`)
        const library = await readWikiLibrary(libraryRoot)
        if (action === 'document') {
          const id = stringArg(args, 'id')
          if (id === undefined) throw new Error(`${READ_TOOL}: action=document 需要 id`)
          const detail = readWikiDocument(library, id)
          if (detail === undefined) throw new Error(`${READ_TOOL}: 库里没有这篇文档：${id}`)
          return { text: renderDocument(detail) }
        }
        if (action === 'tags') {
          return { text: renderTagSummaries(wikiTagSummaries(library.snapshot)) }
        }
        const tags = listArg(args, 'tags')
        const statuses = enumListArg(args, 'statuses', PAGE_STATUSES, `${READ_TOOL}: statuses`)
        const kinds = enumListArg(args, 'kinds', RECORD_KINDS, `${READ_TOOL}: kinds`)
        const rows = listWikiDocuments(library, {
          ...(tags === undefined ? {} : { tags }),
          ...(statuses === undefined ? {} : { statuses }),
          ...(kinds === undefined ? {} : { kinds }),
        })
        return { text: renderPages(rows, limitArg(args, 'limit')) }
      },
    },
    {
      name: PROPOSE_TOOL,
      description: '生成一份待确认的 v1 变更提案（只写待确认区，不修改 Wiki）。'
        + '服务端派生批次 ID、变更 ID、schema_snapshot 与前后文件哈希；每项变更必须提供完整 after 正文。'
        + '新建页面、正文/状态/范围/证据变化必须标为 key（省略时默认 key）；仅标题/别名、标签或一般关联可标 low。',
      parameters: {
        type: 'object',
        properties: {
          batch: {
            type: 'object',
            description: '精简批次：confidentiality、changes 必填；id/kind/source_ids/created_at 可省略并由服务端派生。',
            additionalProperties: true,
          },
          documents: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                target_id: { type: 'string' },
                content: { type: 'string' },
              },
              required: ['target_id', 'content'],
              additionalProperties: false,
            },
            description: '每项变更对应的完整 after 正文。',
          },
        },
        required: ['batch', 'documents'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const draft = draftArg(args)
        const documents = documentsArg(args, PROPOSE_TOOL)
        if (documents === undefined) throw new Error(`${PROPOSE_TOOL}: documents 必填，必须是数组`)
        return { text: renderProposal(await createWikiProposalFromDraft(libraryRoot, draft, documents)) }
      },
    },
    {
      name: REVIEW_TOOL,
      description: '待确认 v1 提案的列表、查看、确认与拒绝：action=list 列出全部；view 查看批次与正文差异；'
        + 'confirm 落库（关键变化须逐项提供 accepted/modified/rejected 决定，改后正文须对应 modified）；reject 写成 rejected 批次。'
        + '未提供 decided_at 时由服务端填当前时间。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...REVIEW_ACTIONS], description: '要做的动作。' },
          id: { type: 'string', description: '提案批次 ID（action=list 之外必填）。' },
          confirmed_at: { type: 'string', description: 'confirm 时的确认时间；省略则用当前时间。' },
          decisions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                change_id: { type: 'string' },
                decision: { type: 'string', enum: [...DECISIONS] },
                decided_at: { type: 'string' },
                note: { type: 'string' },
              },
              required: ['change_id', 'decision'],
              additionalProperties: false,
            },
            description: '逐项决定。',
          },
          documents: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                target_id: { type: 'string' },
                content: { type: 'string' },
              },
              required: ['target_id', 'content'],
              additionalProperties: false,
            },
            description: 'confirm 时的替换正文（对应 modified 决定）。',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const action = enumArg(args, 'action', REVIEW_ACTIONS)
        if (action === undefined) throw new Error(`${REVIEW_TOOL}: action 必须是 ${REVIEW_ACTIONS.join(' / ')} 之一`)
        if (action === 'list') return { text: renderProposalList(await listWikiProposals(libraryRoot)) }
        const id = stringArg(args, 'id')
        if (id === undefined) throw new Error(`${REVIEW_TOOL}: action=${action} 需要 id`)
        if (action === 'view') {
          const proposal = await readWikiProposal(libraryRoot, id)
          if (proposal === undefined) throw new Error(`${REVIEW_TOOL}: 没有这份待确认提案：${id}`)
          return { text: renderProposalView(proposal, await readWikiLibrary(libraryRoot)) }
        }
        const now = new Date().toISOString()
        if (action === 'confirm') {
          const decisions = decisionsArg(args, REVIEW_TOOL, now)
          const documents = documentsArg(args, REVIEW_TOOL)
          const request: ConfirmWikiProposalRequest = {
            confirmed_at: stringArg(args, 'confirmed_at') ?? now,
            ...(decisions === undefined ? {} : { decisions }),
            ...(documents === undefined ? {} : { documents }),
          }
          const result = await confirmWikiProposal(libraryRoot, id, request)
          return {
            text: `✅ 已确认提案 ${result.batch_id}：写入 ${String(result.documents.length)} 份（${result.documents.map(document => `${document.path}@${document.revision_id}`).join('、')}）。`,
          }
        }
        const decisions = decisionsArg(args, REVIEW_TOOL, now)
        const rejected = await rejectWikiProposal(libraryRoot, id, decisions === undefined ? {} : { decisions })
        return {
          text: `提案 ${rejected.id} 已拒绝（状态 ${rejected.status}，决定 ${String(rejected.decisions?.length ?? 0)} 项）。`,
        }
      },
    },
  ]
}
