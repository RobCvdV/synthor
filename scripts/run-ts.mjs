// Runs a TypeScript module from this repo (its `main(args)` export) through Vite's
// SSR loader, so scripts can use the app's code without a separate TS runner.
//   node scripts/run-ts.mjs scripts/in-sides.ts [args…]
import { createServer } from 'vite'

const [entry, ...args] = process.argv.slice(2)
const server = await createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
try {
  const mod = await server.ssrLoadModule(entry)
  await mod.main(args)
} finally {
  await server.close()
}
