/** Migration review import, grouping, four destinations and their disk effects. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  quoteSha256,
  type ChangeBatchRecord,
  type KnowledgePageRecord,
  type SourceManifestRecord,
} from '../src/host/data-model'
import {
  scanLegacyMigration,
  type LegacyMigrationArchive,
  type LegacyMigrationEntry,
  type LegacyMigrationEntryOriginal,
  type LegacyMigrationInventory,
  type LegacyMigrationWarning,
} from '../src/host/legacy-migration'
import { currentSchemaSnapshot, fileSha256, parseMarkdownRecord } from '../src/host/record-runtime'
import {
  confirmWikiProposal,
  createWikiProposal,
  readWikiProposal,
  readWikiSnapshot,
  rejectWikiProposal,
} from '../src/host/wiki-store'
import {
  LEGACY_MIGRATION_ARCHIVE_DEFAULT_LIMIT,
  WikiMigrationError,
  decideLegacyMigrationEntry,
  exportLegacyMigrationArchive,
  importLegacyMigrationArchive,
  importLegacyMigrationInventory,
  readLegacyMigrationArchivePage,
  readLegacyMigrationEntry,
  readLegacyMigrationReview,
  reopenLegacyMigrationEntry,
  type LegacyMigrationArchiveStream,
} from '../src/host/wiki-migration'
const tempDirs: string[] = []
const NOW = '2026-12-22T10:00:00.000Z'

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeTemp(prefix = 'dsh-ipwiki-wiki-migration-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

function sha(ch: string): string {
  return `sha256:${ch.repeat(64)}`
}

const HASH_A = fileSha256('正文甲')
const HASH_B = fileSha256('正文乙')
const HASH_C = fileSha256('正文丙')
const HASH_D = fileSha256('正文丁')
const HASH_BLANK = fileSha256('   ')
const HEX_A = HASH_A.slice('sha256:'.length, 'sha256:'.length + 24)
const HEX_B = HASH_B.slice('sha256:'.length, 'sha256:'.length + 24)
const HEX_C = HASH_C.slice('sha256:'.length, 'sha256:'.length + 24)

function original(
  over: Partial<LegacyMigrationEntryOriginal> & {
    readonly database: string
    readonly id: string
    readonly content_md: string
  },
): LegacyMigrationEntryOriginal {
  return {
    database: over.database,
    id: over.id,
    kind_code: over.kind_code ?? 'note',
    title: over.title ?? '旧标题',
    content_md: over.content_md,
    tags: over.tags ?? ['旧标签'],
    tags_json: over.tags_json ?? JSON.stringify(over.tags ?? ['旧标签']),
    source_task_id: over.source_task_id ?? null,
    source_session_id: over.source_session_id ?? null,
    source_review_id: over.source_review_id ?? null,
    created_at: over.created_at ?? '2026-10-01T00:00:00+08:00',
    updated_at: over.updated_at ?? '2026-10-02T00:00:00+08:00',
    superseded_by_id: over.superseded_by_id ?? null,
    valid_until: over.valid_until ?? null,
    matter_id: over.matter_id ?? null,
    file_link: over.file_link ?? null,
    usage: over.usage ?? { hit_count: 0, cited_count: 0, last_hit_at: null, last_cited_at: null },
  }
}

function entry(
  over: Partial<LegacyMigrationEntry> & {
    readonly content_sha256: string
    readonly title: string
    readonly originals: readonly LegacyMigrationEntryOriginal[]
  },
): LegacyMigrationEntry {
  return {
    content_sha256: over.content_sha256,
    title: over.title,
    tags: over.tags ?? [],
    originals: over.originals,
    flags: over.flags ?? [],
    hit_count: over.hit_count ?? 0,
    cited_count: over.cited_count ?? 0,
    last_used_at: over.last_used_at ?? null,
    latest_updated_at: over.latest_updated_at ?? '',
    review_state: 'pending',
  }
}

function inventoryOf(
  entries: readonly LegacyMigrationEntry[],
  warnings: readonly LegacyMigrationWarning[] = [],
): LegacyMigrationInventory {
  return {
    schema_version: 1,
    generated_at: '2026-12-22T09:00:00+08:00',
    sources: [],
    entries,
    duplicate_content_groups: [],
    same_title_groups: [],
    tag_summaries: [],
    warnings,
  }
}

function sampleInventory(): LegacyMigrationInventory {
  const entryA = entry({
    content_sha256: HASH_A,
    title: '答复中先回应技术问题',
    tags: ['答复策略', '共同'],
    originals: [
      original({
        database: 'wb-a',
        id: 'a1',
        kind_code: 'lesson',
        content_md: '正文甲',
        tags: ['答复策略', '答复策略'],
        updated_at: '2026-10-16T08:00:00+08:00',
        file_link: { path: '/missing/a.md', status: 'missing' },
        usage: { hit_count: 3, cited_count: 1, last_hit_at: '2026-10-16T08:00:00+08:00', last_cited_at: '2026-10-15T08:00:00+08:00' },
      }),
      original({
        database: 'wb-b',
        id: 'b1',
        kind_code: 'method',
        content_md: '正文甲',
        updated_at: '2026-10-17T08:00:00+08:00',
        usage: { hit_count: 1, cited_count: 0, last_hit_at: '2026-10-17T08:00:00+08:00', last_cited_at: null },
      }),
    ],
    flags: [
      'duplicate_content',
      'same_title_different_content',
      'missing_source_file',
      'case_bound',
      'superseded',
      'time_bounded',
    ],
    hit_count: 4,
    cited_count: 1,
    last_used_at: '2026-10-17T08:00:00+08:00',
    latest_updated_at: '2026-10-17T08:00:00+08:00',
  })
  const entryB = entry({
    content_sha256: HASH_B,
    title: '修改超范围风险',
    tags: ['共同', '单例'],
    originals: [
      original({
        database: 'wb-a',
        id: 'a2',
        kind_code: 'note',
        content_md: '正文乙',
        updated_at: '',
        created_at: '',
        file_link: { path: '/present/b.md', status: 'present' },
      }),
    ],
  })
  const entryC = entry({
    content_sha256: HASH_C,
    title: '只有历史资料',
    tags: ['单例'],
    originals: [
      original({
        database: 'wb-c',
        id: 'c1',
        kind_code: 'note',
        content_md: '正文丙',
      }),
    ],
  })
  return inventoryOf([entryA, entryB, entryC], [
    { source: 'wb-a', code: 'invalid-tags', record_id: 'x1', message: '坏标签' },
    { source: 'wb-a', code: 'invalid-usage', record_id: 7, message: '坏召回' },
  ])
}

async function readyRoot(): Promise<string> {
  const root = await makeTemp()
  await importLegacyMigrationInventory(root, sampleInventory(), { importedAt: '2026-12-22T18:00:00+08:00' })
  return root
}

async function resetDecisions(root: string): Promise<void> {
  await rm(join(root, '.dsh-ip-wiki/migration/decisions.json'), { force: true })
}

describe('legacy migration import and review', () => {
  it('imports an inventory idempotently and derives groups, progress and summaries', async () => {
    const root = await makeTemp()
    expect(await readLegacyMigrationReview(root)).toBeUndefined()
    expect(await readLegacyMigrationEntry(root, HASH_A)).toBeUndefined()

    const imported = await importLegacyMigrationInventory(root, sampleInventory(), {
      importedAt: '2026-12-22T18:00:00+08:00',
    })
    expect(imported.source_batch).toMatch(/^mig_[0-9a-f]{12}$/u)
    expect(imported).toMatchObject({
      imported_at: '2026-12-22T10:00:00.000Z',
      entry_count: 3,
    })
    const again = await importLegacyMigrationInventory(root, sampleInventory(), {
      importedAt: '2026-12-23T00:00:00+08:00',
    })
    expect(again).toEqual(imported)
    expect(await readFile(join(root, '.dsh-ip-wiki/migration/inventory.json'), 'utf8')).toContain('"schema_version": 1')

    const review = await readLegacyMigrationReview(root)
    expect(review).toBeDefined()
    expect(review?.source_batch).toBe(imported.source_batch)
    expect(review?.total).toBe(3)
    expect(review?.pending).toBe(3)
    expect(review?.decided).toBe(0)
    expect(review?.deferred).toBe(0)
    expect(review?.warnings).toHaveLength(2)
    expect(review?.tag_groups).toEqual([
      { tag: '共同', entry_count: 2, pending_count: 2 },
      { tag: '单例', entry_count: 2, pending_count: 2 },
      { tag: '答复策略', entry_count: 1, pending_count: 1 },
    ])
    expect(review?.source_groups).toEqual([
      { database: 'wb-a', entry_count: 2, pending_count: 2 },
      { database: 'wb-b', entry_count: 1, pending_count: 1 },
      { database: 'wb-c', entry_count: 1, pending_count: 1 },
    ])
    expect(review?.entries.map(item => item.title)).toEqual([
      '答复中先回应技术问题',
      '修改超范围风险',
      '只有历史资料',
    ])
    expect(review?.entries[0]).toMatchObject({
      original_count: 2,
      databases: ['wb-a', 'wb-b'],
      kind_codes: ['lesson', 'method'],
      file_links: [{ database: 'wb-a', path: '/missing/a.md', status: 'missing' }],
      decision: null,
      hit_count: 4,
      cited_count: 1,
    })
    expect(review?.entries[1]?.file_links).toEqual([{ database: 'wb-a', path: '/present/b.md', status: 'present' }])
    expect(review?.entries[2]?.file_links).toEqual([])

    const detail = await readLegacyMigrationEntry(root, HASH_A)
    expect(detail?.source_batch).toBe(imported.source_batch)
    expect(detail?.decision).toBeNull()
    expect(detail?.proposal_pending).toBe(false)
    expect(detail?.entry.originals).toHaveLength(2)
    expect(await readLegacyMigrationEntry(root, sha('f'))).toBeUndefined()

    const other = await makeTemp()
    const otherInventory = inventoryOf([entry({
      content_sha256: HASH_D,
      title: '另一批',
      originals: [original({ database: 'wb-x', id: 'x', content_md: '正文丁' })],
    })])
    const replaced = await importLegacyMigrationInventory(other, sampleInventory())
    await importLegacyMigrationInventory(other, otherInventory)
    expect(replaced.entry_count).toBe(3)
    expect((await readLegacyMigrationReview(other))?.entries.map(item => item.content_sha256)).toEqual([HASH_D])
  })

  it('carries file link checks and previews through review summaries and entry details', async () => {
    const root = await makeTemp()
    const check = {
      status: 'ok' as const,
      size_bytes: 12,
      sha256: `sha256:${'c'.repeat(64)}`,
      preview: 'source note',
      truncated: false,
    }
    const inventory = inventoryOf([entry({
      content_sha256: HASH_D,
      title: '带来源文件',
      originals: [original({
        database: 'wb-a',
        id: 'f1',
        content_md: '正文丁',
        file_link: { path: '/old/f.md', status: 'present', check },
      })],
    })])
    await importLegacyMigrationInventory(root, inventory)
    const review = await readLegacyMigrationReview(root)
    expect(review?.entries[0]?.file_links).toEqual([{
      database: 'wb-a',
      path: '/old/f.md',
      status: 'present',
      check,
    }])
    const detail = await readLegacyMigrationEntry(root, HASH_D)
    expect(detail?.entry.originals[0]?.file_link).toEqual({ path: '/old/f.md', status: 'present', check })
  })

  it('imports archive streams into the hidden migration directory idempotently and surfaces counts', async () => {
    const root = await readyRoot()
    const archive: LegacyMigrationArchive = {
      drafts: [{
        database: 'wb-a',
        id: 'd1',
        kind_code: 'knowledge',
        session_id: null,
        payload_json: '{"title":"草稿"}',
        status_code: 'abandoned',
        created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-10-02T00:00:00Z',
        deferred_at: null,
        defer_count: 0,
        notified_at: null,
        rejection_reason: null,
        rejected_at: null,
        rejection_count: 0,
        created_by: null,
      }],
      recall_logs: [{
        database: 'wb-a',
        id: 1,
        session_id: 's1',
        task_id: 't1',
        trigger_code: 'turn',
        query: 'q',
        terms_json: '[]',
        hits_json: '[{"id":"a1"}]',
        matched: 1,
        dropped_by_score: 0,
        dropped_by_limit: 0,
        dropped_as_seen: 0,
        injected: 1,
        skipped_reason: null,
        cited_ids_json: '[]',
        created_at: '2026-10-03T00:00:00Z',
      }],
      task_memories: [{
        database: 'wb-b',
        id: 'm1',
        root_task_id: 'r1',
        task_id: 't2',
        kind: 'note',
        content: '记忆',
        source_session_id: null,
        created_at: '2026-10-04T00:00:00Z',
        updated_at: '2026-10-05T00:00:00Z',
      }],
    }
    expect((await readLegacyMigrationReview(root))?.archive).toBeUndefined()

    const imported = await importLegacyMigrationArchive(root, archive)
    expect(imported).toEqual({
      source_batch: (await readLegacyMigrationReview(root))?.source_batch,
      imported_at: '2026-12-22T10:00:00.000Z',
      draft_count: 1,
      recall_log_count: 1,
      task_memory_count: 1,
    })
    const archiveDir = join(root, '.dsh-ip-wiki/migration/archive')
    const expectedFiles = [
      ['drafts.jsonl', `${JSON.stringify(archive.drafts[0])}\n`],
      ['recall-logs.jsonl', `${JSON.stringify(archive.recall_logs[0])}\n`],
      ['task-memories.jsonl', `${JSON.stringify(archive.task_memories[0])}\n`],
    ] as const
    for (const [name, content] of expectedFiles) {
      expect(await readFile(join(archiveDir, name), 'utf8')).toBe(content)
    }
    const manifest = JSON.parse(await readFile(join(archiveDir, 'manifest.json'), 'utf8')) as {
      schema_version: number
      source_batch: string
      imported_at: string
      counts: Record<string, number>
      files: { path: string; bytes: number; sha256: string }[]
    }
    expect(manifest).toEqual({
      schema_version: 1,
      source_batch: imported.source_batch,
      imported_at: imported.imported_at,
      counts: { drafts: 1, recall_logs: 1, task_memories: 1 },
      files: expectedFiles.map(([path, content]) => ({
        path,
        bytes: Buffer.byteLength(content, 'utf8'),
        sha256: fileSha256(content),
      })),
    })
    expect((await readLegacyMigrationReview(root))?.archive).toEqual(imported)

    const again = await importLegacyMigrationArchive(root, archive, { importedAt: '2026-12-23T00:00:00+08:00' })
    expect(again).toEqual(imported)
    expect(JSON.parse(await readFile(join(archiveDir, 'manifest.json'), 'utf8'))).toEqual(manifest)
  })

  it('validates archive streams and protects an existing archive after a decision', async () => {
    const emptyArchive: LegacyMigrationArchive = { drafts: [], recall_logs: [], task_memories: [] }
    const rootWithoutInventory = await makeTemp()
    await expect(importLegacyMigrationArchive(rootWithoutInventory, emptyArchive))
      .rejects.toThrow('尚未导入迁移清单，不能导入迁移归档')

    const root = await readyRoot()
    await expect(importLegacyMigrationArchive(root, null as never)).rejects.toThrow('迁移归档不符合 v1 结构')
    await expect(importLegacyMigrationArchive(root, { ...emptyArchive, drafts: 'bad' as never }))
      .rejects.toThrow('迁移归档 drafts 不是数组')
    await expect(importLegacyMigrationArchive(root, { ...emptyArchive, recall_logs: 'bad' as never }))
      .rejects.toThrow('迁移归档 recall_logs 不是数组')
    await expect(importLegacyMigrationArchive(root, { ...emptyArchive, task_memories: 'bad' as never }))
      .rejects.toThrow('迁移归档 task_memories 不是数组')
    for (const row of [null, {}, { database: 1 }, { database: '' }]) {
      await expect(importLegacyMigrationArchive(root, { ...emptyArchive, drafts: [row] as never }))
        .rejects.toThrow('迁移归档 drafts[0] 缺少来源库')
    }

    const archiveA: LegacyMigrationArchive = {
      ...emptyArchive,
      drafts: [{ database: 'wb-a', id: 'd1' } as never],
    }
    const archiveB: LegacyMigrationArchive = {
      ...emptyArchive,
      drafts: [{ database: 'wb-a', id: 'd2' } as never],
      task_memories: [{ database: 'wb-b', id: 'm1' } as never],
    }
    await importLegacyMigrationArchive(root, archiveA)
    const replaced = await importLegacyMigrationArchive(root, archiveB, { importedAt: NOW })
    expect(replaced).toMatchObject({ imported_at: NOW, draft_count: 1, task_memory_count: 1 })
    expect(await readFile(join(root, '.dsh-ip-wiki/migration/archive/drafts.jsonl'), 'utf8'))
      .toContain('"id":"d2"')
    await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'history',
      decided_at: NOW,
    })
    await expect(importLegacyMigrationArchive(root, archiveA))
      .rejects.toThrow('已有迁入决定，不能替换迁移归档')
  })

  it('hides a stale archive after the inventory changes and rejects malformed archive manifests', async () => {
    const root = await readyRoot()
    const emptyArchive: LegacyMigrationArchive = { drafts: [], recall_logs: [], task_memories: [] }
    await importLegacyMigrationArchive(root, emptyArchive)
    const other = inventoryOf([entry({
      content_sha256: HASH_D,
      title: '另一批',
      originals: [original({ database: 'wb-x', id: 'x', content_md: '正文丁' })],
    })])
    await importLegacyMigrationInventory(root, other)
    expect((await readLegacyMigrationReview(root))?.archive).toBeUndefined()
    const imported = await importLegacyMigrationArchive(root, {
      ...emptyArchive,
      recall_logs: [{ database: 'wb-x', id: 2 } as never],
    })
    expect((await readLegacyMigrationReview(root))?.archive).toEqual(imported)

    const manifestPath = join(root, '.dsh-ip-wiki/migration/archive/manifest.json')
    const valid = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
    const badManifests: unknown[] = [
      null,
      { ...valid, schema_version: 2 },
      { ...valid, source_batch: 1 },
      { ...valid, imported_at: 1 },
      { ...valid, counts: null },
      { ...valid, counts: { ...valid['counts'] as Record<string, unknown>, drafts: 'x' } },
      { ...valid, counts: { ...valid['counts'] as Record<string, unknown>, recall_logs: 'x' } },
      { ...valid, counts: { ...valid['counts'] as Record<string, unknown>, task_memories: 'x' } },
      { ...valid, files: null },
      { ...valid, files: [null] },
      { ...valid, files: [{ path: 1, bytes: 1, sha256: 'sha256:x' }] },
      { ...valid, files: [{ path: 'a', bytes: '1', sha256: 'sha256:x' }] },
      { ...valid, files: [{ path: 'a', bytes: 1, sha256: 1 }] },
    ]
    for (const bad of badManifests) {
      await writeFile(manifestPath, JSON.stringify(bad), 'utf8')
      await expect(readLegacyMigrationReview(root)).rejects.toThrow('迁移归档清单文件结构无效')
    }
    await writeFile(manifestPath, 'not-json', 'utf8')
    await expect(readLegacyMigrationReview(root)).rejects.toThrow('迁移归档清单文件不是有效 JSON')
  })

  it('pages verified archive streams from the library files', async () => {
    const root = await readyRoot()
    const archive: LegacyMigrationArchive = {
      drafts: [
        {
          database: 'wb-a',
          id: 'd1',
          kind_code: 'knowledge',
          session_id: 's1',
          payload_json: '{"title":"草稿"}',
          status_code: 'abandoned',
          created_at: '2026-10-01T00:00:00Z',
          updated_at: '2026-10-02T00:00:00Z',
          deferred_at: null,
          defer_count: 0,
          notified_at: null,
          rejection_reason: null,
          rejected_at: null,
          rejection_count: 0,
          created_by: null,
        },
        { database: 'wb-b', id: 'd2' } as never,
      ],
      recall_logs: [
        {
          database: 'wb-a',
          id: 1,
          session_id: 's1',
          task_id: 't1',
          trigger_code: 'turn',
          query: 'q',
          terms_json: '[]',
          hits_json: '[]',
          matched: 2,
          dropped_by_score: 0,
          dropped_by_limit: 0,
          dropped_as_seen: 0,
          injected: 1,
          skipped_reason: 'empty',
          cited_ids_json: '[]',
          created_at: '2026-10-03T00:00:00Z',
        },
        { database: 'wb-c', id: 9 } as never,
      ],
      task_memories: [
        {
          database: 'wb-b',
          id: 'm1',
          root_task_id: 'r1',
          task_id: 't2',
          kind: 'note',
          content: '记忆',
          source_session_id: null,
          created_at: '2026-10-04T00:00:00Z',
          updated_at: '2026-10-05T00:00:00Z',
        },
        { database: 'wb-d', id: 'm2' } as never,
      ],
    }
    await importLegacyMigrationArchive(root, archive)

    const drafts = await readLegacyMigrationArchivePage(root, 'drafts')
    expect(drafts).toEqual({
      source_batch: (await readLegacyMigrationReview(root))?.source_batch,
      stream: 'drafts',
      total: 2,
      offset: 0,
      limit: LEGACY_MIGRATION_ARCHIVE_DEFAULT_LIMIT,
      rows: [
        {
          database: 'wb-a',
          id: 'd1',
          headline: 'knowledge · abandoned',
          meta: '2026-10-01T00:00:00Z · 2026-10-02T00:00:00Z',
          body: '{"title":"草稿"}',
          raw: JSON.stringify(archive.drafts[0]),
        },
        {
          database: 'wb-b',
          id: 'd2',
          headline: '',
          meta: '',
          body: '',
          raw: JSON.stringify(archive.drafts[1]),
        },
      ],
    })
    const secondDraft = await readLegacyMigrationArchivePage(root, 'drafts', { offset: 1, limit: 1 })
    expect(secondDraft?.rows).toEqual([drafts?.rows[1]])
    expect((await readLegacyMigrationArchivePage(root, 'drafts', { offset: 5, limit: 1 }))?.rows).toEqual([])

    const recalls = await readLegacyMigrationArchivePage(root, 'recall_logs')
    expect(recalls).toMatchObject({
      stream: 'recall_logs',
      total: 2,
      rows: [
        {
          database: 'wb-a',
          id: '1',
          headline: 'turn',
          meta: '2026-10-03T00:00:00Z · matched 2 · injected 1 · empty',
          body: 'q',
        },
        { database: 'wb-c', id: '9', headline: '', meta: '', body: '' },
      ],
    })

    const memories = await readLegacyMigrationArchivePage(root, 'task_memories')
    expect(memories).toMatchObject({
      stream: 'task_memories',
      total: 2,
      rows: [
        {
          database: 'wb-b',
          id: 'm1',
          headline: 'note · t2',
          meta: '2026-10-04T00:00:00Z · 2026-10-05T00:00:00Z',
          body: '记忆',
        },
        { database: 'wb-d', id: 'm2', headline: '', meta: '', body: '' },
      ],
    })

    const emptyRoot = await readyRoot()
    await importLegacyMigrationArchive(emptyRoot, { drafts: [], recall_logs: [], task_memories: [] })
    expect(await readLegacyMigrationArchivePage(emptyRoot, 'drafts')).toEqual({
      source_batch: (await readLegacyMigrationReview(emptyRoot))?.source_batch,
      stream: 'drafts',
      total: 0,
      offset: 0,
      limit: LEGACY_MIGRATION_ARCHIVE_DEFAULT_LIMIT,
      rows: [],
    })

    expect(await readLegacyMigrationArchivePage(await makeTemp(), 'drafts')).toBeUndefined()
    await expect(readLegacyMigrationArchivePage(await readyRoot(), 'drafts')).rejects.toThrow('尚未导入迁移归档')
    await expect(readLegacyMigrationArchivePage(root, 'bogus' as LegacyMigrationArchiveStream))
      .rejects.toThrow('未知迁移归档流：bogus')
    for (const offset of [-1, 1.5]) {
      await expect(readLegacyMigrationArchivePage(root, 'drafts', { offset }))
        .rejects.toThrow('迁移归档分页偏移必须是非负整数')
    }
    for (const limit of [0, 101, 1.5]) {
      await expect(readLegacyMigrationArchivePage(root, 'drafts', { limit }))
        .rejects.toThrow('迁移归档分页大小必须在 1 到 100 之间')
    }
    const staleRoot = await readyRoot()
    await importLegacyMigrationArchive(staleRoot, { drafts: [], recall_logs: [], task_memories: [] })
    await importLegacyMigrationInventory(staleRoot, inventoryOf([entry({
      content_sha256: HASH_D,
      title: '另一批',
      originals: [original({ database: 'wb-x', id: 'x', content_md: '正文丁' })],
    })]))
    await expect(readLegacyMigrationArchivePage(staleRoot, 'drafts'))
      .rejects.toThrow('迁移归档与当前迁移清单批次不一致')
  })

  it('rejects archive pages whose stored files or manifest disagree', async () => {
    const root = await readyRoot()
    const archive: LegacyMigrationArchive = {
      drafts: [{ database: 'wb-a', id: 'd1', kind_code: 'knowledge' } as never],
      recall_logs: [{ database: 'wb-a', id: 1 } as never],
      task_memories: [],
    }
    await importLegacyMigrationArchive(root, archive)
    const archiveDir = join(root, '.dsh-ip-wiki/migration/archive')
    const manifestPath = join(archiveDir, 'manifest.json')
    const draftsPath = join(archiveDir, 'drafts.jsonl')
    const manifestText = await readFile(manifestPath, 'utf8')
    const draftsText = await readFile(draftsPath, 'utf8')
    const manifest = JSON.parse(manifestText) as {
      schema_version: number
      source_batch: string
      imported_at: string
      counts: { drafts: number; recall_logs: number; task_memories: number }
      files: { path: string; bytes: number; sha256: string }[]
    }
    const writeDraftStream = async (content: string, options: { readonly count?: number } = {}): Promise<void> => {
      await writeFile(draftsPath, content, 'utf8')
      await writeFile(manifestPath, JSON.stringify({
        ...manifest,
        counts: { ...manifest.counts, drafts: options.count ?? 1 },
        files: manifest.files.map(file => file.path === 'drafts.jsonl'
          ? { path: file.path, bytes: Buffer.byteLength(content, 'utf8'), sha256: fileSha256(content) }
          : file),
      }, null, 2), 'utf8')
    }
    const restore = async (): Promise<void> => {
      await writeFile(manifestPath, manifestText, 'utf8')
      await writeFile(draftsPath, draftsText, 'utf8')
    }

    await writeFile(manifestPath, JSON.stringify({ ...manifest, files: [] }, null, 2), 'utf8')
    await expect(readLegacyMigrationArchivePage(root, 'drafts'))
      .rejects.toThrow('迁移归档清单缺少或重复文件项')
    await restore()

    await rm(draftsPath)
    await expect(readLegacyMigrationArchivePage(root, 'drafts'))
      .rejects.toThrow('迁移归档文件缺失：drafts.jsonl')
    await restore()

    await writeFile(draftsPath, `${draftsText}x`, 'utf8')
    await expect(readLegacyMigrationArchivePage(root, 'drafts'))
      .rejects.toThrow('迁移归档文件与清单不一致：drafts.jsonl')
    await restore()

    await writeFile(draftsPath, draftsText.replace('wb-a', 'wb-b'), 'utf8')
    await expect(readLegacyMigrationArchivePage(root, 'drafts'))
      .rejects.toThrow('迁移归档文件与清单不一致：drafts.jsonl')
    await restore()

    await writeDraftStream(draftsText, { count: 2 })
    await expect(readLegacyMigrationArchivePage(root, 'drafts'))
      .rejects.toThrow('迁移归档计数与清单不一致：drafts.jsonl')
    await restore()

    await writeDraftStream('not-json\n')
    await expect(readLegacyMigrationArchivePage(root, 'drafts'))
      .rejects.toThrow('迁移归档文件不是有效 JSONL：drafts.jsonl 第 1 行')
    await restore()

    for (const content of ['null\n', '{}\n', '{"database":""}\n']) {
      await writeDraftStream(content)
      await expect(readLegacyMigrationArchivePage(root, 'drafts'))
        .rejects.toThrow('迁移归档文件第 1 行缺少来源库：drafts.jsonl')
      await restore()
    }
  })

  it('exports verified library archive files byte-for-byte into an output directory', async () => {
    const root = await readyRoot()
    const archive: LegacyMigrationArchive = {
      drafts: [{ database: 'wb-a', id: 'd1', kind_code: 'knowledge' } as never],
      recall_logs: [{ database: 'wb-a', id: 1, query: 'q' } as never],
      task_memories: [{ database: 'wb-b', id: 'm1', content: '记忆' } as never],
    }
    const imported = await importLegacyMigrationArchive(root, archive)
    const archiveDir = join(root, '.dsh-ip-wiki/migration/archive')
    const names = ['drafts.jsonl', 'recall-logs.jsonl', 'task-memories.jsonl', 'manifest.json'] as const
    const before = await Promise.all(names.map(name => readFile(join(archiveDir, name))))
    const outDir = join(await makeTemp(), 'nested', 'exported')
    const exported = await exportLegacyMigrationArchive(root, outDir)
    expect(exported).toEqual({
      ...imported,
      files: [
        { path: 'drafts.jsonl', bytes: Buffer.byteLength(JSON.stringify(archive.drafts[0]) + '\n', 'utf8'), sha256: fileSha256(`${JSON.stringify(archive.drafts[0])}\n`) },
        { path: 'recall-logs.jsonl', bytes: Buffer.byteLength(JSON.stringify(archive.recall_logs[0]) + '\n', 'utf8'), sha256: fileSha256(`${JSON.stringify(archive.recall_logs[0])}\n`) },
        { path: 'task-memories.jsonl', bytes: Buffer.byteLength(JSON.stringify(archive.task_memories[0]) + '\n', 'utf8'), sha256: fileSha256(`${JSON.stringify(archive.task_memories[0])}\n`) },
      ],
    })
    for (const [index, name] of names.entries()) {
      expect(await readFile(join(outDir, name))).toEqual(before[index])
      expect(await readFile(join(archiveDir, name))).toEqual(before[index])
    }

    await expect(exportLegacyMigrationArchive(await makeTemp(), outDir))
      .rejects.toThrow('尚未导入迁移清单，不能导出迁移归档')
    await expect(exportLegacyMigrationArchive(await readyRoot(), outDir)).rejects.toThrow('尚未导入迁移归档')
    const staleRoot = await readyRoot()
    await importLegacyMigrationArchive(staleRoot, archive)
    await importLegacyMigrationInventory(staleRoot, inventoryOf([entry({
      content_sha256: HASH_D,
      title: '另一批',
      originals: [original({ database: 'wb-x', id: 'x', content_md: '正文丁' })],
    })]))
    await expect(exportLegacyMigrationArchive(staleRoot, outDir))
      .rejects.toThrow('迁移归档与当前迁移清单批次不一致')
    await writeFile(join(archiveDir, 'drafts.jsonl'), `${JSON.stringify(archive.drafts[0])}x`, 'utf8')
    await expect(exportLegacyMigrationArchive(root, outDir))
      .rejects.toThrow('迁移归档文件与清单不一致：drafts.jsonl')
  })

  it('rejects malformed inventories and refuses to replace one with decisions', async () => {
    const root = await makeTemp()
    const base = sampleInventory()
    const invalid: unknown[] = [
      null,
      { ...base, schema_version: 2 },
      { ...base, entries: 'not-an-array' },
      { ...base, sources: 'not-an-array' },
      { ...base, warnings: 'not-an-array' },
      inventoryOf([null as never]),
      inventoryOf(['entry' as never]),
      inventoryOf([entry({ content_sha256: 'not-a-hash', title: 'x', originals: [original({ database: 'd', id: '1', content_md: 'x' })] })]),
      inventoryOf([
        entry({ content_sha256: HASH_A, title: 'x', originals: [original({ database: 'd', id: '1', content_md: '正文甲' })] }),
        entry({ content_sha256: HASH_A, title: 'y', originals: [original({ database: 'd', id: '2', content_md: '正文甲' })] }),
      ]),
      inventoryOf([entry({ content_sha256: HASH_A, title: '  ', originals: [original({ database: 'd', id: '1', content_md: '正文甲' })] })]),
      inventoryOf([entry({ content_sha256: HASH_A, title: 'x', originals: [] })]),
      inventoryOf([entry({ content_sha256: HASH_A, title: 'x', originals: [null as never] })]),
      inventoryOf([entry({ content_sha256: HASH_A, title: 'x', originals: [{ ...original({ database: 'd', id: '1', content_md: '正文甲' }), database: 3 } as never] })]),
      inventoryOf([entry({ content_sha256: HASH_A, title: 'x', originals: [{ ...original({ database: 'd', id: '1', content_md: '正文甲' }), database: '' } as never] })]),
      inventoryOf([entry({ content_sha256: HASH_A, title: 'x', originals: [{ ...original({ database: 'd', id: '1', content_md: '正文甲' }), content_md: null } as never] })]),
      inventoryOf([entry({ content_sha256: HASH_A, title: 'x', originals: [original({ database: 'd', id: '1', content_md: '正文乙' })] })]),
    ]
    for (const candidate of invalid) {
      await expect(importLegacyMigrationInventory(root, candidate as LegacyMigrationInventory))
        .rejects.toThrow(WikiMigrationError)
    }
    await importLegacyMigrationInventory(root, sampleInventory())
    await decideLegacyMigrationEntry(root, { content_sha256: HASH_C, destination: 'defer', decided_at: NOW })
    const changed = inventoryOf([entry({
      content_sha256: HASH_D,
      title: '换一批',
      originals: [original({ database: 'wb-x', id: 'x', content_md: '正文丁' })],
    })])
    await expect(importLegacyMigrationInventory(root, changed)).rejects.toThrow('已有迁入决定，不能替换迁移清单')
  })

  it('binds the source batch to full inventory metadata and ignores scan time', async () => {
    const base = sampleInventory()
    const rootA = await makeTemp()
    const first = await importLegacyMigrationInventory(rootA, base)
    const regenerated = { ...base, generated_at: '2026-12-23T00:00:00+08:00' }
    expect((await importLegacyMigrationInventory(rootA, regenerated)).source_batch).toBe(first.source_batch)

    const changed: LegacyMigrationInventory = {
      ...base,
      sources: [
        {
          name: 'wb-b', path: '/b', entry_count: 1, distinct_content_count: 1,
          draft_count: 0, knowledge_draft_count: 0, abandoned_draft_count: 0, recall_log_count: 0, task_memory_count: 0,
        },
        {
          name: 'wb-a', path: '/a', entry_count: 2, distinct_content_count: 2,
          draft_count: 0, knowledge_draft_count: 0, abandoned_draft_count: 0, recall_log_count: 0, task_memory_count: 0,
        },
      ],
      warnings: [
        { source: 'wb-b', code: 'invalid-tags', record_id: 'x0', message: '另一来源' },
        { source: 'wb-a', code: 'invalid-tags', record_id: 'x1', message: '坏标签' },
        { source: 'wb-a', code: 'invalid-tags', record_id: 'x2', message: '坏标签' },
        { source: 'wb-a', code: 'invalid-tags', record_id: 'x2', message: '另一条' },
        { source: 'wb-a', code: 'invalid-usage', record_id: 'x2', message: '坏召回' },
      ],
      entries: base.entries.map(item => item.content_sha256 === HASH_A ? { ...item, title: '改标题' } : item),
    }
    const rootB = await makeTemp()
    const second = await importLegacyMigrationInventory(rootB, changed)
    expect(second.source_batch).not.toBe(first.source_batch)
  })

  it('repairs corrupted stored archive files on re-import and rejects incomplete manifests', async () => {
    const root = await readyRoot()
    const archive: LegacyMigrationArchive = {
      drafts: [{ database: 'wb-a', id: 'd1', kind_code: 'knowledge' } as never],
      recall_logs: [{ database: 'wb-a', id: 1, query: 'q' } as never],
      task_memories: [],
    }
    const imported = await importLegacyMigrationArchive(root, archive)
    const archiveDir = join(root, '.dsh-ip-wiki/migration/archive')
    const draftsPath = join(archiveDir, 'drafts.jsonl')
    const manifestPath = join(archiveDir, 'manifest.json')
    const healthy = await readFile(draftsPath)
    await writeFile(draftsPath, 'broken\n', 'utf8')
    const repaired = await importLegacyMigrationArchive(root, archive)
    expect(repaired).toEqual(imported)
    expect(await readFile(draftsPath)).toEqual(healthy)

    const manifestText = await readFile(manifestPath, 'utf8')
    const manifest = JSON.parse(manifestText) as {
      counts: { drafts: number; recall_logs: number; task_memories: number }
      files: { path: string; bytes: number; sha256: string }[]
    }
    const invalidManifests: unknown[] = [
      { ...manifest, counts: { ...manifest.counts, drafts: -1 } },
      { ...manifest, counts: { ...manifest.counts, drafts: 1.5 } },
      { ...manifest, counts: { ...manifest.counts, drafts: '1' } },
      { ...manifest, files: [...manifest.files, { path: 'extra.jsonl', bytes: 0, sha256: `sha256:${'a'.repeat(64)}` }] },
      { ...manifest, files: manifest.files.map((file, index) => index === 0 ? { ...file, bytes: -1 } : file) },
      { ...manifest, files: manifest.files.map((file, index) => index === 0 ? { ...file, bytes: 1.5 } : file) },
      { ...manifest, files: manifest.files.map((file, index) => index === 0 ? { ...file, sha256: 'bad' } : file) },
      { ...manifest, files: manifest.files.map((file, index) => index === 0 ? { ...file, path: 'other.jsonl' } : file) },
      { ...manifest, files: manifest.files.map((file, index) => index === 0 ? 'bad' : file) },
      { ...manifest, files: manifest.files.map((file, index) => index === 1 ? { ...file, path: manifest.files[0]?.path ?? '' } : file) },
      { ...manifest, source_batch: 'bad-batch' },
    ]
    for (const candidate of invalidManifests) {
      await writeFile(manifestPath, JSON.stringify(candidate), 'utf8')
      await expect(readLegacyMigrationArchivePage(root, 'drafts')).rejects.toThrow(WikiMigrationError)
    }
    await writeFile(manifestPath, manifestText, 'utf8')

    const noNewline = JSON.stringify(archive.drafts[0])
    const noNewlineManifest = {
      ...manifest,
      files: manifest.files.map(file => file.path === 'drafts.jsonl'
        ? { path: file.path, bytes: Buffer.byteLength(noNewline, 'utf8'), sha256: fileSha256(noNewline) }
        : file),
    }
    await writeFile(draftsPath, noNewline, 'utf8')
    await writeFile(manifestPath, JSON.stringify(noNewlineManifest), 'utf8')
    const page = await readLegacyMigrationArchivePage(root, 'drafts')
    expect(page?.rows.map(row => row.raw)).toEqual([noNewline])
  })

  it('reports corrupt stored inventory and decision files', async () => {
    const corruptions: readonly { readonly file: string; readonly content: string; readonly message: string }[] = [
      { file: '.dsh-ip-wiki/migration/inventory.json', content: '{', message: '迁移清单文件不是有效 JSON' },
      { file: '.dsh-ip-wiki/migration/inventory.json', content: '[]', message: '迁移清单文件结构无效' },
      { file: '.dsh-ip-wiki/migration/inventory.json', content: '{"schema_version":1,"inventory":{"entries":"x"}}', message: '迁移清单文件结构无效' },
    ]
    for (const item of corruptions) {
      const root = await makeTemp()
      await write(root, item.file, item.content)
      await expect(readLegacyMigrationReview(root)).rejects.toThrow(item.message)
    }
    const decisionCorrupt: readonly string[] = [
      '{',
      '[]',
      '{"schema_version":2,"decisions":[]}',
      '{"schema_version":1,"decisions":{}}',
    ]
    for (const content of decisionCorrupt) {
      const root = await readyRoot()
      await write(root, '.dsh-ip-wiki/migration/decisions.json', content)
      await expect(readLegacyMigrationReview(root)).rejects.toThrow(/迁移决定/)
    }
    const unreadable = await makeTemp()
    await mkdir(join(unreadable, '.dsh-ip-wiki/migration/inventory.json'), { recursive: true })
    await expect(readLegacyMigrationReview(unreadable)).rejects.toThrow()
  })
})

describe('legacy migration decisions', () => {
  it('records history and defer destinations, allows replacing defer and blocks conflicting re-decisions', async () => {
    const empty = await makeTemp()
    await expect(decideLegacyMigrationEntry(empty, { content_sha256: HASH_A, destination: 'history' }))
      .rejects.toThrow('尚未导入迁移清单')

    const root = await readyRoot()
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'bogus' as never,
    })).rejects.toThrow('未知迁移去向')
    await expect(decideLegacyMigrationEntry(root, { content_sha256: sha('e'), destination: 'history' }))
      .rejects.toThrow('迁移条目不存在')
    await expect(decideLegacyMigrationEntry(root, { content_sha256: HASH_A, destination: 'merge' }))
      .rejects.toThrow('合并去向需要 target_id')
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'history',
      decided_at: 'not-a-time',
    })).rejects.toThrow('decided_at 不是有效时间')

    const history = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'history',
      decided_at: '2026-12-22T18:30:00+08:00',
    })
    expect(history.decision).toEqual({
      content_sha256: HASH_A,
      destination: 'history',
      decided_at: '2026-12-22T10:30:00.000Z',
    })
    expect(history.commit).toBeUndefined()
    expect(history.proposal).toBeUndefined()
    expect(history.decision.decided_at).toBe('2026-12-22T10:30:00.000Z')
    const sameAgain = await decideLegacyMigrationEntry(root, { content_sha256: HASH_A, destination: 'history' })
    expect(sameAgain.decision).toEqual(history.decision)
    await expect(decideLegacyMigrationEntry(root, { content_sha256: HASH_A, destination: 'defer' }))
      .rejects.toThrow('该条目已有迁移去向：history')

    const deferred = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'defer',
      decided_at: NOW,
    })
    expect(deferred.decision.destination).toBe('defer')
    let review = await readLegacyMigrationReview(root)
    expect(review).toMatchObject({ pending: 2, decided: 1, deferred: 1 })
    expect(review?.entries[0]?.decision?.destination).toBe('history')
    expect(review?.entries[1]?.decision?.destination).toBe('defer')
    expect(review?.entries[2]?.decision).toBeNull()

    await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'history',
      decided_at: NOW,
    })
    review = await readLegacyMigrationReview(root)
    expect(review).toMatchObject({ pending: 1, decided: 2, deferred: 0 })
    expect(review?.entries[1]?.decision?.destination).toBe('history')
    const historyDetail = await readLegacyMigrationEntry(root, HASH_B)
    expect(historyDetail?.decision?.destination).toBe('history')
    expect(historyDetail?.proposal_pending).toBe(false)

    const defaultTime = await decideLegacyMigrationEntry(root, { content_sha256: HASH_C, destination: 'history' })
    expect(Number.isNaN(Date.parse(defaultTime.decision.decided_at))).toBe(false)
    const rawDecisions = JSON.parse(
      await readFile(join(root, '.dsh-ip-wiki/migration/decisions.json'), 'utf8'),
    ) as { decisions: unknown[] }
    expect(rawDecisions.decisions).toHaveLength(3)
  })

  it('lands an independent entry as an available page with a preserved Raw source and is retry-safe', async () => {
    const root = await readyRoot()
    const result = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    const hex = HEX_A
    expect(result.decision).toEqual({
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
      page_id: `kp_mig${hex}`,
      source_id: `src_mig${hex}`,
      batch_id: `bt_mig${hex}`,
    })
    expect(result.commit?.batch_id).toBe(`bt_mig${hex}`)
    expect(result.commit?.documents[0]).toMatchObject({
      target_id: `kp_mig${hex}`,
      path: `Wiki/pages/kp_mig${hex}.md`,
    })
    expect(result.commit?.documents[0]?.revision_id).toMatch(/^rv_/u)

    const asset = await readFile(join(root, `Raw/sources/src_mig${hex}/assets/original.md`), 'utf8')
    expect(asset).toBe('正文甲')
    expect(await readFile(join(root, `Raw/sources/src_mig${hex}/extracted/content.txt`), 'utf8')).toBe('正文甲')
    const manifest = parseYaml(
      await readFile(join(root, `Raw/sources/src_mig${hex}/source.yaml`), 'utf8'),
    ) as SourceManifestRecord
    expect(manifest).toMatchObject({
      id: `src_mig${hex}`,
      source_type: 'note',
      title: '答复中先回应技术问题',
      confidentiality: 'confidential',
      captured_at: '2026-10-17T00:00:00.000Z',
      origin: { kind: 'review_export' },
      files: [{
        asset_id: `as_mig${hex}`,
        path: `sources/src_mig${hex}/assets/original.md`,
        media_type: 'text/markdown',
        bytes: Buffer.byteLength('正文甲', 'utf8'),
        sha256: fileSha256('正文甲'),
      }],
    })
    const batch = JSON.parse(
      await readFile(join(root, `.dsh-ip-wiki/batches/bt_mig${hex}.json`), 'utf8'),
    ) as ChangeBatchRecord
    expect(batch).toMatchObject({
      status: 'committed',
      kind: 'migration',
      confidentiality: 'confidential',
      source_ids: [`src_mig${hex}`],
    })
    expect(batch.decisions).toEqual([{
      change_id: `chg_mig${hex}`,
      decision: 'accepted',
      decided_at: NOW,
    }])

    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.sourceManifests.map(item => item.id)).toEqual([`src_mig${hex}`])
    const page = snapshot.knowledgePages[0]
    expect(page).toMatchObject({
      id: `kp_mig${hex}`,
      title: '答复中先回应技术问题',
      status: 'available',
      confidentiality: 'confidential',
      scope: { jurisdictions: [], procedures: [] },
    })
    expect(page?.evidence).toEqual([{
      id: `ev_mig${hex}`,
      source_id: `src_mig${hex}`,
      role: 'supports',
      quote: '正文甲',
      quote_sha256: quoteSha256('正文甲'),
      locator: { start_char: 0, end_char: 3 },
    }])
    expect(page?.migration).toMatchObject({
      system: 'patent-workbench',
      original_records: [
        { database: 'wb-a', kind: 'lesson', original_id: 'a1', tags: ['答复策略'] },
        { database: 'wb-b', kind: 'method', original_id: 'b1', tags: ['旧标签'] },
      ],
    })

    await resetDecisions(root)
    const retried = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    expect(retried.commit).toEqual(result.commit)
    expect((await readLegacyMigrationReview(root))?.decided).toBe(1)

    await write(
      root,
      `Wiki/pages/kp_mig${hex}.md`,
      await readFile(join(root, `Wiki/pages/kp_mig${hex}.md`), 'utf8').then(text => `${text}\n外部修改\n`),
    )
    await resetDecisions(root)
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })).rejects.toThrow('迁移知识页已存在且内容不同')
  })

  it('recovers an interrupted independent decision with a new timestamp and reports a missing batch', async () => {
    const root = await readyRoot()
    const first = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    const pagePath = join(root, `Wiki/pages/kp_mig${HEX_A}.md`)
    const pageBytes = await readFile(pagePath)
    await resetDecisions(root)
    const retried = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: '2026-12-23T12:00:00.000Z',
    })
    expect(retried.decision.decided_at).toBe(NOW)
    expect(retried.commit).toEqual(first.commit)
    expect(await readFile(pagePath)).toEqual(pageBytes)

    await rm(join(root, `.dsh-ip-wiki/batches/bt_mig${HEX_A}.json`))
    await resetDecisions(root)
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: '2026-12-24T12:00:00.000Z',
    })).rejects.toThrow('迁移知识页已存在但缺少提交批次')
  })

  it('reuses a pending merge proposal after a lost decision and rejects a different merge target', async () => {
    const root = await readyRoot()
    const independent = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'independent',
      decided_at: NOW,
    })
    const targetId = independent.decision.page_id as string
    await resetDecisions(root)
    const first = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'merge',
      target_id: targetId,
      decided_at: NOW,
    })
    await resetDecisions(root)
    const retried = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'merge',
      target_id: targetId,
      decided_at: '2026-12-23T12:00:00.000Z',
    })
    expect(retried.proposal?.batch.id).toBe(first.proposal?.batch.id)
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'merge',
      target_id: 'kp_OTHER_TARGET',
      decided_at: NOW,
    })).rejects.toThrow('该条目已有合并去向指向其他目标')
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'merge',
      decided_at: NOW,
    })).rejects.toThrow('该条目已有合并去向指向其他目标')
  })

  it('falls back to the imported time for missing legacy timestamps and rejects bodyless or Raw-conflicting entries', async () => {
    const root = await readyRoot()
    await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'independent',
      decided_at: NOW,
    })
    const hexB = HEX_B
    const manifestB = parseYaml(
      await readFile(join(root, `Raw/sources/src_mig${hexB}/source.yaml`), 'utf8'),
    ) as SourceManifestRecord
    expect(manifestB.captured_at).toBe(NOW)

    const emptyRoot = await makeTemp()
    await importLegacyMigrationInventory(emptyRoot, inventoryOf([entry({
      content_sha256: HASH_BLANK,
      title: '空白正文',
      originals: [original({ database: 'wb-x', id: 'x', content_md: '   ' })],
    })]))
    await expect(decideLegacyMigrationEntry(emptyRoot, {
      content_sha256: HASH_BLANK,
      destination: 'independent',
      decided_at: NOW,
    })).rejects.toThrow('旧条目缺少正文')

    const conflictRoot = await readyRoot()
    const hex = HEX_A
    await write(conflictRoot, `Raw/sources/src_mig${hex}/assets/original.md`, '别的正文')
    await expect(decideLegacyMigrationEntry(conflictRoot, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })).rejects.toThrow('迁移来源文件已存在且内容不同')

    const missingOriginals = await makeTemp()
    await write(missingOriginals, '.dsh-ip-wiki/migration/inventory.json', JSON.stringify({
      schema_version: 1,
      source_batch: 'mig_000000000000',
      imported_at: NOW,
      inventory: inventoryOf([entry({ content_sha256: HASH_A, title: '无原始记录', originals: [] })]),
    }))
    await expect(decideLegacyMigrationEntry(missingOriginals, {
      content_sha256: HASH_A,
      destination: 'history',
      decided_at: NOW,
    })).rejects.toThrow('迁移清单条目缺少原始记录')
  })

  it('creates a merge proposal without touching the target page and appends evidence once confirmed', async () => {
    const root = await readyRoot()
    const hexA = HEX_A
    await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    const targetId = `kp_mig${hexA}`
    const pageBefore = await readFile(join(root, `Wiki/pages/${targetId}.md`), 'utf8')

    const merged = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'merge',
      target_id: targetId,
      decided_at: NOW,
    })
    const hexB = HEX_B
    expect(merged.decision).toEqual({
      content_sha256: HASH_B,
      destination: 'merge',
      decided_at: NOW,
      proposal_id: `bt_mig${hexB}`,
      target_id: targetId,
      source_id: `src_mig${hexB}`,
    })
    expect(merged.proposal?.batch).toMatchObject({
      id: `bt_mig${hexB}`,
      status: 'pending',
      kind: 'migration',
      confidentiality: 'confidential',
      source_ids: [`src_mig${hexB}`],
      changes: [{
        id: `chg_mig${hexB}`,
        action: 'merge',
        target_id: targetId,
        risk: 'key',
        before_sha256: fileSha256(pageBefore),
        reason: '合并旧工作台条目：修改超范围风险',
      }],
    })
    expect(merged.commit).toBeUndefined()
    expect((await readLegacyMigrationEntry(root, HASH_B))?.proposal_pending).toBe(true)
    expect(await readFile(join(root, `Wiki/pages/${targetId}.md`), 'utf8')).toBe(pageBefore)
    const proposalDoc = merged.proposal?.documents[0]
    expect(proposalDoc?.target_id).toBe(targetId)
    const afterRecord = parseMarkdownRecord(proposalDoc?.content ?? '').metadata as KnowledgePageRecord
    expect(afterRecord).toMatchObject({
      title: '答复中先回应技术问题',
      confidentiality: 'confidential',
      updated_at: NOW,
    })
    expect(afterRecord.evidence).toHaveLength(2)
    expect(afterRecord.evidence[1]).toMatchObject({
      id: `ev_mig${hexB}`,
      source_id: `src_mig${hexB}`,
      quote: '正文乙',
    })
    expect(afterRecord.migration?.original_records).toHaveLength(3)
    expect(proposalDoc?.content).toContain('## 修改超范围风险')
    expect(proposalDoc?.content).toContain('正文乙')

    const confirmed = await confirmWikiProposal(root, `bt_mig${hexB}`, {
      confirmed_at: NOW,
      decisions: [{ change_id: `chg_mig${hexB}`, decision: 'accepted', decided_at: NOW }],
    })
    expect(confirmed.batch_id).toBe(`bt_mig${hexB}`)
    const snapshot = await readWikiSnapshot(root)
    const page = snapshot.knowledgePages.find(item => item.id === targetId)
    expect(page?.evidence).toHaveLength(2)
    expect(page?.migration?.original_records).toHaveLength(3)
    expect((await readLegacyMigrationEntry(root, HASH_B))?.proposal_pending).toBe(false)
    expect(await readFile(join(root, `Wiki/pages/${targetId}.md`), 'utf8')).toContain('## 修改超范围风险')
    expect((await readLegacyMigrationReview(root))?.decided).toBe(2)
  })

  it('reuses a matching pending merge proposal and rejects a conflicting one', async () => {
    const root = await readyRoot()
    const hexA = HEX_A
    await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    const targetId = `kp_mig${hexA}`
    const first = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'merge',
      target_id: targetId,
      decided_at: NOW,
    })
    await resetDecisions(root)
    const reused = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'merge',
      target_id: targetId,
      decided_at: NOW,
    })
    expect(reused.proposal?.batch.id).toBe(first.proposal?.batch.id)
    expect(reused.proposal?.documents).toEqual(first.proposal?.documents)

    const hexC = HEX_C
    const pageText = await readFile(join(root, `Wiki/pages/${targetId}.md`), 'utf8')
    const otherText = `${pageText}\n额外的提案正文\n`
    const batch: ChangeBatchRecord = {
      schema_version: 1,
      id: `bt_mig${hexC}`,
      status: 'pending',
      kind: 'migration',
      schema_snapshot: currentSchemaSnapshot(),
      confidentiality: 'confidential',
      created_at: NOW,
      changes: [{
        id: `chg_mig${hexC}`,
        action: 'merge',
        target_id: targetId,
        risk: 'key',
        before_sha256: fileSha256(pageText),
        after_sha256: fileSha256(otherText),
        reason: '冲突提案',
      }],
    }
    const created = await createWikiProposal(root, {
      batch,
      documents: [{ target_id: targetId, content: otherText }],
    })
    expect(created.batch.id).toBe(`bt_mig${hexC}`)
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'merge',
      target_id: targetId,
      decided_at: NOW,
    })).rejects.toThrow('迁移提案 ID 冲突')
  })

  it('merges into a plain target, rejects invalid targets and reports target conflicts', async () => {
    const root = await readyRoot()
    const hexA = HEX_A
    await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    const sourceId = `src_mig${hexA}`
    const evidence = {
      id: 'ev_plain',
      source_id: sourceId,
      role: 'supports',
      quote: '正文甲',
      quote_sha256: quoteSha256('正文甲'),
      locator: { start_char: 0, end_char: 3 },
    }
    const baseRecord = (id: string, status: KnowledgePageRecord['status'], evidenceList: readonly unknown[]) => ({
      schema_version: 1,
      id,
      record_type: 'knowledge_page',
      title: '已有主题',
      status,
      confidentiality: 'confidential',
      scope: { jurisdictions: [], procedures: [] },
      evidence: evidenceList,
      created_at: NOW,
      updated_at: NOW,
    })
    const pageText = (record: unknown): string => `---\n${stringifyYaml(record)}---\n\n# 已有主题\n\n正文。\n`
    await write(root, 'Wiki/pages/kp_plain.md', pageText(baseRecord('kp_plain', 'available', [evidence])))
    await write(root, 'Wiki/pages/kp_archived.md', pageText(baseRecord('kp_archived', 'archived', [evidence])))
    await write(root, 'Wiki/pages/kp_dupevidence.md', pageText(baseRecord('kp_dupevidence', 'available', [
      { ...evidence, id: `ev_mig${HEX_C}` },
    ])))

    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'merge',
      target_id: 'kp_missing',
      decided_at: NOW,
    })).rejects.toThrow('合并目标页面不存在')
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'merge',
      target_id: 'kp_archived',
      decided_at: NOW,
    })).rejects.toThrow('合并目标页面状态不可合并')
    await expect(decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'merge',
      target_id: 'kp_dupevidence',
      decided_at: NOW,
    })).rejects.toThrow('目标页面已有同一迁移证据')

    const merged = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'merge',
      target_id: 'kp_plain',
      decided_at: NOW,
    })
    const afterRecord = parseMarkdownRecord(merged.proposal?.documents[0]?.content ?? '').metadata as KnowledgePageRecord
    expect(afterRecord.migration).toMatchObject({
      system: 'patent-workbench',
      original_records: [{ database: 'wb-c', kind: 'note', original_id: 'c1', tags: ['旧标签'] }],
      imported_at: NOW,
    })
    expect(afterRecord.evidence.map(item => item.id)).toEqual(['ev_plain', `ev_mig${HEX_C}`])
    expect(await readWikiProposal(root, merged.decision.proposal_id ?? '')).toBeDefined()
  })

  it('undoes history decisions, refuses independent pages and rejects a pending merge proposal', async () => {
    const empty = await makeTemp()
    await expect(reopenLegacyMigrationEntry(empty, { content_sha256: HASH_A }))
      .rejects.toThrow('尚未导入迁移清单')

    const root = await readyRoot()
    await expect(reopenLegacyMigrationEntry(root, { content_sha256: sha('e') }))
      .rejects.toThrow('迁移条目不存在')
    await expect(reopenLegacyMigrationEntry(root, { content_sha256: HASH_A }))
      .rejects.toThrow('该条目尚无可撤销的迁入决定')
    await decideLegacyMigrationEntry(root, { content_sha256: HASH_C, destination: 'defer', decided_at: NOW })
    await expect(reopenLegacyMigrationEntry(root, { content_sha256: HASH_C }))
      .rejects.toThrow('该条目尚无可撤销的迁入决定')

    await decideLegacyMigrationEntry(root, { content_sha256: HASH_A, destination: 'history', decided_at: NOW })
    expect(await readLegacyMigrationEntry(root, HASH_A)).toMatchObject({
      decision: { destination: 'history' },
      proposal_pending: false,
      reopenable: true,
    })
    await expect(reopenLegacyMigrationEntry(root, { content_sha256: HASH_A, reopened_at: 'not-a-time' }))
      .rejects.toThrow('reopened_at 不是有效时间')
    const reopened = await reopenLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      reopened_at: '2026-12-22T19:00:00+08:00',
    })
    expect(reopened).toEqual({
      content_sha256: HASH_A,
      reopened_at: '2026-12-22T11:00:00.000Z',
      rejected_proposal: false,
    })
    expect(await readLegacyMigrationEntry(root, HASH_A)).toMatchObject({
      decision: null,
      proposal_pending: false,
      reopenable: false,
    })
    expect(await readLegacyMigrationReview(root)).toMatchObject({ pending: 3, decided: 0, deferred: 1 })

    await decideLegacyMigrationEntry(root, { content_sha256: HASH_A, destination: 'history', decided_at: NOW })
    const reopenedDefault = await reopenLegacyMigrationEntry(root, { content_sha256: HASH_A })
    expect(Number.isNaN(Date.parse(reopenedDefault.reopened_at))).toBe(false)
    expect(reopenedDefault.rejected_proposal).toBe(false)

    const independent = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    expect(await readLegacyMigrationEntry(root, HASH_A)).toMatchObject({
      decision: { destination: 'independent' },
      reopenable: false,
    })
    await expect(reopenLegacyMigrationEntry(root, { content_sha256: HASH_A }))
      .rejects.toThrow('独立知识页已落盘，不能撤销')
    const targetId = independent.decision.page_id ?? ''

    const merged = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'merge',
      target_id: targetId,
      decided_at: NOW,
    })
    const pendingId = merged.decision.proposal_id ?? ''
    expect(await readLegacyMigrationEntry(root, HASH_B)).toMatchObject({
      proposal_pending: true,
      reopenable: true,
    })
    expect(await reopenLegacyMigrationEntry(root, { content_sha256: HASH_B })).toMatchObject({
      content_sha256: HASH_B,
      rejected_proposal: true,
    })
    expect(await readWikiProposal(root, pendingId)).toBeUndefined()
    const rejectedBatch = JSON.parse(
      await readFile(join(root, `.dsh-ip-wiki/batches/${pendingId}.json`), 'utf8'),
    ) as ChangeBatchRecord
    expect(rejectedBatch.status).toBe('rejected')
    expect(await readLegacyMigrationEntry(root, HASH_B)).toMatchObject({
      decision: null,
      proposal_pending: false,
      reopenable: false,
    })

    const hexB = HEX_B
    const again = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_B,
      destination: 'merge',
      target_id: targetId,
      decided_at: '2026-12-22T10:30:00.000Z',
    })
    expect(again.decision).toMatchObject({
      proposal_id: `bt_mig${hexB}r2`,
      target_id: targetId,
    })
    expect(again.proposal?.batch).toMatchObject({
      id: `bt_mig${hexB}r2`,
      changes: [{ id: `chg_mig${hexB}r2` }],
    })
    const confirmed = await confirmWikiProposal(root, `bt_mig${hexB}r2`, {
      confirmed_at: '2026-12-22T10:30:00.000Z',
      decisions: [{ change_id: `chg_mig${hexB}r2`, decision: 'accepted', decided_at: '2026-12-22T10:30:00.000Z' }],
    })
    expect(confirmed.batch_id).toBe(`bt_mig${hexB}r2`)
    expect(await readLegacyMigrationEntry(root, HASH_B)).toMatchObject({
      decision: { destination: 'merge' },
      proposal_pending: false,
      reopenable: false,
    })
    await expect(reopenLegacyMigrationEntry(root, { content_sha256: HASH_B }))
      .rejects.toThrow('合并提案已确认，不能撤销')
    expect((await readLegacyMigrationEntry(root, HASH_B))?.decision?.destination).toBe('merge')
  })

  it('reopens a merge decision after its proposal was rejected in the inbox', async () => {
    const root = await readyRoot()
    const independent = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_A,
      destination: 'independent',
      decided_at: NOW,
    })
    const targetId = independent.decision.page_id ?? ''
    const hexC = HEX_C
    const merged = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'merge',
      target_id: targetId,
      decided_at: NOW,
    })
    await rejectWikiProposal(root, merged.decision.proposal_id ?? '')
    expect(await readLegacyMigrationEntry(root, HASH_C)).toMatchObject({
      decision: { destination: 'merge' },
      proposal_pending: false,
      reopenable: true,
    })
    const reopened = await reopenLegacyMigrationEntry(root, { content_sha256: HASH_C })
    expect(reopened).toMatchObject({ content_sha256: HASH_C, rejected_proposal: false })
    expect(await readLegacyMigrationEntry(root, HASH_C)).toMatchObject({ decision: null, reopenable: false })

    const remade = await decideLegacyMigrationEntry(root, {
      content_sha256: HASH_C,
      destination: 'merge',
      target_id: targetId,
      decided_at: '2026-12-22T10:45:00.000Z',
    })
    expect(remade.decision.proposal_id).toBe(`bt_mig${hexC}r2`)
    expect(remade.proposal?.batch.changes[0]?.id).toBe(`chg_mig${hexC}r2`)
  })

  it('treats merge decisions without a proposal link or missing target as reopenable', async () => {
    const root = await readyRoot()
    await write(root, '.dsh-ip-wiki/migration/decisions.json', JSON.stringify({
      schema_version: 1,
      decisions: [
        { content_sha256: HASH_B, destination: 'merge', decided_at: NOW },
        { content_sha256: HASH_C, destination: 'merge', decided_at: NOW, target_id: 'kp_missing', proposal_id: 'bt_missing' },
      ],
    }))
    expect(await readLegacyMigrationEntry(root, HASH_B)).toMatchObject({
      proposal_pending: false,
      reopenable: true,
    })
    expect(await readLegacyMigrationEntry(root, HASH_C)).toMatchObject({
      proposal_pending: false,
      reopenable: true,
    })
    expect(await reopenLegacyMigrationEntry(root, { content_sha256: HASH_B })).toMatchObject({
      rejected_proposal: false,
    })
    expect(await reopenLegacyMigrationEntry(root, { content_sha256: HASH_C })).toMatchObject({
      rejected_proposal: false,
    })
  })

  it('imports a scanned card library inventory and lands one card', async () => {
    const cardsRoot = await makeTemp('dsh-ipwiki-wiki-migration-cards-')
    await write(cardsRoot, 'cards/rule/c1.md', `---
id: "wiki-c1"
type: "rule"
title: "卡片规则"
domain_l1: "专利"
domain_l2: "审查"
concept: "创造性"
status: "confirmed"
confidence: 0.9
quality: 0.8
created_at: "2026-04-20T10:00:00Z"
updated_at: "2026-04-21T10:00:00Z"
---

# 卡片规则

卡片正文。
`)
    const scan = scanLegacyMigration({ cardLibraries: [{ name: 'card-library', root: cardsRoot }] })
    const root = await makeTemp()
    await importLegacyMigrationInventory(root, scan.inventory)
    const review = await readLegacyMigrationReview(root)
    expect(review?.entries[0]).toMatchObject({
      title: '卡片规则',
      tags: ['专利', '创造性', '审查'],
      card_statuses: ['confirmed'],
    })
    const hash = review?.entries[0]?.content_sha256 ?? ''
    const detail = await readLegacyMigrationEntry(root, hash)
    expect(detail?.entry.originals[0]?.card).toMatchObject({
      path: 'cards/rule/c1.md',
      type: 'rule',
      status: 'confirmed',
      domain_l1: '专利',
      domain_l2: '审查',
      concept: '创造性',
      confidence: 0.9,
      quality: 0.8,
    })
    const result = await decideLegacyMigrationEntry(root, {
      content_sha256: hash,
      destination: 'independent',
      decided_at: NOW,
    })
    expect(result.decision.page_id).toBeDefined()
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.knowledgePages[0]?.title).toBe('卡片规则')
    expect(snapshot.sourceManifests[0]?.origin.kind).toBe('review_export')
    expect(await readFile(join(root, `Raw/sources/${result.decision.source_id ?? ''}/assets/original.md`), 'utf8'))
      .toBe('# 卡片规则\n\n卡片正文。\n')
  })

  it('imports a real scanned SQLite inventory and lands one entry', async () => {
    const dir = await makeTemp('dsh-ipwiki-wiki-migration-scan-')
    const dbPath = join(dir, 'legacy.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE knowledge_entries (
        id TEXT PRIMARY KEY,
        kind_code TEXT NOT NULL DEFAULT 'note',
        title TEXT NOT NULL,
        content_md TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_task_id TEXT,
        source_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        source_review_id TEXT,
        file_link TEXT,
        superseded_by_id TEXT,
        valid_until TEXT,
        matter_id TEXT
      );
      CREATE TABLE knowledge_recall_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT, task_id TEXT, trigger_code TEXT NOT NULL,
        query TEXT NOT NULL DEFAULT '', terms_json TEXT NOT NULL DEFAULT '[]',
        hits_json TEXT NOT NULL DEFAULT '[]', matched INTEGER NOT NULL DEFAULT 0,
        dropped_by_score INTEGER NOT NULL DEFAULT 0, dropped_by_limit INTEGER NOT NULL DEFAULT 0,
        dropped_as_seen INTEGER NOT NULL DEFAULT 0, injected INTEGER NOT NULL DEFAULT 0,
        skipped_reason TEXT, cited_ids_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
      );
      CREATE TABLE task_drafts (
        id TEXT PRIMARY KEY, kind_code TEXT NOT NULL DEFAULT 'task', session_id TEXT,
        payload_json TEXT NOT NULL, status_code TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deferred_at TEXT,
        defer_count INTEGER NOT NULL DEFAULT 0, notified_at TEXT, rejection_reason TEXT,
        rejected_at TEXT, rejection_count INTEGER NOT NULL DEFAULT 0, created_by TEXT
      );
      CREATE TABLE task_memories (
        id TEXT PRIMARY KEY, root_task_id TEXT NOT NULL, task_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'note', content TEXT NOT NULL,
        source_session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO knowledge_entries (id, kind_code, title, content_md, tags_json, created_at, updated_at)
      VALUES ('e1', 'lesson', '旧经验', '旧经验正文', '["答复策略"]', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z');
      INSERT INTO knowledge_recall_log (trigger_code, query, hits_json, cited_ids_json, created_at)
      VALUES ('turn', 'q', '[{"id":"e1"}]', '[]', '2026-10-03T00:00:00Z');
      INSERT INTO task_drafts (id, kind_code, payload_json, status_code, created_at, updated_at)
      VALUES ('d1', 'knowledge', '{"title":"旧草稿"}', 'abandoned', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z');
      INSERT INTO task_memories (id, root_task_id, task_id, content, created_at, updated_at)
      VALUES ('m1', 'r1', 't1', '旧记忆', '2026-10-04T00:00:00Z', '2026-10-05T00:00:00Z');
    `)
    db.close()
    const scan = scanLegacyMigration({ databases: [{ name: 'legacy-a', path: dbPath }] })
    const root = await makeTemp()
    await importLegacyMigrationInventory(root, scan.inventory)
    const archive = await importLegacyMigrationArchive(root, scan.archive)
    expect(archive).toMatchObject({ draft_count: 1, recall_log_count: 1, task_memory_count: 1 })
    expect((await readLegacyMigrationReview(root))?.archive).toEqual(archive)
    const review = await readLegacyMigrationReview(root)
    expect(review?.entries).toHaveLength(1)
    expect(review?.tag_groups).toEqual([{ tag: '答复策略', entry_count: 1, pending_count: 1 }])
    const hash = review?.entries[0]?.content_sha256 ?? ''
    const result = await decideLegacyMigrationEntry(root, {
      content_sha256: hash,
      destination: 'independent',
      decided_at: NOW,
    })
    expect(result.decision.page_id).toBeDefined()
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.knowledgePages[0]?.title).toBe('旧经验')
    expect(snapshot.sourceManifests[0]?.origin.kind).toBe('review_export')
  })
})
