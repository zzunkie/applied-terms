// Bundles the /api server into one file for the Amplify Node.js adapter (amplify.jsonc runs it
// before the adapter). The adapter's dependency trace fails a file that reads import.meta before
// any import even when it is a valid module, which unpdf's PDF.js build does, so the server ships
// as a bundle that starts with an import.
import { build } from 'esbuild'

await build({
  entryPoints: [process.argv[2] ?? 'server/index.mjs'],
  outfile: process.argv[3] ?? '.server/index.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'warning',
})
