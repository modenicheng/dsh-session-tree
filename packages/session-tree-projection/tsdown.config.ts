import { defineConfig } from 'tsdown'
import baseConfig from '../../tsdown.base.ts'

/**
 * One entry, plain ESM: the Loader executes `lib/index.js`, which registers the
 * `sessionTimeline` projection unit on `ctx.sessionProjections`. Types are
 * re-exported through the `./types` subpath so Client packages can name the
 * wire value without loading this Cordis module.
 */
export default defineConfig({
  ...baseConfig,
  entry: { index: 'src/index.ts', types: 'src/types.ts' },
})
