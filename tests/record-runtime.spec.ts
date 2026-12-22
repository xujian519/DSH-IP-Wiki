/** Runtime parsing and schema checks against the packaged v1 contract. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  ModelValidationError,
  currentSchemaSnapshot,
  fileSha256,
  parseMarkdownRecord,
  recordSchemaIssues,
  validateRecord,
} from '../src/host/record-runtime'

const root = process.cwd()

function fixture(name: string): unknown {
  return parseYaml(readFileSync(join(root, 'tests/fixtures/data-model', name), 'utf8'))
}

describe('runtime durable-record validation', () => {
  it('uses the packaged JSON Schema as the single record contract', () => {
    const bytes = readFileSync(join(root, 'schemas/ip-wiki-records.v1.schema.json'))
    expect(currentSchemaSnapshot()).toBe(`sha256:${fileSha256(bytes).slice('sha256:'.length)}`)
    expect(recordSchemaIssues('knowledgePage', fixture('knowledge-page.yaml'))).toEqual([])
    expect(recordSchemaIssues('changeBatch', fixture('change-batch.yaml'))).toEqual([])
  })

  it('reports the failing field and keyword when a record breaks the schema', () => {
    const page = fixture('knowledge-page.yaml') as Record<string, unknown>
    Reflect.deleteProperty(page, 'evidence')
    expect(recordSchemaIssues('knowledgePage', page)).toContainEqual(expect.objectContaining({
      code: 'schema-invalid',
      path: '/',
      keyword: 'required',
    }))
  })

  it('names an unexpected field rather than coercing it', () => {
    const page = fixture('knowledge-page.yaml') as Record<string, unknown>
    page['confidence'] = 0.9
    const issues = recordSchemaIssues('knowledgePage', page)
    expect(issues.map(issue => issue.keyword)).toContain('additionalProperties')
    expect(issues.map(issue => issue.message).join(' ')).toContain('confidence')
  })

  it('throws a structured error from the strict validation entry', () => {
    expect(() => validateRecord('tagCatalog', { schema_version: 1, tags: [{ id: 'bad' }] }))
      .toThrow(ModelValidationError)
  })

  it('parses full YAML frontmatter and preserves the Markdown body exactly', () => {
    const parsed = parseMarkdownRecord('---\ntitle: "标题"\nitems:\n  - one\n---\n\n# 正文\n')
    expect(parsed.metadata).toEqual({ title: '标题', items: ['one'] })
    expect(parsed.body).toBe('\n# 正文\n')
  })

  it('rejects a Markdown record without a complete frontmatter block', () => {
    expect(() => parseMarkdownRecord('# 只有正文\n')).toThrow(/frontmatter/u)
  })

  it('rejects malformed YAML instead of treating it as text', () => {
    expect(() => parseMarkdownRecord('---\ntitle: [未闭合\n---\n正文'))
      .toThrow(ModelValidationError)
  })

  it('hashes exact file bytes, separately from quote normalization', () => {
    expect(fileSha256('第一行\r\n')).not.toBe(fileSha256('第一行\n'))
    expect(fileSha256('abc')).toMatch(/^sha256:[0-9a-f]{64}$/u)
  })
})
