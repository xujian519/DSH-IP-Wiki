/**
 * Cross-record checks for the v1 durable model.
 *
 * JSON Schema owns one-record shape. This spec owns facts that only exist when
 * records are considered together: targets exist, hashes match their quote,
 * tags are active, confidentiality flows from evidence, and supersession agrees
 * from both sides.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  canonicalQuote,
  quoteSha256,
  validateModelSnapshot,
  type DataModelIssue,
  type DataModelIssueCode,
  type KnowledgePageRecord,
  type ModelSnapshot,
  type SourceManifestRecord,
  type SourceSummaryRecord,
  type TagCatalogRecord,
} from '../src/host/data-model'

const root = process.cwd()

function loadFixture<T>(name: string): T {
  return parseYaml(readFileSync(join(root, 'tests/fixtures/data-model', name), 'utf8')) as T
}

function knowledgePage(id = 'kp_01JABC'): KnowledgePageRecord {
  const page = loadFixture<KnowledgePageRecord>('knowledge-page.yaml')
  page.id = id
  return page
}

function targetPage(): KnowledgePageRecord {
  const page = knowledgePage('kp_01JXYZ')
  page.title = '技术启示的认定'
  page.tags = []
  page.relations = []
  return page
}

function snapshot(): ModelSnapshot {
  return {
    sourceManifests: [loadFixture<SourceManifestRecord>('source-manifest.yaml')],
    sourceSummaries: [loadFixture<SourceSummaryRecord>('source-summary.yaml')],
    knowledgePages: [knowledgePage(), targetPage()],
    tagCatalog: loadFixture<TagCatalogRecord>('tag-catalog.yaml'),
  }
}

function find(snapshotValue: ModelSnapshot, code: DataModelIssueCode, recordId: string, path: string): DataModelIssue | undefined {
  return validateModelSnapshot(snapshotValue).find((issue) => issue.code === code && issue.recordId === recordId && issue.path === path)
}

describe('the cross-record data-model validator', () => {
  it('accepts a complete, internally consistent snapshot', () => {
    expect(validateModelSnapshot(snapshot())).toEqual([])
  })

  it('canonicalizes newlines, Unicode and whitespace before hashing a quote', () => {
    expect(canonicalQuote('\uFEFF  第一行\r\n\t第二行　 文字  ')).toBe('第一行 第二行 文字')
    expect(quoteSha256('  第一行\r\n第二行  ')).toBe(quoteSha256('第一行\r第二行'))
  })

  it('rejects duplicate record identities across durable entity types', () => {
    const value = snapshot()
    const source = value.sourceManifests[0]
    expect(source).toBeDefined()
    if (source === undefined) return
    source.id = 'kp_01JABC'
    expect(find(value, 'duplicate-record-id', 'kp_01JABC', 'id')).toBeDefined()
  })

  it('rejects duplicate tag identities', () => {
    const value = snapshot()
    const first = value.tagCatalog.tags[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    value.tagCatalog.tags.push(structuredClone(first))
    expect(find(value, 'duplicate-tag-id', first.id, `tags[${value.tagCatalog.tags.length - 1}].id`)).toBeDefined()
  })

  it('rejects active tag labels that differ only by space or case', () => {
    const value = snapshot()
    value.tagCatalog.tags.push({ id: 'tg_duplicate', label: ' 创造性 ', aliases: [], status: 'active', created_at: '2026-12-22T10:00:00+08:00' })
    expect(find(value, 'duplicate-tag-label', 'tg_duplicate', `tags[${value.tagCatalog.tags.length - 1}].label`)).toBeDefined()
  })

  it('rejects a merge target that does not exist', () => {
    const value = snapshot()
    const merged = value.tagCatalog.tags.find((tag) => tag.status === 'merged')
    expect(merged).toBeDefined()
    if (merged === undefined || merged.status !== 'merged') return
    merged.merged_into = 'tg_missing'
    expect(find(value, 'invalid-tag-merge', merged.id, `tags[1].merged_into`)).toBeDefined()
  })

  it('rejects a merge target that is itself merged', () => {
    const value = snapshot()
    value.tagCatalog.tags.push({ id: 'tg_chain', label: '链式合并', status: 'merged', merged_into: 'tg_oldcreative', merged_at: '2026-12-22T18:10:00+08:00' })
    expect(find(value, 'invalid-tag-merge', 'tg_chain', `tags[${value.tagCatalog.tags.length - 1}].merged_into`)).toBeDefined()
  })

  it('rejects a page that references a missing tag', () => {
    const value = snapshot()
    value.knowledgePages[0]?.tags?.push('tg_missing')
    expect(find(value, 'unknown-tag', 'kp_01JABC', 'tags[1]')).toBeDefined()
  })

  it('rejects a page that references a merged tag instead of its active identity', () => {
    const value = snapshot()
    if (value.knowledgePages[0] !== undefined) value.knowledgePages[0].tags = ['tg_oldcreative']
    expect(find(value, 'inactive-tag', 'kp_01JABC', 'tags[0]')).toBeDefined()
  })

  it('accepts a source that declares a real earlier version', () => {
    const value = snapshot()
    const earlier = structuredClone(value.sourceManifests[0])
    expect(earlier).toBeDefined()
    if (earlier === undefined) return
    earlier.id = 'src_OLD'
    delete earlier.version_of
    const current = value.sourceManifests[0]
    if (current === undefined) return
    current.version_of = 'src_OLD'
    value.sourceManifests.push(earlier)
    expect(validateModelSnapshot(value)).toEqual([])
  })

  it('rejects a source version that is missing or points to itself', () => {
    const value = snapshot()
    const source = value.sourceManifests[0]
    expect(source).toBeDefined()
    if (source === undefined) return
    source.version_of = 'src_missing'
    expect(find(value, 'invalid-source-version', source.id, 'version_of')).toBeDefined()
    source.version_of = source.id
    expect(find(value, 'invalid-source-version', source.id, 'version_of')).toBeDefined()
  })

  it('rejects a summary whose source does not exist', () => {
    const value = snapshot()
    const summary = value.sourceSummaries[0]
    expect(summary).toBeDefined()
    if (summary === undefined) return
    summary.source_id = 'src_missing'
    expect(find(value, 'unknown-source', summary.id, 'source_id')).toBeDefined()
  })

  it('rejects a second available summary for the same source', () => {
    const value = snapshot()
    const second = structuredClone(value.sourceSummaries[0])
    expect(second).toBeDefined()
    if (second === undefined) return
    second.id = 'ss_SECOND'
    value.sourceSummaries.push(second)
    expect(find(value, 'duplicate-active-summary', 'ss_SECOND', `source_summaries[1]`)).toBeDefined()
  })

  it('allows an older summary to remain superseded beside the current one', () => {
    const value = snapshot()
    const old = structuredClone(value.sourceSummaries[0])
    expect(old).toBeDefined()
    if (old === undefined) return
    old.id = 'ss_OLD'
    old.status = 'superseded'
    value.sourceSummaries.push(old)
    expect(validateModelSnapshot(value)).toEqual([])
  })

  it('rejects evidence that points to a missing source', () => {
    const value = snapshot()
    const page = value.knowledgePages[0]
    const evidence = page?.evidence[0]
    expect(evidence).toBeDefined()
    if (page === undefined || evidence === undefined) return
    evidence.source_id = 'src_missing'
    expect(find(value, 'unknown-source', page.id, 'evidence[0].source_id')).toBeDefined()
  })

  it('rejects a page less confidential than its evidence source', () => {
    const value = snapshot()
    const source = value.sourceManifests[0]
    expect(source).toBeDefined()
    if (source === undefined) return
    source.confidentiality = 'confidential'
    expect(find(value, 'confidentiality-insufficient', 'kp_01JABC', 'confidentiality')).toBeDefined()
  })

  it('rejects a quote whose stored hash does not match the quote', () => {
    const value = snapshot()
    const evidence = value.knowledgePages[0]?.evidence[0]
    expect(evidence).toBeDefined()
    if (evidence === undefined) return
    evidence.quote = `${evidence.quote}（被改写）`
    expect(find(value, 'quote-hash-mismatch', 'kp_01JABC', 'evidence[0].quote_sha256')).toBeDefined()
  })

  it('rejects evidence in a source summary that refers to another source', () => {
    const value = snapshot()
    const other = structuredClone(value.sourceManifests[0])
    expect(other).toBeDefined()
    if (other === undefined) return
    other.id = 'src_OTHER'
    value.sourceManifests.push(other)
    const evidence = value.sourceSummaries[0]?.evidence[0]
    expect(evidence).toBeDefined()
    if (evidence === undefined) return
    evidence.source_id = 'src_OTHER'
    expect(find(value, 'summary-evidence-source-mismatch', 'ss_01JABC', 'evidence[0].source_id')).toBeDefined()
  })

  it('rejects a relation whose target page does not exist', () => {
    const value = snapshot()
    const relation = value.knowledgePages[0]?.relations?.[0]
    expect(relation).toBeDefined()
    if (relation === undefined) return
    relation.target_id = 'kp_missing'
    expect(find(value, 'unknown-relation-target', 'kp_01JABC', 'relations[0].target_id')).toBeDefined()
  })

  it('rejects a self-relation', () => {
    const value = snapshot()
    const relation = value.knowledgePages[0]?.relations?.[0]
    expect(relation).toBeDefined()
    if (relation === undefined) return
    relation.target_id = 'kp_01JABC'
    expect(find(value, 'self-relation', 'kp_01JABC', 'relations[0].target_id')).toBeDefined()
  })

  it('rejects duplicate relation identities and duplicate typed edges', () => {
    const value = snapshot()
    const relation = value.knowledgePages[0]?.relations?.[0]
    expect(relation).toBeDefined()
    if (relation === undefined) return
    value.knowledgePages[0]?.relations?.push(structuredClone(relation))
    expect(find(value, 'duplicate-relation-id', 'kp_01JABC', 'relations[1].id')).toBeDefined()
    expect(find(value, 'duplicate-relation-edge', 'kp_01JABC', 'relations[1]')).toBeDefined()
  })

  it('rejects a relation pointing at evidence that is not on the owning page', () => {
    const value = snapshot()
    const relation = value.knowledgePages[0]?.relations?.[0]
    expect(relation).toBeDefined()
    if (relation === undefined) return
    relation.evidence_refs = ['ev_missing']
    expect(find(value, 'unknown-evidence-ref', 'kp_01JABC', 'relations[0].evidence_refs[0]')).toBeDefined()
  })

  it('accepts a limiting relation supported by a rationale instead of an evidence reference', () => {
    const value = snapshot()
    const relation = value.knowledgePages[0]?.relations?.[0]
    expect(relation).toBeDefined()
    if (relation === undefined) return
    delete relation.evidence_refs
    expect(validateModelSnapshot(value)).toEqual([])
  })

  it('rejects a supersedes relation whose target is not marked superseded', () => {
    const value = snapshot()
    const relation = value.knowledgePages[0]?.relations?.[0]
    expect(relation).toBeDefined()
    if (relation === undefined) return
    relation.type = 'supersedes'
    expect(find(value, 'supersedes-target-not-superseded', 'kp_01JABC', 'relations[0].target_id')).toBeDefined()
  })

  it('accepts matching supersedes state from both sides', () => {
    const value = snapshot()
    const relation = value.knowledgePages[0]?.relations?.[0]
    const target = value.knowledgePages[1]
    expect(relation).toBeDefined()
    expect(target).toBeDefined()
    if (relation === undefined || target === undefined) return
    relation.type = 'supersedes'
    target.status = 'superseded'
    expect(validateModelSnapshot(value)).toEqual([])
  })

  it('rejects a page marked superseded without an incoming supersedes relation', () => {
    const value = snapshot()
    const target = value.knowledgePages[1]
    expect(target).toBeDefined()
    if (target === undefined) return
    target.status = 'superseded'
    expect(find(value, 'superseded-without-supersedes', target.id, 'status')).toBeDefined()
  })

  it('rejects duplicate evidence identities inside one page', () => {
    const value = snapshot()
    const page = value.knowledgePages[0]
    const evidence = page?.evidence[0]
    expect(page).toBeDefined()
    expect(evidence).toBeDefined()
    if (page === undefined || evidence === undefined) return
    page.evidence.push(structuredClone(evidence))
    expect(find(value, 'duplicate-evidence-id', page.id, 'evidence[1].id')).toBeDefined()
  })
})
