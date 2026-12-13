// Copies the receipt verifier from the BlueWallet app so the server checks receipts with the exact code the
// phones and the browser explorer use. test/vendor.test.ts fails if the copies drift from the app.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('..', import.meta.url));
const app = process.env.QPROOF_APP_DIR ?? [join(here, '..', 'app'), join(here, '..', 'bluewallet')].find(p => existsSync(p));
const target = join(here, 'src', 'vendor');
mkdirSync(join(target, 'qproof'), { recursive: true });
// mainnet-receipt.ts and custody.ts are no longer copied: the app now verifies with the Q-Proof core, and the
// server imports the core directly. The copies in src/vendor are frozen test-fixture helpers.
for (const file of ['qproof/crypto.ts', 'qproof/registry-verify.ts', 'noble_ecc.ts']) {
  copyFileSync(join(app, 'blue_modules', file), join(target, file));
}
console.log('Verifier copied from', app);
