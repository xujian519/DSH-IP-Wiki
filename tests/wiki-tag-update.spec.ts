/**
 * Tag update proposals: edit one active tag's display label and aliases in a
 * pending tags.yaml after-image without retagging pages or merging tags.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { TagCatalogRecord } from '../src/host/data-model'
import { fileSha256 } from '../src/host/record-runtime'
import {
  WikiStoreValidationError,
  confirmWikiProposal,
  createTagUpdateProposal,
  listWikiProposals,
  readWikiSnapshot,
} from '../src/host/wiki-store'

const CREATED = '2026-12-22T19:00:00+08:00'
const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

const CATALOG: TagCatalogRecord = {
  schema_version: 1,
  tags: [
    { id: 'tg_a', label: '创造性', aliases: ['旧创造', '创造性判断'], status: 'active', created_at: '2026-12-22T10:00:00+08:00' },
    { id: 'tg_b', label: '新颖性', status: 'active', created_at: '2026-12-22T10:05:00+08:00' },
    { id: 'tg_old', label: '历史创造性', status: 'merged', merged_into: 'tg_a', merged_at: '2026-12-22T09:00:00+08:00' },
  ],
}

async function setupWiki(): Promise<{ root: string; tagsText: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-tag-update-'))
  temporaryRoots.push(root)
  const tagsText = stringifyYaml(CATALOG)
  await write(root, 'Wiki/tags.yaml', tagsText)
  return { root, tagsText }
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

describe('tag update proposals', () => {
  it('edits an active tag label and aliases in a pending catalog-only proposal', async () => {
    const { root, tagsText } = await setupWiki()

    const proposal = await createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: ' 创造性新版 ',
      aliases: [' 旧创造 ', '明确认同名'],
      created_at: CREATED,
    })

    expect(proposal.batch).toMatchObject({
      status: 'pending',
      kind: 'manual',
      confidentiality: 'public',
      created_at: CREATED,
    })
    expect(proposal.batch.changes).toHaveLength(1)
    expect(proposal.batch.changes[0]).toMatchObject({
      action: 'tag_catalog_change',
      target_id: 'tags',
      risk: 'low',
      before_sha256: fileSha256(tagsText),
      reason: '更新标签「创造性」为「创造性新版」并修改别名',
    })
    expect(proposal.batch.changes[0]?.after_sha256).toBe(fileSha256(proposal.documents[0]?.content ?? ''))
    expect(proposal.documents.map(item => item.target_id)).toEqual(['tags'])
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsText)

    const catalog = parseYaml(proposal.documents[0]?.content ?? '') as TagCatalogRecord
    expect(catalog.tags[0]).toEqual({
      id: 'tg_a',
      label: '创造性新版',
      aliases: ['旧创造', '明确认同名'],
      status: 'active',
      created_at: '2026-12-22T10:00:00+08:00',
    })
    expect(catalog.tags.slice(1)).toEqual(CATALOG.tags.slice(1))

    await confirmWikiProposal(root, proposal.batch.id, { confirmed_at: CREATED })
    const snapshot = await readWikiSnapshot(root)
    expect(snapshot.tagCatalog).toEqual(catalog)
    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(stringifyYaml(catalog))
  })

  it('supports label-only, alias-only and cleared aliases with a default timestamp', async () => {
    const { root } = await setupWiki()

    const renamed = await createTagUpdateProposal(root, {
      tag_id: 'tg_b',
      label: '新颖性判断',
      aliases: [],
    })
    expect(renamed.batch.created_at).toEqual(expect.any(String))
    expect(Number.isNaN(Date.parse(renamed.batch.created_at))).toBe(false)
    expect(renamed.batch.changes[0]?.reason).toBe('更新标签「新颖性」为「新颖性判断」')
    await confirmWikiProposal(root, renamed.batch.id, { confirmed_at: CREATED })

    const aliased = await createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: '创造性',
      aliases: ['旧创造'],
      created_at: CREATED,
    })
    expect(aliased.batch.changes[0]?.reason).toBe('更新标签「创造性」的别名')
    await confirmWikiProposal(root, aliased.batch.id, { confirmed_at: CREATED })
    expect((parseYaml(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')) as TagCatalogRecord).tags[0]?.aliases)
      .toEqual(['旧创造'])

    const cleared = await createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: '创造性',
      aliases: [],
      created_at: CREATED,
    })
    const nextCatalog = parseYaml(cleared.documents[0]?.content ?? '') as TagCatalogRecord
    expect(nextCatalog.tags[0]).toEqual({
      id: 'tg_a',
      label: '创造性',
      status: 'active',
      created_at: '2026-12-22T10:00:00+08:00',
    })
    expect('aliases' in (nextCatalog.tags[0] ?? {})).toBe(false)
    await confirmWikiProposal(root, cleared.batch.id, { confirmed_at: CREATED })
    expect((await readWikiSnapshot(root)).tagCatalog).toEqual(nextCatalog)
  })

  it('rejects missing or merged tags, blank or conflicting names, invalid aliases and no-ops', async () => {
    const { root, tagsText } = await setupWiki()

    const missing = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_missing',
      label: '新名称',
      aliases: [],
    }))
    expect(missing).toContainEqual(expect.objectContaining({ code: 'tag-update-invalid', path: 'tag_id' }))

    const merged = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_old',
      label: '新名称',
      aliases: [],
    }))
    expect(merged.map(item => item.message).join()).toContain('标签不是活动状态')

    const blankLabel = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: '   ',
      aliases: [],
    }))
    expect(blankLabel).toContainEqual(expect.objectContaining({ code: 'tag-update-invalid', path: 'label' }))

    const duplicateLabel = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: ' 新颖性 ',
      aliases: [],
    }))
    expect(duplicateLabel.map(item => item.message).join()).toContain('活动标签名称已存在：新颖性')

    const blankAlias = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: '创造性',
      aliases: ['旧创造', ' '],
    }))
    expect(blankAlias.map(item => item.message).join()).toContain('别名不能为空')

    const aliasEqualsLabel = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: '创造性',
      aliases: [' 创造性 '],
    }))
    expect(aliasEqualsLabel.map(item => item.message).join()).toContain('别名不能与标签名称相同')

    const duplicateAlias = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: '创造性',
      aliases: ['旧创造', ' 旧创造 '],
    }))
    expect(duplicateAlias.map(item => item.message).join()).toContain('别名重复')

    const noOp = await failedIssues(createTagUpdateProposal(root, {
      tag_id: 'tg_a',
      label: ' 创造性 ',
      aliases: ['旧创造', '创造性判断'],
    }))
    expect(noOp.map(item => item.message).join()).toContain('标签名称与别名均未修改')

    expect(await readFile(join(root, 'Wiki/tags.yaml'), 'utf8')).toBe(tagsText)
    expect(await listWikiProposals(root)).toEqual([])
  })
})
