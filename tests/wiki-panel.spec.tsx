// @vitest-environment jsdom
/** The v1 knowledge reader inside the panel: browse, search, relations and proposal decisions. */
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LibraryPanel } from '../src/client/IpWikiPage'
import { WikiLibraryPanel, setScrollTop } from '../src/client/WikiPanel'
import {
  PINNED_TAGS_KEY,
  RECENT_DOCS_KEY,
  parseRecentDocuments,
  type RecentDocument,
} from '../src/client/wiki-prefs'
import type { HostApi } from '../src/client/host-api'
import type {
  BatchDecision,
  ChangeBatchChange,
  EvidenceRecord,
  EvidenceRole,
  KnowledgePageRecord,
  RelationType,
  SourceSummaryRecord,
} from '../src/host/data-model'
import type {
  WikiDocumentDetail,
  WikiListRow,
  WikiMatchField,
  WikiRelationView,
  WikiSearchHit,
  WikiSearchOptions,
  WikiSearchResult,
  WikiTagCenter,
  WikiTagSummary,
} from '../src/host/wiki-read'
import type {
  LegacyCardRecord,
  LegacyMigrationEntry,
  LegacyMigrationEntryOriginal as MigrationOriginal,
  LegacyMigrationFlag,
} from '../src/host/legacy-migration'
import type { InboxItem, WikiInboxDetail, WikiInboxRemoveResult } from '../src/host/wiki-inbox'
import type { WikiInboxNeighbors } from '../src/host/wiki-inbox-neighbors'
import type {
  LegacyMigrationArchiveBrowseRow,
  LegacyMigrationArchivePage,
  LegacyMigrationArchiveStream,
  LegacyMigrationDecision,
  LegacyMigrationDecisionResult,
  LegacyMigrationEntryDetail,
  LegacyMigrationReopenResult,
  LegacyMigrationEntrySummary,
  LegacyMigrationReview,
} from '../src/host/wiki-migration'
import type {
  BatchCommitResult,
  BatchDocument,
  WikiProposal,
  WikiTagUnmergeResult,
  WikiTagUnmergeSkip,
} from '../src/host/wiki-store'
import type { LibraryStatus, LibraryTree } from '../src/shared/card'
import { defined, mount, type Mounted } from './dom'

const NOW = '2026-12-22T16:00:00+08:00'

const TAGS: readonly WikiTagSummary[] = [
  {
    id: 'tg_creative',
    label: '创造性',
    aliases: ['创造性判断'],
    counts: { draft: 1, available: 2, needs_review: 1, superseded: 0, archived: 0 },
  },
  {
    id: 'tg_reply',
    label: '答复策略',
    aliases: [],
    counts: { draft: 0, available: 1, needs_review: 0, superseded: 0, archived: 0 },
  },
]

function row(over: Partial<WikiListRow> & { readonly id: string; readonly title: string }): WikiListRow {
  return {
    record_type: 'knowledge_page',
    status: 'available',
    tags: [],
    updated_at: NOW,
    summary: '',
    ...over,
  }
}

const ROWS: readonly WikiListRow[] = [
  row({ id: 'kp_A', title: '创造性判断的三步法', tags: ['tg_creative'], summary: '判断显而易见需要三步法。' }),
  row({ id: 'kp_B', title: '答复策略', tags: ['tg_creative', 'tg_reply'], summary: '先讲技术问题再讲修改。' }),
  row({ id: 'kp_D', title: '整理中的草稿', status: 'draft', tags: ['tg_creative'] }),
  row({ id: 'kp_R', title: '待复核页', status: 'needs_review', tags: ['tg_creative'], summary: '依据已变化。' }),
  row({ id: 'ss_A', record_type: 'source_summary', title: '来源摘要甲', tags: ['tg_creative'], summary: '一份判决的核心。' }),
]

const SAMPLE_AVAILABLE = row({ id: 'kp_S1', title: '代表页一', tags: ['tg_creative'], summary: '可用代表页。' })
const SAMPLE_DRAFT = row({ id: 'kp_S2', title: '草稿代表页', status: 'draft', tags: ['tg_creative'], summary: '草稿代表页。' })

const TAG_CENTER: WikiTagCenter = {
  tags: [
    {
      id: 'tg_creative',
      label: '创造性',
      aliases: ['创造性判断'],
      counts: { draft: 1, available: 2, needs_review: 1, superseded: 0, archived: 0 },
      page_count: 4,
      source_count: 1,
      recent_used_at: NOW,
      sample_pages: [SAMPLE_AVAILABLE, SAMPLE_DRAFT],
    },
    {
      id: 'tg_judge',
      label: '创造性判断',
      aliases: [],
      counts: { draft: 0, available: 2, needs_review: 0, superseded: 0, archived: 0 },
      page_count: 2,
      source_count: 0,
      recent_used_at: null,
      sample_pages: [],
    },
    {
      id: 'tg_reply',
      label: '答复策略',
      aliases: [],
      counts: { draft: 0, available: 1, needs_review: 0, superseded: 0, archived: 0 },
      page_count: 1,
      source_count: 0,
      recent_used_at: NOW,
      sample_pages: [],
    },
  ],
  merged: [{
    id: 'tg_old',
    label: '旧创造',
    aliases: ['旧名'],
    merged_into: 'tg_creative',
    merged_into_label: '创造性',
    merged_at: NOW,
  }],
  suggestions: [
    { tag_ids: ['tg_creative', 'tg_judge'], reason: 'label_contains', shared_pages: 1 },
    { tag_ids: ['tg_creative', 'tg_reply'], reason: 'alias_match', shared_pages: 0 },
    { tag_ids: ['tg_creative', 'tg_missing'], reason: 'alias_match', shared_pages: 0 },
  ],
}

const EMPTY_TAG_CENTER: WikiTagCenter = { tags: [], merged: [], suggestions: [] }

function evidence(id: string, sourceId: string, role: EvidenceRole): EvidenceRecord {
  return { id, source_id: sourceId, role, quote: '引文内容', quote_sha256: 'sha256:x', locator: { page: 1 } }
}

function page(over: Partial<KnowledgePageRecord> & { readonly id: string; readonly title: string }): KnowledgePageRecord {
  return {
    schema_version: 1,
    record_type: 'knowledge_page',
    status: 'available',
    confidentiality: 'public',
    scope: { jurisdictions: [], procedures: [] },
    evidence: [],
    created_at: NOW,
    updated_at: NOW,
    ...over,
  }
}

function summary(
  over: Partial<SourceSummaryRecord> & { readonly id: string; readonly title: string; readonly source_id: string },
): SourceSummaryRecord {
  return {
    schema_version: 1,
    record_type: 'source_summary',
    status: 'available',
    confidentiality: 'public',
    evidence: [],
    created_at: NOW,
    updated_at: NOW,
    ...over,
  }
}

function relationView(
  id: string,
  type: RelationType,
  source: WikiRelationView['source'],
  target: WikiRelationView['target'],
  rationale?: string,
): WikiRelationView {
  return {
    relation: {
      id,
      type,
      target_id: target.id,
      ...(rationale === undefined ? {} : { rationale }),
    },
    source,
    target,
  }
}

function detail(
  record: KnowledgePageRecord | SourceSummaryRecord,
  body: string,
  outgoing: readonly WikiRelationView[] = [],
  incoming: readonly WikiRelationView[] = [],
  sha256?: string,
): WikiDocumentDetail {
  return {
    document: { record, body, ...(sha256 === undefined ? {} : { sha256 }) },
    relations: { outgoing, incoming },
  }
}

const KP_A = page({
  id: 'kp_A',
  title: '创造性判断的三步法',
  tags: ['tg_creative', 'tg_unknown'],
  evidence: [evidence('ev_A', 'src_A', 'supports'), evidence('ev_B', 'src_B', 'context')],
})
const KP_B = page({ id: 'kp_B', title: '答复策略', tags: ['tg_creative', 'tg_reply'] })
const KP_D = page({ id: 'kp_D', title: '整理中的草稿', status: 'draft', tags: ['tg_creative'] })
const KP_R = page({ id: 'kp_R', title: '待复核页', status: 'needs_review', tags: ['tg_creative'] })
const SS_A = summary({
  id: 'ss_A',
  title: '来源摘要甲',
  source_id: 'src_A',
  tags: [],
  evidence: [evidence('ev_S', 'src_A', 'contradicts')],
})

const DOCS: Readonly<Record<string, WikiDocumentDetail>> = {
  kp_A: detail(
    KP_A,
    '# 创造性判断的三步法\n\n判断显而易见需要三步法。\n\n## 判断顺序\n\n先确定最接近的现有技术。',
    [relationView('rel_out', 'limits', { id: 'kp_A', record_type: 'knowledge_page', title: KP_A.title, status: 'available' }, { id: 'kp_B', record_type: 'knowledge_page', title: KP_B.title, status: 'available' }, '只在答复程序适用')],
    [relationView('rel_in', 'related', { id: 'ss_A', record_type: 'source_summary', title: '', status: 'available' }, { id: 'kp_A', record_type: 'knowledge_page', title: KP_A.title, status: 'available' })],
  ),
  kp_B: detail(KP_B, '# 答复策略\n\n先讲技术问题。'),
  kp_D: detail(KP_D, '整理中的正文。', [], []),
  kp_R: detail(
    KP_R,
    '待复核的正文。',
    [],
    [relationView('rel_review', 'contradicts', { id: 'ss_A', record_type: 'source_summary', title: '来源摘要甲', status: 'available' }, { id: 'kp_R', record_type: 'knowledge_page', title: KP_R.title, status: 'needs_review' }, '来源相反')],
  ),
  ss_A: detail(SS_A, '来源摘要正文。'),
  ss_B: detail(
    summary({ id: 'ss_B', title: '来源摘要乙', source_id: 'src_B', confidentiality: 'internal' }),
    '另一份摘要。',
  ),
}

const HIT_A: WikiSearchHit = {
  ...row({ id: 'kp_A', title: '创造性判断的三步法', tags: ['tg_creative'], summary: '判断显而易见需要三步法。' }),
  matched: ['title', 'body'] as readonly WikiMatchField[],
  snippet: '…需要三步法…',
}

const HIT_D: WikiSearchHit = {
  ...row({ id: 'kp_D', title: '整理中的草稿', status: 'draft', summary: '整理中的摘要。' }),
  matched: ['body'] as readonly WikiMatchField[],
  snippet: '',
}

function change(over: Partial<ChangeBatchChange> & Pick<ChangeBatchChange, 'id' | 'action' | 'target_id' | 'risk'>): ChangeBatchChange {
  return {
    before_sha256: null,
    after_sha256: 'sha256:after',
    reason: '原因',
    ...over,
  }
}

function proposal(id: string, kind: WikiProposal['batch']['kind'], changes: readonly ChangeBatchChange[]): WikiProposal {
  const documents: BatchDocument[] = changes
    .filter(item => item.target_id !== 'tags')
    .map(item => ({ target_id: item.target_id, content: `---\nid: ${item.target_id}\n---\n` }))
  return {
    batch: {
      schema_version: 1,
      id,
      status: 'pending',
      kind,
      confidentiality: 'public',
      created_at: NOW,
      changes: [...changes],
    },
    documents,
  }
}

const PROPOSAL = proposal('bt_1', 'ingest', [
  change({ id: 'chg_key', action: 'create', target_id: 'kp_A', risk: 'key', reason: '新建主题页' }),
  change({ id: 'chg_low', action: 'retitle', target_id: 'kp_B', risk: 'low', reason: '调整标题' }),
])

const EMPTY_PROPOSAL = proposal('bt_2', 'lint', [])

const DIFF_PROPOSAL: WikiProposal = {
  batch: {
    schema_version: 1,
    id: 'bt_diff',
    status: 'pending',
    kind: 'manual',
    confidentiality: 'public',
    created_at: NOW,
    changes: [
      change({ id: 'chg_a', action: 'update', target_id: 'kp_A', risk: 'key', reason: '更新正文' }),
      change({ id: 'chg_new', action: 'create', target_id: 'kp_NEW', risk: 'key', reason: '新建页' }),
      change({ id: 'chg_tags', action: 'tag_catalog_change', target_id: 'tags', risk: 'low', reason: '标签目录' }),
      change({ id: 'chg_b', action: 'retitle', target_id: 'kp_B', risk: 'low', reason: '只改标题' }),
      change({ id: 'chg_gone', action: 'update', target_id: 'kp_GONE', risk: 'key', reason: '当前正文不可用' }),
      change({ id: 'chg_missing', action: 'create', target_id: 'kp_MISSING', risk: 'key', reason: '缺正文' }),
    ],
  },
  documents: [
    {
      target_id: 'kp_A',
      content: '---\nid: kp_A\n---\n# 创造性判断的三步法\n\n判断显而易见需要三步法。\n\n新增结论。\n',
    },
    { target_id: 'kp_NEW', content: '---\nid: kp_NEW\n---\n# 新页\n\n全新正文。\n' },
    { target_id: 'tags', content: 'schema_version: 1\ntags:\n  - id: tg_new\n    label: 新标签\n' },
    { target_id: 'kp_B', content: '---\nid: kp_B\n---\n# 答复策略\n\n先讲技术问题。' },
    { target_id: 'kp_GONE', content: '---\nid: kp_GONE\n---\n# 已消失\n\n新正文。\n' },
  ],
}

const EDITABLE_PROPOSAL: WikiProposal = {
  batch: {
    schema_version: 1,
    id: 'bt_edit',
    status: 'pending',
    kind: 'manual',
    confidentiality: 'public',
    created_at: NOW,
    changes: [
      change({ id: 'chg_edit', action: 'update', target_id: 'kp_A', risk: 'key', reason: '更新正文' }),
      change({ id: 'chg_skip', action: 'tag_catalog_change', target_id: 'tags', risk: 'low', reason: '暂不决定' }),
    ],
  },
  documents: [
    { target_id: 'kp_A', content: '---\nid: kp_A\ntitle: 旧标题\n---\n# 标题\n\n旧正文。\n' },
    { target_id: 'tags', content: 'schema_version: 1\ntags: []\n' },
  ],
}

const TAGS_EDIT_PROPOSAL: WikiProposal = {
  batch: {
    schema_version: 1,
    id: 'bt_tags_edit',
    status: 'pending',
    kind: 'manual',
    confidentiality: 'public',
    created_at: NOW,
    changes: [
      change({ id: 'chg_tags_edit', action: 'tag_catalog_change', target_id: 'tags', risk: 'low', reason: '标签目录' }),
    ],
  },
  documents: [{ target_id: 'tags', content: 'schema_version: 1\ntags: []\n' }],
}

const OLD_STATUS: LibraryStatus = {
  root: '/lib',
  exists: true,
  counts: { total: 0, byType: {}, byDomain: {}, byStatus: {} },
  indexGeneratedAt: undefined,
  indexTotalCards: undefined,
  indexDrift: 'none',
  reports: [],
  needsReview: [],
  problem: '',
}

const OLD_TREE: LibraryTree = { status: OLD_STATUS, branches: [] }

const MIGRATION_A = `sha256:${'a'.repeat(64)}`
const MIGRATION_B = `sha256:${'b'.repeat(64)}`
const MIGRATION_C = `sha256:${'c'.repeat(64)}`

function migrationOriginal(
  over: Partial<MigrationOriginal> & {
    readonly database: string
    readonly id: string
    readonly content_md: string
  },
): MigrationOriginal {
  return {
    database: over.database,
    id: over.id,
    kind_code: over.kind_code ?? 'note',
    title: over.title ?? '旧标题',
    content_md: over.content_md,
    tags: over.tags ?? ['旧标签'],
    tags_json: over.tags_json ?? '["旧标签"]',
    source_task_id: over.source_task_id ?? null,
    source_session_id: over.source_session_id ?? null,
    source_review_id: over.source_review_id ?? null,
    created_at: over.created_at ?? '2026-10-01T00:00:00Z',
    updated_at: over.updated_at ?? '2026-10-02T00:00:00Z',
    superseded_by_id: over.superseded_by_id ?? null,
    valid_until: over.valid_until ?? null,
    matter_id: over.matter_id ?? null,
    file_link: over.file_link ?? null,
    usage: over.usage ?? { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null },
    ...(over.card === undefined ? {} : { card: over.card }),
  }
}

function migrationSummary(
  over: Partial<LegacyMigrationEntrySummary> & { readonly content_sha256: string; readonly title: string },
): LegacyMigrationEntrySummary {
  return {
    content_sha256: over.content_sha256,
    title: over.title,
    tags: over.tags ?? [],
    flags: over.flags ?? [],
    hit_count: over.hit_count ?? 0,
    cited_count: over.cited_count ?? 0,
    last_used_at: over.last_used_at ?? null,
    latest_updated_at: over.latest_updated_at ?? NOW,
    original_count: over.original_count ?? 1,
    databases: over.databases ?? ['wb-a'],
    kind_codes: over.kind_codes ?? ['note'],
    file_links: over.file_links ?? [],
    card_statuses: over.card_statuses ?? [],
    decision: over.decision ?? null,
  }
}

const ALL_MIGRATION_FLAGS: readonly LegacyMigrationFlag[] = [
  'duplicate_content',
  'same_title_different_content',
  'missing_source_file',
  'case_bound',
  'superseded',
  'time_bounded',
]

function migrationEntry(over: Partial<LegacyMigrationEntry> & {
  readonly content_sha256: string
  readonly title: string
  readonly originals: readonly MigrationOriginal[]
}): LegacyMigrationEntry {
  return {
    content_sha256: over.content_sha256,
    title: over.title,
    tags: over.tags ?? [],
    originals: over.originals,
    flags: over.flags ?? [],
    hit_count: over.hit_count ?? 0,
    cited_count: over.cited_count ?? 0,
    last_used_at: over.last_used_at ?? null,
    latest_updated_at: over.latest_updated_at ?? NOW,
    review_state: 'pending',
  }
}

const MIGRATION_REVIEW: LegacyMigrationReview = {
  source_batch: 'mig_123',
  imported_at: NOW,
  generated_at: NOW,
  total: 3,
  pending: 2,
  decided: 1,
  deferred: 0,
  warnings: [],
  tag_groups: [
    { tag: '答复策略', entry_count: 2, pending_count: 1 },
    { tag: '单例', entry_count: 1, pending_count: 1 },
  ],
  source_groups: [
    { database: 'wb-a', entry_count: 2, pending_count: 2 },
    { database: 'wb-b', entry_count: 1, pending_count: 0 },
  ],
  archive: {
    source_batch: 'mig_123',
    imported_at: NOW,
    draft_count: 331,
    recall_log_count: 2551,
    task_memory_count: 9,
  },
  entries: [
    migrationSummary({
      content_sha256: MIGRATION_A,
      title: '答复中先回应技术问题',
      tags: ['答复策略'],
      flags: [...ALL_MIGRATION_FLAGS],
      hit_count: 3,
      cited_count: 1,
      databases: ['wb-a', 'wb-b'],
      kind_codes: ['lesson', 'method'],
      file_links: [{ database: 'wb-a', path: '/old/a.md', status: 'missing' }],
      original_count: 2,
    }),
    migrationSummary({
      content_sha256: MIGRATION_B,
      title: '修改超范围风险',
      tags: ['单例'],
      databases: ['wb-a'],
      kind_codes: ['note'],
      card_statuses: ['confirmed', 'draft'],
    }),
    migrationSummary({
      content_sha256: MIGRATION_C,
      title: '只有历史资料',
      tags: ['答复策略'],
      databases: ['wb-b'],
      decision: { content_sha256: MIGRATION_C, destination: 'history', decided_at: NOW },
    }),
  ],
}

const MIGRATION_ARCHIVE_ROWS: Readonly<Record<LegacyMigrationArchiveStream, readonly LegacyMigrationArchiveBrowseRow[]>> = {
  drafts: [
    {
      database: 'wb-a',
      id: 'd1',
      headline: 'knowledge · abandoned',
      meta: '2026-10-01T00:00:00Z · 2026-10-02T00:00:00Z',
      body: '{"title":"旧草稿"}',
      raw: '{"database":"wb-a","id":"d1","kind_code":"knowledge"}',
    },
    {
      database: 'wb-b',
      id: 'd2',
      headline: '',
      meta: '',
      body: '',
      raw: '{"database":"wb-b","id":"d2"}',
    },
  ],
  recall_logs: [
    {
      database: 'wb-a',
      id: '7',
      headline: 'turn',
      meta: '2026-10-03T00:00:00Z · matched 3 · injected 1 · skipped-empty',
      body: '答复策略',
      raw: '{"database":"wb-a","id":7}',
    },
  ],
  task_memories: [
    {
      database: 'wb-b',
      id: 'm1',
      headline: 'note · t2',
      meta: '2026-10-04T00:00:00Z · 2026-10-05T00:00:00Z',
      body: '任务记忆正文',
      raw: '{"database":"wb-b","id":"m1"}',
    },
  ],
}

const MIGRATION_DETAILS: Readonly<Record<string, LegacyMigrationEntryDetail>> = {
  [MIGRATION_A]: {
    source_batch: 'mig_123',
    entry: migrationEntry({
      content_sha256: MIGRATION_A,
      title: '答复中先回应技术问题',
      tags: ['答复策略'],
      originals: [
        migrationOriginal({
          database: 'wb-a',
          id: 'a1',
          kind_code: 'lesson',
          content_md: '旧库正文甲\n\n第二段',
          file_link: {
            path: '/old/a.md',
            status: 'missing',
            check: { status: 'missing', size_bytes: null, sha256: null, preview: '', truncated: false },
          },
          usage: { hit_count: 3, cited_count: 1, last_hit_at: '2026-10-03T00:00:00Z', last_cited_at: null },
        }),
        migrationOriginal({
          database: 'wb-b',
          id: 'b1',
          kind_code: 'method',
          content_md: '旧库正文甲\n\n第二段',
        }),
      ],
      flags: [...ALL_MIGRATION_FLAGS],
      hit_count: 3,
      cited_count: 1,
    }),
    decision: null,
    proposal_pending: false,
    reopenable: false,
  },
  [MIGRATION_B]: {
    source_batch: 'mig_123',
    entry: migrationEntry({
      content_sha256: MIGRATION_B,
      title: '修改超范围风险',
      tags: ['单例'],
      originals: [
        migrationOriginal({
          database: 'wb-a',
          id: 'a2',
          content_md: '旧库正文乙',
          file_link: {
            path: '/old/b.md',
            status: 'present',
            check: {
              status: 'ok',
              size_bytes: 12,
              sha256: `sha256:${'c'.repeat(64)}`,
              preview: 'source preview line',
              truncated: true,
            },
          },
          card: {
            path: 'cards/rule/old-card.md',
            type: 'rule',
            status: 'confirmed',
            domain_l1: '专利',
            domain_l2: '审查',
            concept: '创造性',
            jurisdiction: 'CN',
            confidence: 0.8,
            quality: 0.9,
            version: 2,
            generated_by: 'extracted',
            source_kind: 'vault-wiki',
            source_path: '/old/b.md',
            source_quote: '修改超范围风险',
            source_retrieved_at: '2026-10-01T00:00:00Z',
            wiki_path: 'Wiki/审查/修改超范围风险.md',
            related_concepts: ['wiki-other'],
            law_refs: ['专利法第33条'],
            wiki_links: ['链接目标'],
            from_id: 'old-b',
            superseded_by: '',
            needs_review: false,
          } satisfies LegacyCardRecord,
        }),
        migrationOriginal({
          database: 'card-library',
          id: 'cards/concept/minimal.md',
          kind_code: 'concept',
          title: '最小卡片',
          content_md: '旧库正文乙',
          card: {
            path: 'cards/concept/minimal.md',
            type: '',
            status: 'draft',
            domain_l1: '',
            domain_l2: '',
            concept: '',
            jurisdiction: '',
            confidence: null,
            quality: null,
            version: null,
            generated_by: '',
            source_kind: '',
            source_path: '',
            source_quote: '',
            source_retrieved_at: '',
            wiki_path: '',
            related_concepts: [],
            law_refs: [],
            wiki_links: [],
            from_id: '',
            superseded_by: '',
            needs_review: true,
          } satisfies LegacyCardRecord,
        }),
      ],
    }),
    decision: null,
    proposal_pending: false,
    reopenable: false,
  },
  [MIGRATION_C]: {
    source_batch: 'mig_123',
    entry: migrationEntry({
      content_sha256: MIGRATION_C,
      title: '只有历史资料',
      tags: ['答复策略'],
      originals: [migrationOriginal({
        database: 'wb-b',
        id: 'c1',
        content_md: '旧库正文丙',
        file_link: { path: '/old/c.md', status: 'present' },
      })],
    }),
    decision: { content_sha256: MIGRATION_C, destination: 'history', decided_at: NOW },
    proposal_pending: false,
    reopenable: true,
  },
}

const EMPTY_MIGRATION: LegacyMigrationReview = {
  source_batch: 'mig_empty',
  imported_at: NOW,
  generated_at: NOW,
  total: 0,
  pending: 0,
  decided: 0,
  deferred: 0,
  warnings: [],
  tag_groups: [],
  source_groups: [],
  entries: [],
}

const MIGRATION_PROPOSAL = proposal('bt_migration', 'migration', [
  change({ id: 'chg_mig', action: 'merge', target_id: 'kp_A', risk: 'key', reason: '合并旧条目' }),
])

function inboxItem(over: Partial<InboxItem> = {}): InboxItem {
  return {
    schema_version: 1,
    id: 'inb_0123456789abcdef0123456789abcdef',
    source_id: 'src_inb0123456789abcdef0123456789abcdef',
    stage: 'received',
    duplicate: false,
    title: '关于创造性的判决',
    source_type: 'judgment',
    confidentiality: 'internal',
    content_sha256: `sha256:${'c'.repeat(64)}`,
    captured_at: NOW,
    imported_at: NOW,
    media_type: 'text/plain',
    bytes: 12,
    origin: { kind: 'clip' },
    ...over,
  }
}

function inboxDetail(item: InboxItem = inboxItem(), content = '原始判决正文。'): WikiInboxDetail {
  return {
    item,
    source: {
      schema_version: 1,
      id: item.source_id,
      source_type: item.source_type,
      title: item.title,
      captured_at: item.captured_at,
      confidentiality: item.confidentiality,
      origin: item.origin,
      files: [{
        asset_id: 'as_inb0123456789abcdef0123456789abcdef',
        path: `sources/${item.source_id}/assets/original.txt`,
        media_type: item.media_type,
        bytes: item.bytes,
        sha256: item.content_sha256,
      }],
      extracted_text: [{
        path: `sources/${item.source_id}/extracted/content.txt`,
        extractor: 'raw-text',
        extractor_version: '1',
      }],
    },
    content,
  }
}

interface StubOptions {
  readonly inboxItems?: readonly InboxItem[]
  readonly inboxDetails?: Readonly<Record<string, WikiInboxDetail>>
  readonly inboxCreated?: InboxItem
  readonly failInbox?: string
  readonly pendingInbox?: boolean
  readonly failInboxItem?: string
  readonly pendingInboxItem?: boolean
  readonly failInboxAdd?: string
  readonly pendingInboxAdd?: boolean
  readonly failInboxDiscuss?: string
  readonly failInboxDiscussOn?: string
  readonly failInboxRemove?: string
  readonly pendingInboxRemove?: boolean
  readonly inboxNeighbors?: Readonly<Record<string, WikiInboxNeighbors>>
  readonly failInboxNeighbors?: string
  readonly pendingInboxNeighbors?: boolean
  readonly tags?: readonly WikiTagSummary[]
  readonly proposals?: readonly WikiProposal[]
  readonly rows?: readonly WikiListRow[]
  readonly documents?: Readonly<Record<string, WikiDocumentDetail>>
  readonly failTags?: string
  readonly failPages?: string
  readonly failProposal?: string
  readonly failSearch?: string
  readonly failConfirm?: string
  readonly failReject?: string
  readonly pendingTags?: boolean
  readonly pendingPages?: boolean
  readonly pendingSearch?: boolean
  readonly pendingConfirm?: boolean
  readonly pendingDocument?: boolean
  readonly tagCenter?: WikiTagCenter
  readonly failTagCenter?: string
  readonly pendingTagCenter?: boolean
  readonly failMerge?: string
  readonly pendingMerge?: boolean
  readonly failUpdate?: string
  readonly pendingUpdate?: boolean
  readonly unmergeSkipped?: readonly WikiTagUnmergeSkip[]
  readonly failUnmerge?: string
  readonly pendingUnmerge?: boolean
  readonly migration?: LegacyMigrationReview
  readonly migrationDetails?: Readonly<Record<string, LegacyMigrationEntryDetail>>
  readonly failMigration?: string
  readonly pendingMigration?: boolean
  readonly failMigrationEntry?: string
  readonly pendingMigrationEntry?: boolean
  readonly migrationArchiveRows?: Partial<Record<LegacyMigrationArchiveStream, readonly LegacyMigrationArchiveBrowseRow[]>>
  readonly failMigrationArchive?: string
  readonly pendingMigrationArchive?: boolean
  readonly failDecideMigration?: string
  readonly pendingDecideMigration?: boolean
  readonly failReopenMigration?: string
  readonly pendingReopenMigration?: boolean
}

type StubApi = HostApi & {
  readonly calls: string[]
  readonly confirmations: {
    readonly id: string
    readonly confirmedAt: string
    readonly decisions: readonly BatchDecision[]
    readonly documents: readonly BatchDocument[]
  }[]
}

function oldApi(calls: string[]): Omit<HostApi,
  'fetchWikiSnapshot' | 'fetchWikiProposals' | 'fetchWikiProposal' | 'confirmWikiProposal' | 'rejectWikiProposal'
  | 'fetchWikiTags' | 'fetchWikiTagCenter' | 'createWikiTagMerge' | 'createWikiTagUpdate' | 'createWikiTagUnmerge'
  | 'fetchWikiPages' | 'fetchWikiSearch' | 'fetchWikiDocument'
  | 'fetchWikiMigration' | 'fetchWikiMigrationEntry' | 'fetchWikiMigrationArchive' | 'decideWikiMigration' | 'reopenWikiMigration'
  | 'fetchWikiInbox' | 'fetchWikiInboxItem' | 'fetchWikiInboxNeighbors' | 'addWikiInboxMaterial' | 'setWikiInboxStage'
  | 'startWikiInboxDiscussion' | 'removeWikiInboxItem'> {
  return {
    async fetchTree() {
      calls.push('tree')
      return OLD_TREE
    },
    async fetchStatus() {
      calls.push('status')
      return OLD_STATUS
    },
    async fetchCard() {
      throw new Error('unused card read')
    },
    async fetchReport() {
      throw new Error('unused report read')
    },
    async fetchReports() {
      return []
    },
    async fetchSearch() {
      throw new Error('unused search')
    },
    async fetchSearchStatus() {
      calls.push('search-status')
      return { semantic: false, reason: '', embedModel: '', warmed: 0, total: 0 }
    },
    async rebuildIndex() {
      return { totalCards: 0, byType: {}, byDomain: {}, backup: '' }
    },
    async fetchLint() {
      calls.push('lint')
      return { scanned: 0, findings: [], counts: { critical: 0, warning: 0, suggestion: 0 }, failOn: 'warning', verdict: 'pass' }
    },
    async fetchDrafts() {
      calls.push('drafts')
      return []
    },
    async fetchDraft() {
      throw new Error('unused draft read')
    },
    async confirmDraft() {
      throw new Error('unused draft confirm')
    },
    async discardDraft() {
      throw new Error('unused draft discard')
    },
    async revertDraft() {
      throw new Error('unused draft revert')
    },
    async deleteCard() {
      throw new Error('unused delete')
    },
  }
}

function stubWikiApi(options: StubOptions = {}): StubApi {
  const calls: string[] = []
  const confirmations: {
    readonly id: string
    readonly confirmedAt: string
    readonly decisions: readonly BatchDecision[]
    readonly documents: readonly BatchDocument[]
  }[] = []
  const tags = options.tags ?? TAGS
  const proposals = options.proposals ?? []
  const currentProposals = [...proposals]
  const rows = options.rows ?? ROWS
  const documents = options.documents ?? DOCS
  const old = oldApi(calls)
  const migrationDecisions = new Map<string, LegacyMigrationDecision>()
  const reopenedMigration = new Set<string>()
  const inboxItems = [...(options.inboxItems ?? [])]
  const inboxTexts = new Map<string, string>()
  for (const item of options.migration?.entries ?? []) {
    if (item.decision !== null) migrationDecisions.set(item.content_sha256, item.decision)
  }
  return {
    ...old,
    calls,
    confirmations,
    async fetchWikiSnapshot() {
      return { sourceManifests: [], sourceSummaries: [], knowledgePages: [], tagCatalog: { schema_version: 1, tags: [] } }
    },
    async fetchWikiTags() {
      calls.push('tags')
      if (options.pendingTags === true) return new Promise<WikiTagSummary[]>(() => {})
      if (options.failTags !== undefined) throw options.failTags
      return [...tags]
    },
    async fetchWikiTagCenter() {
      calls.push('tag-center')
      if (options.pendingTagCenter === true) return new Promise<WikiTagCenter>(() => {})
      if (options.failTagCenter !== undefined) throw new Error(options.failTagCenter)
      return options.tagCenter ?? TAG_CENTER
    },
    async createWikiTagMerge(keepTagId, mergeTagId) {
      calls.push(`merge:${keepTagId}:${mergeTagId}`)
      if (options.pendingMerge === true) return new Promise<WikiProposal>(() => {})
      if (options.failMerge !== undefined) throw new Error(options.failMerge)
      const created: WikiProposal = {
        batch: {
          schema_version: 1,
          id: 'bt_merge',
          status: 'pending',
          kind: 'manual',
          confidentiality: 'public',
          created_at: NOW,
          changes: [
            change({
              id: 'chg_merge_tags',
              action: 'tag_catalog_change',
              target_id: 'tags',
              risk: 'low',
              reason: `合并标签 ${mergeTagId} 到 ${keepTagId}`,
            }),
          ],
        },
        documents: [{ target_id: 'tags', content: 'schema_version: 1\ntags:\n  - id: tg_merge\n    label: 合并后\n' }],
      }
      currentProposals.push(created)
      return created
    },
    async createWikiTagUpdate(tagId, label, aliases) {
      calls.push(`update:${tagId}:${label}:${aliases.join(',')}`)
      if (options.pendingUpdate === true) return new Promise<WikiProposal>(() => {})
      if (options.failUpdate !== undefined) throw new Error(options.failUpdate)
      const created: WikiProposal = {
        batch: {
          schema_version: 1,
          id: 'bt_update',
          status: 'pending',
          kind: 'manual',
          confidentiality: 'public',
          created_at: NOW,
          changes: [
            change({
              id: 'chg_update_tags',
              action: 'tag_catalog_change',
              target_id: 'tags',
              risk: 'low',
              reason: `更新标签 ${tagId} 为 ${label}`,
            }),
          ],
        },
        documents: [{ target_id: 'tags', content: 'schema_version: 1\ntags: []\n' }],
      }
      currentProposals.push(created)
      return created
    },
    async createWikiTagUnmerge(mergeTagId) {
      calls.push(`unmerge:${mergeTagId}`)
      if (options.pendingUnmerge === true) return new Promise<WikiTagUnmergeResult>(() => {})
      if (options.failUnmerge !== undefined) throw new Error(options.failUnmerge)
      const created: WikiProposal = {
        batch: {
          schema_version: 1,
          id: 'bt_unmerge',
          status: 'pending',
          kind: 'rollback',
          confidentiality: 'public',
          created_at: NOW,
          changes: [
            change({
              id: 'chg_unmerge_tags',
              action: 'tag_catalog_change',
              target_id: 'tags',
              risk: 'low',
              reason: `撤销合并标签 ${mergeTagId}`,
            }),
          ],
        },
        documents: [{ target_id: 'tags', content: 'schema_version: 1\ntags: []\n' }],
      }
      currentProposals.push(created)
      return { proposal: created, skipped: [...(options.unmergeSkipped ?? [])] }
    },
    async fetchWikiProposals() {
      calls.push('proposals')
      return [...currentProposals]
    },
    async fetchWikiProposal(id) {
      calls.push(`proposal:${id}`)
      if (options.failProposal !== undefined) throw new Error(options.failProposal)
      const found = currentProposals.find(item => item.batch.id === id)
      if (found === undefined) throw new Error(`no proposal ${id}`)
      return found
    },
    async confirmWikiProposal(id, confirmedAt, decisions, documents) {
      calls.push(`confirm:${id}`)
      confirmations.push({
        id,
        confirmedAt,
        decisions: [...(decisions ?? [])],
        documents: [...(documents ?? [])],
      })
      if (options.pendingConfirm === true) return new Promise<BatchCommitResult>(() => {})
      if (options.failConfirm !== undefined) throw new Error(options.failConfirm)
      return {
        batch_id: id,
        documents: [{ target_id: 'kp_A', path: 'Wiki/pages/kp_A.md', revision_id: 'rev_1' }],
      }
    },
    async rejectWikiProposal(id, decisions) {
      calls.push(`reject:${id}`)
      if (options.failReject !== undefined) throw new Error(options.failReject)
      const found = currentProposals.find(item => item.batch.id === id)
      const batch = found?.batch ?? proposal(id, 'manual', []).batch
      return {
        ...batch,
        status: 'rejected',
        ...(decisions === undefined ? {} : { decisions: [...decisions] }),
      }
    },
    async fetchWikiPages(scope) {
      calls.push(`pages:${JSON.stringify(scope)}`)
      if (options.pendingPages === true) return new Promise<WikiListRow[]>(() => {})
      if (options.failPages !== undefined) throw new Error(options.failPages)
      const filters = scope ?? {}
      return rows.filter(item => (
        (filters.statuses === undefined || filters.statuses.includes(item.status))
        && (filters.kinds === undefined || filters.kinds.includes(item.record_type))
        && (filters.tags === undefined || filters.tags.every(tag => item.tags.includes(tag)))
      ))
    },
    async fetchWikiSearch(query, scope?: WikiSearchOptions) {
      calls.push(`search:${query}:${JSON.stringify(scope)}`)
      if (options.pendingSearch === true) return new Promise<WikiSearchResult>(() => {})
      if (options.failSearch !== undefined) throw new Error(options.failSearch)
      const tagsScope = scope?.tags ?? []
      if (tagsScope.length > 0) {
        return {
          query,
          scope: { tags: tagsScope, statuses: scope?.statuses ?? ['available'], kinds: scope?.kinds ?? ['knowledge_page'] },
          hits: [HIT_A],
          candidates: [HIT_D],
          candidate_count: 1,
        }
      }
      return {
        query,
        scope: { tags: [], statuses: scope?.statuses ?? ['available'], kinds: scope?.kinds ?? ['knowledge_page'] },
        hits: [],
        candidates: [],
        candidate_count: 0,
      }
    },
    async fetchWikiDocument(id) {
      calls.push(`document:${id}`)
      if (options.pendingDocument === true) return new Promise<WikiDocumentDetail>(() => {})
      const found = documents[id]
      if (found === undefined) throw new Error(`no document ${id}`)
      return { ...found, document: { ...found.document } }
    },
    async fetchWikiMigration() {
      calls.push('migration')
      if (options.pendingMigration === true) return new Promise<LegacyMigrationReview>(() => {})
      if (options.failMigration !== undefined) throw new Error(options.failMigration)
      const base = options.migration ?? EMPTY_MIGRATION
      const entries = base.entries.map((item) => {
        const decision = reopenedMigration.has(item.content_sha256)
          ? null
          : (migrationDecisions.get(item.content_sha256) ?? item.decision)
        return { ...item, decision }
      })
      return {
        ...base,
        pending: entries.filter(item => item.decision === null || item.decision.destination === 'defer').length,
        decided: entries.filter(item => item.decision !== null && item.decision.destination !== 'defer').length,
        deferred: entries.filter(item => item.decision?.destination === 'defer').length,
        entries,
      }
    },
    async fetchWikiMigrationEntry(contentSha256) {
      calls.push(`migration-entry:${contentSha256}`)
      if (options.pendingMigrationEntry === true) return new Promise<LegacyMigrationEntryDetail>(() => {})
      if (options.failMigrationEntry !== undefined) throw new Error(options.failMigrationEntry)
      const found = options.migrationDetails?.[contentSha256]
      if (found === undefined) throw new Error(`no migration entry ${contentSha256}`)
      const decision = reopenedMigration.has(contentSha256)
        ? null
        : (migrationDecisions.get(contentSha256) ?? found.decision)
      const proposalPending = decision?.proposal_id !== undefined
        && currentProposals.some(item => item.batch.id === decision.proposal_id)
      const reopenable = decision?.destination === 'history'
        ? true
        : decision?.destination === 'merge' && proposalPending
          ? true
          : found.reopenable
      return {
        ...found,
        decision,
        proposal_pending: proposalPending,
        reopenable: decision === null ? false : reopenable,
      }
    },
    async fetchWikiMigrationArchive(stream, offset, limit) {
      calls.push(`migration-archive:${stream}:${String(offset)}:${String(limit)}`)
      if (options.pendingMigrationArchive === true) return new Promise<LegacyMigrationArchivePage>(() => {})
      if (options.failMigrationArchive !== undefined) throw new Error(options.failMigrationArchive)
      const rows = options.migrationArchiveRows?.[stream] ?? MIGRATION_ARCHIVE_ROWS[stream]
      return {
        source_batch: options.migration?.archive?.source_batch ?? 'mig_123',
        stream,
        total: rows.length,
        offset,
        limit,
        rows: rows.slice(offset, offset + limit),
      }
    },
    async decideWikiMigration(request) {
      const target = request.target_id === undefined ? '' : `:${request.target_id}`
      calls.push(`migration-decide:${request.destination}${target}`)
      if (options.pendingDecideMigration === true) return new Promise<LegacyMigrationDecisionResult>(() => {})
      if (options.failDecideMigration !== undefined) throw new Error(options.failDecideMigration)
      const decision: LegacyMigrationDecision = {
        content_sha256: request.content_sha256,
        destination: request.destination,
        decided_at: NOW,
        ...(request.destination === 'merge'
          ? { proposal_id: 'bt_migration', target_id: request.target_id ?? '' }
          : {}),
      }
      migrationDecisions.set(request.content_sha256, decision)
      return { decision }
    },
    async reopenWikiMigration(request) {
      calls.push(`migration-reopen:${request.content_sha256}`)
      if (options.pendingReopenMigration === true) return new Promise<LegacyMigrationReopenResult>(() => {})
      if (options.failReopenMigration !== undefined) throw new Error(options.failReopenMigration)
      const decision = migrationDecisions.get(request.content_sha256)
      const pendingId = decision?.destination === 'merge' && decision.proposal_id !== undefined
        && currentProposals.some(item => item.batch.id === decision.proposal_id)
        ? decision.proposal_id
        : undefined
      if (pendingId !== undefined) {
        const index = currentProposals.findIndex(item => item.batch.id === pendingId)
        currentProposals.splice(index, 1)
      }
      migrationDecisions.delete(request.content_sha256)
      reopenedMigration.add(request.content_sha256)
      return {
        content_sha256: request.content_sha256,
        reopened_at: NOW,
        rejected_proposal: pendingId !== undefined,
      }
    },
    async fetchWikiInbox() {
      calls.push('inbox')
      if (options.pendingInbox === true) return new Promise<InboxItem[]>(() => {})
      if (options.failInbox !== undefined) throw new Error(options.failInbox)
      return [...inboxItems]
    },
    async fetchWikiInboxItem(id) {
      calls.push(`inbox-item:${id}`)
      if (options.pendingInboxItem === true) return new Promise<WikiInboxDetail>(() => {})
      if (options.failInboxItem !== undefined) throw new Error(options.failInboxItem)
      const found = inboxItems.find(item => item.id === id)
      const explicit = (options.inboxDetails ?? {})[id]
      if (explicit !== undefined) return found === undefined ? explicit : { ...explicit, item: found }
      if (found === undefined) throw new Error(`no inbox item ${id}`)
      return inboxDetail(found, inboxTexts.get(id) ?? '原始判决正文。')
    },
    async fetchWikiInboxNeighbors(id) {
      calls.push(`inbox-neighbors:${id}`)
      if (options.pendingInboxNeighbors === true) return new Promise<WikiInboxNeighbors>(() => {})
      if (options.failInboxNeighbors !== undefined) throw new Error(options.failInboxNeighbors)
      const found = options.inboxNeighbors?.[id]
      if (found === undefined) throw new Error(`no inbox neighbors ${id}`)
      return found
    },
    async addWikiInboxMaterial(request) {
      calls.push(`inbox-add:${request.origin.kind}:${request.title}`)
      if (options.pendingInboxAdd === true) return new Promise<InboxItem>(() => {})
      if (options.failInboxAdd !== undefined) throw new Error(options.failInboxAdd)
      const created = options.inboxCreated ?? inboxItem({
        id: `inb_${String(inboxItems.length + 1).padStart(32, '0')}`,
        title: request.title,
        source_type: request.source_type,
        confidentiality: request.confidentiality,
        origin: request.origin,
        bytes: request.text.length,
      })
      inboxItems.unshift(created)
      inboxTexts.set(created.id, request.text)
      return created
    },
    async setWikiInboxStage(id, stage) {
      calls.push(`inbox-stage:${id}:${stage}`)
      const index = inboxItems.findIndex(item => item.id === id)
      const base = index === -1 ? inboxItem({ id }) : (inboxItems[index] as InboxItem)
      const updated = { ...base, stage }
      if (index !== -1) inboxItems[index] = updated
      return updated
    },
    async startWikiInboxDiscussion(id) {
      calls.push(`inbox-discuss:${id}`)
      if (options.failInboxDiscuss !== undefined && (options.failInboxDiscussOn === undefined || options.failInboxDiscussOn === id)) {
        throw new Error(options.failInboxDiscuss)
      }
      const index = inboxItems.findIndex(item => item.id === id)
      if (index === -1) throw new Error(`no inbox item ${id}`)
      const updated = { ...(inboxItems[index] as InboxItem), stage: 'discussing' as const }
      inboxItems[index] = updated
      return { item: updated, session_id: `session-${id}` }
    },
    async removeWikiInboxItem(id) {
      calls.push(`inbox-remove:${id}`)
      if (options.pendingInboxRemove === true) return new Promise<WikiInboxRemoveResult>(() => {})
      if (options.failInboxRemove !== undefined) throw new Error(options.failInboxRemove)
      const index = inboxItems.findIndex(item => item.id === id)
      if (index === -1) throw new Error(`no inbox item ${id}`)
      const [removed] = inboxItems.splice(index, 1) as [InboxItem]
      inboxTexts.delete(id)
      return { id: removed.id, source_id: removed.source_id }
    },
  }
}

async function mountWiki(
  options: StubOptions = {},
  localeId = 'zh-CN',
  openSession?: (sessionId: string) => boolean,
): Promise<{ readonly view: Mounted; readonly api: StubApi }> {
  const api = stubWikiApi(options)
  const view = await mount(
    <WikiLibraryPanel
      api={api}
      localeId={localeId}
      onShowCards={() => {}}
      {...(openSession === undefined ? {} : { openSession })}
    />,
  )
  await view.flush()
  return { view, api }
}

function rowButton(view: Mounted, title: string): HTMLElement {
  return defined(view.all('button.iw-row').find(button => button.textContent?.includes(title)))
}

function buttonWithText(view: Mounted, text: string): HTMLElement {
  return defined(view.all('button').find(button => button.textContent === text))
}

function buttonIn(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll('button')].find(button => button.textContent === text)
  if (found === undefined) throw new Error(`expected a button ${text}`)
  return found
}

function tagCenterButton(view: Mounted): HTMLElement {
  return defined(view.all('button.iw-row').find(button => button.textContent?.includes('标签中心')))
}

function storedRecent(): readonly RecentDocument[] {
  return parseRecentDocuments(window.localStorage.getItem(RECENT_DOCS_KEY))
}

async function selectOption(element: Element, value: string): Promise<void> {
  await act(async () => {
    const select = element as HTMLSelectElement
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function scrollReader(view: Mounted, top: number): Promise<void> {
  const main = view.one('main.iw-read')
  await act(async () => {
    main.scrollTop = top
    main.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await view.flush()
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('the v1 knowledge panel', () => {
  it('switches from the legacy card library into the v1 reader and back', async () => {
    const api = stubWikiApi()
    const view = await mount(<LibraryPanel api={api} localeId="zh-CN" />)
    expect(view.text()).toContain('卡片树')
    await view.click(buttonWithText(view, '知识库'))
    expect(view.text()).toContain('创造性判断的三步法')
    expect(view.text()).toContain('答复策略')
    const roots = view.all('.iw-root')
    expect(roots).toHaveLength(2)
    expect(defined(roots[0]).parentElement?.style.display).toBe('none')
    expect(defined(roots[1]).parentElement?.style.display).toBe('contents')
    await view.click(buttonWithText(view, '卡片库'))
    expect(view.text()).toContain('卡片树')
    expect(defined(roots[0]).parentElement?.style.display).toBe('contents')
    expect(defined(roots[1]).parentElement?.style.display).toBe('none')
    await view.unmount()
  })

  it('shows English copy for the v1 reader', async () => {
    const api = stubWikiApi()
    const view = await mount(<LibraryPanel api={api} localeId="en-US" />)
    await view.click(buttonWithText(view, 'Knowledge'))
    expect(view.text()).toContain('Tags')
    expect(view.text()).toContain('Documents')
    expect(view.text()).toContain('Card library')
    expect(view.text()).toContain('Home')
    expect(view.text()).toContain('My tags')
    expect(view.text()).toContain('Continue reading')
    expect(view.text()).toContain('No recently opened documents yet.')
    await view.click(rowButton(view, '创造性判断的三步法'))
    expect(view.text()).toContain('Evidence')
    expect(view.text()).toContain('Relations')
    expect(view.text()).toContain('Outgoing')
    expect(view.text()).toContain('Incoming')
    await view.unmount()
  })

  it('leaves the initial loading state on screen when the tags and pages are still in flight', async () => {
    const { view } = await mountWiki({ pendingTags: true, pendingPages: true })
    expect(view.text()).toContain('正在读取…')
    expect(view.text()).not.toContain('标签0')
    expect(view.text()).not.toContain('暂无标签')
    await view.unmount()
  })

  it('lists tags with status counts, intersects multiple tags, clears them and switches layers', async () => {
    const { view, api } = await mountWiki()
    expect(view.text()).toContain('标签2')
    expect(view.text()).toContain('创造性')
    expect(view.text()).toContain('可用 2 · 待复核 1')
    expect(view.text()).toContain('可用 1')
    expect(view.text()).toContain('创造性判断的三步法')
    expect(view.text()).toContain('答复策略')
    expect(api.calls.filter(call => call.startsWith('pages:'))).toEqual([
      'pages:{"statuses":["available"],"kinds":["knowledge_page"]}',
    ])

    await view.click(rowButton(view, '创造性'))
    await view.click(rowButton(view, '答复策略'))
    expect(rowButton(view, '创造性').getAttribute('aria-pressed')).toBe('true')
    expect(view.text()).toContain('标签交集：创造性、答复策略')
    expect(api.calls.filter(call => call.startsWith('pages:')).at(-1)).toBe(
      'pages:{"tags":["tg_creative","tg_reply"],"statuses":["available"],"kinds":["knowledge_page"]}',
    )
    expect(view.text()).toContain('答复策略')
    expect(view.text()).not.toContain('创造性判断的三步法')

    await view.click(buttonWithText(view, '清除标签'))
    expect(view.text()).not.toContain('标签交集')
    expect(api.calls.filter(call => call.startsWith('pages:')).at(-1)).toBe(
      'pages:{"statuses":["available"],"kinds":["knowledge_page"]}',
    )

    await view.click(buttonWithText(view, '待整理'))
    expect(view.text()).toContain('整理中的草稿')
    expect(view.text()).not.toContain('创造性判断的三步法')
    const draftRow = rowButton(view, '整理中的草稿')
    expect(draftRow.textContent).toContain('待整理')
    expect(api.calls.filter(call => call.startsWith('pages:')).at(-1)).toBe(
      'pages:{"statuses":["draft"],"kinds":["knowledge_page"]}',
    )

    await view.click(buttonWithText(view, '待复核'))
    expect(view.text()).toContain('待复核页')
    await view.click(buttonWithText(view, '来源摘要'))
    expect(view.text()).toContain('来源摘要甲')
    await view.click(buttonWithText(view, '可用知识'))
    expect(view.text()).toContain('创造性判断的三步法')
    await view.unmount()
  })

  it('opens a document with metadata, evidence, both relation directions and follows a relation', async () => {
    const { view, api } = await mountWiki()
    await view.click(rowButton(view, '创造性判断的三步法'))
    expect(api.calls).toContain('document:kp_A')
    expect(view.text()).toContain('# 创造性')
    expect(view.text()).toContain('# tg_unknown')
    expect(view.text()).toContain('引文内容')
    expect(view.text()).toContain('支持 · src_A')
    expect(view.text()).toContain('背景 · src_B')
    expect(view.text()).toContain('本页指向（1）')
    expect(view.text()).toContain('指向本页（1）')
    expect(view.text()).toContain('只在答复程序适用')
    expect(view.text()).toContain('ss_A')
    expect(view.all('.iw-md-p').length).toBeGreaterThan(0)
    expect(rowButton(view, '创造性判断的三步法').className).toContain('iw-row-selected')

    await view.click(defined(view.all('button.iw-wikilink-open').find(button => button.textContent === '答复策略')))
    expect(api.calls).toContain('document:kp_B')
    expect(view.text()).toContain('先讲技术问题。')
    await view.unmount()
  })

  it('renders empty evidence, missing tags, no relations, and a source summary', async () => {
    const { view, api } = await mountWiki()
    await view.click(buttonWithText(view, '待整理'))
    await view.click(rowButton(view, '整理中的草稿'))
    expect(view.text()).toContain('暂无关系')
    expect(view.all('.iw-wiki-evidence')).toHaveLength(0)
    expect(rowButton(view, '整理中的草稿').textContent).toContain('待整理')

    await view.click(buttonWithText(view, '待复核'))
    await view.click(rowButton(view, '待复核页'))
    expect(view.text()).toContain('指向本页（1）')
    expect(view.text()).toContain('来源相反')
    expect(view.text()).not.toContain('本页指向')

    await view.click(buttonWithText(view, '来源摘要'))
    await view.click(rowButton(view, '来源摘要甲'))
    expect(view.text()).toContain('src_A')
    expect(view.text()).toContain('冲突 · src_A')

    await view.click(buttonWithText(view, '可用知识'))
    await view.click(rowButton(view, '答复策略'))
    await view.unmount()
    expect(api.calls).toContain('document:kp_R')
  })

  it('searches within selected tags, widens to the library, expands candidates and opens a hit', async () => {
    const { view, api } = await mountWiki()
    await view.click(rowButton(view, '创造性'))
    const input = view.input('input.iw-input')
    await view.press(input, 'a')
    expect(buttonWithText(view, '扩大到全库')).toBeDefined()
    await view.click(buttonWithText(view, '扩大到全库'))
    expect(buttonWithText(view, '限定当前标签')).toBeDefined()
    await view.click(buttonWithText(view, '限定当前标签'))
    expect(buttonWithText(view, '扩大到全库')).toBeDefined()

    await view.type(input, '三步法')
    await view.press(input, 'Enter')
    await view.flush()
    expect(api.calls.filter(call => call.startsWith('search:'))).toEqual([
      'search:三步法:{"statuses":["available"],"kinds":["knowledge_page"],"limit":20,"tags":["tg_creative"]}',
    ])
    expect(view.text()).toContain('检索结果（1）')
    expect(view.text()).toContain('标签：创造性 · 状态：可用 · 类型：知识页')
    expect(view.text()).toContain('命中：标题、正文')
    expect(view.text()).toContain('…需要三步法…')
    expect(view.one('.iw-hit[data-selected="false"]')).toBeDefined()
    expect(view.text()).toContain('范围外匹配（1）')

    await view.click(buttonWithText(view, '范围外匹配（1）'))
    expect(view.text()).toContain('整理中的草稿')
    expect(view.text()).toContain('整理中的摘要。')
    expect(view.text()).toContain('待整理')
    expect(view.text()).toContain('命中：正文')

    await view.click(defined(view.all('button.iw-hit-open').find(button => button.textContent?.includes('整理中的草稿'))))
    await view.flush()
    expect(api.calls).toContain('document:kp_D')
    expect(defined(view.all('button.iw-hit-open').find(button => button.textContent?.includes('整理中的草稿'))).parentElement?.getAttribute('data-selected')).toBe('true')

    await view.click(defined(view.all('button.iw-hit-open').find(button => button.textContent?.includes('创造性判断的三步法'))))
    await view.flush()
    expect(api.calls).toContain('document:kp_A')

    await view.click(buttonWithText(view, '扩大到全库'))
    await view.flush()
    expect(api.calls.filter(call => call.startsWith('search:')).at(-1)).toBe(
      'search:三步法:{"statuses":["available"],"kinds":["knowledge_page"],"limit":20}',
    )
    expect(view.text()).toContain('标签：全库 · 状态：可用 · 类型：知识页')
    expect(view.text()).toContain('当前范围没有匹配的文档')
    expect(view.text()).not.toContain('范围外匹配')

    await view.click(rowButton(view, '创造性'))
    expect(view.text()).toContain('创造性判断的三步法')
    expect(view.input('input.iw-input').value).toBe('')
    await view.unmount()
  })

  it('searches the whole library by default, clears the search, ignores a blank query and reports a failed search', async () => {
    const { view, api } = await mountWiki({ failSearch: '检索失败' })
    const input = view.input('input.iw-input')
    await view.press(input, 'Enter')
    expect(api.calls.filter(call => call.startsWith('search:'))).toHaveLength(0)
    await view.type(input, '   ')
    await view.click(buttonWithText(view, '检索'))
    expect(api.calls.filter(call => call.startsWith('search:'))).toHaveLength(0)

    await view.type(input, '三步法')
    await view.click(buttonWithText(view, '检索'))
    await view.flush()
    expect(api.calls.filter(call => call.startsWith('search:'))).toEqual([
      'search:三步法:{"statuses":["available"],"kinds":["knowledge_page"],"limit":20}',
    ])
    expect(view.text()).toContain('检索失败')
    await view.click(buttonWithText(view, '清除检索'))
    expect(view.input('input.iw-input').value).toBe('')
    expect(view.text()).not.toContain('检索结果')
    await view.unmount()
  })

  it('shows the searching indicator while a search is in flight', async () => {
    const { view } = await mountWiki({ pendingSearch: true })
    await view.type(view.input('input.iw-input'), '三步法')
    await view.click(buttonWithText(view, '检索'))
    expect(view.text()).toContain('检索中…')
    expect(view.text()).toContain('检索结果（0）')
    expect(view.all('.iw-hit')).toHaveLength(0)
    await view.unmount()
  })

  it('shows a loading hint while the selected document is still being read', async () => {
    const { view } = await mountWiki({ pendingDocument: true })
    await view.click(rowButton(view, '创造性判断的三步法'))
    expect(view.text()).toContain('正在读取…')
    await view.unmount()
  })

  it('keeps the error notice on screen and reloads the v1 views when retry is pressed', async () => {
    const { view, api } = await mountWiki({ failTags: '库读取失败', failPages: '页面读取失败' })
    expect(view.text()).toContain('库读取失败')
    expect(view.text()).toContain('当前范围没有文档')
    const tagsCalls = api.calls.filter(call => call === 'tags').length
    const pagesCalls = api.calls.filter(call => call.startsWith('pages:')).length
    await view.click(buttonWithText(view, '重试'))
    await view.flush()
    expect(api.calls.filter(call => call === 'tags').length).toBe(tagsCalls + 1)
    expect(api.calls.filter(call => call.startsWith('pages:')).length).toBe(pagesCalls + 1)
    await view.unmount()
  })

  it('reports a missing document or failed proposal read in the reader pane', async () => {
    const { view } = await mountWiki({ proposals: [PROPOSAL], failProposal: '提案读取失败', documents: {} })
    await view.click(rowButton(view, '创造性判断的三步法'))
    await view.flush()
    expect(view.text()).toContain('no document kp_A')
    expect(view.text()).toContain('内容不存在或已被移除')
    await view.click(rowButton(view, 'bt_1'))
    await view.flush()
    expect(view.text()).toContain('提案读取失败')
    expect(view.text()).toContain('内容不存在或已被移除')
    await view.unmount()
  })

  it('shows a pending proposal, decides both risks, confirms it and refreshes the views', async () => {
    const { view, api } = await mountWiki({ proposals: [PROPOSAL] })
    expect(view.text()).toContain('待确认提案（1）')
    expect(view.text()).toContain('bt_1')
    expect(view.text()).toContain('材料整理 · 2 变化')
    await view.click(rowButton(view, 'bt_1'))
    await view.flush()
    expect(api.calls).toContain('proposal:bt_1')
    expect(view.text()).toContain('材料整理')
    expect(view.text()).toContain('关键变化')
    expect(view.text()).toContain('一般变化')
    expect(view.text()).toContain('新建')
    expect(view.text()).toContain('改标题')
    expect(view.text()).toContain('待决定 1')
    expect(view.text()).toContain('请先逐项决定所有关键变化')
    const confirmButton = buttonWithText(view, '确认写入') as HTMLButtonElement
    expect(confirmButton.disabled).toBe(true)
    expect(confirmButton.className).toContain('iw-btn-primary')

    await view.click(buttonIn(view.one('.iw-wiki-proposal-change[data-risk="low"]'), '拒绝'))
    await view.click(buttonIn(view.one('.iw-wiki-proposal-change[data-risk="key"]'), '接受'))
    expect(view.one('.iw-wiki-proposal-change[data-risk="key"]').getAttribute('data-decision')).toBe('accepted')
    expect(view.one('.iw-wiki-proposal-change[data-risk="low"]').getAttribute('data-decision')).toBe('rejected')
    expect(view.text()).not.toContain('待决定 1')
    expect(view.text()).not.toContain('请先逐项决定所有关键变化')
    expect((buttonWithText(view, '确认写入') as HTMLButtonElement).disabled).toBe(false)

    const tagsBefore = api.calls.filter(call => call === 'tags').length
    await view.click(buttonWithText(view, '确认写入'))
    await view.flush()
    expect(api.confirmations).toHaveLength(1)
    const confirmation = defined(api.confirmations[0])
    expect(confirmation.id).toBe('bt_1')
    expect(confirmation.confirmedAt).toBeTypeOf('string')
    expect(confirmation.decisions.map(item => [item.change_id, item.decision])).toEqual([
      ['chg_key', 'accepted'],
      ['chg_low', 'rejected'],
    ])
    const decidedAt = confirmation.decisions[0]?.decided_at
    expect(decidedAt).toBeTypeOf('string')
    expect(confirmation.decisions.every(item => item.decided_at === decidedAt)).toBe(true)
    expect(view.text()).toContain('已确认批次 bt_1 · 1 份文档')
    expect(view.text()).toContain('我的标签')
    expect(api.calls.filter(call => call === 'tags').length).toBe(tagsBefore + 1)
    await view.click(buttonWithText(view, '知道了'))
    expect(view.text()).not.toContain('已确认批次')
    await view.unmount()
  })

  it('asks before rejecting a proposal and records rejection without decisions', async () => {
    const { view, api } = await mountWiki({ proposals: [PROPOSAL, EMPTY_PROPOSAL] })
    await view.click(rowButton(view, 'bt_1'))
    await view.flush()
    await view.click(buttonWithText(view, '拒绝整批'))
    expect(view.text()).toContain('拒绝后提案会移出待确认列表且不能从面板找回。继续？')
    await view.click(buttonWithText(view, '取消'))
    expect(view.text()).not.toContain('拒绝后提案会移出待确认列表且不能从面板找回。继续？')

    await view.click(rowButton(view, 'bt_2'))
    await view.flush()
    expect(view.text()).toContain('这批提案没有变化项')
    expect(rowButton(view, 'bt_2').className).toContain('iw-row-selected')
    await view.click(rowButton(view, 'bt_1'))
    await view.flush()
    await view.click(buttonWithText(view, '拒绝整批'))
    await view.click(view.one('.iw-confirm-actions .iw-btn-danger'))
    await view.flush()
    expect(api.calls).toContain('reject:bt_1')
    expect(view.text()).toContain('已拒绝批次 bt_1')
    expect(view.text()).toContain('我的标签')
    await view.unmount()
  })

  it('shows the applying state and disables actions while a confirm is in flight', async () => {
    const { view } = await mountWiki({ proposals: [PROPOSAL], pendingConfirm: true })
    await view.click(rowButton(view, 'bt_1'))
    await view.flush()
    await view.click(defined(view.all('button.iw-btn').find(button => button.textContent === '接受')))
    await view.click(buttonWithText(view, '确认写入'))
    expect(view.text()).toContain('正在写入…')
    expect((buttonWithText(view, '刷新') as HTMLButtonElement).disabled).toBe(true)
    expect((buttonWithText(view, '确认写入') as HTMLButtonElement).disabled).toBe(true)
    await view.unmount()
  })

  it('reports a failed confirm and keeps the proposal open', async () => {
    const { view } = await mountWiki({ proposals: [PROPOSAL], failConfirm: '确认被拒绝' })
    await view.click(rowButton(view, 'bt_1'))
    await view.flush()
    await view.click(defined(view.all('button.iw-btn').find(button => button.textContent === '接受')))
    await view.click(buttonWithText(view, '确认写入'))
    await view.flush()
    expect(view.text()).toContain('确认被拒绝')
    expect(view.text()).toContain('待确认批次')
    await view.unmount()
  })

  it('reports a failed reject and keeps the proposal open', async () => {
    const { view } = await mountWiki({ proposals: [PROPOSAL], failReject: '拒绝被拒绝' })
    await view.click(rowButton(view, 'bt_1'))
    await view.flush()
    await view.click(buttonWithText(view, '拒绝整批'))
    await view.click(view.one('.iw-confirm-actions .iw-btn-danger'))
    await view.flush()
    expect(view.text()).toContain('拒绝被拒绝')
    expect(view.text()).toContain('待确认批次')
    await view.unmount()
  })

  it('renders the non-available warning and internal/confidential labels on documents', async () => {
    const records: Readonly<Record<string, WikiDocumentDetail>> = {
      kp_conf: detail(page({ id: 'kp_conf', title: '保密草稿', status: 'draft', confidentiality: 'confidential' }), '保密正文。'),
      ss_internal: detail(summary({ id: 'ss_internal', title: '内部摘要', source_id: 'src_C', confidentiality: 'internal' }), '内部正文。'),
    }
    const rows: readonly WikiListRow[] = [
      row({ id: 'kp_conf', title: '保密草稿', status: 'draft' }),
      row({ id: 'ss_internal', title: '内部摘要', record_type: 'source_summary' }),
    ]
    const { view } = await mountWiki({ rows, documents: records })
    await view.click(buttonWithText(view, '待整理'))
    await view.click(rowButton(view, '保密草稿'))
    expect(view.text()).toContain('待整理')
    expect(view.text()).toContain('客户保密')
    expect(view.text()).toContain('保密正文。')
    await view.click(buttonWithText(view, '来源摘要'))
    await view.click(rowButton(view, '内部摘要'))
    expect(view.text()).toContain('内部')
    expect(view.text()).toContain('内部正文。')
    await view.unmount()
  })

  it('renders English relation and evidence labels for every mapped value', async () => {
    const source = { id: 'kp_en', record_type: 'knowledge_page' as const, title: '英文页', status: 'available' as const }
    const target = { id: 'kp_target', record_type: 'knowledge_page' as const, title: '目标页', status: 'available' as const }
    const record = page({
      id: 'kp_en',
      title: '英文页',
      evidence: [
        evidence('ev_1', 'src_1', 'supports'),
        evidence('ev_2', 'src_1', 'contradicts'),
        evidence('ev_3', 'src_1', 'limits'),
        evidence('ev_4', 'src_1', 'context'),
      ],
    })
    const made = detail(
      record,
      'English body.',
      [
        relationView('r1', 'contradicts', source, target),
        relationView('r2', 'limits', source, target),
        relationView('r3', 'supersedes', source, target),
        relationView('r4', 'related', source, target),
      ],
      [],
    )
    const rows: readonly WikiListRow[] = [
      row({ id: 'kp_en', title: '英文页' }),
      row({ id: 'kp_target', title: '目标页' }),
    ]
    const docs: Readonly<Record<string, WikiDocumentDetail>> = {
      kp_en: made,
      kp_target: detail(page({ id: 'kp_target', title: '目标页' }), 'Target.'),
    }
    const { view } = await mountWiki({ rows, documents: docs }, 'en-US')
    await view.click(rowButton(view, '英文页'))
    expect(view.text()).toContain('supports · src_1')
    expect(view.text()).toContain('contradicts · src_1')
    expect(view.text()).toContain('limits · src_1')
    expect(view.text()).toContain('context · src_1')
    expect(view.text()).toContain('Outgoing（4）')
    expect(view.text()).toContain('contradicts')
    expect(view.text()).toContain('related')
    await view.unmount()
  })

  it('previews body diffs, creations, unchanged bodies, tag YAML and unavailable or missing documents', async () => {
    const { view, api } = await mountWiki({ proposals: [DIFF_PROPOSAL] })
    await view.click(rowButton(view, 'bt_diff'))
    await view.flush()
    const card = (target: string): HTMLElement =>
      view.one(`.iw-wiki-proposal-change[data-target="${target}"]`)
    expect(api.calls).toContain('document:kp_A')
    expect(api.calls).toContain('document:kp_B')
    expect(api.calls).toContain('document:kp_GONE')
    expect(api.calls).not.toContain('document:kp_NEW')
    expect(api.calls).not.toContain('document:tags')
    expect(view.text()).toContain('正文差异')
    expect(card('kp_A').textContent).toContain('+1 / -3')
    expect(card('kp_A').querySelectorAll('.iw-diff-added').length).toBeGreaterThan(0)
    expect(card('kp_A').querySelectorAll('.iw-diff-removed').length).toBeGreaterThan(0)
    expect(card('kp_A').querySelectorAll('.iw-diff-same').length).toBeGreaterThan(0)
    expect(card('kp_A').textContent).toContain('新增结论。')
    expect(card('kp_NEW').textContent).toContain('全新正文。')
    expect(card('kp_NEW').querySelectorAll('.iw-diff-added').length).toBeGreaterThan(0)
    expect(card('kp_B').textContent).toContain('正文没有变化')
    expect(card('kp_B').querySelector('.iw-diff')).toBeNull()
    expect(card('tags').textContent).toContain('标签目录正文')
    expect(card('tags').textContent).toContain('tg_new')
    expect(card('kp_GONE').textContent).toContain('当前正文不可用，无法显示差异')
    expect(card('kp_MISSING').textContent).toContain('提案缺少该目标的正文')
    expect(card('kp_MISSING').querySelector('.iw-wiki-proposal-diff')).toBeNull()
    await view.unmount()
  })

  it('edits a body, previews the revised diff, resets and submits it as modified with frontmatter preserved', async () => {
    const { view, api } = await mountWiki({ proposals: [EDITABLE_PROPOSAL] })
    await view.click(rowButton(view, 'bt_edit'))
    await view.flush()
    const card = (): HTMLElement => view.one('.iw-wiki-proposal-change[data-target="kp_A"]')
    const editor = (): HTMLTextAreaElement => card().querySelector('textarea') as HTMLTextAreaElement

    await view.click(buttonIn(card(), '修改正文'))
    expect(editor().value).toBe('# 标题\n\n旧正文。\n')
    await view.click(buttonIn(card(), '应用修改'))
    expect(card().getAttribute('data-decision')).toBe('none')
    expect(card().textContent).not.toContain('已修改正文')

    await view.click(buttonIn(card(), '修改正文'))
    await view.type(editor(), '# 标题\n\n新正文。\n')
    await view.click(buttonIn(card(), '应用修改'))
    expect(card().getAttribute('data-decision')).toBe('modified')
    expect(card().textContent).toContain('已修改正文')
    expect(card().textContent).toContain('新正文。')
    expect(card().textContent).toContain('还原提案')

    await view.click(buttonIn(card(), '修改正文'))
    expect(editor().value).toBe('# 标题\n\n新正文。\n')
    await view.click(buttonIn(card(), '取消编辑'))
    expect(card().getAttribute('data-decision')).toBe('modified')

    await view.click(buttonIn(card(), '修改正文'))
    await view.type(editor(), '# 标题\n\n旧正文。\n')
    await view.click(buttonIn(card(), '应用修改'))
    expect(card().getAttribute('data-decision')).toBe('accepted')
    expect(card().textContent).not.toContain('已修改正文')

    await view.click(buttonIn(card(), '修改正文'))
    await view.type(editor(), '# 标题\n\n第二次修改。\n')
    await view.click(buttonIn(card(), '应用修改'))
    await view.click(buttonIn(card(), '还原提案'))
    expect(card().getAttribute('data-decision')).toBe('accepted')
    expect(card().textContent).not.toContain('已修改正文')

    await view.click(buttonIn(card(), '修改正文'))
    await view.type(editor(), '# 标题\n\n最终正文。\n')
    await view.click(buttonIn(card(), '应用修改'))
    await view.click(buttonWithText(view, '确认写入'))
    await view.flush()
    const confirmation = defined(api.confirmations[0])
    expect(confirmation.decisions.map(item => [item.change_id, item.decision])).toEqual([
      ['chg_edit', 'modified'],
    ])
    expect(confirmation.documents).toEqual([{
      target_id: 'kp_A',
      content: '---\nid: kp_A\ntitle: 旧标题\n---\n# 标题\n\n最终正文。\n',
    }])
    await view.unmount()
  })

  it('edits a tag catalog proposal as full YAML and submits the override as modified', async () => {
    const { view, api } = await mountWiki({ proposals: [TAGS_EDIT_PROPOSAL] })
    await view.click(rowButton(view, 'bt_tags_edit'))
    await view.flush()
    const card = view.one('.iw-wiki-proposal-change[data-target="tags"]')
    await view.click(buttonIn(card, '修改正文'))
    const editor = card.querySelector('textarea') as HTMLTextAreaElement
    expect(editor.value).toBe('schema_version: 1\ntags: []\n')
    await view.type(editor, 'schema_version: 1\ntags:\n  - id: tg_x\n    label: 新\n')
    await view.click(buttonIn(card, '应用修改'))
    expect(card.getAttribute('data-decision')).toBe('modified')
    expect(card.textContent).toContain('tg_x')
    await view.click(buttonWithText(view, '确认写入'))
    await view.flush()
    const confirmation = defined(api.confirmations[0])
    expect(confirmation.decisions.map(item => [item.change_id, item.decision])).toEqual([
      ['chg_tags_edit', 'modified'],
    ])
    expect(confirmation.documents).toEqual([{
      target_id: 'tags',
      content: 'schema_version: 1\ntags:\n  - id: tg_x\n    label: 新\n',
    }])
    await view.unmount()
  })

  it('opens the tag center, compares a suggested pair without preselecting a keep name, and creates a merge proposal', async () => {
    const { view, api } = await mountWiki()
    expect(view.text()).toContain('合并建议 3')
    await view.click(tagCenterButton(view))
    expect(view.text()).toContain('合并建议（3）')
    expect(view.text()).toContain('名称包含 · 共同页面 1')
    expect(view.text()).toContain('别名相同 · 共同页面 0')
    expect(view.text()).toContain('活动标签（3）')
    expect(view.text()).toContain('已合并标签（1）')
    expect(view.text()).toContain('合并到 创造性')
    expect(view.text()).toContain('别名：创造性判断')

    await view.click(buttonWithText(view, '比较并合并'))
    expect(view.text()).toContain('比较两个相近标签')
    expect(view.text()).toContain('请选择要保留的名称')
    expect(view.text()).toContain('代表页一')
    expect(view.text()).toContain('待整理')
    expect(view.text()).toContain('尚未使用')
    expect(view.text()).toContain('暂无页面')
    const radios = view.all('.iw-wiki-compare-card input') as HTMLInputElement[]
    expect(radios.every(input => !input.checked)).toBe(true)
    expect((buttonWithText(view, '生成合并提案') as HTMLButtonElement).disabled).toBe(true)

    await view.click(radios[1] as HTMLElement)
    expect(view.text()).toContain('合并后保留：创造性判断')
    expect(view.text()).toContain('合并后页面 5')
    expect(view.text()).toContain('共同页面 1')
    expect(view.text()).toContain('创造性 成为别名')
    expect((buttonWithText(view, '生成合并提案') as HTMLButtonElement).disabled).toBe(false)

    await view.click(radios[0] as HTMLElement)
    expect(view.text()).toContain('合并后保留：创造性')
    expect(view.text()).toContain('创造性判断 成为别名')

    await view.click(buttonWithText(view, '生成合并提案'))
    await view.flush()
    expect(api.calls).toContain('merge:tg_creative:tg_judge')
    expect(view.text()).toContain('已生成合并提案')
    expect(view.text()).toContain('待确认批次')
    expect(view.text()).toContain('bt_merge')
    expect(view.text()).toContain('标签目录正文')
    await view.unmount()
  })

  it('renders a stale suggestion with fallback tag data and returns to the tag center', async () => {
    const { view } = await mountWiki()
    await view.click(tagCenterButton(view))
    const compareButtons = view.all('button').filter(button => button.textContent === '比较并合并')
    await view.click(defined(compareButtons[2]))
    expect(view.text()).toContain('tg_missing')
    expect(view.text()).toContain('尚未使用')
    expect(view.text()).toContain('暂无页面')
    await view.click(buttonWithText(view, '返回标签中心'))
    expect(view.text()).toContain('合并建议（3）')
    await view.unmount()
  })

  it('shows empty tag center states when there are no tags, merged history or suggestions', async () => {
    const { view } = await mountWiki({ tagCenter: EMPTY_TAG_CENTER })
    expect(view.text()).toContain('暂无合并建议')
    await view.click(tagCenterButton(view))
    expect(view.text()).toContain('暂无合并建议')
    expect(view.text()).toContain('暂无活动标签')
    expect(view.text()).not.toContain('已合并标签')
    await view.unmount()
  })

  it('shows a loading hint while the tag center is read and reports a failed tag center read', async () => {
    const loading = await mountWiki({ pendingTagCenter: true })
    await loading.view.click(tagCenterButton(loading.view))
    expect(loading.view.text()).toContain('正在读取…')
    await loading.view.unmount()

    const failed = await mountWiki({ failTagCenter: '标签中心读取失败' })
    expect(failed.view.text()).toContain('标签中心读取失败')
    await failed.view.click(tagCenterButton(failed.view))
    expect(failed.view.text()).toContain('内容不存在或已被移除')
    await failed.view.unmount()
  })

  it('reports a failed merge proposal and disables actions while the merge request is in flight', async () => {
    const failed = await mountWiki({ failMerge: '合并失败' })
    await failed.view.click(tagCenterButton(failed.view))
    await failed.view.click(buttonWithText(failed.view, '比较并合并'))
    await failed.view.click(failed.view.all('.iw-wiki-compare-card input')[0] as HTMLElement)
    await failed.view.click(buttonWithText(failed.view, '生成合并提案'))
    await failed.view.flush()
    expect(failed.view.text()).toContain('合并失败')
    await failed.view.unmount()

    const pending = await mountWiki({ pendingMerge: true })
    await pending.view.click(tagCenterButton(pending.view))
    await pending.view.click(buttonWithText(pending.view, '比较并合并'))
    await pending.view.click(pending.view.all('.iw-wiki-compare-card input')[0] as HTMLElement)
    await pending.view.click(buttonWithText(pending.view, '生成合并提案'))
    expect(pending.view.text()).toContain('正在写入…')
    expect((buttonWithText(pending.view, '生成合并提案') as HTMLButtonElement).disabled).toBe(true)
    await pending.view.unmount()
  })

  it('creates an unmerge proposal from merged history and opens it with the skipped count', async () => {
    const plain = await mountWiki()
    await plain.view.click(tagCenterButton(plain.view))
    expect(plain.view.text()).toContain('撤销合并')
    await plain.view.click(buttonWithText(plain.view, '撤销合并'))
    await plain.view.flush()
    expect(plain.api.calls).toContain('unmerge:tg_old')
    expect(plain.view.text()).toContain('已生成撤销合并提案')
    expect(plain.view.text()).toContain('bt_unmerge')
    expect(plain.view.text()).not.toContain('跳过冲突页面')
    expect(plain.view.text()).toContain('待确认批次')
    expect(plain.view.text()).toContain('标签目录正文')
    await plain.view.unmount()

    const skipped = await mountWiki({
      unmergeSkipped: [{ target_id: 'kp_01JABC', reason: 'modified_after_merge' }],
    })
    await skipped.view.click(tagCenterButton(skipped.view))
    await skipped.view.click(buttonWithText(skipped.view, '撤销合并'))
    await skipped.view.flush()
    expect(skipped.view.text()).toContain('跳过冲突页面 1')
    await skipped.view.unmount()
  })

  it('pins and unpins active tags as a browser-local UI preference', async () => {
    const { view } = await mountWiki()
    await view.click(tagCenterButton(view))
    expect(view.all('.iw-wiki-tag-pinned')).toHaveLength(0)
    expect(view.text()).not.toContain('已固定（')
    expect(window.localStorage.getItem(PINNED_TAGS_KEY)).toBeNull()

    const replyRow = defined(view.all('.iw-wiki-tag-active').find(row =>
      row.querySelector('.iw-row-title')?.textContent === '答复策略'))
    await view.click(buttonIn(replyRow, '固定'))
    expect(view.all('.iw-wiki-tag-pinned')).toHaveLength(1)
    expect(view.one('.iw-wiki-tag-active .iw-row-title').textContent).toBe('答复策略')
    expect(view.text()).toContain('已固定（1）')
    expect(view.text()).toContain('其他活动标签（2）')
    const pinnedButton = buttonIn(view.one('.iw-wiki-tag-pinned'), '已固定')
    expect(pinnedButton.getAttribute('aria-pressed')).toBe('true')
    expect(window.localStorage.getItem(PINNED_TAGS_KEY)).toBe('["tg_reply"]')

    await view.click(pinnedButton)
    expect(view.all('.iw-wiki-tag-pinned')).toHaveLength(0)
    expect(view.text()).not.toContain('已固定（')
    expect(view.text()).not.toContain('其他活动标签')
    expect(window.localStorage.getItem(PINNED_TAGS_KEY)).toBe('[]')
    const unpinnedRow = defined(view.all('.iw-wiki-tag-active').find(row =>
      row.querySelector('.iw-row-title')?.textContent === '答复策略'))
    expect(buttonIn(unpinnedRow, '固定').getAttribute('aria-pressed')).toBe('false')

    const creativeRow = defined(view.all('.iw-wiki-tag-active').find(row =>
      row.querySelector('.iw-row-title')?.textContent === '创造性'))
    await view.click(buttonIn(creativeRow, '固定'))
    await view.unmount()

    const reopened = await mountWiki()
    await reopened.view.click(tagCenterButton(reopened.view))
    expect(reopened.view.all('.iw-wiki-tag-pinned')).toHaveLength(1)
    expect(reopened.view.one('.iw-wiki-tag-pinned .iw-row-title').textContent).toBe('创造性')
    expect(reopened.view.text()).toContain('已固定（1）')
    await reopened.view.unmount()
  })

  it('ignores pinned ids for missing tags and handles an all-pinned tag list', async () => {
    window.localStorage.setItem(PINNED_TAGS_KEY, JSON.stringify(['tg_missing']))
    const stale = await mountWiki()
    await stale.view.click(tagCenterButton(stale.view))
    expect(stale.view.all('.iw-wiki-tag-pinned')).toHaveLength(0)
    expect(stale.view.text()).not.toContain('已固定（')
    expect(stale.view.text()).not.toContain('其他活动标签')
    expect(stale.view.all('.iw-wiki-tag-active')).toHaveLength(3)
    await stale.view.unmount()

    window.localStorage.setItem(PINNED_TAGS_KEY, JSON.stringify(['tg_creative', 'tg_judge', 'tg_reply']))
    const all = await mountWiki()
    await all.view.click(tagCenterButton(all.view))
    expect(all.view.all('.iw-wiki-tag-pinned')).toHaveLength(3)
    expect(all.view.text()).toContain('已固定（3）')
    expect(all.view.text()).not.toContain('其他活动标签')
    expect(all.view.all('button').filter(button => button.textContent === '固定')).toHaveLength(0)
    await all.view.unmount()
  })

  it('edits an active tag label and aliases in a pending update proposal', async () => {
    const { view, api } = await mountWiki()
    await view.click(tagCenterButton(view))
    const activeRow = defined(view.all('.iw-wiki-tag-active').find(row =>
      row.querySelector('.iw-row-title')?.textContent === '创造性'))
    expect(activeRow.textContent).toContain('别名：创造性判断')
    await view.click(defined([...activeRow.querySelectorAll('button')].find(button => button.textContent === '编辑')))
    expect(view.text()).toContain('编辑标签：创造性')
    expect(view.text()).toContain('改名只改显示名称，不合并页面')
    expect(tagCenterButton(view).className).toContain('iw-row-selected')
    const labelInput = view.input('.iw-wiki-tag-edit input')
    const aliasesInput = view.one('.iw-wiki-tag-edit textarea') as HTMLTextAreaElement
    expect(labelInput.value).toBe('创造性')
    expect(aliasesInput.value).toBe('创造性判断')
    expect((buttonWithText(view, '生成更新提案') as HTMLButtonElement).disabled).toBe(true)

    await view.click(buttonWithText(view, '返回标签中心'))
    expect(view.text()).toContain('合并建议（3）')

    const reopened = defined(view.all('.iw-wiki-tag-active').find(row =>
      row.querySelector('.iw-row-title')?.textContent === '创造性'))
    await view.click(defined([...reopened.querySelectorAll('button')].find(button => button.textContent === '编辑')))
    const nextLabel = view.input('.iw-wiki-tag-edit input')
    const nextAliases = view.one('.iw-wiki-tag-edit textarea') as HTMLTextAreaElement
    await view.type(nextLabel, '   ')
    expect((buttonWithText(view, '生成更新提案') as HTMLButtonElement).disabled).toBe(true)
    await view.type(nextLabel, '创造性升级')
    await view.type(nextAliases, '旧创造\n\n 明确名 ')
    const save = buttonWithText(view, '生成更新提案') as HTMLButtonElement
    expect(save.disabled).toBe(false)
    await view.click(save)
    await view.flush()
    expect(api.calls).toContain('update:tg_creative:创造性升级:旧创造,明确名')
    expect(view.text()).toContain('已生成标签更新提案')
    expect(view.text()).toContain('bt_update')
    expect(view.text()).toContain('待确认批次')
    expect(view.text()).toContain('更新标签 tg_creative 为 创造性升级')
    await view.unmount()
  })

  it('reports a failed tag update and disables the edit form while it is in flight', async () => {
    const failed = await mountWiki({ failUpdate: '更新失败' })
    await failed.view.click(tagCenterButton(failed.view))
    const activeRow = defined(failed.view.all('.iw-wiki-tag-active').find(row =>
      row.querySelector('.iw-row-title')?.textContent === '创造性'))
    await failed.view.click(defined([...activeRow.querySelectorAll('button')].find(button => button.textContent === '编辑')))
    await failed.view.type(failed.view.input('.iw-wiki-tag-edit input'), '新名称')
    await failed.view.click(buttonWithText(failed.view, '生成更新提案'))
    await failed.view.flush()
    expect(failed.view.text()).toContain('更新失败')
    expect(failed.view.text()).toContain('编辑标签：创造性')
    await failed.view.unmount()

    const pending = await mountWiki({ pendingUpdate: true })
    await pending.view.click(tagCenterButton(pending.view))
    const pendingRow = defined(pending.view.all('.iw-wiki-tag-active').find(row =>
      row.querySelector('.iw-row-title')?.textContent === '创造性'))
    await pending.view.click(defined([...pendingRow.querySelectorAll('button')].find(button => button.textContent === '编辑')))
    await pending.view.type(pending.view.input('.iw-wiki-tag-edit input'), '新名称')
    await pending.view.click(buttonWithText(pending.view, '生成更新提案'))
    expect(pending.view.text()).toContain('正在写入…')
    expect((buttonWithText(pending.view, '生成更新提案') as HTMLButtonElement).disabled).toBe(true)
    expect(pending.view.input('.iw-wiki-tag-edit input').disabled).toBe(true)
    expect((pending.view.one('.iw-wiki-tag-edit textarea') as HTMLTextAreaElement).disabled).toBe(true)
    await pending.view.unmount()
  })

  it('reports a failed unmerge proposal and disables actions while it is in flight', async () => {
    const failed = await mountWiki({ failUnmerge: '撤销失败' })
    await failed.view.click(tagCenterButton(failed.view))
    await failed.view.click(buttonWithText(failed.view, '撤销合并'))
    await failed.view.flush()
    expect(failed.view.text()).toContain('撤销失败')
    await failed.view.unmount()

    const pending = await mountWiki({ pendingUnmerge: true })
    await pending.view.click(tagCenterButton(pending.view))
    await pending.view.click(buttonWithText(pending.view, '撤销合并'))
    expect(pending.view.text()).toContain('正在写入…')
    expect((buttonWithText(pending.view, '撤销合并') as HTMLButtonElement).disabled).toBe(true)
    await pending.view.unmount()
  })

  it('opens on the home view with pending batches, pinned tags and empty states', async () => {
    const plain = await mountWiki()
    expect(plain.view.text()).toContain('首页')
    expect(plain.view.text()).toContain('继续阅读')
    expect(plain.view.text()).toContain('还没有最近打开的文档。')
    expect(plain.view.text()).toContain('我的标签')
    expect(plain.view.text()).toContain('还没有固定标签，可在标签中心固定常用主题。')
    expect(plain.view.text()).not.toContain('待确认批次')
    expect(plain.view.text()).not.toContain('最近主题')
    expect(buttonWithText(plain.view, '首页').className).toContain('iw-row-selected')
    await scrollReader(plain.view, 50)
    expect(storedRecent()).toEqual([])
    await plain.view.click(buttonWithText(plain.view, '全部标签'))
    expect(plain.view.text()).toContain('合并建议（3）')
    await plain.view.unmount()

    window.localStorage.setItem(PINNED_TAGS_KEY, JSON.stringify(['tg_creative', 'tg_missing']))
    const pinned = await mountWiki({ proposals: [PROPOSAL] })
    expect(pinned.view.text()).toContain('待确认批次（1）')
    expect(pinned.view.all('.iw-wiki-home-tag')).toHaveLength(1)
    expect(pinned.view.one('.iw-wiki-home-tag').textContent).toContain('创造性')
    expect(pinned.view.one('.iw-wiki-home-tag').textContent).toContain('可用 2 · 待复核 1')
    await pinned.view.click(buttonWithText(pinned.view, '进入待确认'))
    await pinned.view.flush()
    expect(pinned.api.calls).toContain('proposal:bt_1')
    expect(pinned.view.text()).toContain('待确认批次')
    expect(pinned.view.text()).toContain('bt_1')
    await scrollReader(pinned.view, 40)
    expect(storedRecent()).toEqual([])
    await pinned.view.unmount()

    window.localStorage.setItem(PINNED_TAGS_KEY, JSON.stringify(['tg_reply']))
    const tagged = await mountWiki()
    await tagged.view.click(tagged.view.one('.iw-wiki-home-tag'))
    await tagged.view.flush()
    expect(tagged.api.calls.filter(call => call.startsWith('pages:')).at(-1)).toBe(
      'pages:{"tags":["tg_reply"],"statuses":["available"],"kinds":["knowledge_page"]}',
    )
    expect(rowButton(tagged.view, '答复策略').getAttribute('aria-pressed')).toBe('true')
    expect(tagged.view.text()).toContain('标签交集：答复策略')
    await tagged.view.unmount()
  })

  it('records recent documents, throttles reading position writes and restores them on continue', async () => {
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1_000)
    const { view, api } = await mountWiki()
    await view.click(rowButton(view, '创造性'))
    await view.click(rowButton(view, '创造性判断的三步法'))
    await view.flush()
    expect(view.text()).toContain('判断显而易见需要三步法。')
    const first = defined(storedRecent()[0])
    expect(first.id).toBe('kp_A')
    expect(first.title).toBe('创造性判断的三步法')
    expect(first.summary).toBe('判断显而易见需要三步法。')
    expect(first.tags).toEqual(['tg_creative', 'tg_unknown'])
    expect(first.scope_tags).toEqual(['tg_creative'])
    expect(first.layer).toBe('available')
    expect(first.scroll_top).toBe(0)
    expect(first.opened_at).toBeTypeOf('string')

    await scrollReader(view, 120)
    expect(storedRecent()[0]?.scroll_top).toBe(120)
    now.mockReturnValue(1_100)
    await scrollReader(view, 240)
    expect(storedRecent()[0]?.scroll_top).toBe(120)

    await view.click(buttonWithText(view, '首页'))
    await view.flush()
    expect(view.one('main.iw-read').scrollTop).toBe(0)
    expect(storedRecent()[0]?.scroll_top).toBe(240)
    expect(view.text()).toContain('继续上次位置')
    expect(view.text()).toContain('创造性判断的三步法')
    expect(view.text()).not.toContain('最近主题')

    await view.click(view.one('.iw-wiki-continue-card .iw-btn-primary'))
    await view.flush()
    expect(api.calls.filter(call => call.startsWith('document:')).at(-1)).toBe('document:kp_A')
    expect(view.one('main.iw-read').scrollTop).toBe(240)
    expect(rowButton(view, '创造性').getAttribute('aria-pressed')).toBe('true')
    expect(storedRecent()[0]?.id).toBe('kp_A')
    await view.unmount()
  })

  it('lists recent topics on home and restores a recent source summary layer and filter', async () => {
    const entries: readonly RecentDocument[] = [
      {
        id: 'kp_A',
        title: '创造性判断的三步法',
        summary: '判断显而易见需要三步法。',
        tags: ['tg_creative'],
        opened_at: '2026-12-22T09:00:00.000Z',
        scroll_top: 0,
        scope_tags: ['tg_creative'],
        layer: 'available',
      },
      {
        id: 'ss_A',
        title: '来源摘要甲',
        summary: '',
        tags: [],
        opened_at: '2026-12-22T08:00:00.000Z',
        scroll_top: 180,
        scope_tags: ['tg_creative'],
        layer: 'sources',
      },
      {
        id: 'kp_B',
        title: '答复策略',
        summary: '先讲技术问题。',
        tags: ['tg_reply'],
        opened_at: '2026-12-22T07:00:00.000Z',
        scroll_top: 0,
        scope_tags: ['tg_reply'],
        layer: 'available',
      },
    ]
    window.localStorage.setItem(RECENT_DOCS_KEY, JSON.stringify(entries))
    const { view, api } = await mountWiki()
    expect(view.text()).toContain('继续阅读')
    expect(view.text()).toContain('最近主题（2）')
    expect(view.text()).toContain('2026-12-22T07:00:00.000Z')
    const recentRows = view.all('.iw-wiki-home .iw-wiki-doc-row')
    expect(recentRows).toHaveLength(2)
    expect(recentRows[0]?.textContent).toContain('来源摘要甲')
    expect(recentRows[0]?.textContent).toContain('最近打开')
    await view.click(defined(recentRows[0]))
    await view.flush()
    expect(api.calls.filter(call => call.startsWith('document:')).at(-1)).toBe('document:ss_A')
    expect(view.one('main.iw-read').scrollTop).toBe(180)
    expect(buttonWithText(view, '来源摘要').getAttribute('aria-pressed')).toBe('true')
    expect(rowButton(view, '创造性').getAttribute('aria-pressed')).toBe('true')
    expect(api.calls.filter(call => call.startsWith('pages:')).at(-1)).toBe(
      'pages:{"tags":["tg_creative"],"statuses":["available"],"kinds":["source_summary"]}',
    )
    await view.click(buttonWithText(view, '首页'))
    await view.flush()
    const continueCard = view.one('.iw-wiki-continue-card')
    expect(continueCard.textContent).toContain('来源摘要甲')
    expect(continueCard.textContent).toContain('来源摘要正文。')
    expect(continueCard.querySelectorAll('.iw-row-meta')).toHaveLength(1)
    expect(storedRecent()[0]?.id).toBe('ss_A')
    await view.unmount()
  })

  it('records a document with no body summary or tags and hides them on the home card', async () => {
    const records: Readonly<Record<string, WikiDocumentDetail>> = {
      kp_Z: detail(page({ id: 'kp_Z', title: '只有标题' }), '# 标题\n\n## 小节\n'),
    }
    const rows: readonly WikiListRow[] = [row({ id: 'kp_Z', title: '只有标题' })]
    const { view } = await mountWiki({ rows, documents: records })
    await view.click(rowButton(view, '只有标题'))
    await view.flush()
    const recorded = defined(storedRecent()[0])
    expect(recorded.summary).toBe('')
    expect(recorded.tags).toEqual([])
    await view.click(buttonWithText(view, '首页'))
    await view.flush()
    const continueCard = view.one('.iw-wiki-continue-card')
    expect(continueCard.textContent).toContain('只有标题')
    expect(continueCard.querySelectorAll('.iw-row-meta')).toHaveLength(0)
    expect(continueCard.querySelectorAll('.iw-chip')).toHaveLength(0)
    await view.unmount()
  })

  it('keeps the reading position when an open document is refreshed', async () => {
    const { view, api } = await mountWiki()
    await view.click(rowButton(view, '创造性判断的三步法'))
    await view.flush()
    await scrollReader(view, 90)
    expect(storedRecent()[0]?.scroll_top).toBe(90)
    const documentCalls = api.calls.filter(call => call === 'document:kp_A').length
    await view.click(buttonWithText(view, '刷新'))
    await view.flush()
    expect(api.calls.filter(call => call === 'document:kp_A')).toHaveLength(documentCalls + 1)
    expect(view.one('main.iw-read').scrollTop).toBe(90)
    expect(storedRecent()[0]?.scroll_top).toBe(90)
    await view.unmount()
  })

  it('sets a reader scroll offset only when the element exists', () => {
    expect(() => { setScrollTop(null, 12) }).not.toThrow()
    const main = document.createElement('main')
    setScrollTop(main, 42)
    expect(main.scrollTop).toBe(42)
    setScrollTop(main, -5)
    expect(main.scrollTop).toBe(0)
  })

  it('opens the migration review, filters groups and search, and shows entry details', async () => {
    const { view, api } = await mountWiki({ migration: MIGRATION_REVIEW, migrationDetails: MIGRATION_DETAILS })
    await view.click(rowButton(view, '迁入复核'))
    expect(view.text()).toContain('mig_123')
    expect(view.text()).toContain(`已导入归档流：草稿 331 · 召回日志 2551 · 任务记忆 9 · ${NOW}`)
    expect(view.text()).toContain('未处理 2')
    expect(view.text()).toContain('已决定 1')
    expect(view.text()).toContain('暂缓处理 0')
    expect(view.text()).toContain('答复中先回应技术问题')
    expect(view.text()).toContain('只有历史资料')

    const group = view.one('select[aria-label="分组"]')
    await selectOption(group, 'tag:答复策略')
    expect(view.text()).toContain('答复中先回应技术问题')
    expect(view.text()).not.toContain('修改超范围风险')
    await selectOption(group, 'source:wb-a')
    expect(view.text()).toContain('修改超范围风险')
    expect(view.text()).not.toContain('只有历史资料')
    await selectOption(group, 'all')

    const search = view.input('input[aria-label="筛选标题或旧标签…"]')
    await view.type(search, '单例')
    expect(view.text()).toContain('修改超范围风险')
    expect(view.text()).not.toContain('答复中先回应技术问题')
    await view.type(search, '修改')
    expect(view.text()).toContain('修改超范围风险')
    await view.type(search, '没有这个')
    expect(view.text()).toContain('当前筛选下没有待复核条目。')
    await view.type(search, '')

    await view.click(rowButton(view, '答复中先回应技术问题'))
    expect(api.calls).toContain(`migration-entry:${MIGRATION_A}`)
    expect(view.text()).toContain('旧库原文')
    expect(view.text()).toContain('旧库正文甲')
    expect(view.text()).toContain('wb-a / a1')
    expect(view.text()).toContain('wb-b / b1')
    expect(view.text()).toContain('/old/a.md · 来源缺失')
    expect(view.text()).toContain('文件核对：文件不存在')
    expect(view.text()).not.toContain('来源文件预览')
    expect(view.text()).toContain('召回 / 引用 3 / 1')
    expect(view.text()).toContain('同正文重复')
    expect(view.text()).toContain('同题异文')
    expect(view.text()).toContain('关联案件')
    expect(view.text()).toContain('旧库已替代')
    expect(view.text()).toContain('旧库限时')
    expect(view.text()).toContain('请选择一种去向；不会自动确认任何条目。')
    expect((buttonWithText(view, '确认去向') as HTMLButtonElement).disabled).toBe(true)

    expect(view.text()).toContain('已确认卡')
    expect(view.text()).toContain('未确认卡')
    await view.click(rowButton(view, '修改超范围风险'))
    expect(view.text()).toContain('/old/b.md · 有原文')
    expect(view.text()).toContain(`文件核对：可读取 · 大小：12 B · SHA-256：sha256:${'c'.repeat(64)} · 仅显示开头部分`)
    expect(view.text()).toContain('来源文件预览')
    expect(view.text()).toContain('source preview line')
    expect(view.text()).toContain('卡片：cards/rule/old-card.md')
    expect(view.text()).toContain('类型：rule')
    expect(view.text()).toContain('状态：已确认卡')
    expect(view.text()).toContain('领域：专利 / 审查')
    expect(view.text()).toContain('概念：创造性')
    expect(view.text()).toContain('置信 / 质量：0.8 / 0.9')
    expect(view.text()).toContain('旧关系：wiki-other · 链接目标')
    expect(view.text()).toContain('卡片：cards/concept/minimal.md')
    expect(view.text()).toContain('类型：unknown')
    expect(view.text()).toContain('状态：未确认卡')
    expect(view.text()).toContain('领域：-')
    expect(view.text()).toContain('概念：-')
    expect(view.text()).toContain('置信 / 质量：- / -')
    expect(view.text()).toContain('旧关系：-')
    await view.click(rowButton(view, '只有历史资料'))
    expect(view.text()).toContain('/old/c.md · 有原文')
    expect(view.text()).not.toContain('文件核对')
    expect(view.text()).toContain('已决定：仅保留为历史资料')
    expect(view.text()).toContain('撤销后条目回到待复核；仍在待确认的合并提案会同时被拒绝。')
    expect(view.all('button').some(button => button.textContent === '打开待确认提案')).toBe(false)
    await view.unmount()
  })

  it('shows an unrecognised card status verbatim with English copy', async () => {
    const review: LegacyMigrationReview = {
      ...EMPTY_MIGRATION,
      total: 1,
      pending: 1,
      entries: [
        migrationSummary({
          content_sha256: MIGRATION_A,
          title: '未知状态卡片',
          card_statuses: ['legacy'],
        }),
      ],
    }
    const { view } = await mountWiki({ migration: review }, 'en-US')
    await view.click(rowButton(view, 'Migration review'))
    expect(view.text()).toContain('legacy')
    expect(view.text()).toContain('Pending 1')
    await view.unmount()
  })

  it('shows file check labels for unreadable, non-file, oversized, binary and invalid links', async () => {
    const review: LegacyMigrationReview = {
      ...EMPTY_MIGRATION,
      total: 1,
      pending: 1,
      entries: [migrationSummary({ content_sha256: MIGRATION_A, title: '文件核对' })],
    }
    const detail: LegacyMigrationEntryDetail = {
      source_batch: 'mig_123',
      entry: migrationEntry({
        content_sha256: MIGRATION_A,
        title: '文件核对',
        originals: [
          migrationOriginal({
            database: 'wb-a',
            id: 'bin',
            content_md: '正文',
            file_link: {
              path: '/old/binary.bin',
              status: 'present',
              check: { status: 'binary', size_bytes: 4, sha256: `sha256:${'d'.repeat(64)}`, preview: '', truncated: false },
            },
          }),
          migrationOriginal({
            database: 'wb-a',
            id: 'big',
            content_md: '正文',
            file_link: {
              path: '/old/big.txt',
              status: 'present',
              check: { status: 'too-large', size_bytes: 1_048_577, sha256: null, preview: '', truncated: false },
            },
          }),
          migrationOriginal({
            database: 'wb-a',
            id: 'dir',
            content_md: '正文',
            file_link: {
              path: '/old/folder',
              status: 'present',
              check: { status: 'not-file', size_bytes: null, sha256: null, preview: '', truncated: false },
            },
          }),
          migrationOriginal({
            database: 'wb-a',
            id: 'locked',
            content_md: '正文',
            file_link: {
              path: '/old/locked.md',
              status: 'present',
              check: { status: 'unreadable', size_bytes: null, sha256: null, preview: '', truncated: false },
            },
          }),
          migrationOriginal({
            database: 'wb-a',
            id: 'bad-path',
            content_md: '正文',
            file_link: {
              path: 'relative.md',
              status: 'missing',
              check: { status: 'invalid-path', size_bytes: null, sha256: null, preview: '', truncated: false },
            },
          }),
        ],
      }),
      decision: null,
      proposal_pending: false,
      reopenable: false,
    }
    const { view } = await mountWiki({ migration: review, migrationDetails: { [MIGRATION_A]: detail } }, 'en-US')
    await view.click(rowButton(view, 'Migration review'))
    await view.click(rowButton(view, '文件核对'))
    expect(view.text()).toContain('/old/binary.bin · source present')
    expect(view.text()).toContain(`File check：binary content · Size：4 B · SHA-256：sha256:${'d'.repeat(64)}`)
    expect(view.text()).toContain('File check：over the 1 MiB read limit · Size：1048577 B')
    expect(view.text()).toContain('File check：not a regular file')
    expect(view.text()).toContain('File check：unreadable')
    expect(view.text()).toContain('relative.md · source missing')
    expect(view.text()).toContain('File check：invalid path')
    await view.unmount()
  })

  it('creates a merge proposal from the review and opens it', async () => {
    const { view, api } = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      proposals: [MIGRATION_PROPOSAL],
    })
    await view.click(rowButton(view, '迁入复核'))
    await view.click(rowButton(view, '答复中先回应技术问题'))
    await view.click(buttonWithText(view, '合并到已有主题'))
    const target = view.one('select[aria-label="目标主题页"]')
    expect(view.text()).toContain('请选择已有主题…')
    expect((buttonWithText(view, '确认去向') as HTMLButtonElement).disabled).toBe(true)
    await selectOption(target, 'kp_A')
    expect((buttonWithText(view, '确认去向') as HTMLButtonElement).disabled).toBe(false)
    await view.click(buttonWithText(view, '确认去向'))
    expect(api.calls).toContain('migration-decide:merge:kp_A')
    expect(view.text()).toContain('已生成合并待确认提案')
    expect(view.all('select[aria-label="目标主题页"]')).toHaveLength(0)
    await view.click(buttonWithText(view, '打开待确认提案'))
    expect(api.calls).toContain('proposal:bt_migration')
    await view.unmount()
  })

  it('lands an independent entry and reports a failed decision', async () => {
    const { view, api } = await mountWiki({ migration: MIGRATION_REVIEW, migrationDetails: MIGRATION_DETAILS })
    await view.click(rowButton(view, '迁入复核'))
    await view.click(rowButton(view, '答复中先回应技术问题'))
    await view.click(buttonWithText(view, '确认为独立知识页'))
    expect(view.all('select[aria-label="目标主题页"]')).toHaveLength(0)
    await view.click(buttonWithText(view, '确认去向'))
    expect(api.calls).toContain('migration-decide:independent')
    expect(view.text()).toContain('已生成可用知识页')
    expect(view.text()).toContain('已决定：确认为独立知识页')
    expect(view.all('button').some(button => button.textContent === '打开待确认提案')).toBe(false)
    await view.unmount()

    const failing = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      failDecideMigration: '写入失败',
    })
    await failing.view.click(rowButton(failing.view, '迁入复核'))
    await failing.view.click(rowButton(failing.view, '修改超范围风险'))
    await failing.view.click(buttonWithText(failing.view, '确认为独立知识页'))
    await failing.view.click(buttonWithText(failing.view, '确认去向'))
    expect(failing.view.text()).toContain('写入失败')
    await failing.view.unmount()
  })

  it('defers an entry and later records another destination from the deferred state', async () => {
    const { view, api } = await mountWiki({ migration: MIGRATION_REVIEW, migrationDetails: MIGRATION_DETAILS })
    await view.click(rowButton(view, '迁入复核'))
    await view.click(rowButton(view, '修改超范围风险'))
    await view.click(buttonWithText(view, '暂缓处理'))
    await view.click(buttonWithText(view, '确认去向'))
    expect(api.calls).toContain('migration-decide:defer')
    expect(view.text()).toContain('已暂缓处理')
    expect(buttonWithText(view, '确认去向')).toBeDefined()
    await view.click(buttonWithText(view, '仅保留为历史资料'))
    await view.click(buttonWithText(view, '确认去向'))
    expect(api.calls).toContain('migration-decide:history')
    expect(view.text()).toContain('已保留为历史资料')
    expect(view.text()).toContain('已决定：仅保留为历史资料')
    await view.unmount()
  })

  it('undoes a history decision and returns the entry to the pending form', async () => {
    const { view, api } = await mountWiki({ migration: MIGRATION_REVIEW, migrationDetails: MIGRATION_DETAILS })
    await view.click(rowButton(view, '迁入复核'))
    await view.click(rowButton(view, '只有历史资料'))
    await view.click(buttonWithText(view, '撤销决定'))
    await view.flush()
    expect(api.calls).toContain(`migration-reopen:${MIGRATION_C}`)
    expect(view.text()).toContain('已撤销决定，条目回到待复核')
    expect(view.text()).toContain('未处理 3')
    expect(view.text()).toContain('请选择一种去向；不会自动确认任何条目。')
    expect((buttonWithText(view, '确认去向') as HTMLButtonElement).disabled).toBe(true)
    expect(view.all('button').some(button => button.textContent === '撤销决定')).toBe(false)
    await view.unmount()
  })

  it('undoes a pending merge decision, rejects its proposal and reports the combined notice', async () => {
    const mergeDecision: LegacyMigrationDecision = {
      content_sha256: MIGRATION_A,
      destination: 'merge',
      decided_at: NOW,
      proposal_id: 'bt_migration',
      target_id: 'kp_A',
      source_id: 'src_mig',
    }
    const mergeReview: LegacyMigrationReview = {
      ...MIGRATION_REVIEW,
      pending: 1,
      decided: 2,
      entries: MIGRATION_REVIEW.entries.map(item => (
        item.content_sha256 === MIGRATION_A ? { ...item, decision: mergeDecision } : item
      )),
    }
    const mergeDetail: LegacyMigrationEntryDetail = {
      ...(MIGRATION_DETAILS[MIGRATION_A] as LegacyMigrationEntryDetail),
      decision: mergeDecision,
      proposal_pending: true,
      reopenable: true,
    }
    const { view, api } = await mountWiki({
      migration: mergeReview,
      migrationDetails: { ...MIGRATION_DETAILS, [MIGRATION_A]: mergeDetail },
      proposals: [MIGRATION_PROPOSAL],
    })
    await view.click(rowButton(view, '迁入复核'))
    await view.click(rowButton(view, '答复中先回应技术问题'))
    expect(buttonWithText(view, '打开待确认提案')).toBeDefined()
    await view.click(buttonWithText(view, '撤销决定'))
    await view.flush()
    expect(api.calls).toContain(`migration-reopen:${MIGRATION_A}`)
    expect(view.text()).toContain('已撤销决定并拒绝待确认提案')
    expect(view.text()).toContain('请选择一种去向；不会自动确认任何条目。')
    expect(view.all('button').some(button => button.textContent === '打开待确认提案')).toBe(false)
    await view.unmount()
  })

  it('explains locked migration decisions and reports reopen failures and pending state', async () => {
    const lockedReview: LegacyMigrationReview = {
      ...MIGRATION_REVIEW,
      pending: 0,
      decided: 3,
      entries: MIGRATION_REVIEW.entries.map((item) => {
        if (item.content_sha256 === MIGRATION_A) {
          return { ...item, decision: { content_sha256: MIGRATION_A, destination: 'independent' as const, decided_at: NOW } }
        }
        if (item.content_sha256 === MIGRATION_B) {
          return {
            ...item,
            decision: {
              content_sha256: MIGRATION_B,
              destination: 'merge' as const,
              decided_at: NOW,
              proposal_id: 'bt_migration',
              target_id: 'kp_A',
            },
          }
        }
        return item
      }),
    }
    const lockedDetails: Readonly<Record<string, LegacyMigrationEntryDetail>> = {
      ...MIGRATION_DETAILS,
      [MIGRATION_A]: {
        ...(MIGRATION_DETAILS[MIGRATION_A] as LegacyMigrationEntryDetail),
        decision: { content_sha256: MIGRATION_A, destination: 'independent', decided_at: NOW },
        reopenable: false,
      },
      [MIGRATION_B]: {
        ...(MIGRATION_DETAILS[MIGRATION_B] as LegacyMigrationEntryDetail),
        decision: {
          content_sha256: MIGRATION_B,
          destination: 'merge',
          decided_at: NOW,
          proposal_id: 'bt_migration',
          target_id: 'kp_A',
        },
        proposal_pending: false,
        reopenable: false,
      },
    }
    const locked = await mountWiki({ migration: lockedReview, migrationDetails: lockedDetails })
    await locked.view.click(rowButton(locked.view, '迁入复核'))
    await locked.view.click(rowButton(locked.view, '答复中先回应技术问题'))
    expect(locked.view.text()).toContain('独立知识页已落盘，决定不能撤销。')
    expect(locked.view.all('button').some(button => button.textContent === '撤销决定')).toBe(false)
    await locked.view.click(rowButton(locked.view, '修改超范围风险'))
    expect(locked.view.text()).toContain('合并提案已确认，决定不能撤销。')
    expect(locked.view.all('button').some(button => button.textContent === '撤销决定')).toBe(false)
    await locked.view.unmount()

    const failing = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      failReopenMigration: '撤销失败',
    })
    await failing.view.click(rowButton(failing.view, '迁入复核'))
    await failing.view.click(rowButton(failing.view, '只有历史资料'))
    await failing.view.click(buttonWithText(failing.view, '撤销决定'))
    expect(failing.view.text()).toContain('撤销失败')
    await failing.view.unmount()

    const pending = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      pendingReopenMigration: true,
    })
    await pending.view.click(rowButton(pending.view, '迁入复核'))
    await pending.view.click(rowButton(pending.view, '只有历史资料'))
    await pending.view.click(buttonWithText(pending.view, '撤销决定'))
    expect((buttonWithText(pending.view, '撤销决定') as HTMLButtonElement).disabled).toBe(true)
    await pending.view.unmount()
  })

  it('browses imported archive streams and keeps raw JSON available', async () => {
    const { view, api } = await mountWiki({ migration: MIGRATION_REVIEW, migrationDetails: MIGRATION_DETAILS })
    await view.click(rowButton(view, '迁入复核'))
    await view.flush()
    expect(api.calls).toContain('migration-archive:drafts:0:25')
    expect(view.text()).toContain('浏览归档流')
    expect(view.text()).toContain('总数 2')
    expect(view.text()).toContain('wb-a / d1 · knowledge · abandoned')
    expect(view.text()).toContain('2026-10-01T00:00:00Z · 2026-10-02T00:00:00Z')
    expect(view.text()).toContain('{"title":"旧草稿"}')
    expect(view.text()).toContain('wb-b / d2')
    expect(view.text()).toContain('查看原始 JSON')
    expect(view.text()).toContain('{"database":"wb-a","id":"d1","kind_code":"knowledge"}')

    await view.click(buttonWithText(view, '召回日志'))
    await view.flush()
    expect(api.calls).toContain('migration-archive:recall_logs:0:25')
    expect(view.text()).toContain('总数 1')
    expect(view.text()).toContain('wb-a / 7 · turn')
    expect(view.text()).toContain('matched 3 · injected 1 · skipped-empty')
    expect(view.text()).toContain('答复策略')
    await view.click(buttonWithText(view, '任务记忆'))
    await view.flush()
    expect(api.calls).toContain('migration-archive:task_memories:0:25')
    expect(view.text()).toContain('wb-b / m1 · note · t2')
    expect(view.text()).toContain('任务记忆正文')
    await view.unmount()
  })

  it('pages archive rows and shows empty, pending and failed archive reads', async () => {
    const manyRows: LegacyMigrationArchiveBrowseRow[] = Array.from({ length: 30 }, (_, index) => ({
      database: 'wb-a',
      id: `d${String(index)}`,
      headline: 'knowledge',
      meta: '',
      body: '',
      raw: `{"database":"wb-a","id":"d${String(index)}"}`,
    }))
    const { view, api } = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      migrationArchiveRows: { drafts: manyRows },
    })
    await view.click(rowButton(view, '迁入复核'))
    await view.flush()
    expect(view.text()).toContain('总数 30')
    expect(view.text()).toContain('wb-a / d0 · knowledge')
    expect((buttonWithText(view, '上一页') as HTMLButtonElement).disabled).toBe(true)
    expect((buttonWithText(view, '下一页') as HTMLButtonElement).disabled).toBe(false)
    await view.click(buttonWithText(view, '下一页'))
    await view.flush()
    expect(api.calls).toContain('migration-archive:drafts:25:25')
    expect(view.text()).toContain('wb-a / d25 · knowledge')
    expect(view.text()).not.toContain('wb-a / d0')
    expect((buttonWithText(view, '上一页') as HTMLButtonElement).disabled).toBe(false)
    expect((buttonWithText(view, '下一页') as HTMLButtonElement).disabled).toBe(true)
    await view.click(buttonWithText(view, '上一页'))
    await view.flush()
    expect(view.text()).toContain('wb-a / d0 · knowledge')
    await view.unmount()

    const empty = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      migrationArchiveRows: { drafts: [] },
    })
    await empty.view.click(rowButton(empty.view, '迁入复核'))
    await empty.view.flush()
    expect(empty.view.text()).toContain('该归档流没有记录。')
    expect((buttonWithText(empty.view, '上一页') as HTMLButtonElement).disabled).toBe(true)
    expect((buttonWithText(empty.view, '下一页') as HTMLButtonElement).disabled).toBe(true)
    await empty.view.unmount()

    const waiting = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      pendingMigrationArchive: true,
    })
    await waiting.view.click(rowButton(waiting.view, '迁入复核'))
    await waiting.view.flush()
    expect(waiting.view.text()).toContain('正在读取…')
    await waiting.view.unmount()

    const failing = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      failMigrationArchive: '归档读取失败',
    })
    await failing.view.click(rowButton(failing.view, '迁入复核'))
    await failing.view.flush()
    expect(failing.view.text()).toContain('归档读取失败')
    expect(failing.view.text()).not.toContain('总数')
    await failing.view.unmount()
  })

  it('renders archive stream controls with English copy', async () => {
    const { view } = await mountWiki({ migration: MIGRATION_REVIEW, migrationDetails: MIGRATION_DETAILS }, 'en-US')
    await view.click(rowButton(view, 'Migration review'))
    await view.flush()
    expect(view.text()).toContain('Browse archive streams')
    expect(view.text()).toContain('Drafts')
    expect(view.text()).toContain('Recall logs')
    expect(view.text()).toContain('Task memories')
    expect(view.text()).toContain('Total 2')
    expect(view.text()).toContain('Previous')
    expect(view.text()).toContain('Next')
    expect(view.text()).toContain('View raw JSON')
    await view.unmount()
  })

  it('shows migration loading, failure and pending-decision states and handles missing merge targets', async () => {
    const loading = await mountWiki({ pendingMigration: true })
    await loading.view.click(rowButton(loading.view, '迁入复核'))
    expect(loading.view.text()).toContain('正在读取…')
    await loading.view.unmount()

    const failing = await mountWiki({ failMigration: '清单读取失败' })
    await failing.view.click(rowButton(failing.view, '迁入复核'))
    expect(failing.view.text()).toContain('清单读取失败')
    await failing.view.unmount()

    const detailPending = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      pendingMigrationEntry: true,
    })
    await detailPending.view.click(rowButton(detailPending.view, '迁入复核'))
    await detailPending.view.click(rowButton(detailPending.view, '答复中先回应技术问题'))
    expect(detailPending.view.text()).toContain('正在读取…')
    await detailPending.view.unmount()

    const detailFailing = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      failMigrationEntry: '条目读取失败',
    })
    await detailFailing.view.click(rowButton(detailFailing.view, '迁入复核'))
    await detailFailing.view.click(rowButton(detailFailing.view, '答复中先回应技术问题'))
    expect(detailFailing.view.text()).toContain('条目读取失败')
    await detailFailing.view.unmount()

    const noTargets = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      rows: [],
    })
    await noTargets.view.click(rowButton(noTargets.view, '迁入复核'))
    await noTargets.view.click(rowButton(noTargets.view, '修改超范围风险'))
    await noTargets.view.click(buttonWithText(noTargets.view, '合并到已有主题'))
    await noTargets.view.flush()
    expect(noTargets.view.text()).toContain('暂无可用主题页可供合并')
    await noTargets.view.unmount()

    const targetFail = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      failPages: '目标页读取失败',
    })
    await targetFail.view.click(rowButton(targetFail.view, '迁入复核'))
    await targetFail.view.click(rowButton(targetFail.view, '修改超范围风险'))
    await targetFail.view.click(buttonWithText(targetFail.view, '合并到已有主题'))
    await targetFail.view.flush()
    expect(targetFail.view.text()).toContain('目标页读取失败')
    expect(targetFail.view.text()).toContain('暂无可用主题页可供合并')
    await targetFail.view.unmount()

    const pendingDecide = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: MIGRATION_DETAILS,
      pendingDecideMigration: true,
    })
    await pendingDecide.view.click(rowButton(pendingDecide.view, '迁入复核'))
    await pendingDecide.view.click(rowButton(pendingDecide.view, '修改超范围风险'))
    await pendingDecide.view.click(buttonWithText(pendingDecide.view, '仅保留为历史资料'))
    await pendingDecide.view.click(buttonWithText(pendingDecide.view, '确认去向'))
    expect((buttonWithText(pendingDecide.view, '确认去向') as HTMLButtonElement).disabled).toBe(true)
    expect((buttonWithText(pendingDecide.view, '仅保留为历史资料') as HTMLButtonElement).disabled).toBe(true)
    await pendingDecide.view.unmount()
  })

  it('opens search candidates into their own list layers', async () => {
    const { view, api } = await mountWiki()
    const candidates: WikiSearchHit[] = [
      { ...row({ id: 'kp_D', title: '草稿页', status: 'draft' }), matched: ['body'], snippet: '' },
      { ...row({ id: 'kp_R', title: '待复核页', status: 'needs_review' }), matched: ['body'], snippet: '' },
      { ...row({ id: 'ss_A', record_type: 'source_summary', title: '来源摘要甲' }), matched: ['body'], snippet: '' },
      { ...row({ id: 'kp_A', title: '可用页' }), matched: ['body'], snippet: '' },
    ]
    api.fetchWikiSearch = async () => ({
      query: 'x',
      scope: { tags: ['tg_creative'], statuses: ['available'], kinds: ['knowledge_page'] },
      hits: [],
      candidates,
      candidate_count: candidates.length,
    })
    await view.type(view.input('input[type="search"]'), 'x')
    await view.click(buttonWithText(view, '检索'))
    expect(view.text()).toContain('范围外匹配（4）')
    await view.click(buttonWithText(view, '范围外匹配（4）'))
    for (const title of ['草稿页', '待复核页', '来源摘要甲', '可用页']) {
      const button = view.all('.iw-hit-open').find(item => item.textContent?.includes(title))
      await view.click(defined(button))
      await view.flush()
    }
    const layers = storedRecent().map(item => item.layer)
    expect(layers).toContain('draft')
    expect(layers).toContain('needs_review')
    expect(layers).toContain('sources')
    expect(layers).toContain('available')
    await view.unmount()
  })

  it('renders an empty migration original list without crashing', async () => {
    const entry = defined(MIGRATION_DETAILS[MIGRATION_A])
    const emptyDetail = {
      ...entry,
      entry: { ...entry.entry, originals: [] },
    }
    const { view } = await mountWiki({
      migration: MIGRATION_REVIEW,
      migrationDetails: {
        [MIGRATION_A]: emptyDetail,
      },
    })
    await view.click(rowButton(view, '迁入复核'))
    await view.click(rowButton(view, '答复中先回应技术问题'))
    await view.flush()
    expect(view.one('.iw-wiki-migration-body').textContent).toBe('')
    await view.unmount()
  })

  it('flags stale proposals and shows metadata changes, including missing or malformed frontmatter', async () => {
    const staleProposal: WikiProposal = {
      batch: {
        schema_version: 1,
        id: 'bt_meta',
        status: 'pending',
        kind: 'manual',
        confidentiality: 'public',
        created_at: NOW,
        changes: [
          change({ id: 'chg_meta', action: 'update', target_id: 'kp_A', risk: 'key', before_sha256: 'sha256:old' }),
          change({ id: 'chg_match', action: 'update', target_id: 'ss_A', risk: 'low', before_sha256: 'sha256:match' }),
          change({ id: 'chg_array', action: 'update', target_id: 'kp_B', risk: 'key' }),
          change({ id: 'chg_nofm', action: 'update', target_id: 'kp_D', risk: 'key' }),
          change({ id: 'chg_bad', action: 'update', target_id: 'kp_R', risk: 'key' }),
        ],
      },
      documents: [
        {
          target_id: 'kp_A',
          content: '---\nid: kp_A\ntitle: 新标题\naliases: []\ntags:\n  - tg_new\nscope:\n  jurisdictions: []\n  procedures: []\n  effective_to: null\n---\n正文 A 更新。\n',
        },
        { target_id: 'ss_A', content: '---\nid: ss_A\n---\n正文摘要。\n' },
        { target_id: 'kp_B', content: '---\n- a\n- b\n---\n正文 B。\n' },
        { target_id: 'kp_D', content: '没有前置元数据。\n' },
        { target_id: 'kp_R', content: '---\n[unclosed\n---\n正文 R。\n' },
      ],
    }
    const documents: Readonly<Record<string, WikiDocumentDetail>> = {
      ...DOCS,
      kp_A: detail(KP_A, '# 创造性判断的三步法\n\n当前正文。', [], [], 'sha256:new'),
      ss_A: detail(SS_A, '来源摘要正文。', [], [], 'sha256:match'),
    }
    const { view } = await mountWiki({ proposals: [staleProposal], documents })
    await view.click(rowButton(view, 'bt_meta'))
    await view.flush()
    expect(view.text()).toContain('元信息差异')
    expect(view.text()).toContain('变更字段')
    expect(view.text()).toContain('title')
    expect(view.text()).toContain('提案生成后目标页已变化')
    expect((buttonWithText(view, '确认写入') as HTMLButtonElement).disabled).toBe(true)
    expect(view.text()).toContain('正文 A 更新。')
    expect(view.text()).toContain('正文 B。')
    expect(view.text()).toContain('没有前置元数据。')
    expect(view.text()).toContain('正文 R。')
    await view.unmount()
  })

  it('ignores stale loader responses, clears errors after success and preserves recent timestamps on refresh', async () => {
    const { view, api } = await mountWiki()
    await view.click(rowButton(view, '创造性判断的三步法'))
    await view.flush()
    const opened = storedRecent()[0]
    expect(opened?.id).toBe('kp_A')
    await new Promise(resolve => setTimeout(resolve, 10))

    const pendingTags: Array<(value: readonly WikiTagSummary[]) => void> = []
    api.fetchWikiTags = () => new Promise<WikiTagSummary[]>((resolve) => {
      pendingTags.push(value => { resolve([...value]) })
    })
    await view.click(buttonWithText(view, '刷新'))
    await view.flush()
    await view.click(buttonWithText(view, '刷新'))
    await view.flush()
    expect(pendingTags).toHaveLength(2)
    pendingTags[0]?.([{ ...defined(TAGS[0]), label: '旧响应标签' }])
    await view.flush()
    expect(view.text()).not.toContain('旧响应标签')
    pendingTags[1]?.(TAGS)
    await view.flush()
    expect(view.text()).toContain('创造性')
    expect(storedRecent()[0]?.opened_at).toBe(opened?.opened_at)

    api.fetchWikiSearch = async () => { throw new Error('检索坏了') }
    await view.type(view.input('input[type="search"]'), '坏')
    await view.click(buttonWithText(view, '检索'))
    expect(view.text()).toContain('检索坏了')
    api.fetchWikiSearch = async () => ({
      query: '好',
      scope: { tags: [], statuses: ['available'], kinds: ['knowledge_page'] },
      hits: [],
      candidates: [],
      candidate_count: 0,
    })
    await view.type(view.input('input[type="search"]'), '好')
    await view.click(buttonWithText(view, '检索'))
    expect(view.text()).not.toContain('检索坏了')
    await view.unmount()
  })
})

function inboxButton(view: Mounted): HTMLElement {
  return defined(view.all('button.iw-row').find(button => button.textContent?.includes('收件箱')))
}

describe('the material inbox view', () => {
  it('opens from the home action and shows loading, empty and error states', async () => {
    const { view } = await mountWiki()
    expect(view.text()).toContain('整理一份材料')
    await view.click(buttonWithText(view, '选择材料'))
    await view.flush()
    expect(view.text()).toContain('放入原始材料')
    expect(view.text()).toContain('收件箱还是空的。')
    expect(view.text()).toContain('从上方选择一份材料查看原文。')
    await view.unmount()

    const pending = await mountWiki({ pendingInbox: true })
    await pending.view.click(inboxButton(pending.view))
    await pending.view.flush()
    expect(pending.view.text()).toContain('正在读取…')
    await pending.view.unmount()

    const failing = await mountWiki({ failInbox: '收件箱读取失败' })
    await failing.view.click(inboxButton(failing.view))
    await failing.view.flush()
    expect(failing.view.text()).toContain('收件箱读取失败')
    await failing.view.click(buttonWithText(failing.view, '重试'))
    await failing.view.flush()
    expect(failing.api.calls.filter(call => call === 'inbox')).toHaveLength(2)
    await failing.view.unmount()
  })

  it('lists items, opens a detail, starts organizing and reports load failures', async () => {
    const clip = inboxItem({ id: 'inb_aaaa0000000000000000000000000000', title: '粘贴判决' })
    const fileItem = inboxItem({
      id: 'inb_bbbb0000000000000000000000000000',
      title: '文件材料',
      duplicate: true,
      source_type: 'article',
      confidentiality: 'public',
      origin: { kind: 'file', supplied_name: 'note.md' },
      stage: 'discussing',
    })
    const { view, api } = await mountWiki({
      inboxItems: [clip, fileItem],
      inboxDetails: { [clip.id]: inboxDetail(clip, '判决原文第一段。') },
    })
    await view.click(inboxButton(view))
    await view.flush()
    expect(view.text()).toContain('粘贴判决')
    expect(view.text()).toContain('文件材料')
    expect(view.text()).toContain('同正文重复')
    expect(view.text()).toContain('note.md')
    expect(view.text()).toContain('2')

    await view.click(defined(view.all('button.iw-wiki-inbox-item')[0]))
    await view.flush()
    expect(view.text()).toContain('判决原文第一段。')
    expect(view.text()).toContain('开始整理')
    expect(view.text()).toContain(clip.source_id)
    await view.click(buttonWithText(view, '开始整理'))
    await view.flush()
    expect(api.calls).toContain(`inbox-discuss:${clip.id}`)
    expect(view.text()).toContain(`已创建讨论会话（session-${clip.id}）`)
    expect(view.text()).toContain('已进入 DSH 讨论会话。讨论后由智能体生成待确认提案，再回到这里确认。')
    expect(view.all('.iw-chip-ok')).toHaveLength(1)
    await view.click(buttonWithText(view, '知道了'))
    expect(view.all('.iw-chip-ok')).toHaveLength(0)

    const inboxRefresh = defined(view.all('button').find(button => (
      button.textContent === '刷新' && button.closest('.iw-wiki-inbox') !== null
    )))
    await view.click(inboxRefresh)
    await view.flush()
    expect(api.calls.filter(call => call === 'inbox').length).toBeGreaterThan(1)
    await view.unmount()

    const detailFailing = await mountWiki({ inboxItems: [clip], failInboxItem: '详情读取失败' })
    await detailFailing.view.click(inboxButton(detailFailing.view))
    await detailFailing.view.flush()
    await detailFailing.view.click(defined(detailFailing.view.all('button.iw-wiki-inbox-item')[0]))
    await detailFailing.view.flush()
    expect(detailFailing.view.text()).toContain('详情读取失败')
    await detailFailing.view.unmount()

    const detailPending = await mountWiki({ inboxItems: [clip], pendingInboxItem: true })
    await detailPending.view.click(inboxButton(detailPending.view))
    await detailPending.view.flush()
    await detailPending.view.click(defined(detailPending.view.all('button.iw-wiki-inbox-item')[0]))
    await detailPending.view.flush()
    expect(detailPending.view.text()).toContain('正在读取…')
    await detailPending.view.unmount()

    const stageFailing = await mountWiki({ inboxItems: [clip], failInboxDiscuss: '整理失败' })
    await stageFailing.view.click(inboxButton(stageFailing.view))
    await stageFailing.view.flush()
    await stageFailing.view.click(defined(stageFailing.view.all('button.iw-wiki-inbox-item')[0]))
    await stageFailing.view.flush()
    await stageFailing.view.click(buttonWithText(stageFailing.view, '开始整理'))
    await stageFailing.view.flush()
    expect(stageFailing.view.text()).toContain('整理失败')
    await stageFailing.view.unmount()
  })

  it('opens the started discussion session through the injected callback', async () => {
    const clip = inboxItem({ id: 'inb_aaaa0000000000000000000000000001', title: '候选材料', stage: 'received' })
    const opened: string[] = []
    const { view, api } = await mountWiki(
      { inboxItems: [clip] },
      'zh-CN',
      (sessionId) => {
        opened.push(sessionId)
        return true
      },
    )
    await view.click(inboxButton(view))
    await view.flush()
    await view.click(defined(view.all('button.iw-wiki-inbox-item')[0]))
    await view.flush()
    await view.click(buttonWithText(view, '开始整理'))
    await view.flush()
    expect(api.calls).toContain(`inbox-discuss:${clip.id}`)
    expect(opened).toEqual([`session-${clip.id}`])
    expect(view.text()).toContain('已创建讨论会话')
    expect(view.text()).not.toContain(`已创建讨论会话（session-${clip.id}）`)
    await view.unmount()
  })

  it('removes an inbox record after confirmation and reports removal failures', async () => {
    const first = inboxItem({ id: 'inb_aaaa0000000000000000000000000000', title: '待移除材料' })
    const second = inboxItem({
      id: 'inb_bbbb0000000000000000000000000000',
      title: '保留材料',
      source_id: 'src_inb_bbbb0000000000000000000000000000',
    })
    const { view, api } = await mountWiki({ inboxItems: [first, second] })
    await view.click(inboxButton(view))
    await view.flush()
    await view.click(defined(view.all('button.iw-wiki-inbox-item')[0]))
    await view.flush()
    expect(view.text()).toContain('待移除材料')

    await view.click(buttonWithText(view, '移除'))
    expect(view.text()).toContain('从收件箱移除这条记录？Raw 原文会保留。')
    await view.click(buttonWithText(view, '取消'))
    expect(view.text()).not.toContain('从收件箱移除这条记录？Raw 原文会保留。')
    expect(view.text()).toContain('待移除材料')
    expect(api.calls.some(call => call.startsWith('inbox-remove:'))).toBe(false)

    await view.click(buttonWithText(view, '移除'))
    await view.click(buttonWithText(view, '确认移除'))
    await view.flush()
    expect(api.calls).toContain(`inbox-remove:${first.id}`)
    expect(view.text()).toContain('已从收件箱移除，Raw 原文保留')
    expect(view.text()).not.toContain('待移除材料')
    expect(view.text()).toContain('保留材料')
    expect(view.text()).toContain('收件箱材料（1）')
    expect(view.text()).toContain('从上方选择一份材料查看原文。')
    await view.unmount()

    const failing = await mountWiki({ inboxItems: [first], failInboxRemove: '移除失败' })
    await failing.view.click(inboxButton(failing.view))
    await failing.view.flush()
    await failing.view.click(defined(failing.view.all('button.iw-wiki-inbox-item')[0]))
    await failing.view.flush()
    await failing.view.click(buttonWithText(failing.view, '移除'))
    await failing.view.click(buttonWithText(failing.view, '确认移除'))
    await failing.view.flush()
    expect(failing.view.text()).toContain('移除失败')
    expect(failing.api.calls).toContain(`inbox-remove:${first.id}`)
  })

  it('selects several received materials and starts them one by one', async () => {
    const first = inboxItem({ id: 'inb_11110000000000000000000000000000', title: '材料一' })
    const second = inboxItem({ id: 'inb_22220000000000000000000000000000', title: '材料二' })
    const third = inboxItem({
      id: 'inb_33330000000000000000000000000000',
      title: '材料三',
      stage: 'discussing',
      source_id: 'src_inb33330000000000000000000000000000',
    })
    const { view, api } = await mountWiki({ inboxItems: [first, second, third] })
    await view.click(inboxButton(view))
    await view.flush()
    const boxes = (): HTMLInputElement[] => view.all('input[type="checkbox"]') as HTMLInputElement[]
    expect(boxes()).toHaveLength(3)
    expect(boxes()[2]?.disabled).toBe(true)
    expect(view.text()).not.toContain('开始整理所选')

    await view.click(defined(boxes()[0]))
    await view.click(defined(boxes()[1]))
    expect(view.text()).toContain('开始整理所选（2）')
    await view.click(defined(boxes()[1]))
    expect(view.text()).toContain('开始整理所选（1）')
    await view.click(defined(boxes()[1]))
    await view.click(buttonWithText(view, '开始整理所选（2）'))
    await view.flush()
    expect(api.calls.filter(call => call.startsWith('inbox-discuss:'))).toEqual([
      `inbox-discuss:${first.id}`,
      `inbox-discuss:${second.id}`,
    ])
    expect(view.text()).toContain(`已为所选材料创建讨论会话（session-${second.id}）`)
    expect(view.text()).not.toContain('开始整理所选')
    expect(boxes().every(box => !box.checked && box.disabled)).toBe(true)
    await view.unmount()

    const opened: string[] = []
    const linked = await mountWiki(
      { inboxItems: [first, second, third] },
      'zh-CN',
      (sessionId) => {
        opened.push(sessionId)
        return true
      },
    )
    await linked.view.click(inboxButton(linked.view))
    await linked.view.flush()
    const linkedBoxes = (): HTMLInputElement[] => linked.view.all('input[type="checkbox"]') as HTMLInputElement[]
    await linked.view.click(defined(linkedBoxes()[0]))
    await linked.view.click(defined(linkedBoxes()[1]))
    await linked.view.click(buttonWithText(linked.view, '开始整理所选（2）'))
    await linked.view.flush()
    expect(opened).toEqual([`session-${second.id}`])
    expect(linked.view.text()).toContain('已为所选材料创建讨论会话')
    expect(linked.view.text()).not.toContain(`已为所选材料创建讨论会话（session-${second.id}）`)
    await linked.view.unmount()

    const fourth = inboxItem({
      id: 'inb_44440000000000000000000000000000',
      title: '材料四',
      source_id: 'src_inb44440000000000000000000000000000',
    })
    const partial = await mountWiki({
      inboxItems: [first, second, fourth],
      failInboxDiscuss: '第二份整理失败',
      failInboxDiscussOn: second.id,
    })
    await partial.view.click(inboxButton(partial.view))
    await partial.view.flush()
    const partialBoxes = (): HTMLInputElement[] => partial.view.all('input[type="checkbox"]') as HTMLInputElement[]
    await partial.view.click(defined(partialBoxes()[0]))
    await partial.view.click(defined(partialBoxes()[1]))
    await partial.view.click(defined(partialBoxes()[2]))
    await partial.view.click(buttonWithText(partial.view, '开始整理所选（3）'))
    await partial.view.flush()
    expect(partial.view.text()).toContain('第二份整理失败')
    expect(partial.api.calls.filter(call => call.startsWith('inbox-discuss:'))).toEqual([
      `inbox-discuss:${first.id}`,
      `inbox-discuss:${second.id}`,
    ])
    expect(partial.view.text()).toContain('开始整理所选（2）')
    expect(partialBoxes()[0]?.disabled).toBe(true)
    expect(partialBoxes()[0]?.checked).toBe(false)
    expect(partialBoxes()[1]?.checked).toBe(true)
    expect(partialBoxes()[2]?.checked).toBe(true)
    await partial.view.unmount()
  })


  it('validates the material form and imports linked, file and pasted materials', async () => {
    const { view, api } = await mountWiki()
    await view.click(inboxButton(view))
    await view.flush()
    const submit = (): HTMLElement => buttonWithText(view, '放入收件箱')
    await view.click(submit())
    expect(view.text()).toContain('请填写材料标题')
    await view.type(view.input('input[aria-label="标题"]'), '网页材料')
    await view.click(submit())
    expect(view.text()).toContain('请粘贴或选择材料原文')
    await selectOption(view.one('select[aria-label="来源方式"]'), 'url')
    await view.click(submit())
    expect(view.text()).toContain('请填写网页链接')
    await view.type(view.input('input[aria-label="链接"]'), 'https://example.com/a')
    await view.type(view.input('textarea[aria-label="原文或摘录"]'), '网页原文快照。')
    await selectOption(view.one('select[aria-label="材料类型"]'), 'webpage')
    await selectOption(view.one('select[aria-label="保密"]'), 'public')
    await view.click(submit())
    await view.flush()
    expect(api.calls).toContain('inbox-add:url:网页材料')
    expect(view.text()).toContain('已写入 Raw 并放入收件箱')
    expect(view.text()).toContain('网页原文快照。')
    expect(view.input('input[aria-label="标题"]').value).toBe('')

    await selectOption(view.one('select[aria-label="来源方式"]'), 'file')
    await view.type(view.input('input[aria-label="标题"]'), '文件材料')
    await view.click(submit())
    expect(view.text()).toContain('请选择文本或 Markdown 文件')
    const fileInput = view.one('input[type="file"]') as HTMLInputElement
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await view.flush()
    expect(view.text()).not.toContain('note.md')
    const file = new File(['文件正文。'], 'note.md', { type: 'text/markdown' })
    Object.defineProperty(file, 'text', { value: async () => '文件正文。' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await view.flush()
    expect(view.text()).toContain('note.md')
    await view.click(submit())
    await view.flush()
    expect(api.calls).toContain('inbox-add:file:文件材料')
    expect(view.text()).toContain('文件正文。')

    await view.type(view.input('input[aria-label="标题"]'), '再次文件')
    const sameInput = view.one('input[type="file"]') as HTMLInputElement
    const sameFile = new File(['再次正文。'], 'note.md', { type: 'text/markdown' })
    Object.defineProperty(sameFile, 'text', { value: async () => '再次正文。' })
    Object.defineProperty(sameInput, 'files', { value: [sameFile], configurable: true })
    await act(async () => { sameInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await view.flush()
    expect(view.text()).toContain('note.md')
    await view.click(submit())
    await view.flush()
    expect(api.calls).toContain('inbox-add:file:再次文件')
    expect(view.text()).toContain('再次正文。')

    await selectOption(view.one('select[aria-label="来源方式"]'), 'clip')
    await view.type(view.input('input[aria-label="标题"]'), '粘贴材料')
    await view.type(view.input('textarea[aria-label="原文或摘录"]'), '粘贴正文。')
    await view.click(submit())
    await view.flush()
    expect(api.calls).toContain('inbox-add:clip:粘贴材料')
    await view.unmount()
  })

  it('reports duplicate imports, import failures and file read failures', async () => {
    const duplicate = await mountWiki({ inboxCreated: inboxItem({ duplicate: true, title: '重复材料' }) })
    await duplicate.view.click(inboxButton(duplicate.view))
    await duplicate.view.flush()
    await duplicate.view.type(duplicate.view.input('input[aria-label="标题"]'), '重复材料')
    await duplicate.view.type(duplicate.view.input('textarea[aria-label="原文或摘录"]'), '粘贴正文。')
    await duplicate.view.click(buttonWithText(duplicate.view, '放入收件箱'))
    await duplicate.view.flush()
    expect(duplicate.view.text()).toContain('相同正文已存在，已追加一条来源记录')
    expect(duplicate.view.text()).toContain('同正文重复')
    await duplicate.view.unmount()

    const failing = await mountWiki({ failInboxAdd: '导入失败' })
    await failing.view.click(inboxButton(failing.view))
    await failing.view.flush()
    await failing.view.type(failing.view.input('input[aria-label="标题"]'), '失败材料')
    await failing.view.type(failing.view.input('textarea[aria-label="原文或摘录"]'), '正文。')
    await failing.view.click(buttonWithText(failing.view, '放入收件箱'))
    await failing.view.flush()
    expect(failing.view.text()).toContain('导入失败')
    await failing.view.unmount()

    const fileFailing = await mountWiki()
    await fileFailing.view.click(inboxButton(fileFailing.view))
    await fileFailing.view.flush()
    await selectOption(fileFailing.view.one('select[aria-label="来源方式"]'), 'file')
    const input = fileFailing.view.one('input[type="file"]') as HTMLInputElement
    const badFile = new File(['x'], 'bad.txt', { type: 'text/plain' })
    Object.defineProperty(badFile, 'text', { value: async () => { throw new Error('读取文件失败') } })
    Object.defineProperty(input, 'files', { value: [badFile], configurable: true })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await fileFailing.view.flush()
    expect(fileFailing.view.text()).toContain('读取文件失败')
    const retryInput = fileFailing.view.one('input[type="file"]') as HTMLInputElement
    const goodFile = new File(['好文件正文。'], 'good.txt', { type: 'text/plain' })
    Object.defineProperty(goodFile, 'text', { value: async () => '好文件正文。' })
    Object.defineProperty(retryInput, 'files', { value: [goodFile], configurable: true })
    await act(async () => { retryInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await fileFailing.view.flush()
    expect(fileFailing.view.text()).not.toContain('读取文件失败')
    expect(fileFailing.view.text()).toContain('good.txt')
    await fileFailing.view.unmount()
  })

  it('checks semantic near duplicates from the inbox detail and jumps to a matching material', async () => {
    const first = inboxItem({ id: 'inb_aaaa0000000000000000000000000000', title: '材料一', source_id: 'src_inbaaaa' })
    const second = inboxItem({ id: 'inb_bbbb0000000000000000000000000000', title: '材料二', source_id: 'src_inbbbbb' })
    const neighbors: WikiInboxNeighbors = {
      available: true,
      reason: '',
      threshold: 0.9,
      candidates: [
        { source_id: second.source_id, title: second.title, score: 0.95, inbox_item_ids: [second.id] },
        { source_id: 'src_mig1', title: '迁移来源', score: 0.901, inbox_item_ids: [] },
      ],
    }
    const { view, api } = await mountWiki({
      inboxItems: [first, second],
      inboxNeighbors: { [first.id]: neighbors },
    })
    await view.click(inboxButton(view))
    await view.flush()
    await view.click(defined(view.all('button.iw-wiki-inbox-item')[0]))
    await view.flush()
    expect(view.text()).not.toContain('近似重复来源')
    await view.click(buttonWithText(view, '检查近似重复'))
    await view.flush()
    expect(api.calls).toContain(`inbox-neighbors:${first.id}`)
    expect(view.text()).toContain('近似重复来源（2）')
    expect(view.text()).toContain('0.950')
    expect(view.text()).toContain('0.901')
    expect(view.text()).toContain('迁移来源')
    await view.click(buttonWithText(view, '查看对应材料'))
    await view.flush()
    expect(api.calls).toContain(`inbox-item:${second.id}`)
    expect(view.text()).not.toContain('近似重复来源')
    await view.unmount()
  })

  it('shows semantic check pending, unavailable, empty and error states', async () => {
    const item = inboxItem({ id: 'inb_aaaa0000000000000000000000000000', title: '材料一' })
    const open = async (options: StubOptions) => {
      const mounted = await mountWiki({ inboxItems: [item], ...options })
      await mounted.view.click(inboxButton(mounted.view))
      await mounted.view.flush()
      await mounted.view.click(defined(mounted.view.all('button.iw-wiki-inbox-item')[0]))
      await mounted.view.flush()
      return mounted
    }

    const pending = await open({ pendingInboxNeighbors: true })
    await pending.view.click(buttonWithText(pending.view, '检查近似重复'))
    await pending.view.flush()
    expect(pending.view.text()).toContain('检查中…')
    await pending.view.unmount()

    const unavailable = await open({
      inboxNeighbors: {
        [item.id]: { available: false, reason: '未配置 embedding（config.embedding 缺失）', threshold: 0.9, candidates: [] },
      },
    })
    await unavailable.view.click(buttonWithText(unavailable.view, '检查近似重复'))
    await unavailable.view.flush()
    expect(unavailable.view.text()).toContain('语义检查不可用：未配置 embedding（config.embedding 缺失）')
    await unavailable.view.unmount()

    const empty = await open({
      inboxNeighbors: { [item.id]: { available: true, reason: '', threshold: 0.9, candidates: [] } },
    })
    await empty.view.click(buttonWithText(empty.view, '检查近似重复'))
    await empty.view.flush()
    expect(empty.view.text()).toContain('未发现达到阈值的近似重复来源（≥ 0.90）')
    await empty.view.unmount()

    const failing = await open({ failInboxNeighbors: '近似重复读取失败' })
    await failing.view.click(buttonWithText(failing.view, '检查近似重复'))
    await failing.view.flush()
    expect(failing.view.text()).toContain('近似重复读取失败')
    await failing.view.unmount()
  })
})
