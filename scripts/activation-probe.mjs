#!/usr/bin/env node
/**
 * Activation probe: boot the composed `ci-smoke` profile in-process, the way
 * `dsh --profile ci-smoke` does, and assert the plugin services came alive.
 *
 *   DSH_ENTRY=<dsh lib/bin.js> DSH_HOME=<disposable home> node scripts/activation-probe.mjs [profile]
 *
 * This is the check `--dump-config` cannot make: the composed tree names the
 * rows, but only a mounted tree proves every package loads, its `inject` is
 * satisfied, and its Config validates. Exits 0 when every assertion holds.
 *
 * `DSH_ENTRY` is the same input the setup-dsh action exports for
 * `smoke-install.mjs`; the probe resolves every harness module from that
 * installation, never from this repository.
 */
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'

const dshEntry = process.env.DSH_ENTRY
if (!dshEntry || !existsSync(dshEntry)) {
  console.error('DSH_ENTRY must name the DSH CLI entry of the installation under test (lib/bin.js)')
  process.exit(2)
}
const dshLib = dirname(dshEntry)
const dshInstallDir = resolve(dshLib, '..')

const home = process.env.DSH_HOME
if (!home || !existsSync(resolve(home, 'profiles'))) {
  console.error(
    'DSH_HOME must point at a disposable home that already holds the profile (run smoke-install first)',
  )
  process.exit(2)
}
const profile = process.env.DSH_SMOKE_PROFILE ?? process.argv[2] ?? 'ci-smoke'
process.env.NO_COLOR = '1'

const { runProfile } = await import(pathToFileURL(resolve(dshLib, 'profile-boot.js')).href)
// The CLI hands `runProfile` the layered launch environment (`dsh-app-boot`),
// which the proxy reader and SSH detection consume through `.get()`. Resolve it
// from the installation, not from this repository (which does not depend on it).
const requireFromDsh = createRequire(resolve(dshInstallDir, 'package.json'))
const { loadLayeredEnv } = await import(
  pathToFileURL(requireFromDsh.resolve('@deepseek-ai/dsh-app-boot')).href
)

const failures = []
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

console.log(`booting profile "${profile}" from ${home}`)
let handle
try {
  handle = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile,
    fromDefaultProfile: undefined,
    patchFiles: [],
    args: ['--no-open', '--port', '0'],
  })
  const ctx = handle.ctx
  console.log(`tree state: ${ctx.fiber.state} (2 = ready)`)

  // The plugin's own services.
  const tree = ctx.get('sessionTree')
  check('ctx.sessionTree is live', tree !== undefined, tree?.constructor?.name)
  // A live service is not an activated one: Cordis runs `[Service.init]` after
  // construction, and the first release named that method `start`, so the store
  // never opened. Assert the effect of init, not the method name.
  check(
    'sessionTree ran its init (storage domain hydrated)',
    typeof tree?.edgeRecords === 'function' &&
      tree.edgeRecords !== undefined &&
      tree.store !== undefined,
    tree?.store === undefined ? 'store is undefined' : 'store open',
  )
  const fork = ctx.get('sessionTreeFork')
  check('ctx.sessionTreeFork is live', fork !== undefined, fork?.constructor?.name)
  const summary = ctx.get('branchSummary')
  check('ctx.branchSummary is live', summary !== undefined, summary?.constructor?.name)
  check(
    'fork carries the sessionTree Remote binding',
    fork?.typertRemote?.namespace === 'sessionTree',
  )

  // Config defaults were materialized by the Loader (static Config read off the class).
  check(
    'fork config defaults applied (tailPolicy=ask)',
    fork?.config?.tailPolicy === 'ask',
    JSON.stringify(fork?.config),
  )
  check(
    'summary config defaults applied (maxTokens=8192)',
    summary?.config?.maxTokens === 8192,
    JSON.stringify(summary?.config),
  )

  // The commands registered.
  const commands = ctx.get('commands')
  check('ctx.commands is live', commands !== undefined)
  let names
  try {
    const listed = commands?.list?.()
    names = Array.isArray(listed) ? listed.map((c) => c.name) : undefined
  } catch {
    names = undefined
  }
  if (names) {
    for (const n of ['tree', 'rewind', 'checkpoint'])
      check(`/${n} registered`, names.includes(n), names.join(','))
  } else {
    console.log('  (command listing API differs; skipping name assertion)')
  }

  // The harness services the fork flow depends on are present in this profile.
  // Read them through the fork service's own context: Cordis scopes services to
  // the fiber that provides them, and the fork resolves `workspaceRegistry`
  // lazily with `ctx.get` at call time (ADR 0001), so that one is checked there.
  for (const service of ['sessionQuery', 'agents', 'llm', 'storageDomain', 'sessionPersistence']) {
    check(`harness ctx.${service} present`, ctx.get(service) !== undefined)
  }
  check(
    'fork resolves harness ctx.workspaceRegistry from its own scope',
    fork?.ctx?.get?.('workspaceRegistry') !== undefined,
  )
} catch (error) {
  failures.push(`boot threw: ${error?.stack ?? error}`)
  console.error(error?.stack ?? error)
} finally {
  try {
    await handle?.shutdown.shutdown(0)
  } catch (error) {
    console.error(`shutdown: ${error?.message ?? error}`)
  }
}

if (failures.length > 0) {
  console.error(`\nactivation-probe FAILED (${failures.length}):\n  - ${failures.join('\n  - ')}`)
  process.exit(1)
}
console.log('\nactivation-probe OK')
process.exit(0)
