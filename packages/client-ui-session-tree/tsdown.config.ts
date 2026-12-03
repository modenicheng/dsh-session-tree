import { defineConfig } from 'tsdown'
import baseConfig from '../../tsdown.base.ts'

// The Client package ships two entries: the Host-side no-op (`lib/index.js`,
// what the Loader executes on the Host) and the browser module (`lib/client.js`,
// what the module table loads). The browser module imports React only through
// the table at runtime, so React is never a dependency here.
export default defineConfig({
  ...baseConfig,
  entry: { index: 'src/index.ts', client: 'src/client/index.tsx' },
  platform: 'neutral',
})
