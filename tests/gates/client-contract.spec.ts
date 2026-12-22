/**
 * Negative control for the Client single-file contract.
 *
 * The factory receives only the shell's module table. A bare require that is
 * not one of the shared React entries fails page sync in DSH, so the build gate
 * must reject it at build time; this spec proves the checker catches drift.
 */
import { describe, expect, it } from 'vitest'
import { clientBundleProblems } from '../../tsdown.config'

describe('the Client bundle contract', () => {
  it('allows only the shell module table', () => {
    expect(clientBundleProblems(
      'require("react"); require("react/jsx-runtime"); require("react-dom/client")',
    )).toEqual([])
  })

  it('rejects Node built-ins and other bare requires', () => {
    expect(clientBundleProblems('var p = require("process"); require("react")')).toEqual([
      'client bundle: require("process") is not in the shell module table',
    ])
    expect(clientBundleProblems('require("buffer")')).toEqual([
      'client bundle: require("buffer") is not in the shell module table',
    ])
  })

  it('rejects sibling files that a browser factory cannot resolve', () => {
    expect(clientBundleProblems('require("./chunk.js")')).toEqual([
      'client bundle: require("./chunk.js") would not resolve in the browser',
    ])
  })
})
