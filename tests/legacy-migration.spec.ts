/** Read-only inventory and archive extraction for the legacy workbench databases. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LEGACY_FILE_LINK_PREVIEW_CHARS,
  LEGACY_FILE_LINK_READ_LIMIT_BYTES,
  LegacyMigrationError,
  scanLegacyMigration,
  writeLegacyMigrationArchive,
  type LegacyMigrationDatabase,
} from '../src/host/legacy-migration'

interface EntryFixture {
  readonly id: string
  readonly title: string
  readonly content_md: string
  readonly kind_code?: string
  readonly tags_json?: string
  readonly file_link?: string | null
  readonly source_task_id?: string | null
  readonly source_session_id?: string | null
  readonly source_review_id?: string | null
  readonly created_at?: string
  readonly updated_at?: string
  readonly superseded_by_id?: string | null
  readonly valid_until?: string | null
  readonly matter_id?: string | null
}

interface RecallFixture {
  readonly hits_json: string
  readonly cited_ids_json: string
  readonly created_at: string
}

interface DraftFixture {
  readonly id: string
  readonly kind_code: string
  readonly status_code: string
  readonly payload_json: string
}

interface MemoryFixture {
  readonly id: string
  readonly content: string
}

interface DatabaseFixture {
  readonly entries?: readonly EntryFixture[]
  readonly recalls?: readonly RecallFixture[]
  readonly drafts?: readonly DraftFixture[]
  readonly memories?: readonly MemoryFixture[]
}

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeTemp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ipwiki-migration-'))
  tempDirs.push(dir)
  return dir
}

function createSchema(db: DatabaseSync): void {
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
      session_id TEXT,
      task_id TEXT,
      trigger_code TEXT NOT NULL,
      query TEXT NOT NULL DEFAULT '',
      terms_json TEXT NOT NULL DEFAULT '[]',
      hits_json TEXT NOT NULL DEFAULT '[]',
      matched INTEGER NOT NULL DEFAULT 0,
      dropped_by_score INTEGER NOT NULL DEFAULT 0,
      dropped_by_limit INTEGER NOT NULL DEFAULT 0,
      dropped_as_seen INTEGER NOT NULL DEFAULT 0,
      injected INTEGER NOT NULL DEFAULT 0,
      skipped_reason TEXT,
      cited_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE TABLE task_drafts (
      id TEXT PRIMARY KEY,
      kind_code TEXT NOT NULL DEFAULT 'task',
      session_id TEXT,
      payload_json TEXT NOT NULL,
      status_code TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deferred_at TEXT,
      defer_count INTEGER NOT NULL DEFAULT 0,
      notified_at TEXT,
      rejection_reason TEXT,
      rejected_at TEXT,
      rejection_count INTEGER NOT NULL DEFAULT 0,
      created_by TEXT
    );
    CREATE TABLE task_memories (
      id TEXT PRIMARY KEY,
      root_task_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note',
      content TEXT NOT NULL,
      source_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `)
}

function writeFixtureDatabase(path: string, fixture: DatabaseFixture = {}): void {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false })
  try {
    createSchema(db)
    const insertEntry = db.prepare(`
      INSERT INTO knowledge_entries (
        id, kind_code, title, content_md, tags_json, source_task_id, source_session_id,
        created_at, updated_at, source_review_id, file_link, superseded_by_id, valid_until, matter_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    for (const entry of fixture.entries ?? []) {
      insertEntry.run(
        entry.id,
        entry.kind_code ?? 'lesson',
        entry.title,
        entry.content_md,
        entry.tags_json ?? '[]',
        entry.source_task_id ?? null,
        entry.source_session_id ?? null,
        entry.created_at ?? '2026-01-01T00:00:00.000Z',
        entry.updated_at ?? '2026-01-01T00:00:00.000Z',
        entry.source_review_id ?? null,
        entry.file_link ?? null,
        entry.superseded_by_id ?? null,
        entry.valid_until ?? null,
        entry.matter_id ?? null,
      )
    }
    const insertRecall = db.prepare(`
      INSERT INTO knowledge_recall_log (trigger_code, query, hits_json, cited_ids_json, created_at)
      VALUES ('turn', 'q', ?, ?, ?)
    `)
    for (const recall of fixture.recalls ?? []) {
      insertRecall.run(recall.hits_json, recall.cited_ids_json, recall.created_at)
    }
    const insertDraft = db.prepare(`
      INSERT INTO task_drafts (id, kind_code, payload_json, status_code, created_at, updated_at)
      VALUES (?, ?, ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `)
    for (const draft of fixture.drafts ?? []) {
      insertDraft.run(draft.id, draft.kind_code, draft.payload_json, draft.status_code)
    }
    const insertMemory = db.prepare(`
      INSERT INTO task_memories (id, root_task_id, task_id, content, created_at, updated_at)
      VALUES (?, 'root', 'task', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `)
    for (const memory of fixture.memories ?? []) {
      insertMemory.run(memory.id, memory.content)
    }
  } finally {
    db.close()
  }
}

function digest(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex')
}

async function writeCard(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

function sorted(values: readonly string[]): readonly string[] {
  return [...values].sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
}

async function snapshotFiles(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  const visit = async (relativePath: string): Promise<void> => {
    for (const entry of await readdir(join(root, relativePath), { withFileTypes: true })) {
      const child = relativePath === '' ? entry.name : `${relativePath}/${entry.name}`
      if (entry.isDirectory()) await visit(child)
      else result[child] = digest(await readFile(join(root, child)))
    }
  }
  await visit('')
  return result
}

describe('legacy workbench migration inventory', () => {
  it('merges two read-only databases without losing originals, tags, usage or history', async () => {
    const dir = await makeTemp()
    const linked = join(dir, 'linked.md')
    await writeFile(linked, 'source note', 'utf8')
    const dbA = join(dir, 'a.db')
    const dbB = join(dir, 'b.db')
    writeFixtureDatabase(dbA, {
      entries: [
        { id: 'a1', title: 'Alpha', content_md: 'body-alpha', tags_json: '["策略","答复"]', file_link: linked },
        { id: 'a2', title: 'Beta', content_md: 'body-beta', tags_json: '["策略"]', file_link: join(dir, 'missing.md'), updated_at: '2026-01-02T00:00:00.000Z' },
        { id: 'a3', title: 'Gamma', content_md: 'body-gamma', updated_at: '2026-01-03T00:00:00.000Z', matter_id: 'matter-1', superseded_by_id: 'a1', valid_until: '2030-01-01' },
        { id: 'a4', title: 'Delta', content_md: 'body-delta', tags_json: '{"not":"array"}', updated_at: '2026-01-04T00:00:00.000Z' },
      ],
      recalls: [
        { hits_json: '[{"id":"a1"},{"id":"a1"},{"id":"a2"}]', cited_ids_json: '["a1"]', created_at: '2026-02-01T00:00:00.000Z' },
        { hits_json: '[{"id":"a1"}]', cited_ids_json: '["a1"]', created_at: '2026-01-15T00:00:00.000Z' },
      ],
      drafts: [
        { id: 'd1', kind_code: 'knowledge', status_code: 'confirmed', payload_json: '{"title":"Alpha"}' },
        { id: 'd2', kind_code: 'task', status_code: 'abandoned', payload_json: '{"title":"Task"}' },
      ],
      memories: [{ id: 'm1', content: 'memory-a' }],
    })
    writeFixtureDatabase(dbB, {
      entries: [
        { id: 'b1', title: 'Alpha', content_md: 'body-alpha', tags_json: '["策略","旧标签"]', file_link: linked, updated_at: '2026-01-05T00:00:00.000Z' },
        { id: 'b2', title: 'Epsilon', content_md: 'body-epsilon', tags_json: '["答复"]' },
      ],
      recalls: [{ hits_json: '[{"id":"b1"}]', cited_ids_json: '[]', created_at: '2026-01-20T00:00:00.000Z' }],
      drafts: [{ id: 'd3', kind_code: 'knowledge', status_code: 'abandoned', payload_json: '{"title":"Delta"}' }],
      memories: [{ id: 'm2', content: 'memory-b' }],
    })
    const beforeFiles = sorted(await readdir(dir))
    const beforeA = digest(await readFile(dbA))
    const beforeB = digest(await readFile(dbB))
    const databases: readonly LegacyMigrationDatabase[] = [
      { name: 'workbench-a', path: dbA },
      { name: 'workbench-b', path: dbB },
    ]

    const scan = scanLegacyMigration({ databases, generatedAt: '2026-12-22T00:00:00.000Z' })
    expect(scan.inventory.schema_version).toBe(1)
    expect(scan.inventory.generated_at).toBe('2026-12-22T00:00:00.000Z')
    expect(scan.inventory.sources).toEqual([
      {
        name: 'workbench-a', path: dbA, entry_count: 4, distinct_content_count: 4,
        draft_count: 2, knowledge_draft_count: 1, abandoned_draft_count: 1,
        recall_log_count: 2, task_memory_count: 1,
      },
      {
        name: 'workbench-b', path: dbB, entry_count: 2, distinct_content_count: 2,
        draft_count: 1, knowledge_draft_count: 1, abandoned_draft_count: 1,
        recall_log_count: 1, task_memory_count: 1,
      },
    ])
    expect(scan.inventory.entries).toHaveLength(5)

    const alpha = scan.inventory.entries.find(entry => entry.title === 'Alpha')
    expect(alpha).toBeDefined()
    expect(alpha?.originals.map(original => `${original.database}:${original.id}`)).toEqual(['workbench-a:a1', 'workbench-b:b1'])
    expect(alpha?.originals[0]?.tags).toEqual(['策略', '答复'])
    expect(alpha?.originals[0]?.file_link).toEqual({
      path: linked,
      status: 'present',
      check: {
        status: 'ok',
        size_bytes: 11,
        sha256: `sha256:${digest('source note')}`,
        preview: 'source note',
        truncated: false,
      },
    })
    expect(alpha?.originals[1]?.tags).toEqual(['策略', '旧标签'])
    expect(alpha?.originals[0]?.tags_json).toBe('["策略","答复"]')
    expect(alpha?.tags).toEqual(['旧标签', '答复', '策略'])
    expect(alpha?.flags).toEqual(['duplicate_content'])
    expect(alpha?.hit_count).toBe(3)
    expect(alpha?.cited_count).toBe(2)
    expect(alpha?.last_used_at).toBe('2026-02-01T00:00:00.000Z')
    expect(alpha?.latest_updated_at).toBe('2026-01-05T00:00:00.000Z')
    expect(alpha?.review_state).toBe('pending')

    const beta = scan.inventory.entries.find(entry => entry.title === 'Beta')
    expect(beta?.flags).toEqual(['missing_source_file'])
    expect(beta?.hit_count).toBe(1)
    expect(beta?.last_used_at).toBe('2026-02-01T00:00:00.000Z')
    const gamma = scan.inventory.entries.find(entry => entry.title === 'Gamma')
    expect(gamma?.flags).toEqual(['case_bound', 'superseded', 'time_bounded'])
    const delta = scan.inventory.entries.find(entry => entry.title === 'Delta')
    expect(delta?.flags).toEqual([])
    expect(delta?.originals[0]?.tags).toEqual([])
    expect(delta?.originals[0]?.tags_json).toBe('{"not":"array"}')

    expect(scan.inventory.duplicate_content_groups).toEqual([{
      content_sha256: alpha?.content_sha256,
      title: 'Alpha',
      originals: [
        { database: 'workbench-a', id: 'a1' },
        { database: 'workbench-b', id: 'b1' },
      ],
    }])
    expect(scan.inventory.same_title_groups).toEqual([])
    expect(scan.inventory.warnings).toEqual([{
      source: 'workbench-a',
      code: 'invalid-tags',
      record_id: 'a4',
      message: 'tags_json 不是有效的字符串数组',
    }])
    expect(scan.inventory.tag_summaries).toEqual([
      { tag: '答复', entry_count: 2 },
      { tag: '策略', entry_count: 2 },
      { tag: '旧标签', entry_count: 1 },
    ])

    expect(scan.archive.drafts).toHaveLength(3)
    expect(scan.archive.drafts.map(draft => `${draft.database}:${draft.id}:${draft.payload_json}`)).toEqual([
      'workbench-a:d1:{"title":"Alpha"}',
      'workbench-a:d2:{"title":"Task"}',
      'workbench-b:d3:{"title":"Delta"}',
    ])
    expect(scan.archive.recall_logs.map(log => `${log.database}:${log.id}:${log.created_at}`)).toEqual([
      'workbench-a:1:2026-02-01T00:00:00.000Z',
      'workbench-a:2:2026-01-15T00:00:00.000Z',
      'workbench-b:1:2026-01-20T00:00:00.000Z',
    ])
    expect(scan.archive.task_memories.map(memory => `${memory.database}:${memory.id}:${memory.content}`)).toEqual([
      'workbench-a:m1:memory-a',
      'workbench-b:m2:memory-b',
    ])

    expect(digest(await readFile(dbA))).toBe(beforeA)
    expect(digest(await readFile(dbB))).toBe(beforeB)
    expect(sorted(await readdir(dir))).toEqual(beforeFiles)

    const outDir = join(dir, 'out')
    const manifest = await writeLegacyMigrationArchive(scan, outDir)
    expect(manifest.counts).toEqual({ entries: 5, drafts: 3, recall_logs: 3, task_memories: 2 })
    expect(manifest.files.map(file => file.path)).toEqual([
      'inventory.json',
      'archive/drafts.jsonl',
      'archive/recall-logs.jsonl',
      'archive/task-memories.jsonl',
    ])
    for (const file of manifest.files) {
      const bytes = await readFile(join(outDir, file.path))
      expect(bytes.byteLength).toBe(file.bytes)
      expect(`sha256:${digest(bytes)}`).toBe(file.sha256)
    }
    expect(JSON.parse(await readFile(join(outDir, 'inventory.json'), 'utf8'))).toEqual(scan.inventory)
    const lines = (await readFile(join(outDir, 'archive/drafts.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(3)
    const firstDraft = JSON.parse(lines[0] ?? '{}') as { id?: string }
    expect(firstDraft.id).toBe('d1')
    expect(JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'))).toEqual(manifest)
    expect(digest(await readFile(dbA))).toBe(beforeA)
    expect(digest(await readFile(dbB))).toBe(beforeB)
  })

  it('flags same-title different bodies and orders review entries by use and update time', async () => {
    const dir = await makeTemp()
    const db = join(dir, 'order.db')
    writeFixtureDatabase(db, {
      entries: [
        { id: 'a01', title: 'Same Title', content_md: 'body-one', updated_at: '2026-01-01T00:00:00.000Z' },
        { id: 'a02', title: 'Same Title', content_md: 'body-two', updated_at: '2026-01-01T00:00:00.000Z' },
        { id: 'a03', title: 'Used Late', content_md: 'body-three', updated_at: '2026-01-03T00:00:00.000Z' },
        { id: 'a04', title: 'Used Early', content_md: 'body-four', updated_at: '2026-01-04T00:00:00.000Z' },
        { id: 'b01', title: 'Old Title', content_md: 'body-shared', updated_at: '2026-01-01T00:00:00.000Z' },
        { id: 'b02', title: 'New Title', content_md: 'body-shared', updated_at: '2026-01-06T00:00:00.000Z' },
        { id: 'c01', title: 'Keep Title', content_md: 'body-keep', updated_at: '2026-01-07T00:00:00.000Z' },
        { id: 'c02', title: 'Older Title', content_md: 'body-keep', updated_at: '2026-01-02T00:00:00.000Z' },
        { id: 'd01', title: 'Bad Date', content_md: 'body-date', updated_at: 'not-a-date' },
      ],
      recalls: [
        { hits_json: '[{"id":"a03"}]', cited_ids_json: '[]', created_at: '2026-02-15T00:00:00.000Z' },
        { hits_json: '[{"id":"a03"}]', cited_ids_json: '[]', created_at: '2026-03-01T00:00:00.000Z' },
        { hits_json: '[{"id":"a03"}]', cited_ids_json: '[]', created_at: '2026-01-01T00:00:00.000Z' },
        { hits_json: '[{"id":"a04"}]', cited_ids_json: '[]', created_at: '2026-02-01T00:00:00.000Z' },
      ],
    })

    const scan = scanLegacyMigration({ databases: [{ name: 'order', path: db }] })
    expect(scan.inventory.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
    expect(scan.inventory.entries.map(entry => entry.title)).toEqual([
      'Used Late',
      'Used Early',
      'Keep Title',
      'New Title',
      'Same Title',
      'Same Title',
      'Bad Date',
    ])
    const usedLate = scan.inventory.entries[0]
    expect(usedLate?.hit_count).toBe(3)
    expect(usedLate?.last_used_at).toBe('2026-03-01T00:00:00.000Z')

    const sameTitleEntries = scan.inventory.entries.filter(entry => entry.title === 'Same Title')
    expect(sameTitleEntries.every(entry => entry.flags.includes('same_title_different_content'))).toBe(true)
    expect(scan.inventory.same_title_groups).toEqual([{
      title: 'Same Title',
      content_sha256s: sorted(sameTitleEntries.map(entry => entry.content_sha256)),
    }])

    const shared = scan.inventory.entries.find(entry => entry.title === 'New Title')
    expect(shared?.flags).toEqual(['duplicate_content'])
    expect(shared?.originals.map(original => original.title)).toEqual(['Old Title', 'New Title'])
    const keep = scan.inventory.entries.find(entry => entry.title === 'Keep Title')
    expect(keep?.originals.map(original => original.title)).toEqual(['Keep Title', 'Older Title'])
    expect(sorted(scan.inventory.duplicate_content_groups.map(group => group.title))).toEqual(['Keep Title', 'New Title'])
  })

  it('reports malformed tag and usage JSON without dropping records', async () => {
    const dir = await makeTemp()
    const db = join(dir, 'bad-json.db')
    writeFixtureDatabase(db, {
      entries: [
        { id: 'e1', title: 'One', content_md: 'body-1', tags_json: 'not-json' },
        { id: 'e2', title: 'Two', content_md: 'body-2', tags_json: '{"a":1}' },
        { id: 'e3', title: 'Three', content_md: 'body-3', tags_json: '["ok", 2]' },
        { id: 'e4', title: 'Four', content_md: 'body-4', tags_json: '["ok"]' },
      ],
      recalls: [
        { hits_json: 'not-json', cited_ids_json: 'not-json', created_at: '2026-01-01T00:00:00.000Z' },
        { hits_json: '{}', cited_ids_json: '{}', created_at: '2026-01-02T00:00:00.000Z' },
        { hits_json: '[null]', cited_ids_json: '["ok", 1]', created_at: '2026-01-03T00:00:00.000Z' },
        { hits_json: '[1]', cited_ids_json: '[]', created_at: '2026-01-04T00:00:00.000Z' },
        { hits_json: '[{"id": 3}]', cited_ids_json: '[]', created_at: '2026-01-05T00:00:00.000Z' },
        { hits_json: '[{"id":"e4"}]', cited_ids_json: '["e4"]', created_at: '2026-01-06T00:00:00.000Z' },
      ],
    })

    const scan = scanLegacyMigration({ databases: [{ name: 'bad', path: db }] })
    expect(scan.inventory.warnings.filter(warning => warning.code === 'invalid-tags')).toHaveLength(3)
    expect(scan.inventory.warnings.filter(warning => warning.code === 'invalid-usage')).toHaveLength(8)
    const usageWarnings = scan.inventory.warnings.filter(warning => warning.code === 'invalid-usage')
    expect(usageWarnings.map(warning => warning.message)).toEqual([
      'hits_json 不是有效的 [{id}] 数组',
      'cited_ids_json 不是有效的字符串数组',
      'hits_json 不是有效的 [{id}] 数组',
      'cited_ids_json 不是有效的字符串数组',
      'hits_json 不是有效的 [{id}] 数组',
      'cited_ids_json 不是有效的字符串数组',
      'hits_json 不是有效的 [{id}] 数组',
      'hits_json 不是有效的 [{id}] 数组',
    ])
    const invalidTags = scan.inventory.entries.filter(entry => entry.title !== 'Four')
    expect(invalidTags.every(entry => entry.originals[0]?.tags.length === 0)).toBe(true)
    expect(invalidTags.map(entry => entry.originals[0]?.tags_json)).toEqual(expect.arrayContaining(['not-json', '{"a":1}', '["ok", 2]']))
    const four = scan.inventory.entries.find(entry => entry.title === 'Four')
    expect(four?.hit_count).toBe(1)
    expect(four?.cited_count).toBe(1)
    expect(four?.last_used_at).toBe('2026-01-06T00:00:00.000Z')
    expect(scan.archive.recall_logs).toHaveLength(6)
  })

  it('rejects invalid sources and reports unreadable or schema-less databases', async () => {
    expect(() => scanLegacyMigration({ databases: [] })).toThrow('至少需要一个旧工作台数据库或卡片库')
    expect(() => scanLegacyMigration({ databases: [{ name: ' ', path: '/tmp/a' }] })).toThrow('数据库名称与路径不能为空')
    expect(() => scanLegacyMigration({ databases: [{ name: 'a', path: ' ' }] })).toThrow('数据库名称与路径不能为空')
    expect(() => scanLegacyMigration({
      databases: [{ name: 'a', path: '/tmp/a' }, { name: ' a ', path: '/tmp/b' }],
    })).toThrow('数据库名称重复：a')

    const dir = await makeTemp()
    const missing = join(dir, 'missing.db')
    let missingError: unknown
    try {
      scanLegacyMigration({ databases: [{ name: 'missing', path: missing }] })
    } catch (error) {
      missingError = error
    }
    expect(missingError).toBeInstanceOf(LegacyMigrationError)
    expect((missingError as LegacyMigrationError).sourceName).toBe('missing')
    expect((missingError as Error).message).toContain('missing：无法只读打开数据库')

    const emptyDbPath = join(dir, 'empty-schema.db')
    const raw = new DatabaseSync(emptyDbPath)
    raw.close()
    expect(() => scanLegacyMigration({ databases: [{ name: 'empty', path: emptyDbPath }] }))
      .toThrow('empty：表 knowledge_entries 读取失败')

    expect(() => scanLegacyMigration({ cardLibraries: [{ name: ' ', root: dir }] }))
      .toThrow('卡片库名称与根目录不能为空')
    expect(() => scanLegacyMigration({ cardLibraries: [{ name: 'cards', root: ' ' }] }))
      .toThrow('卡片库名称与根目录不能为空')
    expect(() => scanLegacyMigration({
      databases: [{ name: 'shared', path: join(dir, 'unused.db') }],
      cardLibraries: [{ name: ' shared ', root: dir }],
    })).toThrow('卡片库名称重复：shared')
    expect(() => scanLegacyMigration({
      cardLibraries: [{ name: 'cards', root: dir }, { name: 'cards', root: dir }],
    })).toThrow('卡片库名称重复：cards')
    let missingCardError: unknown
    try {
      scanLegacyMigration({ cardLibraries: [{ name: 'cards', root: join(dir, 'missing-cards') }] })
    } catch (error) {
      missingCardError = error
    }
    expect(missingCardError).toBeInstanceOf(LegacyMigrationError)
    expect((missingCardError as LegacyMigrationError).sourceName).toBe('cards')
    expect((missingCardError as Error).message).toContain('卡片库目录不存在或无法读取')
    const notDir = join(dir, 'not-a-dir.txt')
    await writeFile(notDir, 'x', 'utf8')
    expect(() => scanLegacyMigration({ cardLibraries: [{ name: 'cards', root: notDir }] }))
      .toThrow('卡片库路径不是目录')
  })

  it('scans a current card library into card metadata, warnings and confirmed-first entries', async () => {
    const root = await makeTemp()
    const linked = join(root, 'vault-source.md')
    await writeFile(linked, 'vault source', 'utf8')
    await writeCard(root, 'cards/rule/r1.md', `---
id: "wiki-r1"
type: "rule"
title: "卡片规则甲"
domain_l1: "专利"
domain_l2: "审查"
concept: "创造性"
related_concepts:
  - "wiki-other"
law_refs:
  - "专利法第22条"
jurisdiction: "CN"
source:
  kind: "vault-wiki"
  path: "${linked}"
  quote: "卡片规则甲"
  retrieved_at: "2026-04-20T10:25:45.114Z"
quality: 0.90
confidence: 0.80
status: "confirmed"
version: 2
created_at: "2026-04-20T10:25:45.114Z"
updated_at: "2026-04-21T10:25:45.114Z"
generated_by: "extracted"
wiki_import:
  wiki_path: "Wiki/审查/卡片规则甲.md"
wiki_links:
  - "链接目标"
migration:
  from_id: "old-r1"
needs_review: true
---

# 卡片规则甲

卡片正文甲。
`)
    await writeCard(root, 'cards/rule/z-nested/r1-dup.md', `---
id: "wiki-r1-dup"
type: "rule"
title: "卡片规则甲副本"
domain_l1: "专利"
domain_l2: "审查"
concept: "创造性"
status: "draft"
updated_at: "2026-05-01T00:00:00Z"
---

# 卡片规则甲

卡片正文甲。
`)
    await writeCard(root, 'cards/rule/r2.md', `---
id: "wiki-r2"
type: "rule"
title: "被替代规则"
domain_l1: "专利"
domain_l2: "审查"
concept: "审查"
status: "deprecated"
source:
  kind: "vault-wiki"
  path: "/missing/legacy-source.md"
superseded_by: "wiki-r1"
updated_at: "2026-03-01T00:00:00Z"
---

# 被替代规则

正文乙。
`)
    await writeCard(root, 'cards/unknown/x.md', `---
type: "mystery"
status: "weird"
---

# 无名卡片

正文丙。
`)
    await writeCard(root, 'cards/unknown/no-heading.md', '无标题正文。\n')
    await writeCard(root, 'cards/rule/notes.txt', 'ignored')
    const before = sorted(await readdir(root))
    const beforeFiles = await snapshotFiles(root)

    const scan = scanLegacyMigration({
      cardLibraries: [{ name: ' card-library ', root: ` ${root} ` }],
      generatedAt: '2026-12-22T00:00:00.000Z',
    })
    expect(scan.inventory.sources).toEqual([{
      name: 'card-library',
      path: root,
      entry_count: 5,
      distinct_content_count: 4,
      draft_count: 0,
      knowledge_draft_count: 0,
      abandoned_draft_count: 0,
      recall_log_count: 0,
      task_memory_count: 0,
      kind: 'card_library',
      card_status_counts: { confirmed: 1, draft: 3, deprecated: 1 },
    }])
    expect(scan.archive).toEqual({ drafts: [], recall_logs: [], task_memories: [] })
    expect(scan.inventory.entries).toHaveLength(4)
    expect(scan.inventory.entries[0]?.title).toBe('卡片规则甲副本')

    const rule = scan.inventory.entries.find(entry => entry.originals.some(original => original.id === 'wiki-r1'))
    expect(rule?.flags).toEqual(['duplicate_content'])
    expect(rule?.tags).toEqual(['专利', '创造性', '审查'])
    expect(rule?.originals).toHaveLength(2)
    expect(rule?.originals[0]?.id).toBe('wiki-r1')
    expect(rule?.originals[0]?.kind_code).toBe('rule')
    expect(rule?.originals[0]?.content_md).toBe('# 卡片规则甲\n\n卡片正文甲。\n')
    expect(rule?.originals[0]?.file_link).toEqual({
      path: linked,
      status: 'present',
      check: {
        status: 'ok',
        size_bytes: 12,
        sha256: `sha256:${digest('vault source')}`,
        preview: 'vault source',
        truncated: false,
      },
    })
    expect(rule?.originals[0]?.card).toEqual({
      path: 'cards/rule/r1.md',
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
      source_path: linked,
      source_quote: '卡片规则甲',
      source_retrieved_at: '2026-04-20T10:25:45.114Z',
      wiki_path: 'Wiki/审查/卡片规则甲.md',
      related_concepts: ['wiki-other'],
      law_refs: ['专利法第22条'],
      wiki_links: ['链接目标'],
      from_id: 'old-r1',
      superseded_by: '',
      needs_review: true,
    })
    expect(rule?.originals[1]?.card).toMatchObject({
      path: 'cards/rule/z-nested/r1-dup.md',
      status: 'draft',
      confidence: null,
      quality: null,
      version: null,
      needs_review: false,
    })
    expect(scan.inventory.duplicate_content_groups).toEqual([{
      content_sha256: rule?.content_sha256,
      title: '卡片规则甲副本',
      originals: [
        { database: 'card-library', id: 'wiki-r1' },
        { database: 'card-library', id: 'wiki-r1-dup' },
      ],
    }])

    const replaced = scan.inventory.entries.find(entry => entry.title === '被替代规则')
    expect(replaced?.flags).toEqual(['missing_source_file', 'superseded'])
    expect(replaced?.originals[0]?.superseded_by_id).toBe('wiki-r1')
    expect(replaced?.originals[0]?.file_link?.status).toBe('missing')
    expect(replaced?.originals[0]?.card).toMatchObject({
      status: 'deprecated',
      superseded_by: 'wiki-r1',
      source_kind: 'vault-wiki',
      source_path: '/missing/legacy-source.md',
      source_quote: '',
      source_retrieved_at: '',
    })

    const unknown = scan.inventory.entries.find(entry => entry.title === '无名卡片')
    expect(unknown?.originals[0]?.kind_code).toBe('unknown')
    expect(unknown?.originals[0]?.id).toBe('cards/unknown/x.md')
    expect(unknown?.originals[0]?.card?.type).toBe('mystery')
    expect(unknown?.originals[0]?.card?.status).toBe('draft')

    const noHeading = scan.inventory.entries.find(entry => entry.originals[0]?.id === 'cards/unknown/no-heading.md')
    expect(noHeading?.title).toBe('no-heading')
    expect(noHeading?.originals[0]?.content_md).toBe('无标题正文。\n')
    expect(noHeading?.originals[0]?.card?.type).toBe('')
    expect(noHeading?.tags).toEqual([])

    expect(scan.inventory.warnings).toEqual([
      { source: 'card-library', code: 'invalid-card', record_id: 'cards/unknown/no-heading.md', message: '卡片缺少或包含未知类型' },
      { source: 'card-library', code: 'invalid-card', record_id: 'cards/unknown/x.md', message: '卡片缺少或包含未知类型' },
    ])
    expect(scan.inventory.tag_summaries).toEqual([
      { tag: '专利', entry_count: 2 },
      { tag: '审查', entry_count: 2 },
      { tag: '创造性', entry_count: 1 },
    ])
    expect(sorted(await readdir(root))).toEqual(before)
    expect(await snapshotFiles(root)).toEqual(beforeFiles)

    const emptyRoot = await makeTemp()
    const emptyScan = scanLegacyMigration({ cardLibraries: [{ name: 'empty-cards', root: emptyRoot }] })
    expect(emptyScan.inventory.sources).toEqual([{
      name: 'empty-cards',
      path: emptyRoot,
      entry_count: 0,
      distinct_content_count: 0,
      draft_count: 0,
      knowledge_draft_count: 0,
      abandoned_draft_count: 0,
      recall_log_count: 0,
      task_memory_count: 0,
      kind: 'card_library',
      card_status_counts: {},
    }])
    expect(emptyScan.inventory.entries).toEqual([])
  })

  it('groups identical bodies across workbench and card-library sources', async () => {
    const dir = await makeTemp()
    const dbPath = join(dir, 'shared.db')
    writeFixtureDatabase(dbPath, {
      entries: [{ id: 'e1', title: '共享规则', content_md: '共享正文\n', kind_code: 'lesson', tags_json: '["旧标签"]' }],
    })
    const cardRoot = join(dir, 'cards-lib')
    await writeCard(cardRoot, 'cards/rule/shared.md', `---
id: "wiki-shared"
type: "rule"
title: "共享规则"
domain_l1: "专利"
status: "confirmed"
---

共享正文
`)
    const scan = scanLegacyMigration({
      databases: [{ name: 'wb', path: dbPath }],
      cardLibraries: [{ name: 'cards', root: cardRoot }],
    })
    expect(scan.inventory.sources.map(source => [source.name, source.entry_count])).toEqual([
      ['wb', 1],
      ['cards', 1],
    ])
    expect(scan.inventory.entries).toHaveLength(1)
    const shared = scan.inventory.entries[0]
    expect(shared?.title).toBe('共享规则')
    expect(shared?.flags).toEqual(['duplicate_content'])
    expect(shared?.originals.map(original => original.database)).toEqual(['wb', 'cards'])
    expect(shared?.originals[0]?.card).toBeUndefined()
    expect(shared?.originals[1]?.card).toMatchObject({ status: 'confirmed', path: 'cards/rule/shared.md' })
    expect(shared?.tags).toEqual(['专利', '旧标签'])
  })

  it('checks linked source files read-only with bounded previews and safe path rules', async () => {
    if (process.getuid?.() === 0) return
    const dir = await makeTemp()
    const db = join(dir, 'links.db')
    const note = join(dir, 'note.md')
    const noteText = '第一行\nsecond line\n'
    await writeFile(note, noteText, 'utf8')
    const big = join(dir, 'big.txt')
    await writeFile(big, Buffer.alloc(LEGACY_FILE_LINK_READ_LIMIT_BYTES + 1, 0x61))
    const long = join(dir, 'long.txt')
    const longText = '长'.repeat(LEGACY_FILE_LINK_PREVIEW_CHARS + 5)
    await writeFile(long, longText, 'utf8')
    const nul = join(dir, 'nul.bin')
    const nulBytes = Buffer.from([0x61, 0x00, 0x62])
    await writeFile(nul, nulBytes)
    const invalid = join(dir, 'invalid.bin')
    const invalidBytes = Buffer.from([0xff, 0xfe])
    await writeFile(invalid, invalidBytes)
    const directory = join(dir, 'folder')
    await mkdir(directory)
    const lockedDir = join(dir, 'locked')
    await mkdir(lockedDir)
    const insideLocked = join(lockedDir, 'inside.md')
    await writeFile(insideLocked, 'hidden', 'utf8')
    const unreadableFile = join(dir, 'secret.md')
    await writeFile(unreadableFile, 'secret', 'utf8')
    await chmod(lockedDir, 0o000)
    await chmod(unreadableFile, 0o000)
    try {
      writeFixtureDatabase(db, {
        entries: [
          { id: 'ok1', title: 'OK local', content_md: 'b1', file_link: note },
          { id: 'ok2', title: 'OK localhost url', content_md: 'b2', file_link: `file://localhost${note}` },
          { id: 'ok3', title: 'OK file url', content_md: 'b3', file_link: pathToFileURL(note).href },
          { id: 'long', title: 'Long', content_md: 'b4', file_link: long },
          { id: 'missing', title: 'Missing', content_md: 'b5', file_link: join(dir, 'nope.md') },
          { id: 'notdir', title: 'NotDir', content_md: 'b6', file_link: join(note, 'child.md') },
          { id: 'relative', title: 'Relative', content_md: 'b7', file_link: 'relative/note.md' },
          { id: 'badurl', title: 'BadURL', content_md: 'b8', file_link: 'file://[bad' },
          { id: 'remote', title: 'Remote', content_md: 'b9', file_link: 'file://example.com/tmp/a.md' },
          { id: 'dir', title: 'Dir', content_md: 'b10', file_link: directory },
          { id: 'big', title: 'Big', content_md: 'b11', file_link: big },
          { id: 'nul', title: 'Nul', content_md: 'b12', file_link: nul },
          { id: 'invalid', title: 'Invalid', content_md: 'b13', file_link: invalid },
          { id: 'lockeddir', title: 'LockedDir', content_md: 'b14', file_link: insideLocked },
          { id: 'lockedfile', title: 'LockedFile', content_md: 'b15', file_link: unreadableFile },
        ],
      })
      const scan = scanLegacyMigration({ databases: [{ name: 'links', path: db }] })
      const byId = new Map(scan.inventory.entries.map(entry => [entry.originals[0]?.id, entry.originals[0]?.file_link]))
      const emptyCheck = (status: string) => ({ status, size_bytes: null, sha256: null, preview: '', truncated: false })
      const okCheck = {
        status: 'ok',
        size_bytes: Buffer.byteLength(noteText),
        sha256: `sha256:${digest(noteText)}`,
        preview: noteText,
        truncated: false,
      }
      expect(byId.get('ok1')).toEqual({ path: note, status: 'present', check: okCheck })
      expect(byId.get('ok2')).toEqual({ path: `file://localhost${note}`, status: 'present', check: okCheck })
      expect(byId.get('ok3')).toEqual({ path: pathToFileURL(note).href, status: 'present', check: okCheck })
      expect(byId.get('long')).toEqual({
        path: long,
        status: 'present',
        check: {
          status: 'ok',
          size_bytes: Buffer.byteLength(longText),
          sha256: `sha256:${digest(longText)}`,
          preview: '长'.repeat(LEGACY_FILE_LINK_PREVIEW_CHARS),
          truncated: true,
        },
      })
      expect(byId.get('missing')).toEqual({ path: join(dir, 'nope.md'), status: 'missing', check: emptyCheck('missing') })
      expect(byId.get('notdir')).toEqual({ path: join(note, 'child.md'), status: 'missing', check: emptyCheck('missing') })
      expect(byId.get('relative')).toEqual({ path: 'relative/note.md', status: 'missing', check: emptyCheck('invalid-path') })
      expect(byId.get('badurl')).toEqual({ path: 'file://[bad', status: 'missing', check: emptyCheck('invalid-path') })
      expect(byId.get('remote')).toEqual({ path: 'file://example.com/tmp/a.md', status: 'missing', check: emptyCheck('invalid-path') })
      expect(byId.get('dir')).toEqual({ path: directory, status: 'present', check: emptyCheck('not-file') })
      expect(byId.get('big')).toEqual({
        path: big,
        status: 'present',
        check: { status: 'too-large', size_bytes: LEGACY_FILE_LINK_READ_LIMIT_BYTES + 1, sha256: null, preview: '', truncated: false },
      })
      expect(byId.get('nul')).toEqual({
        path: nul,
        status: 'present',
        check: { status: 'binary', size_bytes: 3, sha256: `sha256:${digest(nulBytes)}`, preview: '', truncated: false },
      })
      expect(byId.get('invalid')).toEqual({
        path: invalid,
        status: 'present',
        check: { status: 'binary', size_bytes: 2, sha256: `sha256:${digest(invalidBytes)}`, preview: '', truncated: false },
      })
      expect(byId.get('lockeddir')).toEqual({ path: insideLocked, status: 'present', check: emptyCheck('unreadable') })
      expect(byId.get('lockedfile')).toEqual({ path: unreadableFile, status: 'present', check: emptyCheck('unreadable') })
      expect(scan.inventory.entries.find(entry => entry.originals[0]?.id === 'missing')?.flags).toEqual(['missing_source_file'])
      expect(digest(await readFile(note))).toBe(digest(noteText))
    } finally {
      await chmod(lockedDir, 0o755)
      await chmod(unreadableFile, 0o644)
    }
    expect(await readFile(unreadableFile, 'utf8')).toBe('secret')
  })

  it('reports unreadable card directories and files with their source', async () => {
    if (process.getuid?.() === 0) return
    const lockedDirRoot = await makeTemp()
    await writeCard(lockedDirRoot, 'cards/rule/ok.md', '---\nid: "ok"\ntype: "rule"\ntitle: "可读"\n---\n\n正文。\n')
    const lockedDir = join(lockedDirRoot, 'cards/rule')
    await chmod(lockedDir, 0o000)
    try {
      expect(() => scanLegacyMigration({ cardLibraries: [{ name: 'locked-dir', root: lockedDirRoot }] }))
        .toThrow(/卡片目录读取失败/u)
    } finally {
      await chmod(lockedDir, 0o755)
    }

    const lockedFileRoot = await makeTemp()
    await writeCard(lockedFileRoot, 'cards/rule/hidden.md', '---\nid: "hidden"\ntype: "rule"\ntitle: "不可读"\n---\n\n正文。\n')
    const lockedFile = join(lockedFileRoot, 'cards/rule/hidden.md')
    await chmod(lockedFile, 0o000)
    try {
      expect(() => scanLegacyMigration({ cardLibraries: [{ name: 'locked-file', root: lockedFileRoot }] }))
        .toThrow(/卡片文件读取失败：cards\/rule\/hidden\.md/u)
    } finally {
      await chmod(lockedFile, 0o644)
    }
  })

  it('keeps WAL-mode source database bytes unchanged while a writer stays open', async () => {
    const dir = await makeTemp()
    const dbPath = join(dir, 'wal.db')
    const writer = new DatabaseSync(dbPath)
    try {
      writer.exec('PRAGMA journal_mode = WAL')
      createSchema(writer)
      writer.prepare(`
        INSERT INTO knowledge_entries (id, title, content_md, created_at, updated_at)
        VALUES ('w1', 'WAL 条目', 'WAL 正文', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `).run()
      const beforeDb = digest(await readFile(dbPath))
      const walPath = `${dbPath}-wal`
      const beforeWal = digest(await readFile(walPath))
      const scan = scanLegacyMigration({ databases: [{ name: 'wal', path: dbPath }] })
      expect(scan.inventory.entries.map(entry => entry.title)).toEqual(['WAL 条目'])
      expect(digest(await readFile(dbPath))).toBe(beforeDb)
      expect(digest(await readFile(walPath))).toBe(beforeWal)
    } finally {
      writer.close()
    }
  })

  it('follows a symlinked source and treats a FIFO as not a regular file', async () => {
    if (process.platform === 'win32') return
    const dir = await makeTemp()
    const target = join(dir, 'target.md')
    const link = join(dir, 'link.md')
    const fifo = join(dir, 'pipe.md')
    await writeFile(target, 'symlink source', 'utf8')
    await symlink(target, link)
    execFileSync('mkfifo', [fifo])
    const db = join(dir, 'links.db')
    writeFixtureDatabase(db, {
      entries: [
        { id: 'link', title: 'Link', content_md: 'b1', file_link: link },
        { id: 'fifo', title: 'Fifo', content_md: 'b2', file_link: fifo },
      ],
    })
    const scan = scanLegacyMigration({ databases: [{ name: 'links', path: db }] })
    const byId = new Map(scan.inventory.entries.map(entry => [entry.originals[0]?.id, entry.originals[0]?.file_link]))
    expect(byId.get('link')?.status).toBe('present')
    expect(byId.get('link')?.check?.status).toBe('ok')
    expect(byId.get('link')?.check?.preview).toBe('symlink source')
    expect(byId.get('fifo')).toEqual({
      path: fifo,
      status: 'present',
      check: { status: 'not-file', size_bytes: null, sha256: null, preview: '', truncated: false },
    })
  })

  it('handles an empty valid database and writes empty archive streams', async () => {
    const dir = await makeTemp()
    const db = join(dir, 'empty.db')
    writeFixtureDatabase(db)
    const scan = scanLegacyMigration({ databases: [{ name: ' empty ', path: ` ${db} ` }] })
    expect(scan.inventory.sources).toEqual([{
      name: 'empty', path: db, entry_count: 0, distinct_content_count: 0,
      draft_count: 0, knowledge_draft_count: 0, abandoned_draft_count: 0,
      recall_log_count: 0, task_memory_count: 0,
    }])
    expect(scan.inventory.entries).toEqual([])
    expect(scan.inventory.warnings).toEqual([])
    expect(scan.inventory.duplicate_content_groups).toEqual([])
    expect(scan.inventory.same_title_groups).toEqual([])
    expect(scan.inventory.tag_summaries).toEqual([])
    expect(scan.archive).toEqual({ drafts: [], recall_logs: [], task_memories: [] })

    const outDir = join(dir, 'out')
    const manifest = await writeLegacyMigrationArchive(scan, outDir)
    expect(manifest.counts).toEqual({ entries: 0, drafts: 0, recall_logs: 0, task_memories: 0 })
    expect(manifest.files.slice(1).map(file => file.bytes)).toEqual([0, 0, 0])
    expect(await readFile(join(outDir, 'archive/drafts.jsonl'), 'utf8')).toBe('')
  })
})
