import fs from 'fs';
import path from 'path';

// Regression: the automatic receipt ran only when the number of transactions changed, so a coin first seen
// unconfirmed never got its receipt when it confirmed. The effect must also re-run when the confirmed count changes.
test('automatic receipts re-run when a transaction confirms', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../screen/wallets/WalletsList.tsx'), 'utf8');
  const effect = src.slice(src.indexOf('const focusedConfirmedCount'), src.indexOf('const walletsCount'));
  expect(effect).toContain('autoProveIncoming(focusedMainnetWallet)');
  expect(effect).toMatch(/\[focusedMainnetWallet, focusedTxCount, focusedConfirmedCount\]/);
});
