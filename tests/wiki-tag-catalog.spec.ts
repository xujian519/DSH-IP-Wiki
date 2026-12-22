/**
 * Confirmed tag-catalog batches: `Wiki/tags.yaml` travels through the same
 * after-snapshot gate, journal and immutable versions as Wiki pages.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type {
  ChangeBatchRecord,
  KnowledgePageRecord,
  SourceManifestRecord,
  SourceSummaryRecord,
  TagCatalogRecord,
} from '../src/host/data-model'
import { currentSchemaSnapshot, fileSha256 } from '../src/host/record-runtime'
import {
  WikiStoreValidationError,
  commitWikiBatch,
  readWikiSnapshot,
  revisionIdFor,
} from '../src/host/wiki-store'

const fixtureRoot = process.cwd()
const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(async root => rm(root, { recursive: true, force: true })))
})

function fixture<T>(name: string): T {
  return parseYaml(readFileSync(join(fixtureRoot, 'tests/fixtures/data-model', name), 'utf8')) as T
}

function document(metadata: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(metadata)}---\n${body}`
}

function page(id = 'kp_01JABC'): KnowledgePageRecord {
  const value = fixture<KnowledgePageRecord>('knowledge-page.yaml')
  value.id = id
  value.relations = []
  value.tags = value.id === 'kp_01JABC' ? ['tg_creative'] : []
  return value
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

async function write(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function emptyRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-tags-'))
  temporaryRoots.push(root)
  return root
}

type StoredTagCatalog = TagCatalogRecord & { schema_version: 1 }

async function setupFullWiki(
  catalog: StoredTagCatalog,
  tagIds: readonly string[] = [ACTIVE_A.id],
): Promise<{ root: string; page: ExistingPage; tagsText: string }> {
  const root = await emptyRoot()
  const manifest = fixture<SourceManifestRecord>('source-manifest.yaml') as unknown as Record<string, unknown>
  const summary = fixture<SourceSummaryRecord>('source-summary.yaml') as unknown as Record<string, unknown>
  const existing = page()
  existing.tags = [...tagIds]
  const existingText = document(existing as unknown as Record<string, unknown>, '\n# 创造性判断\n\n当前正文。\n')
  const tagsText = stringifyYaml(catalog)
  await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
  await write(root, 'Raw/sources/src_01JABC/assets/sample-judgment.pdf', RAW_ASSET)
  await write(root, 'Raw/sources/src_01JABC/extracted/page-text.txt', RAW_EXTRACTED_TEXT)
  await write(root, 'Wiki/tags.yaml', tagsText)
  await write(root, 'Wiki/sources/ss_01JABC.md', document(summary, '\n# 来源摘要\n'))
  await write(root, 'Wiki/pages/kp_01JABC.md', existingText)
  await write(root, 'Wiki/pages/kp_01JXYZ.md', document(page('kp_01JXYZ') as unknown as Record<string, unknown>, '\n# 另一页\n'))
  return { root, page: { record: existing, content: existingText }, tagsText }
}

function tagChange(
  before: string | undefined,
  after: string,
  risk: 'key' | 'low' = 'low',
  id = 'chg_TAGS',
): ChangeBatchRecord['changes'][number] {
  return {
    id,
    action: 'tag_catalog_change',
    target_id: 'tags',
    risk,
    before_sha256: before === undefined ? null : fileSha256(before),
    after_sha256: fileSha256(after),
    reason: '更新标签目录',
  }
}

function batch(
  changes: ChangeBatchRecord['changes'],
  id = 'bt_01JTAGS',
  decisions?: ChangeBatchRecord['decisions'],
): ChangeBatchRecord {
  return {
    schema_version: 1,
    id,
    status: 'committed',
    kind: 'manual',
    schema_snapshot: currentSchemaSnapshot(),
    confidentiality: 'public',
    created_at: '2026-12-22T16:45:00+08:00',
    confirmed_at: '2026-12-22T16:50:00+08:00',
    changes,
    ...(decisions === undefined ? {} : { decisions }),
  }
}

async function failedIssues(promise: Promise<unknown>) {
  let failure: unknown
  try {
    await promise
  } catch (error) {
    failure = error
  }
  expect(failure).toBeInstanceOf(WikiStoreValidationError)
  return (failure as WikiStoreValidationError).issues
}

const ACTIVE_A = {
  id: 'tg_a',
  label: '创造性',
  aliases: ['创造性判断'],
  status: 'active' as const,
  created_at: '2026-12-22T10:00:00+08:00',
}
const ACTIVE_B = {
  id: 'tg_b',
  label: '新颖性',
  status: 'active' as const,
  created_at: '2026-12-22T10:05:00+08:00',
}
const MERGED_C = {
  id: 'tg_c',
  label: '创造性判断',
  status: 'merged' as const,
  merged_into: 'tg_a',
  merged_at: '2026-12-22T18:10:00+08:00',
}

function catalog(tags: TagCatalogRecord['tags']): string {
  return stringifyYaml({ schema_version: 1, tags })
}

describe('confirmed tag catalog batches', () => {
  it('creates tags.yaml from absence and writes a yaml immutable version', async () => {
    const root = await emptyRoot()
    const after = catalog([ACTIVE_A])
    const result = await commitWikiBatch(root, {
      batch: batch([tagChange(undefined, after)]),
      documents: [{ target_id: 'tags', content: after }],
    })

    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(after)
    expect(result.documents).toEqual([{
      target_id: 'tags',
      path: 'Wiki/tags.yaml',
      revision_id: revisionIdFor('tags', fileSha256(after)),
    }])
    expect(await readFile(join(root, '.dsh-ip-wiki/versions/tags', `${revisionIdFor('tags', fileSha256(after))}.yaml`), 'utf8'))
      .toBe(after)
    expect((await readWikiSnapshot(root)).tagCatalog.tags.map(tag => tag.id)).toEqual(['tg_a'])
  })

  it('commits a low-risk catalog edit with before and after versions', async () => {
    const root = await emptyRoot()
    const before = catalog([ACTIVE_A])
    const after = catalog([
      { ...ACTIVE_A, label: '创造性判断', aliases: ['创造性'] },
      ACTIVE_B,
    ])
    await write(root, 'Wiki/tags.yaml', before)

    const result = await commitWikiBatch(root, {
      batch: batch([tagChange(before, after)]),
      documents: [{ target_id: 'tags', content: after }],
    })

    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(after)
    expect(result.documents[0]).toMatchObject({
      target_id: 'tags',
      path: 'Wiki/tags.yaml',
      previous_revision_id: revisionIdFor('tags', fileSha256(before)),
    })
    expect(await readFile(join(root, '.dsh-ip-wiki/versions/tags', `${revisionIdFor('tags', fileSha256(before))}.yaml`), 'utf8'))
      .toBe(before)
    expect(await readFile(join(root, '.dsh-ip-wiki/versions/tags', `${revisionIdFor('tags', fileSha256(after))}.yaml`), 'utf8'))
      .toBe(after)
    expect((await readWikiSnapshot(root)).tagCatalog.tags.map(tag => tag.label)).toEqual(['创造性判断', '新颖性'])
  })

  it('requires a per-change decision when a tag catalog change is declared key', async () => {
    const root = await emptyRoot()
    const before = catalog([ACTIVE_A])
    const after = catalog([ACTIVE_A, ACTIVE_B])
    await write(root, 'Wiki/tags.yaml', before)
    const change = tagChange(before, after, 'key')
    const documents = [{ target_id: 'tags', content: after }]

    expect((await failedIssues(commitWikiBatch(root, { batch: batch([change]), documents }))).map(item => item.code))
      .toContain('key-change-not-decided')
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(before)

    await commitWikiBatch(root, {
      batch: batch([change], 'bt_01JTAGS', [{
        change_id: 'chg_TAGS',
        decision: 'accepted',
        decided_at: '2026-12-22T16:50:00+08:00',
      }]),
      documents,
    })
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(after)
  })

  it('rejects stale, mismatched, unchanged and malformed tag catalog after-images', async () => {
    const root = await emptyRoot()
    const before = catalog([ACTIVE_A])
    const after = catalog([ACTIVE_A, ACTIVE_B])
    await write(root, 'Wiki/tags.yaml', before)
    const attempt = (change: ChangeBatchRecord['changes'][number], content: string, id = 'bt_01JTAGS') =>
      failedIssues(commitWikiBatch(root, { batch: batch([change], id), documents: [{ target_id: 'tags', content }] }))

    const staleBefore = { ...tagChange(before, after), before_sha256: fileSha256('other') }
    expect((await attempt(staleBefore, after)).map(item => item.code)).toContain('before-hash-mismatch')

    const badAfter = { ...tagChange(before, after), after_sha256: fileSha256('other') }
    expect((await attempt(badAfter, after)).map(item => item.code)).toContain('after-hash-mismatch')

    expect((await attempt(tagChange(undefined, after), after)).map(item => item.code)).toContain('before-hash-mismatch')

    const noOp = { ...tagChange(before, before), after_sha256: fileSha256(before) }
    expect((await attempt(noOp, before)).map(item => item.code)).toContain('no-op-change')

    expect((await attempt(tagChange(before, after), 'schema_version: [bad')).map(item => item.code))
      .toContain('yaml-invalid')
    expect((await attempt({ ...tagChange(before, 'schema_version: 1\ntags: [bad]\n'), after_sha256: fileSha256('schema_version: 1\ntags: [bad]\n') }, 'schema_version: 1\ntags: [bad]\n')).map(item => item.code))
      .toContain('schema-invalid')

    const wrongAction = { ...tagChange(before, after), action: 'update' as const }
    expect((await attempt(wrongAction, after)).map(item => item.code)).toContain('action-mismatch')
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(before)

    const empty = await emptyRoot()
    const absentBefore = { ...tagChange(undefined, after), before_sha256: fileSha256(before) }
    expect((await failedIssues(commitWikiBatch(empty, {
      batch: batch([absentBefore]),
      documents: [{ target_id: 'tags', content: after }],
    }))).map(item => item.code)).toContain('before-hash-mismatch')
  })

  it('protects existing tag identities, creation times and merged targets', async () => {
    const root = await emptyRoot()
    const before = catalog([ACTIVE_A, ACTIVE_B, MERGED_C])
    await write(root, 'Wiki/tags.yaml', before)
    const commit = (tags: TagCatalogRecord['tags'], id: string) => commitWikiBatch(root, {
      batch: batch([tagChange(before, catalog(tags), 'low', 'chg_TAGS')], id),
      documents: [{ target_id: 'tags', content: catalog(tags) }],
    })

    const removed = await failedIssues(commit([ACTIVE_A, ACTIVE_B], 'bt_01JREMOVED'))
    expect(removed).toContainEqual(expect.objectContaining({ code: 'tag-catalog-invalid' }))
    expect(removed.map(item => item.message).join()).toContain('标签不能从目录中删除：tg_c')

    const recreatedAt = await failedIssues(commit([{ ...ACTIVE_A, created_at: '2026-12-23T10:00:00+08:00' }, ACTIVE_B, MERGED_C], 'bt_01JDATE'))
    expect(recreatedAt.map(item => item.message).join()).toContain('标签创建时间不可修改：tg_a')

    const retargeted = await failedIssues(commit([ACTIVE_A, ACTIVE_B, { ...MERGED_C, merged_into: 'tg_b' }], 'bt_01JRETARGET'))
    expect(retargeted.map(item => item.message).join()).toContain('已合并标签的合并目标不可直接修改')
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(before)

    const revived = [ACTIVE_A, ACTIVE_B, { id: 'tg_c', label: '创造性判断', status: 'active' as const, created_at: '2026-12-22T10:10:00+08:00' }]
    await commit(revived, 'bt_01JREVIVE')
    expect((await readWikiSnapshot(root)).tagCatalog.tags.find(tag => tag.id === 'tg_c')?.status).toBe('active')
  })

  it('keeps a tag merge atomic with page retagging and rejects the inconsistent half', async () => {
    const initial: StoredTagCatalog = {
      schema_version: 1,
      tags: [
        { ...ACTIVE_A, aliases: ['创造性判断'] },
        ACTIVE_B,
      ],
    }
    const { root, page: existing, tagsText } = await setupFullWiki(initial, [ACTIVE_A.id, ACTIVE_B.id])
    const mergedTags = catalog([
      { ...ACTIVE_A, aliases: ['创造性判断', '新颖性'] },
      {
        id: ACTIVE_B.id,
        label: ACTIVE_B.label,
        status: 'merged',
        merged_into: 'tg_a',
        merged_at: '2026-12-22T18:10:00+08:00',
      },
    ])
    const retagged = { ...existing.record, tags: ['tg_a'], updated_at: '2026-12-22T17:00:00+08:00' } as KnowledgePageRecord
    const retaggedText = document(retagged as unknown as Record<string, unknown>, '\n# 创造性判断\n\n当前正文。\n')
    const tagChangeItem = tagChange(tagsText, mergedTags, 'low', 'chg_TAGS')
    const pageChangeItem: ChangeBatchRecord['changes'][number] = {
      id: 'chg_PAGE',
      action: 'tag_change',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(retaggedText),
      reason: '合并标签后统一页面标签',
    }

    const half = await failedIssues(commitWikiBatch(root, {
      batch: batch([tagChangeItem], 'bt_01JHALF'),
      documents: [{ target_id: 'tags', content: mergedTags }],
    }))
    expect(half.map(item => item.code)).toContain('inactive-tag')
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsText)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)

    await commitWikiBatch(root, {
      batch: batch([pageChangeItem, tagChangeItem], 'bt_01JMERGE'),
      documents: [
        { target_id: existing.record.id, content: retaggedText },
        { target_id: 'tags', content: mergedTags },
      ],
    })
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(mergedTags)
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(retaggedText)
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.knowledgePages.find(item => item.id === 'kp_01JABC')?.tags).toEqual(['tg_a'])
    expect(snapshot.tagCatalog.tags.find(tag => tag.id === 'tg_b')?.status).toBe('merged')
  })

  it('rejects tag_catalog_change on page targets', async () => {
    const { root, page: existing } = await setupFullWiki({ schema_version: 1, tags: [{ ...ACTIVE_A, aliases: ['创造性判断'] }] }, [ACTIVE_A.id])
    const retitled = { ...existing.record, title: '错误动作', updated_at: '2026-12-22T17:00:00+08:00' } as KnowledgePageRecord
    const text = document(retitled as unknown as Record<string, unknown>, '\n# 创造性判断\n\n当前正文。\n')
    const change: ChangeBatchRecord['changes'][number] = {
      id: 'chg_PAGE',
      action: 'tag_catalog_change',
      target_id: existing.record.id,
      risk: 'low',
      before_sha256: fileSha256(existing.content),
      after_sha256: fileSha256(text),
      reason: '错误动作',
    }
    const issues = await failedIssues(commitWikiBatch(root, {
      batch: batch([change], 'bt_01JWRONGACTION'),
      documents: [{ target_id: existing.record.id, content: text }],
    }))
    expect(issues.map(item => item.code)).toContain('action-mismatch')
    expect(await readFile(join(root, 'Wiki/pages/kp_01JABC.md'), 'utf8')).toBe(existing.content)
  })
})
