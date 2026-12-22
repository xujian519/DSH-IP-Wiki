/**
 * Deterministic evidence traceability checks against the Raw material.
 *
 * Raw is the immutable basis for every quote. This module checks two facts for
 * each evidence entry: every asset declared by its source manifest still matches
 * its recorded size and SHA-256, and the quote appears verbatim in the source's
 * extracted text at the location named by its locator.
 *
 * Extracted text is plain UTF-8. Page breaks use form feed (`\f`), paragraphs
 * are non-empty blocks separated by blank lines or page breaks, sections start
 * at Markdown headings (`#` to `######`), and character ranges are 0-based
 * Unicode code point offsets with an exclusive end. A `web_anchor` locator is
 * checked against saved HTML snapshots declared among the manifest's `files`
 * (media types `text/html` and `application/xhtml+xml`): the anchor must name an
 * element `id` or `name`, and the quote must appear in that element's text.
 *
 * @module dsh-ip-wiki/host/traceability
 */
import { readFile } from 'node:fs/promises'
import {
  canonicalQuote,
  type EvidenceLocator,
  type KnowledgePageRecord,
  type SourceManifestRecord,
  type SourceSummaryRecord,
} from './data-model'
import { extractAnchoredTexts } from './html-anchor'
import { inside, resolveInside } from './library'
import { fileSha256 } from './record-runtime'

export interface TraceabilityProblem {
  readonly evidenceId: string
  readonly sourceId: string
  readonly message: string
}

/** Per-read cache so one source's assets and extracted text are checked once. */
export interface TraceabilityCache {
  readonly assets: Map<string, Promise<AssetCheck>>
  readonly texts: Map<string, Promise<readonly string[]>>
}

/** Build an empty cache for one snapshot read or commit preflight. */
export function createTraceabilityCache(): TraceabilityCache {
  return { assets: new Map(), texts: new Map() }
}

async function readRawFile(root: string, relativePath: string): Promise<Buffer | undefined> {
  const resolved = resolveInside(inside(root, 'Raw'), relativePath)
  if (resolved === undefined) return undefined
  try {
    return await readFile(resolved)
  } catch {
    return undefined
  }
}

/**
 * Check each evidence entry of one page against its Raw source.
 * @param root - library root containing the `Raw/` directory.
 * @param manifests - validated source manifests by source ID.
 * @param record - knowledge page or source summary about to become available.
 * @returns one problem per evidence entry that cannot be traced to current Raw bytes.
 */
export async function findUnverifiedEvidence(
  root: string,
  manifests: ReadonlyMap<string, SourceManifestRecord>,
  record: KnowledgePageRecord | SourceSummaryRecord,
  cache?: TraceabilityCache,
): Promise<TraceabilityProblem[]> {
  const problems: TraceabilityProblem[] = []
  for (const evidence of record.evidence) {
    const manifest = manifests.get(evidence.source_id)
    if (manifest === undefined) {
      problems.push({ evidenceId: evidence.id, sourceId: evidence.source_id, message: '证据指向的来源不存在' })
      continue
    }
    const assets = await loadAssets(root, manifest, cache)
    if (!assets.ok) {
      problems.push({ evidenceId: evidence.id, sourceId: evidence.source_id, message: assets.problem })
      continue
    }
    const quoteProblem = await checkQuote(root, manifest, evidence.quote, evidence.locator, assets.html, cache)
    if (quoteProblem !== undefined) {
      problems.push({ evidenceId: evidence.id, sourceId: evidence.source_id, message: quoteProblem })
    }
  }
  return problems
}

type AssetCheck =
  | { readonly ok: true; readonly html: readonly string[] }
  | { readonly ok: false; readonly problem: string }

function isHtmlMediaType(mediaType: string): boolean {
  const essence = mediaType.toLowerCase().replace(/;.*$/u, '').trim()
  return essence === 'text/html' || essence === 'application/xhtml+xml'
}

async function checkAssets(root: string, manifest: SourceManifestRecord): Promise<AssetCheck> {
  const html: string[] = []
  for (const file of manifest.files) {
    const bytes = await readRawFile(root, file.path)
    if (bytes === undefined) return { ok: false, problem: `原始资产缺失或不可读：${file.path}` }
    if (bytes.byteLength !== file.bytes) return { ok: false, problem: `原始资产字节数与清单不一致：${file.path}` }
    if (fileSha256(bytes) !== file.sha256) return { ok: false, problem: `原始资产哈希与清单不一致：${file.path}` }
    if (isHtmlMediaType(file.media_type)) html.push(bytes.toString('utf8'))
  }
  return { ok: true, html }
}

async function loadAssets(
  root: string,
  manifest: SourceManifestRecord,
  cache?: TraceabilityCache,
): Promise<AssetCheck> {
  const cached = cache?.assets.get(manifest.id)
  if (cached !== undefined) return cached
  const pending = checkAssets(root, manifest)
  cache?.assets.set(manifest.id, pending)
  return pending
}

async function loadExtractedTexts(
  root: string,
  manifest: SourceManifestRecord,
  cache?: TraceabilityCache,
): Promise<readonly string[]> {
  const cached = cache?.texts.get(manifest.id)
  if (cached !== undefined) return cached
  const pending = Promise.all((manifest.extracted_text ?? []).map(async (extracted) => {
    const bytes = await readRawFile(root, extracted.path)
    return bytes === undefined ? undefined : bytes.toString('utf8')
  })).then(texts => texts.filter((text): text is string => text !== undefined))
  cache?.texts.set(manifest.id, pending)
  return pending
}

function matchHeading(line: string): { readonly level: number; readonly title: string } | undefined {
  const trimmed = line.trim()
  const match = /^#{1,6}[ \t]+/u.exec(trimmed)
  if (match === null) return undefined
  return { level: match[0].trimEnd().length, title: canonicalQuote(trimmed.slice(match[0].length)) }
}

function pageContains(rawText: string, page: number, wanted: string): boolean {
  const target = rawText.split('\f')[page - 1]
  return target !== undefined && canonicalQuote(target).includes(wanted)
}

function paragraphContains(rawText: string, paragraph: number, wanted: string): boolean {
  const paragraphs = rawText
    .replace(/\r\n?/gu, '\n')
    .split(/\n[ \t]*\n|\f/u)
    .map(canonicalQuote)
    .filter(text => text.length > 0)
  return paragraphs[paragraph - 1]?.includes(wanted) ?? false
}

function sectionContains(rawText: string, section: string, wanted: string): boolean {
  const lines = rawText.replace(/\r\n?/gu, '\n').split('\n')
  const wantedTitle = canonicalQuote(section)
  for (const [index, line] of lines.entries()) {
    const heading = matchHeading(line)
    if (heading === undefined || heading.title !== wantedTitle) continue
    const relativeEnd = lines.slice(index + 1).findIndex((candidateLine) => {
      const candidate = matchHeading(candidateLine)
      return candidate !== undefined && candidate.level <= heading.level
    })
    const end = relativeEnd === -1 ? lines.length : index + 1 + relativeEnd
    if (canonicalQuote(lines.slice(index, end).join('\n')).includes(wanted)) return true
  }
  return false
}

function rangeMatches(rawText: string, locator: EvidenceLocator, wanted: string): boolean {
  const { start_char: start, end_char: end } = locator
  if (start === undefined && end === undefined) return true
  if (start === undefined || end === undefined) return false
  const characters = Array.from(rawText)
  if (start < 0 || end <= start || end > characters.length) return false
  return canonicalQuote(characters.slice(start, end).join('')) === wanted
}

function locatorMatches(rawText: string, locator: EvidenceLocator, wanted: string): boolean {
  if (locator.page !== undefined && !pageContains(rawText, locator.page, wanted)) return false
  if (locator.paragraph !== undefined && !paragraphContains(rawText, locator.paragraph, wanted)) return false
  if (locator.section !== undefined && !sectionContains(rawText, locator.section, wanted)) return false
  return rangeMatches(rawText, locator, wanted)
}

async function checkQuote(
  root: string,
  manifest: SourceManifestRecord,
  quote: string,
  locator: EvidenceLocator,
  htmlSnapshots: readonly string[],
  cache?: TraceabilityCache,
): Promise<string | undefined> {
  const wanted = canonicalQuote(quote)
  const texts = await loadExtractedTexts(root, manifest, cache)
  let found = false
  let located = false
  for (const text of texts) {
    if (!canonicalQuote(text).includes(wanted)) continue
    found = true
    if (locatorMatches(text, locator, wanted)) {
      located = true
      break
    }
  }
  if (!found) return '引文未在抽取文本中逐字找到'
  if (!located) return '引文与 locator 定位不一致'
  if (locator.web_anchor === undefined) return undefined
  return checkWebAnchor(htmlSnapshots, locator.web_anchor, wanted)
}

function checkWebAnchor(
  htmlSnapshots: readonly string[],
  anchor: string,
  wanted: string,
): string | undefined {
  let anchorFound = false
  for (const html of htmlSnapshots) {
    for (const text of extractAnchoredTexts(html, anchor)) {
      anchorFound = true
      if (canonicalQuote(text).includes(wanted)) return undefined
    }
  }
  if (!anchorFound) return `网页锚点未在 HTML 快照中找到：${anchor}`
  return '引文与网页锚点不一致'
}
