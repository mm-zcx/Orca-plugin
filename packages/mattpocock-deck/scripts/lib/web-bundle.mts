/**
 * scripts/lib/web-bundle.mts —— esbuild helpers shared by the panel, core and MCP server builds.
 *
 * The plugin keeps the repo's TypeScript extension convention: sources import each other with
 * extension-less-style relative `.js` specifiers, and esbuild (which does not rewrite `.js` to `.ts`
 * on its own) is pointed at the real file.
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import * as esbuild from 'esbuild'

/**
 * Resolves a relative `.js` specifier to the sibling `.ts` / `.tsx` / `.mts` / `.js`,
 * or to the shared-domain layout `<dir>/src/<name>.(ts|tsx|mts|js)`.
 */
export const tsExtensionResolverPlugin: esbuild.Plugin = {
  name: 'ts-extension-resolver',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, (args) => {
      const noExt = resolve(args.resolveDir, args.path.slice(0, -3))
      for (const ext of ['.ts', '.tsx', '.mts', '.js']) {
        const candidate = noExt + ext
        if (existsSync(candidate)) {
          return { path: candidate }
        }
      }
      // Domain sources: ../shared/<domain>/<file>.js -> ../shared/<domain>/src/<file>.ts
      const dir = dirname(noExt)
      const base = noExt.slice(dir.length + 1)
      for (const ext of ['.ts', '.tsx', '.mts', '.js']) {
        const srcCandidate = join(dir, 'src', base + ext)
        if (existsSync(srcCandidate)) {
          return { path: srcCandidate }
        }
      }
      return null
    })
  },
}
