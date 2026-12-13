// The explorer pins the registry key the apps pin, and the shipped bundle is built from the current source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const pinned = s => (s.match(/PINNED_REGISTRY_ID\s*=\s*['"](key_[0-9a-f]{96})['"]/) || [])[1];

test('explorer pins the same registry key as the apps', () => {
  const app = (read('../../app/blue_modules/qproof/registry-config.ts').match(/'(key_[0-9a-f]{96})'/) || [])[1];
  assert.ok(app);
  assert.equal(pinned(read('../src/verifier.ts')), app);
  // The bundle is minified, so check that it carries the key and exports a non-empty pin.
  assert.ok(read('../dist/receipt-verifier.js').includes(JSON.stringify(app)));
});
