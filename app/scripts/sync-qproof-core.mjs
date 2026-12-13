// Copies the Q-Proof core verifier (../core/src) into blue_modules/qproof/core byte for byte, and writes a
// manifest of SHA-256 hashes. The app verifies receipts and custody with this copy, so the wallets, the
// server and the explorer all run the same verifier. A unit test fails if the copy drifts from ../core/src.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const src = join(app, '..', 'core', 'src');
const dst = join(app, 'blue_modules', 'qproof', 'core');
rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
const manifest = {};
for (const f of readdirSync(src).filter(f => f.endsWith('.ts')).sort()) {
  const bytes = readFileSync(join(src, f));
  writeFileSync(join(dst, f), bytes);
  manifest[f] = createHash('sha256').update(bytes).digest('hex');
}
writeFileSync(join(dst, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('Copied', Object.keys(manifest).length, 'core files into', dst);
