import { QA_CLOUD_URL, QA_SAMPLE_TRANSACTIONS } from '../../blue_modules/qproof/qa-flags';
import { QPROOF_CLOUD_KEY_ID, QPROOF_CLOUD_URL, qproofCloudUrl, qproofExplorerTxUrl } from '../../blue_modules/qproof/registry-config';
import { activeNetwork } from '../../blue_modules/qproof/network';

test('QA switches are off in committed code', () => {
  expect(QA_SAMPLE_TRANSACTIONS).toBe(false);
  expect(QA_CLOUD_URL).toBe('');
});

test('the production registry URL, once set, is plain https with no path', () => {
  if (QPROOF_CLOUD_URL) expect(QPROOF_CLOUD_URL).toMatch(/^https:\/\/[a-z0-9.-]+$/);
});

test('a shipped registry key fingerprint is well formed', () => {
  if (QPROOF_CLOUD_KEY_ID) expect(QPROOF_CLOUD_KEY_ID).toMatch(/^key_[a-f0-9]{96}$/);
});

test('the server address is plain https, and an explorer link names a test network', () => {
  if (qproofCloudUrl()) expect(qproofCloudUrl()).toMatch(/^https:\/\/[a-z0-9.-]+$/);
  const net = new URL('https://x.invalid' + qproofExplorerTxUrl('ab'.repeat(32)).replace(/^https:\/\/[^/]+/, '')).searchParams.get('net');
  expect(net).toBe(activeNetwork() === 'mainnet' ? null : activeNetwork());
});
