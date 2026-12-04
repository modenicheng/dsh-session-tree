#!/usr/bin/env node
/**
 * M2 activation probe: boot the composed `ci-smoke` profile in-process and
 * assert the M2 wiring came alive, on top of what `activation-probe.mjs`
 * already asserts for M1.
 *
 *   DSH_ENTRY=<dsh lib/bin.js> DSH_HOME=<disposable home> node scripts/activation-probe-m2.mjs [profile]
 *
 * Asserts:
 * 1. the `sessionTimeline` projection definition is registered on
 *    `ctx.sessionProjections` (the registry's `summaryKeys()` — the stable
 *    runtime key set of registered client-visible units — must contain it);
 * 2. a snapshot read of the projection registry serves the `sessionTimeline`
 *    key shape for a session (empty values are fine; the key must not throw
 *    as unknown);
 * 3. the four model tools are registered on `ctx.tools` (global
 *    registrations are visible to every agent scope; the calling agent is
 *    resolved per call, so the global view IS the registration proof);
 * 4. the M2 rows' Config defaults were materialized by the Loader.
 *
 * Everything resolves from the harness installation named by `DSH_ENTRY`,
 * never from this repository.
 */
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { runContextProbe } from './context-probe.mjs'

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

  // 1. The sessionTimeline projection unit is registered. `summaryKeys()` is
  // the registry's stable runtime key set of client-visible units; the
  // timeline unit declares no `summary: false`, so its key must be present.
  const projections = ctx.get('sessionProjections')
  check('ctx.sessionProjections is live', projections !== undefined)
  let summaryKeys
  try {
    summaryKeys = projections?.summaryKeys?.()
  } catch {
    summaryKeys = undefined
  }
  const keysListed = summaryKeys instanceof Set ? [...summaryKeys].sort() : undefined
  check(
    'sessionTimeline definition registered (summaryKeys)',
    summaryKeys instanceof Set && summaryKeys.has('sessionTimeline'),
    keysListed?.join(','),
  )

  // 2. A zero-I/O read with the timeline key does not treat it as unknown:
  //    `viewCheckpoint` validates the requested keys against the registered
  //    client-visible units. A fresh profile has no sessions, so the expected
  //    result is an empty values object — the point is that the read path
  //    accepts the key (per-session fold equality is the unit tests' job).
  let checkpointRead = false
  let checkpointDetail = ''
  try {
    const values = projections?.viewCheckpoint?.({}, ['sessionTimeline'])
    checkpointRead = values !== undefined && typeof values === 'object'
    checkpointDetail = JSON.stringify(values)
  } catch (error) {
    checkpointDetail = error?.message ?? String(error)
  }
  check(
    'projection viewCheckpoint read accepts the sessionTimeline key',
    checkpointRead,
    checkpointDetail,
  )

  // 3. The three tree tools and the timeline tool are registered globally —
  //    the same registration shape `dsh-tool-session-query` ships with.
  const tools = ctx.get('tools')
  check('ctx.tools is live', tools !== undefined)
  for (const name of [
    'session_tree',
    'session_checkpoint',
    'session_compact',
    'session_timeline',
    'context_checkpoint',
    'context_timeline',
    'context_compact',
    'context_tree_query',
    'context_prune',
  ]) {
    let definition
    try {
      definition = tools?.get?.(name)
    } catch {
      definition = undefined
    }
    check(
      `tool ${name} registered`,
      definition !== undefined && definition !== null,
      typeof definition?.description === 'string' ? definition.description.slice(0, 60) : '',
    )
  }

  // 4. The M2 rows' Config defaults were materialized by the Loader (static
  //    Config read off each class).
  const projectionRow = ctx.get('sessionTreeProjection')
  check(
    'projection config defaults applied (estimateTokens=false)',
    projectionRow?.config?.estimateTokens === false,
    JSON.stringify(projectionRow?.config),
  )
  const treeToolsRow = ctx.get('toolSessionTree')
  check(
    'tree tools config defaults applied (allowStart=false, rateLimitPerTurn=3)',
    treeToolsRow?.config?.allowStart === false && treeToolsRow?.config?.rateLimitPerTurn === 3,
    JSON.stringify(treeToolsRow?.config),
  )
  const timelineToolRow = ctx.get('toolSessionTimeline')
  check(
    'timeline tool config defaults applied (maxSegments=80, showToolNames=true, estimateTokens=false)',
    timelineToolRow?.config?.maxSegments === 80 &&
      timelineToolRow?.config?.showToolNames === true &&
      timelineToolRow?.config?.estimateTokens === false,
    JSON.stringify(timelineToolRow?.config),
  )
  await runContextProbe(ctx, requireFromDsh)
  check('context checkpoint, pruning and handoff reached the next real AgentLoop requests', true)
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
  console.error(
    `\nactivation-probe-m2 FAILED (${failures.length}):\n  - ${failures.join('\n  - ')}`,
  )
  process.exit(1)
}
console.log('\nactivation-probe-m2 OK')
process.exit(0)
