import fs from 'fs';
import path from 'path';

// Regression: the Send screen's early "Mainnet sending is locked" refusal ran on every network in the
// mainnet-flavoured builds (all iOS builds, the Android mainnet APK), so signet and testnet4 could not send.
// The lock guards real bitcoin only; the early refusal must check the chosen network like the broadcast check does.
test('the Send screen refuses early only on the main network', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../screen/send/SendDetails.tsx'), 'utf8');
  const fn = src.slice(src.indexOf('const refusedWhileLocked'), src.indexOf('const createTransaction'));
  expect(fn).toMatch(/!isMainnet\(\)|activeNetwork\(\) !== 'mainnet'/);
});
