import { defineConfig } from 'tsdown'
import baseConfig from '../../tsdown.base.ts'

// Sibling packages stay external: the bundle pins exact versions, and bundling
// them would create a second copy of the service classes in the profile.
export default defineConfig({
  ...baseConfig,
  entry: { index: 'src/index.ts', types: 'src/types.ts' },
})
