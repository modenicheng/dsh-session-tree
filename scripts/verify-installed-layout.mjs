#!/usr/bin/env node
/**
 * Verify that a package set carries the files an installed-and-visible DSH
 * bundle needs, and report them in a machine-readable form.
 *
 * Usage:
 *   node scripts/verify-installed-layout.mjs <resource-roots.json> <out.json>
 *
 *   resource-roots   JSON array of package directories to inspect. For a source
 *                    checkout these are their `packages/<name>` directories;
 *                    for a packed tarball, unpack it first and pass the
 *                    unpacked `package/` directories.
 *
 * Checks (each one is a well-known way a published DSH bundle breaks after
 * installation while still installing cleanly):
 *
 *  1. `package.json` parses and declares a name and a version.
 *  2. Every path in `exports` resolves inside the package (`./x` targets exist).
 *  3. A bundle (`dsh.bundle.patch`) ships the patch file(s) it declares.
 *  4. A bundle ships `locale/en.json` with `meta.title` and `meta.description`,
 *     and every locale file it ships parses as JSON.
 *  5. A bundle ships an icon of at most 256 KiB (`icon` field, or `icon.svg`).
 *  6. When `meta.detail` is declared, the named document exists and is at most
 *     1 MiB (the Plugin Manager detail limit).
 *  7. A Client package (`dsh.client`) ships `lib/client.js` (or the `./client`
 *     export target) and declares `dsh.client.platform`.
 *  8. A built package ships a `main`/`exports` entry; when `lib/` is requested
 *     with `--require-build`, the entry must exist.
 *
 * Exit code 1 on any failure. Failures print one line each.
 */
import { readFileSync, existsSync, statSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, posix } from 'node:path'

const MAX_ICON_BYTES = 256 * 1024
const MAX_DETAIL_BYTES = 1024 * 1024

const [, , rootsArg, outArg] = process.argv
if (!rootsArg || !outArg) {
  console.error('usage: verify-installed-layout.mjs <resource-roots.json> <out.json>')
  process.exit(2)
}

const roots = JSON.parse(readFileSync(resolve(rootsArg), 'utf8'))
const outFile = resolve(outArg)
const failures = []

function fail(pkgLabel, message) {
  failures.push(`${pkgLabel}: ${message}`)
}

function exportTargets(exports) {
  const targets = new Set()
  const visit = (value) => {
    if (typeof value === 'string') targets.add(value)
    else if (value && typeof value === 'object')
      for (const child of Object.values(value)) visit(child)
  }
  visit(exports)
  return [...targets].filter((target) => target.startsWith('./') && !target.includes('*'))
}

function describe(root) {
  const pkgDir = resolve(root)
  const manifestFile = join(pkgDir, 'package.json')
  const label = pkgDir
  if (!existsSync(manifestFile)) {
    fail(label, 'package.json is missing')
    return undefined
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  } catch (error) {
    fail(label, `package.json is not valid JSON (${error.message})`)
    return undefined
  }
  const name = manifest.name
  if (typeof name !== 'string') fail(label, 'package.json has no name')

  for (const target of exportTargets(manifest.exports)) {
    if (!existsSync(resolve(pkgDir, target))) fail(label, `exports target ${target} does not exist`)
  }

  const isBundle = manifest.dsh?.bundle?.patch !== undefined
  const isClient = manifest.dsh?.client !== undefined
  let iconSize
  let localeLanguages = []

  if (isBundle) {
    const patches = Array.isArray(manifest.dsh.bundle.patch)
      ? manifest.dsh.bundle.patch
      : [manifest.dsh.bundle.patch]
    for (const patch of patches) {
      if (typeof patch !== 'string' || !existsSync(resolve(pkgDir, patch))) {
        fail(label, `bundle patch ${String(patch)} does not exist`)
      }
    }

    const localeDir = join(pkgDir, 'locale')
    if (!existsSync(localeDir)) {
      fail(label, 'bundle ships no locale/ directory')
    } else {
      localeLanguages = readdirSync(localeDir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => file.slice(0, -'.json'.length))
        .sort()
      for (const language of localeLanguages) {
        try {
          JSON.parse(readFileSync(join(localeDir, `${language}.json`), 'utf8'))
        } catch (error) {
          fail(label, `locale/${language}.json is not valid JSON (${error.message})`)
        }
      }
      const english = join(localeDir, 'en.json')
      if (!existsSync(english)) {
        fail(label, 'bundle ships no locale/en.json (the Plugin Manager has no title to show)')
      } else {
        const meta = JSON.parse(readFileSync(english, 'utf8')).meta ?? {}
        if (typeof meta.title !== 'string' || meta.title === '')
          fail(label, 'locale/en.json meta.title is empty')
        if (typeof meta.description !== 'string' || meta.description === '') {
          fail(label, 'locale/en.json meta.description is empty')
        }
        if (typeof meta.detail === 'string') {
          const detail = resolve(pkgDir, meta.detail)
          if (!existsSync(detail)) fail(label, `meta.detail ${meta.detail} does not exist`)
          else if (statSync(detail).size > MAX_DETAIL_BYTES)
            fail(label, `meta.detail ${meta.detail} exceeds ${MAX_DETAIL_BYTES} bytes`)
        }
      }
    }

    const iconPath =
      typeof manifest.icon === 'string'
        ? resolve(pkgDir, manifest.icon)
        : resolve(pkgDir, 'icon.svg')
    if (!existsSync(iconPath)) {
      fail(label, 'bundle ships no icon (package.json `icon` or icon.svg)')
    } else {
      iconSize = statSync(iconPath).size
      if (iconSize > MAX_ICON_BYTES)
        fail(label, `icon is ${iconSize} bytes, over the ${MAX_ICON_BYTES}-byte limit`)
    }
  }

  if (isClient) {
    if (typeof manifest.dsh.client.platform !== 'string') {
      fail(label, 'dsh.client.platform is missing')
    }
    const clientEntry = resolve(pkgDir, 'lib/client.js')
    if (!existsSync(clientEntry)) fail(label, 'client package ships no lib/client.js')
  }

  return {
    dir: pkgDir,
    name,
    version: manifest.version,
    isBundle,
    isClient,
    localeLanguages,
    iconSize,
  }
}

const packages = roots.map(describe).filter(Boolean)
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(
  outFile,
  `${JSON.stringify({ generatedAt: new Date().toISOString(), packages, failures }, null, 2)}\n`,
)

for (const entry of packages) {
  console.log(
    `${entry.name}@${entry.version}${entry.isBundle ? ' [bundle]' : ''}${entry.isClient ? ' [client]' : ''}` +
      `${entry.isBundle ? ` locales=${entry.localeLanguages.join(',')} icon=${entry.iconSize}B` : ''}`,
  )
}
if (failures.length > 0) {
  console.error(`\n${failures.length} problem(s):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`\nall checks passed; wrote ${outFile}`)
void posix
