/**
 * Extract a read-only migration inventory and raw archive from legacy workbench databases.
 *
 * Usage with any TypeScript runner from this package:
 *
 * ```sh
 * tsx scripts/legacy-migration.ts \
 *   --database patent-workbench=/path/to/patent-workbench.db \
 *   --database workbench=/path/to/workbench.db \
 *   --out /tmp/ip-wiki-migration
 * ```
 *
 * Source databases stay read-only. The output directory receives `inventory.json`,
 * `manifest.json` and the separate JSONL streams under `archive/`. With `--library`
 * the same inventory and its separate draft/recall/task-memory archive streams are
 * also imported into that library's hidden migration directory so the review panel
 * can read them; no entry is promoted or approved during import. With
 * `--library <root> --export-archive <output-dir>` the verified archive files
 * already stored in that library are copied out again without opening any source
 * database.
 * @module dsh-ip-wiki/scripts/legacy-migration
 */
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  LEGACY_ARCHIVE_STREAM_FILES,
  scanLegacyMigration,
  writeLegacyMigrationArchive,
  type LegacyCardLibrary,
  type LegacyMigrationDatabase,
} from '../src/host/legacy-migration'
import {
  exportLegacyMigrationArchive,
  importLegacyMigrationArchive,
  importLegacyMigrationInventory,
} from '../src/host/wiki-migration'

type CliArgs =
  | {
    readonly mode: 'scan'
    readonly databases: readonly LegacyMigrationDatabase[]
    readonly cardLibraries: readonly LegacyCardLibrary[]
    readonly outDir: string
    readonly libraryRoot: string | undefined
  }
  | {
    readonly mode: 'export'
    readonly libraryRoot: string
    readonly exportArchiveDir: string
  }

const USAGE = [
  '用法：legacy-migration.ts [--database <名称>=<SQLite路径> ...] [--card-library <名称>=<卡片库根> ...] --out <输出目录> [--library <IP-wiki库根>] [--force]',
  '      legacy-migration.ts --library <IP-wiki库根> --export-archive <归档导出目录> [--force]',
  '示例：tsx scripts/legacy-migration.ts --database patent-workbench=/path/a.db --database workbench=/path/b.db --card-library card-library=/path/to/card-library --out /tmp/ip-wiki-migration --library /path/to/ip-wiki',
  '      tsx scripts/legacy-migration.ts --library /path/to/ip-wiki --export-archive /tmp/ip-wiki-archive',
].join('\n')

function within(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function assertOutputDir(
  outDir: string,
  protectedRoots: readonly string[],
  targets: readonly string[],
  force: boolean,
): void {
  for (const root of protectedRoots) {
    if (within(root, outDir)) throw new Error(`输出目录不能位于来源或库根内部：${outDir}`)
  }
  if (force) return
  const existing = targets.filter(target => existsSync(join(outDir, target)))
  if (existing.length > 0) {
    throw new Error(`输出目录已有目标文件（${existing.join('、')}），如需覆盖请加 --force`)
  }
}

function parseNamedArgument(flag: string, value: string): { readonly name: string; readonly target: string } {
  const separator = value.indexOf('=')
  if (separator <= 0 || separator === value.length - 1) {
    throw new Error(`${flag} 需要 name=path，收到 ${JSON.stringify(value)}`)
  }
  return { name: value.slice(0, separator), target: value.slice(separator + 1) }
}

function parseArgs(argv: readonly string[]): CliArgs {
  const databases: LegacyMigrationDatabase[] = []
  const cardLibraries: LegacyCardLibrary[] = []
  let outDir: string | undefined
  let libraryRoot: string | undefined
  let exportArchiveDir: string | undefined
  let force = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--force') {
      force = true
      continue
    }
    if (arg === '--database') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--database 缺少参数')
      const parsed = parseNamedArgument('--database', value)
      databases.push({ name: parsed.name, path: parsed.target })
      index += 1
    } else if (arg === '--card-library') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--card-library 缺少参数')
      const parsed = parseNamedArgument('--card-library', value)
      cardLibraries.push({ name: parsed.name, root: parsed.target })
      index += 1
    } else if (arg === '--out') {
      const value = argv[index + 1]
      if (value === undefined || value.trim() === '') throw new Error('--out 缺少目录')
      outDir = value
      index += 1
    } else if (arg === '--library') {
      const value = argv[index + 1]
      if (value === undefined || value.trim() === '') throw new Error('--library 缺少库根')
      libraryRoot = value
      index += 1
    } else if (arg === '--export-archive') {
      const value = argv[index + 1]
      if (value === undefined || value.trim() === '') throw new Error('--export-archive 缺少目录')
      exportArchiveDir = value
      index += 1
    } else {
      throw new Error(`未知参数：${String(arg)}`)
    }
  }
  if (exportArchiveDir !== undefined) {
    if (databases.length > 0 || cardLibraries.length > 0 || outDir !== undefined) {
      throw new Error('导出归档模式只接受 --library 与 --export-archive')
    }
    if (libraryRoot === undefined) throw new Error('导出归档需要 --library <IP-wiki库根>')
    assertOutputDir(
      exportArchiveDir,
      [libraryRoot],
      [
        'manifest.json',
        LEGACY_ARCHIVE_STREAM_FILES.drafts,
        LEGACY_ARCHIVE_STREAM_FILES.recallLogs,
        LEGACY_ARCHIVE_STREAM_FILES.taskMemories,
      ],
      force,
    )
    return { mode: 'export', libraryRoot, exportArchiveDir }
  }
  if (databases.length === 0 && cardLibraries.length === 0) {
    throw new Error('至少需要一个 --database name=path 或 --card-library name=root')
  }
  if (outDir === undefined) throw new Error('缺少 --out <目录>')
  assertOutputDir(
    outDir,
    [
      ...databases.map(database => dirname(resolve(database.path))),
      ...cardLibraries.map(library => library.root),
      ...(libraryRoot === undefined ? [] : [libraryRoot]),
    ],
    [
      'inventory.json',
      'manifest.json',
      `archive/${LEGACY_ARCHIVE_STREAM_FILES.drafts}`,
      `archive/${LEGACY_ARCHIVE_STREAM_FILES.recallLogs}`,
      `archive/${LEGACY_ARCHIVE_STREAM_FILES.taskMemories}`,
    ],
    force,
  )
  return { mode: 'scan', databases, cardLibraries, outDir, libraryRoot }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.mode === 'export') {
    const exported = await exportLegacyMigrationArchive(args.libraryRoot, args.exportArchiveDir)
    process.stdout.write(`${JSON.stringify({ library_archive_export: exported }, null, 2)}\n`)
    return
  }
  const scan = scanLegacyMigration({ databases: args.databases, cardLibraries: args.cardLibraries })
  const manifest = await writeLegacyMigrationArchive(scan, args.outDir)
  if (args.libraryRoot === undefined) {
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`)
    return
  }
  const imported = await importLegacyMigrationInventory(args.libraryRoot, scan.inventory)
  const archiveImported = await importLegacyMigrationArchive(args.libraryRoot, scan.archive)
  process.stdout.write(`${JSON.stringify({
    ...manifest,
    library_import: imported,
    library_archive_import: archiveImported,
  }, null, 2)}\n`)
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${message}\n${USAGE}\n`)
  process.exitCode = 1
})
