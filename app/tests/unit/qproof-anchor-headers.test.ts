import { EsploraMainnetHeaders } from '../../blue_modules/qproof/core-chain';

jest.mock('../../blue_modules/BlueElectrum', () => ({}));

// Public OpenTimestamps calendars attest on Bitcoin's main chain, so on a test network the wallet reads the
// timestamp block's Merkle root from the main network's Esplora.
test('main-network roots for test-network timestamps', async () => {
  const header = '00'.repeat(36) + 'ab'.repeat(32) + '00'.repeat(12);
  const asked: string[] = [];
  const h = new EsploraMainnetHeaders('https://main.example/api', async url => {
    asked.push(url);
    if (url.endsWith('/blocks/tip/height')) return '980000';
    if (url.endsWith('/block-height/977800')) return 'cd'.repeat(32);
    if (url.endsWith('/block/' + 'cd'.repeat(32) + '/header')) return header;
    throw new Error('HTTP 404');
  });
  expect(await h.tipHeight()).toBe(980000);
  expect(Buffer.from((await h.merkleRootAt(977800))!).toString('hex')).toBe('ab'.repeat(32));
  expect(await h.merkleRootAt(1)).toBeNull();
  expect(h.kind).toBe('trusted');
  expect(asked.every(u => u.startsWith('https://main.example/api/'))).toBe(true);
});
