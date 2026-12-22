/**
 * Runtime loading for the durable v1 records.
 *
 * The package ships the same JSON Schema that the schema gate compiles. This
 * module adds no second field contract: YAML and Markdown frontmatter are parsed
 * first, then the parsed value is checked against that schema before any
 * cross-record rule runs.
 *
 * @module dsh-ip-wiki/host/record-runtime
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { parse as parseYaml } from 'yaml'

export type DurableRecordDefinition = 'sourceManifest' | 'sourceSummary' | 'knowledgePage' | 'tagCatalog' | 'changeBatch'

export interface RecordValidationIssue {
  readonly code: 'schema-invalid' | 'frontmatter-invalid' | 'yaml-invalid'
  readonly path: string
  readonly message: string
  readonly keyword?: string
}

export class ModelValidationError extends Error {
  readonly issues: readonly RecordValidationIssue[]

  constructor(issues: readonly RecordValidationIssue[]) {
    super(issues.map(issue => `${issue.path}: ${issue.message}`).join('; '))
    this.name = 'ModelValidationError'
    this.issues = issues
  }
}

interface SchemaDocument {
  readonly $id: string
}

interface SchemaErrorLike {
  readonly instancePath: string
  readonly keyword: string
  readonly message?: string
  readonly params: Record<string, unknown>
}

const packageRoot = dirname(createRequire(import.meta.url).resolve('dsh-ip-wiki/package.json'))
const schemaText = readFileSync(join(packageRoot, 'schemas', 'ip-wiki-records.v1.schema.json'), 'utf8')
const schema = JSON.parse(schemaText) as SchemaDocument
const ajv = new Ajv2020({ allErrors: true, strict: true })
addFormats(ajv)
ajv.addSchema(schema as object)

const validators: Readonly<Record<DurableRecordDefinition, ValidateFunction>> = {
  sourceManifest: ajv.compile({ $ref: `${schema.$id}#/$defs/sourceManifest` }),
  sourceSummary: ajv.compile({ $ref: `${schema.$id}#/$defs/sourceSummary` }),
  knowledgePage: ajv.compile({ $ref: `${schema.$id}#/$defs/knowledgePage` }),
  tagCatalog: ajv.compile({ $ref: `${schema.$id}#/$defs/tagCatalog` }),
  changeBatch: ajv.compile({ $ref: `${schema.$id}#/$defs/changeBatch` }),
}

const schemaSnapshot = fileSha256(schemaText)

/** Hash exact file bytes; unlike quote hashes this performs no normalization. */
export function fileSha256(content: string | Uint8Array): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`
}

/** Stable identifier of the exact schema shipped with this Host build. */
export function currentSchemaSnapshot(): string {
  return schemaSnapshot
}

function schemaIssue(error: SchemaErrorLike): RecordValidationIssue {
  const missing = error.params['missingProperty']
  const additional = error.params['additionalProperty']
  const message = typeof missing === 'string'
    ? `缺少字段 ${missing}`
    : typeof additional === 'string'
      ? `不允许的字段 ${additional}`
      : String(error.message)
  return {
    code: 'schema-invalid',
    path: error.instancePath === '' ? '/' : error.instancePath,
    message,
    keyword: error.keyword,
  }
}

/** Check one already-parsed record against its named schema definition. */
export function recordSchemaIssues(definition: DurableRecordDefinition, value: unknown): readonly RecordValidationIssue[] {
  const validate = validators[definition]
  if (validate(value)) return []
  return (validate.errors as readonly SchemaErrorLike[]).map(schemaIssue)
}

/** Throw the structured validation error when one record does not match the schema. */
export function validateRecord(definition: DurableRecordDefinition, value: unknown): void {
  const issues = recordSchemaIssues(definition, value)
  if (issues.length > 0) throw new ModelValidationError(issues)
}

/** Parse standard YAML without evaluating custom tags. */
export function parseYamlRecord(text: string): unknown {
  try {
    return parseYaml(text, { maxAliasCount: 100 })
  } catch (error) {
    throw new ModelValidationError([{
      code: 'yaml-invalid',
      path: '/',
      message: `YAML 无法解析：${(error as Error).message}`,
    }])
  }
}

export interface MarkdownRecord {
  readonly metadata: unknown
  readonly body: string
}

/** Split a Markdown page's YAML frontmatter from its untouched body. */
export function parseMarkdownRecord(text: string): MarkdownRecord {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)
  if (match === null || match[1] === undefined) {
    throw new ModelValidationError([{
      code: 'frontmatter-invalid',
      path: '/',
      message: 'Markdown 必须以完整的 YAML frontmatter 开头',
    }])
  }
  return {
    metadata: parseYamlRecord(match[1]),
    body: text.slice(match[0].length),
  }
}
