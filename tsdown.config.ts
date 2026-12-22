/**
 * Build faces for dsh-ip-wiki.
 *
 * The Host half is an ordinary ESM Node library (`lib/index.js`) that the
 * profile's Loader imports; it reads the card library and answers the panel's
 * HTTP requests.
 *
 * The Client half must match the DSH dynamic-client contract: a CommonJS file at
 * `lib/client.js` whose only side effect is
 * `window.__ModuleLoader__.load({ id, factory })`. The factory receives the
 * shell's module-table `require`, so React stays the shell's shared instance and
 * nothing else may be imported from DSH packages (types only). The plugin ships
 * no lazy chunk, so no other file may be referenced from the entry.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { defineConfig } from 'tsdown'

/** Package name the client module loader registers the factory under. */
const PACKAGE_NAME = 'dsh-ip-wiki'

/** Module-table specifiers the shell shares; everything else is inlined. */
const CLIENT_EXTERNALS = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']

/**
 * The browser build of `yaml`: its Node build calls `require("process")` and
 * `require("buffer")` lazily, which the shell's module table does not provide.
 */
const YAML_BROWSER_ENTRY = join(
  dirname(createRequire(import.meta.url).resolve('yaml/package.json')),
  'browser/index.js',
)

/** A bare `require("…")` call left in the client factory output. */
const REQUIRE_CALL = /(?<![\w$.])require\((['"])([^'"]+)\1\)/gu

/**
 * Specifiers the client bundle may require from the shell module table.
 * @param code - the emitted `client.js` text.
 * @returns one message per disallowed require call, empty when it is sound.
 */
export function clientBundleProblems(code: string): string[] {
  const problems: string[] = []
  for (const match of code.matchAll(REQUIRE_CALL)) {
    const specifier = match[2] ?? ''
    if (specifier.startsWith('.')) {
      problems.push(`client bundle: require("${specifier}") would not resolve in the browser`)
      continue
    }
    if (!CLIENT_EXTERNALS.includes(specifier)) {
      problems.push(`client bundle: require("${specifier}") is not in the shell module table`)
    }
  }
  return problems
}

export default defineConfig([
  {
    name: `${PACKAGE_NAME}/host`,
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: false,
    deps: {
      neverBundle: [/^node:/],
      alwaysBundle: () => false,
    },
  },
  {
    name: `${PACKAGE_NAME}/client`,
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: false,
    alias: {
      yaml: YAML_BROWSER_ENTRY,
    },
    deps: {
      neverBundle: (specifier: string) => CLIENT_EXTERNALS.includes(specifier),
      alwaysBundle: (specifier: string) => !CLIENT_EXTERNALS.includes(specifier),
      onlyBundle: false,
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.env.MODE': JSON.stringify('production'),
      'import.meta.env': JSON.stringify({ MODE: 'production' }),
    },
    plugins: [{
      name: 'dsh-ip-wiki/client-shape',
      generateBundle(_options, bundle) {
        const files = Object.keys(bundle)
        const extra = files.filter(file => file !== 'client.js')
        if (extra.length > 0) {
          throw new Error(
            `client bundle: ${extra.join(', ')} — this plugin ships no chunk, `
            + 'and a browser factory cannot resolve a sibling file',
          )
        }
        const chunk = bundle['client.js']
        if (chunk === undefined || chunk.type !== 'chunk') {
          throw new Error('client bundle: entry chunk client.js was not emitted')
        }
        const [problem] = clientBundleProblems(chunk.code)
        if (problem !== undefined) throw new Error(problem)
      },
    }],
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_NAME)}, factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
])
