/** Anchor text extraction from saved webpage HTML snapshots. */
import { describe, expect, it } from 'vitest'
import { extractAnchoredTexts } from '../src/host/html-anchor'

describe('web anchor extraction from saved HTML', () => {
  it('finds elements by id or name with an optional leading hash', () => {
    const html = [
      '<!doctype html>',
      '<html><body>',
      '<!-- comment <div id="fake">x</div> -->',
      '<section id="claim-1"><h2>标题</h2><p>第一段 <em>hello</em> world</p></section>',
      '<a name="legacy"></a>',
      '</body></html>',
    ].join('\n')
    expect(extractAnchoredTexts(html, '#claim-1')).toEqual(['标题第一段 hello world'])
    expect(extractAnchoredTexts(html, 'claim-1')).toEqual(['标题第一段 hello world'])
    expect(extractAnchoredTexts(html, '  #claim-1  ')).toEqual(['标题第一段 hello world'])
    expect(extractAnchoredTexts(html, '#legacy')).toEqual([''])
    expect(extractAnchoredTexts(html, '#missing')).toEqual([])
    expect(extractAnchoredTexts(html, '#')).toEqual([])
    expect(extractAnchoredTexts(html, '   ')).toEqual([])
  })

  it('parses quoted, single-quoted, unquoted, entity-encoded and valueless attributes', () => {
    const html = [
      '<div data-x="1" hidden id=\'single\'>one</div>',
      '<p class=lead id=unquoted>two</p>',
      '<span ID = "Upper" >three</span>',
      '<div id="a&amp;b">four</div>',
      '<div id>five</div>',
      '<div name="named">six</div>',
    ].join('\n')
    expect(extractAnchoredTexts(html, 'single')).toEqual(['one'])
    expect(extractAnchoredTexts(html, 'unquoted')).toEqual(['two'])
    expect(extractAnchoredTexts(html, 'Upper')).toEqual(['three'])
    expect(extractAnchoredTexts(html, 'a&b')).toEqual(['four'])
    expect(extractAnchoredTexts(html, 'five')).toEqual([])
    expect(extractAnchoredTexts(html, 'named')).toEqual(['six'])
  })

  it('decodes common named and numeric HTML entities and leaves invalid codes intact', () => {
    const html = '<div id="t">A &amp; B &#33; &#x21; &lt;x&gt; &unknown; &nbsp; &#55296; &#9999999;</div>'
    expect(extractAnchoredTexts(html, 't')).toEqual([
      'A & B ! ! <x> &unknown; \u00a0 &#55296; &#9999999;',
    ])
  })

  it('ignores script and style bodies and tolerates unclosed raw text', () => {
    const html = [
      '<div id="x">before<script>var s = \'<div id="fake">no</div>\';</script>',
      '<style>.a{content:"after"}</style>after</div>',
    ].join('')
    expect(extractAnchoredTexts(html, 'x')).toEqual(['beforeafter'])
    expect(extractAnchoredTexts(html, 'fake')).toEqual([])
    expect(extractAnchoredTexts('<div id="x">before</div><script>never closed', 'x')).toEqual(['before'])
    expect(extractAnchoredTexts('<div id="x">before<script>never closed', 'x')).toEqual([])
  })

  it('records empty text for void and self-closing anchor elements', () => {
    const html = '<img id="pic" src="x.png"><div id="self" /><br><div id="empty"></div>'
    expect(extractAnchoredTexts(html, 'pic')).toEqual([''])
    expect(extractAnchoredTexts(html, 'self')).toEqual([''])
    expect(extractAnchoredTexts(html, 'empty')).toEqual([''])
  })

  it('handles nested anchors, mismatched closing tags and stray less-than signs', () => {
    const html = [
      '<div id="outer">A <span id="inner">B</span> C</div>',
      '<div id="broken"><p>D</div>',
      '<div id="stray">E</p>F</div>',
      '<div id="stray2">G</notfound>H</div>',
      '<div id="lt">1 < 2 &amp; 3</div>',
      '<div id="space">ok</div >',
    ].join('\n')
    expect(extractAnchoredTexts(html, 'outer')).toEqual(['A B C'])
    expect(extractAnchoredTexts(html, 'inner')).toEqual(['B'])
    expect(extractAnchoredTexts(html, 'broken')).toEqual(['D'])
    expect(extractAnchoredTexts(html, 'stray')).toEqual(['EF'])
    expect(extractAnchoredTexts(html, 'stray2')).toEqual(['GH'])
    expect(extractAnchoredTexts(html, 'lt')).toEqual(['1 < 2 & 3'])
    expect(extractAnchoredTexts(html, 'space')).toEqual(['ok'])
  })

  it('collects every matching element and skips comments, CDATA, declarations and processing instructions', () => {
    const html = [
      '<![CDATA[<div id="x">fake</div>]]>',
      '<?xml version="1.0"?>',
      '<!DOCTYPE html>',
      '<DIV ID="x">first</DIV>',
      '<div id="x">second</div>',
    ].join('')
    expect(extractAnchoredTexts(html, 'x')).toEqual(['first', 'second'])
  })
})
