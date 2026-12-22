/**
 * Negative control for the coverage gate.
 *
 * The threshold is only a gate while it stays at every file and every metric:
 * a narrowed `include` or a lowered number turns it into decoration, so the spec
 * loads the real configuration object and asserts the command that runs it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import vitestConfig from '../../vitest.config'

/** Project root the gate runs from. */
const root = process.cwd()

/** The package manifest, as written. */
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}

interface CoverageCandidate {
  readonly test?: {
    readonly coverage?: {
      readonly include?: readonly string[]
      readonly thresholds?: Readonly<Record<string, unknown>>
    }
  }
}

/** Report every deviation from the full per-file coverage contract. */
function coverageProblems(candidate: CoverageCandidate): string[] {
  const problems: string[] = []
  const coverage = candidate.test?.coverage
  const thresholds = coverage?.thresholds
  if (thresholds?.['perFile'] !== true) problems.push('perFile')
  for (const metric of ['lines', 'statements', 'branches', 'functions']) {
    if (thresholds?.[metric] !== 100) problems.push(metric)
  }
  const expected = ['src/**/*.ts', 'src/**/*.tsx']
  if (JSON.stringify(coverage?.include) !== JSON.stringify(expected)) problems.push('include')
  return problems
}

describe('the coverage gate', () => {
  it('applies every threshold to every source file', () => {
    expect(coverageProblems(vitestConfig as CoverageCandidate)).toEqual([])
  })

  it('rejects a narrowed include or a lowered threshold', () => {
    const mutated: CoverageCandidate = {
      test: {
        coverage: {
          include: ['src/index.ts'],
          thresholds: { perFile: false, lines: 99, statements: 100, branches: 100, functions: 100 },
        },
      },
    }
    expect(coverageProblems(mutated)).toEqual(['perFile', 'lines', 'include'])
  })

  it('runs the three gates from one command', () => {
    expect(manifest.scripts['check']).toBe('pnpm run typecheck && pnpm run lint && pnpm run test:coverage')
  })
})
