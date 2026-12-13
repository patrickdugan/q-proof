// Source ZIPs have no Git history. Keep their supplied build metadata and apply
// the committed compatibility patches without running Git-dependent generators.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
for (const [name, value] of Object.entries({
  'current-branch.json': 'qproof-tester-package',
  'release-notes.json': 'QProof private Bitcoin tester build. See the supplied release notes and software status guide.',
})) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(value) + '\n');
}
const result = spawnSync(process.execPath, [require.resolve('patch-package/index.js'), '--error-on-fail'], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status || 0;
