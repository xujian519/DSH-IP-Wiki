/**
 * A staged commit marker that changes between staging and publication is refused;
 * the published pages roll back with it.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import { quoteSha256, type ChangeBatchRecord } from '../src/host/data-model'
import { currentSchemaSnapshot, fileSha256 } from '../src/host/record-runtime'
import { commitWikiBatch } from '../src/host/wiki-store'

const control = vi.hoisted(() => ({ tamperStagedCommit: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (path: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) => {
      const target = typeof path === 'string' ? path : ''
      if (control.tamperStagedCommit && target.endsWith('/staged/batch.json')) {
        return Buffer.from('tampered staged commit marker')
      }
      return options === undefined ? actual.readFile(path) : actual.readFile(path, options)
    }) as typeof actual.readFile,
  }
})

const roots: string[] = []

afterEach(async () => {
  control.tamperStagedCommit = false
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

describe('staged commit marker verification', () => {
  it('rolls back when the staged batch marker changes before publication', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-staged-commit-'))
    roots.push(root)
    const quote = '判断要求保护的技术方案是否显而易见。'
    const manifest = {
      schema_version: 1,
      id: 'src_01JABC',
      source_type: 'note',
      title: '来源样本',
      captured_at: '2026-12-22T16:30:00+08:00',
      confidentiality: 'public',
      origin: { kind: 'file', supplied_name: 'sample.md' },
      files: [{
        asset_id: 'as_01JABC',
        path: 'sources/src_01JABC/assets/sample.md',
        media_type: 'text/markdown',
        bytes: 1,
        sha256: `sha256:${'0'.repeat(64)}`,
      }],
    }
    const page = {
      schema_version: 1,
      id: 'kp_01JNEW',
      record_type: 'knowledge_page',
      title: '新页',
      status: 'draft',
      confidentiality: 'public',
      scope: { jurisdictions: [], procedures: [] },
      evidence: [{
        id: 'ev_01JABC',
        source_id: 'src_01JABC',
        role: 'supports',
        quote,
        quote_sha256: quoteSha256(quote),
        locator: { page: 1 },
      }],
      created_at: '2026-12-22T16:35:00+08:00',
      updated_at: '2026-12-22T16:50:00+08:00',
    }
    const content = `---\n${stringifyYaml(page)}---\n\n# 新页\n`
    await write(root, 'Raw/sources/src_01JABC/source.yaml', stringifyYaml(manifest))
    const batch: ChangeBatchRecord = {
      schema_version: 1,
      id: 'bt_TAMPER',
      status: 'committed',
      kind: 'manual',
      schema_snapshot: currentSchemaSnapshot(),
      confidentiality: 'public',
      created_at: '2026-12-22T16:45:00+08:00',
      confirmed_at: '2026-12-22T16:50:00+08:00',
      changes: [{
        id: 'chg_NEW',
        action: 'create',
        target_id: 'kp_01JNEW',
        risk: 'key',
        before_sha256: null,
        after_sha256: fileSha256(content),
        reason: '测试暂存标记被篡改',
      }],
      decisions: [{
        change_id: 'chg_NEW',
        decision: 'accepted',
        decided_at: '2026-12-22T16:50:00+08:00',
      }],
    }

    control.tamperStagedCommit = true
    await expect(commitWikiBatch(root, {
      batch,
      documents: [{ target_id: 'kp_01JNEW', content }],
    })).rejects.toMatchObject({
      issues: [expect.objectContaining({
        code: 'recovery-conflict',
        path: '.dsh-ip-wiki/transactions/bt_TAMPER/staged/batch.json',
      })],
    })

    await expect(readFile(join(root, 'Wiki/pages/kp_01JNEW.md'))).rejects.toThrow()
    await expect(readFile(join(root, '.dsh-ip-wiki/batches/bt_TAMPER.json'))).rejects.toThrow()
    await expect(readFile(join(root, '.dsh-ip-wiki/transactions/bt_TAMPER/journal.json'))).rejects.toThrow()
  })
})
