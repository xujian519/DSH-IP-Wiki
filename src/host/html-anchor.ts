/**
 * Anchor text extraction from saved webpage HTML snapshots.
 *
 * Evidence with `web_anchor` points at an element `id` or `name` in an archived
 * HTML asset. The scanner is intentionally small and structure-respecting:
 * comments, declarations, processing instructions, CDATA, `<script>` and
 * `<style>` bodies are skipped; void and self-closing tags open no scope;
 * closing tags pop to the nearest matching open tag; HTML5 optional end tags are
 * not inferred, so an anchor element must be explicitly closed. Common named and
 * numeric entities are decoded before matching.
 * @module dsh-ip-wiki/host/html-anchor
 */

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  middot: '\u00b7',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
}

const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set(['script', 'style'])

interface HtmlFrame {
  readonly tag: string
  readonly capture: string[] | null
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]+));/gu,
    (whole: string, decimal: string | undefined, hex: string | undefined, named: string | undefined): string => {
      if (decimal !== undefined || hex !== undefined) {
        const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex as string, 16)
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole
        return String.fromCodePoint(code)
      }
      const entity = NAMED_ENTITIES[(named as string).toLowerCase()]
      return entity ?? whole
    },
  )
}

function matchesWebAnchor(attributeSource: string, wanted: string): boolean {
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu
  let match: RegExpExecArray | null
  while ((match = pattern.exec(attributeSource)) !== null) {
    const name = (match[1] as string).toLowerCase()
    if (name !== 'id' && name !== 'name') continue
    const value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4]
    if (value !== undefined && decodeEntities(value) === wanted) return true
  }
  return false
}

/**
 * Extract the text of every element whose `id` or `name` matches one web anchor.
 * @param html - saved HTML snapshot text.
 * @param anchor - webpage anchor fragment, with or without a leading `#`.
 * @returns each matching element's decoded text; an element with no text yields `''`.
 */
export function extractAnchoredTexts(html: string, anchor: string): readonly string[] {
  const trimmed = anchor.trim()
  const wanted = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (wanted === '') return []
  const results: string[] = []
  const stack: HtmlFrame[] = []
  const captures: string[][] = []
  const tokenPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<\/\s*([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)|(<)/gu
  let match: RegExpExecArray | null
  while ((match = tokenPattern.exec(html)) !== null) {
    const endTag = match[1]
    if (endTag !== undefined) {
      const tag = endTag.toLowerCase()
      let index = stack.length - 1
      while (index >= 0 && (stack[index] as HtmlFrame).tag !== tag) index -= 1
      if (index < 0) continue
      while (stack.length > index) {
        const frame = stack.pop() as HtmlFrame
        if (frame.capture === null) continue
        captures.pop()
        results.push(frame.capture.join(''))
      }
      continue
    }
    const startTag = match[2]
    if (startTag !== undefined) {
      const tag = startTag.toLowerCase()
      const attributeSource = match[3] as string
      const selfClosing = /\/\s*$/u.test(attributeSource)
      const anchored = matchesWebAnchor(attributeSource, wanted)
      if (selfClosing || VOID_ELEMENTS.has(tag)) {
        if (anchored) results.push('')
        continue
      }
      if (RAW_TEXT_ELEMENTS.has(tag)) {
        const closing = new RegExp(`</\\s*${tag}\\s*>`, 'iu')
        const rest = html.slice(tokenPattern.lastIndex)
        const closeMatch = closing.exec(rest)
        tokenPattern.lastIndex = closeMatch === null
          ? html.length
          : tokenPattern.lastIndex + closeMatch.index + closeMatch[0].length
        continue
      }
      const capture = anchored ? [] : null
      stack.push({ tag, capture })
      if (capture !== null) captures.push(capture)
      continue
    }
    const text = match[4] ?? match[5]
    if (text !== undefined && captures.length > 0) {
      const decoded = decodeEntities(text)
      for (const capture of captures) capture.push(decoded)
    }
  }
  return results
}
