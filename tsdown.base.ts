import type { UserConfig } from 'tsdown'

/**
 * Every package extends this config. DSH loads a plugin's built `lib/`, so the
 * build has to emit plain ESM that imports the harness runtime through its
 * package names: `@deepseek-ai/*` stays external (never bundled) because the
 * running DSH installation owns the single instance of each service.
 *
 * Declaration files land beside the JavaScript (`lib/index.d.ts`) and are
 * re-exported by the `./types` subpath where a package has one.
 */
export const baseConfig: UserConfig = {
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  dts: true,
  sourcemap: true,
  clean: true,
  fixedExtension: false,
  deps: {
    neverBundle: [/^@deepseek-ai\//, /^@modenicheng\//],
  },
  outputOptions: {
    entryFileNames: '[name].js',
  },
}

export default baseConfig
