/**
 * Two entries, two artifacts (ADR 0005):
 *
 * - `lib/index.js` — the Host-side half, plain ESM the Loader executes; it
 *   contributes nothing.
 * - `lib/client.js` — the browser half, wrapped in the module table's
 *   registration call:
 *   `window.__ModuleLoader__.load({ id: '<package>', factory: require => … })`.
 *   The entry is bundled as CJS with `dsh.client.external` kept external, so
 *   every external becomes a `require(...)` call resolved by the factory's
 *   table-bound `require` (React and zod come from the table, never from the
 *   bundle; `@deepseek-ai/dsh-typert-protocol/remote-info` is pure and ships
 *   inline, exactly as the harness's own `dsh-api-remotes` bundle does).
 */

import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'tsdown'
import baseConfig from '../../tsdown.base.ts'

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  name: string
  dsh?: { client?: { external?: readonly string[] } }
}

const externalNames = manifest.dsh?.client?.external ?? []

/** tsdown `deps.neverBundle` patterns for the declared externals and their subpaths. */
const neverBundlePatterns = externalNames.flatMap((name) => [name, `${name}/**`])

/** The CLIENT_MODULE registration: wrap the CJS entry in the loader call. */
function moduleLoaderWrapper(): Plugin {
  return {
    name: 'dsh-client-module-loader',
    renderChunk(code, chunk) {
      // The declaration build emits chunks named `client.d.ts`; leave those,
      // and every non-entry chunk, untouched.
      if (chunk.fileName !== 'client.js') return null
      return (
        `window.__ModuleLoader__.load({id:\`${manifest.name}\`,factory:require=>{` +
        `var module={exports:{}};var exports=module.exports;` +
        code +
        `\nreturn module.exports}})`
      )
    },
  }
}

export default defineConfig([
  {
    ...baseConfig,
    entry: { index: 'src/index.ts' },
  },
  {
    ...baseConfig,
    entry: { client: 'src/client/index.tsx' },
    platform: 'neutral',
    format: 'cjs',
    clean: false,
    // The wrapper offsets every mapping, so the chunk ships without a map;
    // debugging happens against the readable factory body.
    sourcemap: false,
    // The table-bound require serves react, react-dom and zod; everything
    // else bundles, so the factory body never needs an unregistered module.
    // The sibling tree panel is a runtime `dependencies` entry (its client
    // module is a `dsh.client.inject` dependency and the module table only
    // registers its package root, not its src files), so its dialog source is
    // force-bundled here — `alwaysBundle` overrides the auto-external that
    // `dependencies` would otherwise impose.
    deps: {
      neverBundle: neverBundlePatterns,
      alwaysBundle: [
        '@deepseek-ai/dsh-typert-protocol/**',
        '@modenicheng/dsh-client-ui-session-tree/**',
      ],
    },
    plugins: [moduleLoaderWrapper()],
  },
])
