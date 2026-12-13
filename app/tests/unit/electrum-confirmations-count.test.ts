import fs from 'fs';
import path from 'path';

// Regression: when a server gives no verbose transactions (mempool-electrs, the signet and testnet4 defaults),
// confirmations are worked out from the block height. A transaction in the newest block has one confirmation,
// so the count is tip - height + 1; tip - height showed it as pending, and Q-Proof receipts came one block late.
test('confirmations from block height count the newest block as one confirmation', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../blue_modules/BlueElectrum.ts'), 'utf8');
  expect(src).toContain('ret.confirmations = estimateCurrentBlockheight() - txhashHeightCache[ret.txid] + 1;');
  expect(src).toContain('if (ret.confirmations < 1) {');
});
