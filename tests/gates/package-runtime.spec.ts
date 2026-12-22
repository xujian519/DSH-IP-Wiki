/**
 * Prove the built package can load its Schema and runtime dependencies after
 * packing. Source-tree tests cannot catch a Schema left out of `files`.
 */
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clientBundleProblems } from '../../tsdown.config'

const root = process.cwd()

/** Top-level paths copied into the throwaway build tree; heavy generated directories stay out. */
const SKIPPED_ENTRIES: ReadonlySet<string> = new Set(['node_modules', 'lib', 'coverage', '.git'])

function run(command: string, args: readonly string[], cwd = root, timeout = 30_000) {
  return spawnSync(command, [...args], { cwd, encoding: 'utf8', timeout })
}

describe('built Host package runtime', () => {
  it('loads its packaged Schema and YAML validator outside the source tree', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'dsh-ip-wiki-package-'))
    try {
      const copyRoot = join(temp, 'repo')
      await mkdir(copyRoot, { recursive: true })
      for (const name of await readdir(root)) {
        if (SKIPPED_ENTRIES.has(name)) continue
        await cp(join(root, name), join(copyRoot, name), { recursive: true })
      }
      await symlink(join(root, 'node_modules'), join(copyRoot, 'node_modules'), 'dir')
      // pnpm pack runs the prepare hook (lefthook), which expects a git work tree.
      const initialized = run('git', ['init'], copyRoot)
      expect(initialized.status, `${initialized.stdout}\n${initialized.stderr}`).toBe(0)
      const built = run('pnpm', ['run', 'build'], copyRoot)
      expect(built.status, `${built.stdout}\n${built.stderr}`).toBe(0)
      const clientBundle = await readFile(join(copyRoot, 'lib/client.js'), 'utf8')
      expect(clientBundleProblems(clientBundle)).toEqual([])
      const packed = run('pnpm', ['pack', '--pack-destination', temp], copyRoot)
      expect(packed.status, `${packed.stdout}\n${packed.stderr}`).toBe(0)
      const archive = (await readdir(temp)).find(name => name.endsWith('.tgz'))
      expect(archive).toBeDefined()
      if (archive === undefined) return

      const extracted = run('tar', ['-xzf', join(temp, archive), '-C', temp])
      expect(extracted.status, extracted.stderr).toBe(0)
      const packageDir = join(temp, 'package')
      const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8')) as {
        files: string[]
        dependencies: Record<string, string>
      }
      expect(manifest.files).toContain('schemas')
      for (const dependency of ['ajv', 'ajv-formats', 'yaml']) {
        expect(typeof manifest.dependencies[dependency], dependency).toBe('string')
      }
      expect((await readdir(join(packageDir, 'schemas')))).toContain('ip-wiki-records.v1.schema.json')

      await symlink(join(root, 'node_modules'), join(packageDir, 'node_modules'), 'dir')
      const smoke = join(temp, 'smoke.mjs')
      await writeFile(smoke, [
        "import { mkdir, writeFile } from 'node:fs/promises'",
        "import { join } from 'node:path'",
        "import { pathToFileURL } from 'node:url'",
        'const [packageDir, library] = process.argv.slice(2)',
        "const host = await import(pathToFileURL(join(packageDir, 'lib/index.js')).href)",
        "const schema = host.currentSchemaSnapshot()",
        "if (!/^sha256:[0-9a-f]{64}$/u.test(schema)) throw new Error('schema snapshot missing')",
        "await mkdir(join(library, 'Wiki'), { recursive: true })",
        "await writeFile(join(library, 'Wiki/tags.yaml'), 'schema_version: 1\\ntags: []\\n')",
        'await host.readWikiSnapshot(library)',
        'const batch = {',
        "  schema_version: 1, id: 'bt_PACKAGE', status: 'committed', kind: 'manual', schema_snapshot: schema,",
        "  confidentiality: 'public', created_at: '2026-12-22T16:00:00+08:00',",
        "  confirmed_at: '2026-12-22T16:01:00+08:00',",
        '  changes: [{',
        "    id: 'chg_PACKAGE', action: 'create', target_id: 'kp_PACKAGE', risk: 'key',",
        `    before_sha256: null, after_sha256: 'sha256:${'0'.repeat(64)}', reason: 'smoke',`,
        '  }],',
        '}',
        'let failure',
        'try { await host.commitWikiBatch(library, { batch, documents: [] }) } catch (error) { failure = error }',
        "if (failure?.issues?.some(issue => issue.code === 'key-change-not-decided') !== true) throw failure",
      ].join('\n'))

      const positive = run(process.execPath, [smoke, packageDir, join(temp, 'library')])
      expect(positive.status, `${positive.stdout}\n${positive.stderr}`).toBe(0)

      const damaged = join(temp, 'damaged')
      await cp(packageDir, damaged, { recursive: true })
      await rm(join(damaged, 'schemas/ip-wiki-records.v1.schema.json'))
      const negative = run(process.execPath, [smoke, damaged, join(temp, 'damaged-library')])
      expect(negative.status).not.toBe(0)
      expect(negative.stderr).toContain('ip-wiki-records.v1.schema.json')
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  }, 60_000)
})
