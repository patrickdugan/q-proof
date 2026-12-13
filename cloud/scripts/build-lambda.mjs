// Bundles the Lambda handlers into one ESM file. AWS SDK clients are bundled too, so the deployed code does not
// depend on whichever SDK version the Lambda runtime happens to ship.
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';

rmSync('dist/lambda', { recursive: true, force: true });
mkdirSync('dist/lambda', { recursive: true });
await build({
  entryPoints: ['src/handlers.ts'],
  outfile: 'dist/lambda/index.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
console.log('Built dist/lambda/index.mjs');
