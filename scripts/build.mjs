#!/usr/bin/env node
/**
 * Build every package with tsdown, one process per package.
 *
 * `pnpm -r run build` runs tsdown once per package, but tsdown resolves relative
 * `entry` paths against the process working directory (the repository root), so
 * `src/index.ts` never resolves. Running `pnpm exec tsdown` from inside each
 * package directory makes the paths mean what they say; pnpm exec finds the
 * workspace's single tsdown binary.
 *
 * `--watch` starts one watcher per package instead of a one-off build.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const watch = process.argv.includes('--watch')
const packagesRoot = join(repoRoot, 'packages')

const packages = readdirSync(packagesRoot)
  .map((name) => join(packagesRoot, name))
  .filter((dir) => statSync(dir).isDirectory() && existsSync(join(dir, 'tsdown.config.ts')))

let failed = false
for (const dir of packages) {
  console.log(`\n== ${dir.slice(repoRoot.length + 1)}`)
  const result = spawnSync('pnpm', ['exec', 'tsdown', ...(watch ? ['--watch'] : [])], {
    cwd: dir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: process.env,
  })
  if (result.status !== 0 && !watch) failed = true
}
if (failed) process.exit(1)
