import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { cachedMainnetProof, readMainnetProof, subscribeToProofs } from '../blue_modules/qproof/mainnet-proof';
import { useStorage } from './context/useStorage';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import { demoHasReceipt } from '../blue_modules/qproof/demo-transactions';

export function useQProofReceipt(walletId?: string, txid?: string) {
  const { wallets } = useStorage();
  const relatedWalletIds = useMemo(() => wallets.map(wallet => wallet.getID()), [wallets]);
  const valid = usesNativeMainnetWallet && !!walletId && /^[a-f0-9]{64}$/.test(txid ?? '');
  const get = () => valid ? cachedMainnetProof(walletId!, txid!) : null;
  const receipt = useSyncExternalStore(subscribeToProofs, get, get);
  useEffect(() => {
    if (valid) void readMainnetProof(walletId!, txid!, relatedWalletIds);
  }, [walletId, txid, valid, relatedWalletIds]);
  // QA sample rows (see demo-transactions.ts) show the shield without a real receipt behind them.
  if (!receipt && demoHasReceipt(txid)) return { demo: true } as unknown as typeof receipt;
  return receipt;
}
