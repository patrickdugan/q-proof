// Builds dist/receipt-verifier.js from explorer/src/verifier.ts and the Q-Proof core (../core), so the
// browser checks receipts, timestamps, custody and ledger proofs with the same code as the wallets and the
// server. Uses the core's own esbuild and dependencies: run `npm ci` in ../core first.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('..', import.meta.url));
const core = join(here, '..', 'core');
const requireCore = createRequire(join(core, 'package.json'));
await requireCore('esbuild').build({
  entryPoints: [join(here, 'src', 'verifier.ts')],
  outfile: join(here, 'dist', 'receipt-verifier.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  nodePaths: [join(core, 'node_modules')],
  inject: [join(here, 'scripts', 'node-shims.js')],
  minify: true,
  legalComments: 'none',
});
console.log('Built dist/receipt-verifier.js from src/verifier.ts and', core);
