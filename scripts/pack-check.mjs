#!/usr/bin/env node
/**
 * Package-content assertions for every publishable package in the workspace.
 *
 *   node scripts/pack-check.mjs           check the source directories as they
 *                                         will be published (`--require-build`
 *                                         is off, so unbuilt lib/ is tolerated)
 *   node scripts/pack-check.mjs --require-build
 *                                         additionally require built entries —
 *                                         used after `pnpm build` in CI
 *   node scripts/pack-check.mjs --pack    run `pnpm pack` per package into
 *                                         .pack-check/, unpack, and assert the
 *                                         tarballs instead of the directories
 *
 * Rules encoded here are the two hard rules from the plan (PLAN §4):
 *
 *  R1  `@deepseek-ai/*` may appear only under peerDependencies (and
 *      devDependencies, for local type-checking). Any of them in `dependencies`
 *      makes pnpm install a second copy of Cordis or a harness service into the
 *      profile, which silently produces two class identities.
 *  R2  The tarball must contain everything needed at runtime: `lib/`, the bundle
 *      patch, locale JSON, the icon, and (for bundles) docs/DETAIL*.md.
 *  R3  `workspace:*` specs must survive as `workspace:*` in the manifest; pnpm
 *      rewrites them to exact versions only at publish time.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = new Set(process.argv.slice(2))
const requireBuild = args.has('--require-build')
const packMode = args.has('--pack')
const packDir = join(repoRoot, '.pack-check')

const DSCOPE = '@deepseek-ai/'
const failures = []
const warnings = []

function fail(label, message) {
  failures.push(`${label}: ${message}`)
}
function warn(label, message) {
  warnings.push(`${label}: ${message}`)
}

function packageDirs() {
  const packagesRoot = join(repoRoot, 'packages')
  // A bundle is a directory without src/: it ships a patch and assets only.
  return readdirSync(packagesRoot)
    .map((name) => join(packagesRoot, name))
    .filter((dir) => statSync(dir).isDirectory() && existsSync(join(dir, 'package.json')))
    .sort()
}

function listFiles(dir, prefix = '') {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), rel))
    else out.push(rel)
  }
  return out
}

function checkManifest(label, manifest) {
  const deps = manifest.dependencies ?? {}
  for (const name of Object.keys(deps)) {
    if (name.startsWith(DSCOPE)) {
      fail(label, `${name} must be a peerDependency (R1), not a dependency`)
    }
  }
  const peers = manifest.peerDependencies ?? {}
  const devDeps = manifest.devDependencies ?? {}
  for (const name of Object.keys(peers)) {
    if (!name.startsWith(DSCOPE) && name !== '@deepseek-ai/cordis') continue
    if (devDeps[name] === undefined) {
      warn(
        label,
        `peer ${name} has no devDependency copy — local type-checking and tests will not resolve it`,
      )
    }
  }
  if (manifest.publishConfig?.access !== 'public') {
    fail(label, 'publishConfig.access must be "public"')
  }
  if (manifest.repository?.url === undefined) fail(label, 'repository.url is missing')
  if (manifest.license !== 'MIT') fail(label, 'license must be MIT')
  if (manifest.engines?.dsh === undefined) {
    fail(label, 'engines.dsh is missing; installation checks it before anything else')
  }
  if (manifest.engines?.node === undefined) fail(label, 'engines.node is missing')
  for (const [name, spec] of Object.entries({ ...deps, ...peers })) {
    if (name.startsWith('@modenicheng/') && !String(spec).startsWith('workspace:')) {
      fail(label, `sibling ${name} must use workspace:* until publish (R3), found ${spec}`)
    }
  }
  if (Array.isArray(manifest.files)) {
    for (const pattern of ['lib', 'locale/*.json']) {
      if (
        manifest.dsh?.bundle !== undefined &&
        !manifest.files.some((file) => file.startsWith(pattern))
      ) {
        warn(label, `files[] does not list ${pattern}; check the packed tarball by hand`)
      }
    }
  }
}

/** Files the manifest promises are present once the package is packed. */
function checkBundleFiles(label, dir, files) {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  if (manifest.dsh?.bundle === undefined) return
  const required = ['cordis.patch.yml', 'icon.svg', 'locale/en.json', 'docs/DETAIL.md']
  for (const file of required) {
    if (!files.includes(file)) fail(label, `bundle is missing ${file} (R2)`)
  }
  const hasZhDetail = files.includes('docs/DETAIL.zh.md')
  if (!hasZhDetail)
    warn(label, 'bundle has no docs/DETAIL.zh.md; the zh locale meta.detail will 404')
}

function checkBuildFiles(label, dir, files) {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const needsLib = requireBuild || files.some((file) => file.startsWith('lib/'))
  if (!needsLib) return
  const main = typeof manifest.main === 'string' ? manifest.main.replace(/^\.\//, '') : undefined
  if (main !== undefined && !files.includes(main))
    fail(label, `built entry ${main} is missing (run pnpm build)`)
  if (main === undefined) fail(label, 'package.json main is missing')
  if (manifest.dsh?.client !== undefined && !files.includes('lib/client.js')) {
    fail(label, 'client package is missing lib/client.js (run pnpm build)')
  }
}

function checkDirectory(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const label = manifest.name ?? dir
  checkManifest(label, manifest)
  const files = listFiles(dir).filter(
    (file) =>
      !file.startsWith('node_modules/') &&
      !file.startsWith('src/') &&
      !file.endsWith('.tsbuildinfo'),
  )
  checkBundleFiles(label, dir, files)
  checkBuildFiles(label, dir, files)
  return label
}

function packAndCheck(dir) {
  mkdirSync(packDir, { recursive: true })
  const before = new Set(readdirSync(packDir))
  execFileSync('pnpm', ['pack', '--pack-destination', packDir], { cwd: dir, stdio: 'pipe' })
  const tarball = readdirSync(packDir).find((file) => !before.has(file) && file.endsWith('.tgz'))
  if (tarball === undefined) {
    fail(dir, 'pnpm pack produced no tarball')
    return
  }
  const unpackDir = join(packDir, 'unpacked')
  rmSync(unpackDir, { recursive: true, force: true })
  mkdirSync(unpackDir, { recursive: true })
  execFileSync('tar', ['-xzf', join(packDir, tarball), '-C', unpackDir], { stdio: 'pipe' })
  const packedRoot = join(unpackDir, 'package')
  const manifest = JSON.parse(readFileSync(join(packedRoot, 'package.json'), 'utf8'))
  const label = `${manifest.name} (tarball)`
  checkManifest(label, manifest)
  const files = listFiles(packedRoot)
  checkBundleFiles(label, packedRoot, files)
  checkBuildFiles(label, packedRoot, files)
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    if (name.startsWith('@modenicheng/') && String(spec).startsWith('workspace:')) {
      fail(label, `${name} still says workspace:* in the tarball (pnpm publish would rewrite it)`)
    }
  }
}

const dirs = packageDirs()
if (dirs.length === 0) fail('workspace', 'no packages found')
for (const dir of dirs) {
  if (packMode) packAndCheck(dir)
  else checkDirectory(dir)
}

if (warnings.length > 0) {
  console.error(`\n${warnings.length} warning(s):`)
  for (const warning of warnings) console.error(`  ! ${warning}`)
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failure(s):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`\npack-check: ${dirs.length} package(s) OK${packMode ? ' (tarballs)' : ''}`)
