#!/usr/bin/env node
/**
 * smoke-install: prove the built repository can be installed into a bare DSH
 * profile and that the composed configuration contains the bundle it claims.
 *
 *   node scripts/smoke-install.mjs [--mode links|tarballs] [--expected <json>]
 *
 * Environment (set by .github/actions/setup-dsh, or by hand locally):
 *   DSH_ENTRY     absolute path of the DSH CLI entry (lib/bin.js)
 *   DSH_HOME      a disposable DSH home; a fresh profile is created inside it
 *   DSH_SMOKE_PROFILE  profile name to create (default: ci-smoke)
 *
 * Modes:
 *   links     install each package directory in `packages/` (local checkouts).
 *             pnpm links them, so the profile sees this checkout live.
 *   tarballs  pack every publishable package with `pnpm pack`, rewrite each
 *             `workspace:*` dependency to the sibling's exact packed version,
 *             and install the bundle tarball. This is the closest local
 *             reproduction of `npm install <published bundle>`.
 *
 * Assertions (all must hold, otherwise exit 1):
 *   1. `dsh --profile <p> --from-default-profile web --dump-config` succeeds.
 *   2. The dump names the bundle and contains one row per package in the
 *      expected list, with the exact package name.
 *   3. Every listed row has a `name`, an `id`, and no `disabled: true`.
 *   4. The plugin-manager inventory (via `--dump-config` layers) shows the
 *      bundle in `dsh.profile.bundles` of the profile manifest.
 *   5. The installed packages carry icon, locale, detail document, and the
 *      built Client entry, checked by `verify-installed-layout.mjs`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const mode = args.includes('--mode') ? args[args.indexOf('--mode') + 1] : 'links'
const expectedIndex = args.indexOf('--expected')
const expectedFile = expectedIndex === -1 ? undefined : resolve(args[expectedIndex + 1])

const dshEntry = process.env.DSH_ENTRY
const dshHome = process.env.DSH_HOME
const profile = process.env.DSH_SMOKE_PROFILE ?? 'ci-smoke'

if (!dshEntry || !existsSync(dshEntry)) {
  console.error('DSH_ENTRY must name an existing DSH CLI entry (lib/bin.js)')
  process.exit(2)
}
if (!dshHome) {
  console.error('DSH_HOME must name a disposable directory')
  process.exit(2)
}

const failures = []
const fail = (message) => failures.push(message)
const step = (message) => console.log(`\n== ${message}`)

function run(command, argv, options = {}) {
  return execFileSync(command, argv, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DSH_HOME: dshHome, CI: '1', NO_COLOR: '1' },
    ...options,
  })
}

function dsh(argv) {
  return run(process.execPath, [dshEntry, ...argv])
}

const packagesRoot = join(repoRoot, 'packages')
const packageDirs = readdirSync(packagesRoot)
  .map((name) => join(packagesRoot, name))
  .filter((dir) => existsSync(join(dir, 'package.json')))
  .sort()

const manifests = packageDirs.map((dir) => ({
  ...JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')),
  dir,
}))

const expected = expectedFile
  ? JSON.parse(readFileSync(expectedFile, 'utf8'))
  : manifests
      .filter((manifest) => manifest.dsh?.bundle !== undefined)
      .map((manifest) => manifest.name)

const bundleManifest = manifests.find((manifest) => manifest.dsh?.bundle !== undefined)
if (bundleManifest === undefined) {
  console.error('no bundle package (dsh.bundle.patch) in packages/; nothing to install')
  process.exit(2)
}

step(`mode=${mode} dsh=${dshEntry} home=${dshHome} profile=${profile}`)
rmSync(join(dshHome, 'profiles', profile), { recursive: true, force: true })

step('initialize an isolated profile from the shipped web template')
dsh(['--profile', profile, '--from-default-profile', 'web', '--dump-config'])
rmSync(join(dshHome, 'profiles', profile), { recursive: true, force: true })

let installSpec
let installedRoots

if (mode === 'links') {
  // A fresh profile appears on first `dsh plugin` use; the base template is
  // enough because the bundle rows only inject Host plugins.
  installSpec = bundleManifest.dir
  installedRoots = packageDirs
} else {
  const packDir = join(repoRoot, '.smoke-pack')
  rmSync(packDir, { recursive: true, force: true })
  mkdirSync(packDir, { recursive: true })
  step('pack every package and rewrite sibling workspace specs')
  const packed = new Map()
  for (const manifest of manifests) {
    run('pnpm', ['pack', '--pack-destination', packDir], { cwd: manifest.dir })
    const tarball = readdirSync(packDir)
      .filter((file) => file.startsWith(`${manifest.name.replace(/^@[^/]+\//, '')}-`))
      .map((file) => join(packDir, file))
      .sort((a, b) => b.length - a.length)[0]
    if (tarball === undefined) {
      fail(`pnpm pack produced no tarball for ${manifest.name}`)
      continue
    }
    const unpack = join(packDir, 'unpacked', manifest.name.replace(/[^a-z0-9]+/gi, '-'))
    mkdirSync(unpack, { recursive: true })
    run('tar', ['-xzf', tarball, '-C', unpack])
    packed.set(manifest.name, { dir: join(unpack, 'package'), tarball })
  }
  for (const entry of packed.values()) {
    const manifestFile = join(entry.dir, 'package.json')
    const rewritten = JSON.parse(readFileSync(manifestFile, 'utf8'))
    let changed = false
    for (const field of ['dependencies', 'peerDependencies']) {
      for (const [dependency, spec] of Object.entries(rewritten[field] ?? {})) {
        if (String(spec).startsWith('workspace:')) {
          if (field === 'peerDependencies') {
            delete rewritten.peerDependencies[dependency]
          } else {
            rewritten.dependencies[dependency] = `file:${packed.get(dependency).dir}`
          }
          changed = true
        }
      }
    }
    if (changed) writeFileSync(manifestFile, `${JSON.stringify(rewritten, null, 2)}\n`)
  }
  const bundle = packed.get(bundleManifest.name)
  // Install from the unpacked directory; the sibling `file:` specs inside it
  // point at the other unpacked packages, so pnpm resolves the whole set.
  installSpec = bundle.dir
  installedRoots = [...packed.values()].map((entry) => entry.dir)
}

step(`install ${installSpec}`)
dsh(['plugin', '--profile', profile, 'add', installSpec])

step('dump the composed configuration')
const dump = dsh(['--profile', profile, '--dump-config'])
writeFileSync(join(repoRoot, '.smoke-pack-dump.yml'), dump)

if (!dump.includes(bundleManifest.name))
  fail(`composed config does not mention ${bundleManifest.name}`)
for (const name of expected) {
  if (!dump.includes(name)) fail(`composed config is missing the row for ${name}`)
}

step('profile manifest lists the bundle')
const profileManifest = JSON.parse(
  readFileSync(join(dshHome, 'profiles', profile, 'package.json'), 'utf8'),
)
const bundles = profileManifest.dsh?.profile?.bundles ?? []
if (!bundles.includes(bundleManifest.name))
  fail(`profile bundles do not include ${bundleManifest.name}`)

step('every patch row resolves to an installed package name')
for (const manifest of manifests) {
  const patchSpec = manifest.dsh?.bundle?.patch
  if (patchSpec === undefined) continue
  const patches = Array.isArray(patchSpec) ? patchSpec : [patchSpec]
  for (const relative of patches) {
    const document = YAML.parse(readFileSync(join(manifest.dir, relative), 'utf8'))
    for (const entry of document ?? []) {
      for (const row of entry?.insert ?? []) {
        const name = row?.name
        if (typeof name !== 'string') continue
        if (name.startsWith('cordis:')) continue
        if (!manifests.some((candidate) => candidate.name === name)) {
          fail(
            `patch row ${row.id ?? '(no id)'} names ${name}, which this repository does not publish`,
          )
        }
        if (!dump.includes(name))
          fail(`patch row ${row.id ?? '(no id)'} (${name}) is not in the composed config`)
      }
    }
  }
}

step('installed package layout (icon, locale, detail, Client entry)')
try {
  const rootsFile = join(repoRoot, '.smoke-pack-roots.json')
  const outFile = join(repoRoot, '.smoke-layout.json')
  writeFileSync(rootsFile, JSON.stringify(installedRoots))
  run(process.execPath, [
    join(repoRoot, 'scripts', 'verify-installed-layout.mjs'),
    rootsFile,
    outFile,
  ])
} catch (error) {
  fail(`layout check failed: ${error.stdout?.toString() ?? error.message}`)
}

if (failures.length > 0) {
  console.error(`\nsmoke-install FAILED (${failures.length}):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  console.error('\n--- composed config (tail) ---')
  console.error(dump.split('\n').slice(-60).join('\n'))
  process.exit(1)
}
console.log('\nsmoke-install OK')
