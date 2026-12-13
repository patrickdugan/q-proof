import fs from 'fs';
import path from 'path';

// Regression: the import button (receipts and custody proofs) was hidden once the output had a receipt. Receipts
// now arrive on their own at the first confirmation, so a recipient could never import the sender's custody proof.
test('custody proofs can still be imported after the automatic receipt', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../screen/transactions/TransactionStatus.tsx'), 'utf8');
  const at = src.indexOf('testID="QProofImportReceipt"');
  const cond = src.slice(src.lastIndexOf('{', src.lastIndexOf('<QProofPressable', at)), at);
  expect(cond).toContain('(!receipt || !hasCustody)');
});
