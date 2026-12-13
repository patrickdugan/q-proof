import { Buffer } from 'buffer';
import { Transaction } from 'bitcoinjs-lib';
import * as electrum from '../../blue_modules/BlueElectrum';
import { setNetworkForTests } from '../../blue_modules/qproof/network';

jest.mock('../../blue_modules/BlueElectrum', () => ({
  ensureConnected: jest.fn(async () => true),
  multiGetHistoryByAddress: jest.fn(),
  multiGetTransactionByTxid: jest.fn(),
  getTransactionMerkle: jest.fn(),
  getBlockHeader: jest.fn(),
  getCurrentBlockTip: jest.fn(async () => 105),
}));

// Share is offered only after the device itself sees a confirmed spend.
describe('spendProven', () => {
  const fundTxid = 'ab'.repeat(32);
  const spend = new Transaction();
  spend.addInput(Buffer.from(fundTxid, 'hex').reverse(), 1);
  spend.addOutput(Buffer.from('0014' + '11'.repeat(20), 'hex'), 1000n);
  const spendId = spend.getId();
  // A one-transaction block: its Merkle root is the txid itself (internal byte order).
  const header = '00'.repeat(36) + Buffer.from(spendId, 'hex').reverse().toString('hex') + '00'.repeat(12);

  beforeEach(() => {
    setNetworkForTests('signet');
    jest
      .mocked(electrum.multiGetTransactionByTxid)
      .mockImplementation(async (ids: string[]) => Object.fromEntries(ids.map(i => [i, i === spendId ? spend.toHex() : undefined])) as any);
    jest.mocked(electrum.getBlockHeader).mockImplementation(async (h: number) => (h === 100 ? header : null) as any);
    jest.mocked(electrum.getTransactionMerkle).mockResolvedValue({ height: 100, pos: 0, branch: [] });
  });
  afterAll(() => setNetworkForTests('mainnet'));

  it('is true for a confirmed transaction that spends the outpoint', async () => {
    jest.mocked(electrum.multiGetHistoryByAddress).mockResolvedValue({
      a: [
        { tx_hash: fundTxid, height: 90, address: 'a' },
        { tx_hash: spendId, height: 100, address: 'a' },
      ],
    } as any);
    const { spendProven } = await import('../../blue_modules/qproof/core-chain');
    expect(await spendProven(fundTxid, 1, 'a')).toBe(true);
    expect(await spendProven(fundTxid, 0, 'a')).toBe(false); // spends another output
  });

  it('is false when the server only says the coin is gone, or the spend is unconfirmed or unproven', async () => {
    const { spendProven } = await import('../../blue_modules/qproof/core-chain');
    jest.mocked(electrum.multiGetHistoryByAddress).mockResolvedValue({ a: [{ tx_hash: fundTxid, height: 90, address: 'a' }] } as any);
    expect(await spendProven(fundTxid, 1, 'a')).toBe(false);
    jest.mocked(electrum.multiGetHistoryByAddress).mockResolvedValue({ a: [{ tx_hash: spendId, height: 0, address: 'a' }] } as any);
    expect(await spendProven(fundTxid, 1, 'a')).toBe(false);
    jest.mocked(electrum.multiGetHistoryByAddress).mockResolvedValue({ a: [{ tx_hash: spendId, height: 100, address: 'a' }] } as any);
    jest.mocked(electrum.getTransactionMerkle).mockResolvedValue({ height: 100, pos: 0, branch: ['cd'.repeat(32)] });
    expect(await spendProven(fundTxid, 1, 'a')).toBe(false); // branch does not reach the header's root
  });
});
