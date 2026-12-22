/**
 * Negative controls for the durable-record contract.
 *
 * The JSON Schema is the contract; this spec proves valid YAML shapes pass and
 * that removing evidence, locations, reasons, identities, or safety fields makes
 * validation fail. It does not claim that the new writer is implemented.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Ajv2020, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

type RecordDefinition = 'sourceManifest' | 'sourceSummary' | 'knowledgePage' | 'tagCatalog' | 'changeBatch'

interface SchemaDocument {
  readonly $id: string
  readonly $defs: Readonly<Record<RecordDefinition, unknown>>
}

interface EvidenceFixture {
  id: string
  source_id: string
  role: string
  quote: string
  quote_sha256: string
  locator: Record<string, unknown>
}

interface RelationFixture {
  id: string
  type: string
  target_id: string
  rationale?: string
  evidence_refs?: string[]
  state?: string
}

interface KnowledgePageFixture {
  schema_version: number
  id: string
  record_type: string
  title: string
  status: string
  confidentiality: string
  scope: Record<string, unknown>
  tags: string[]
  evidence: EvidenceFixture[]
  relations?: RelationFixture[]
  [key: string]: unknown
}

interface SourceManifestFixture {
  origin: Record<string, unknown>
  files: Array<Record<string, unknown>>
  [key: string]: unknown
}

interface SourceSummaryFixture {
  source_id?: string
  evidence: EvidenceFixture[]
  [key: string]: unknown
}

interface TagCatalogFixture {
  tags: Array<Record<string, unknown>>
}

interface ChangeBatchFixture {
  status: string
  confirmed_at?: string
  schema_snapshot?: string
  changes: Array<Record<string, unknown>>
}

const root = process.cwd()
const schema = JSON.parse(readFileSync(join(root, 'schemas/ip-wiki-records.v1.schema.json'), 'utf8')) as SchemaDocument
const ajv = new Ajv2020({ allErrors: true, strict: true })
addFormats(ajv)
ajv.addSchema(schema)

const validators: Record<RecordDefinition, ValidateFunction> = {
  sourceManifest: ajv.compile({ $ref: `${schema.$id}#/$defs/sourceManifest` }),
  sourceSummary: ajv.compile({ $ref: `${schema.$id}#/$defs/sourceSummary` }),
  knowledgePage: ajv.compile({ $ref: `${schema.$id}#/$defs/knowledgePage` }),
  tagCatalog: ajv.compile({ $ref: `${schema.$id}#/$defs/tagCatalog` }),
  changeBatch: ajv.compile({ $ref: `${schema.$id}#/$defs/changeBatch` }),
}

function loadFixture<T>(name: string): T {
  const text = readFileSync(join(root, 'tests/fixtures/data-model', name), 'utf8')
  return parseYaml(text) as T
}

function failureKeys(validate: ValidateFunction): string[] {
  return (validate.errors ?? []).map((error: ErrorObject) => {
    const missing = typeof error.params['missingProperty'] === 'string' ? error.params['missingProperty'] : ''
    const additional = typeof error.params['additionalProperty'] === 'string' ? error.params['additionalProperty'] : ''
    const path = error.instancePath === '' ? '/' : error.instancePath
    return `${path}|${error.keyword}|${missing || additional}`
  })
}

function expectRejected(definition: RecordDefinition, value: unknown, expected: string): void {
  const validate = validators[definition]
  expect(validate(value), 'the mutated record must fail').toBe(false)
  expect(failureKeys(validate)).toContain(expected)
}

describe('durable record schema v1', () => {
  const cases: ReadonlyArray<readonly [RecordDefinition, string]> = [
    ['sourceManifest', 'source-manifest.yaml'],
    ['sourceSummary', 'source-summary.yaml'],
    ['knowledgePage', 'knowledge-page.yaml'],
    ['tagCatalog', 'tag-catalog.yaml'],
    ['changeBatch', 'change-batch.yaml'],
  ]

  for (const [definition, fixture] of cases) {
    it(`accepts the complete ${definition} example`, () => {
      const validate = validators[definition]
      const value = loadFixture<unknown>(fixture)
      expect(validate(value), failureKeys(validate).join(', ')).toBe(true)
    })
  }

  it('compiles every named durable-record definition under strict mode', () => {
    expect(Object.keys(validators).sort()).toEqual(['changeBatch', 'knowledgePage', 'sourceManifest', 'sourceSummary', 'tagCatalog'])
  })

  it('rejects a knowledge page with no evidence', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    Reflect.deleteProperty(page, 'evidence')
    expectRejected('knowledgePage', page, '/|required|evidence')
  })

  it('rejects an empty evidence list even when the status claims availability', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    page.evidence = []
    expectRejected('knowledgePage', page, '/evidence|minItems|')
  })

  it('allows an empty evidence list only for draft records', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    page.status = 'draft'
    page.evidence = []
    expect(validators['knowledgePage'](page), failureKeys(validators['knowledgePage']).join(', ')).toBe(true)

    const summary = loadFixture<SourceSummaryFixture>('source-summary.yaml')
    summary['status'] = 'draft'
    summary.evidence = []
    expect(validators['sourceSummary'](summary), failureKeys(validators['sourceSummary']).join(', ')).toBe(true)
  })

  it('rejects evidence without any location', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    const first = page.evidence[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first.locator = {}
    expectRejected('knowledgePage', page, '/evidence/0/locator|anyOf|')
  })

  it('rejects a char range with only one endpoint', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    const first = page.evidence[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first.locator = { end_char: 30 }
    expectRejected('knowledgePage', page, '/evidence/0/locator|anyOf|')
  })

  it('rejects unknown confidentiality levels', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    page.confidentiality = 'secret-enough'
    expectRejected('knowledgePage', page, '/confidentiality|enum|')
  })

  it('rejects an invalid tag identity', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    page.tags = ['creative']
    expectRejected('knowledgePage', page, '/tags/0|pattern|')
  })

  it('rejects a malformed evidence hash', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    const first = page.evidence[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first.quote_sha256 = 'sha256:not-a-hash'
    expectRejected('knowledgePage', page, '/evidence/0/quote_sha256|pattern|')
  })

  it('rejects a conflict relation without an open/resolved state', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    const first = page.relations?.[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first.type = 'contradicts'
    delete first.state
    expectRejected('knowledgePage', page, '/relations/0|required|state')
  })

  it('rejects a limiting relation with neither rationale nor evidence', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    const first = page.relations?.[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    delete first.rationale
    delete first.evidence_refs
    expectRejected('knowledgePage', page, '/relations/0|anyOf|')
  })

  it('allows a related link without rationale or evidence', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    const first = page.relations?.[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first.type = 'related'
    delete first.rationale
    delete first.evidence_refs
    const validate = validators.knowledgePage
    expect(validate(page), failureKeys(validate).join(', ')).toBe(true)
  })

  it('rejects legacy confidence from the durable knowledge page', () => {
    const page = loadFixture<KnowledgePageFixture>('knowledge-page.yaml')
    page.confidence = 0.92
    expectRejected('knowledgePage', page, '/|additionalProperties|confidence')
  })

  it('rejects an absolute raw-file path', () => {
    const source = loadFixture<SourceManifestFixture>('source-manifest.yaml')
    const first = source.files[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first.path = '/Users/private/source.pdf'
    expectRejected('sourceManifest', source, '/files/0/path|pattern|')
  })

  it('rejects a raw-file path containing a parent traversal', () => {
    const source = loadFixture<SourceManifestFixture>('source-manifest.yaml')
    const first = source.files[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    for (const bad of [
      'sources/src_01JABC/../../secret.pdf',
      'sources\\..\\..\\secret.pdf',
      '..\\..\\secret.pdf',
      'C:\\Users\\private\\source.pdf',
    ]) {
      first.path = bad
      expectRejected('sourceManifest', source, '/files/0/path|pattern|')
    }
  })

  it('requires the supplied filename for file-origin material', () => {
    const source = loadFixture<SourceManifestFixture>('source-manifest.yaml')
    delete source.origin['supplied_name']
    expectRejected('sourceManifest', source, '/origin|required|supplied_name')
  })

  it('requires a source link for a source keyed to a URL', () => {
    const source = loadFixture<SourceManifestFixture>('source-manifest.yaml')
    source.origin = { kind: 'url' }
    expectRejected('sourceManifest', source, '/origin|required|url')
  })

  it('allows pasted clip material without a source link', () => {
    const source = loadFixture<SourceManifestFixture>('source-manifest.yaml')
    source.origin = { kind: 'clip' }
    expect(validators['sourceManifest'](source), failureKeys(validators['sourceManifest']).join(', ')).toBe(true)
  })

  it('rejects a source summary without its source identity', () => {
    const summary = loadFixture<SourceSummaryFixture>('source-summary.yaml')
    delete summary.source_id
    expectRejected('sourceSummary', summary, '/|required|source_id')
  })

  it('requires creation time on an active tag', () => {
    const catalog = loadFixture<TagCatalogFixture>('tag-catalog.yaml')
    const first = catalog.tags[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    delete first['created_at']
    expectRejected('tagCatalog', catalog, '/tags/0|required|created_at')
  })

  it('requires a merge target on a merged tag', () => {
    const catalog = loadFixture<TagCatalogFixture>('tag-catalog.yaml')
    const second = catalog.tags[1]
    expect(second).toBeDefined()
    if (second === undefined) return
    delete second['merged_into']
    expectRejected('tagCatalog', catalog, '/tags/1|required|merged_into')
  })

  it('requires confirmation time on a committed batch', () => {
    const batch = loadFixture<ChangeBatchFixture>('change-batch.yaml')
    delete batch.confirmed_at
    expectRejected('changeBatch', batch, '/|required|confirmed_at')
  })

  it('requires the schema snapshot to be an exact file SHA-256', () => {
    const batch = loadFixture<ChangeBatchFixture>('change-batch.yaml')
    batch.schema_snapshot = 'schema-v1'
    expectRejected('changeBatch', batch, '/schema_snapshot|pattern|')
  })

  it('rejects an unknown change risk instead of silently treating it as low risk', () => {
    const batch = loadFixture<ChangeBatchFixture>('change-batch.yaml')
    const first = batch.changes[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first['risk'] = 'probably-fine'
    expectRejected('changeBatch', batch, '/changes/0/risk|enum|')
  })

  it('accepts a tag catalog change targeting the tags record identity', () => {
    const batch = loadFixture<ChangeBatchFixture>('change-batch.yaml')
    batch.changes = [{
      id: 'chg_01JTAGS',
      action: 'tag_catalog_change',
      target_id: 'tags',
      risk: 'low',
      before_sha256: null,
      after_sha256: `sha256:${'a'.repeat(64)}`,
      reason: '合并标签',
    }]
    const validate = validators.changeBatch
    expect(validate(batch), failureKeys(validate).join(', ')).toBe(true)
  })

  it('rejects a batch change targeting a file path instead of a record identity', () => {
    const batch = loadFixture<ChangeBatchFixture>('change-batch.yaml')
    const first = batch.changes[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    first['target_id'] = 'Wiki/tags.yaml'
    expectRejected('changeBatch', batch, '/changes/0/target_id|pattern|')
  })
})
