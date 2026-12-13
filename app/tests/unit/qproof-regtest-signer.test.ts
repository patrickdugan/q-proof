import { signBinding, regtestSignerAvailable } from '../../blue_modules/qproof/bitcoin';

jest.mock('../../blue_modules/qproof/mainnet-build', () => ({ usesNativeMainnetWallet: true, isAndroidMainnetBuild: true }));

// In a mainnet build the regtest demo signer refuses before reading any key.
test('the regtest demo signer is off in mainnet builds', () => {
  expect(regtestSignerAvailable()).toBe(false);
  const wallet = {
    getID: () => 'w',
    _getExternalAddressByIndex: () => 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    _getInternalAddressByIndex: () => 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    _getWIFbyAddress: jest.fn(() => false as const),
  };
  expect(() =>
    signBinding(wallet, { txid: 'aa'.repeat(32), vout: 0, address: 'bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080', value_sats: 1 }, 'm'),
  ).toThrow(/not part of mainnet builds/);
  expect(wallet._getWIFbyAddress).not.toHaveBeenCalled();
});
