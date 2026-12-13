import { useEffect, useState, useSyncExternalStore } from 'react';
import { cachedCustody, refreshCustody, subscribeToCustody, type CustodyState } from '../blue_modules/qproof/custody-store';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';

/**
 * This wallet's Type C (chain-of-custody) state for a transaction. Checks stored links on mount, and published ones
 * too unless fetchRemote is false (list rows, so a long history does not query the registry per row).
 */
export function useQProofCustody(walletId: string | undefined, txid: string | undefined, fetchRemote = true): CustodyState | null {
  const valid = usesNativeMainnetWallet && !!walletId && /^[a-f0-9]{64}$/.test(txid ?? '');
  const get = () => (valid ? cachedCustody(walletId!, txid!) : null);
  const state = useSyncExternalStore(subscribeToCustody, get, get);
  useEffect(() => {
    if (valid) void refreshCustody(walletId!, txid!, fetchRemote).catch(() => undefined);
  }, [valid, walletId, txid, fetchRemote]);
  return state;
}

/**
 * Whether the custody check for a transaction is still running (after a restart it can take
 * half a minute, so the screen shows that it is checking rather than nothing).
 */
export function useQProofCustodyChecking(walletId: string | undefined, txid: string | undefined): boolean {
  const valid = usesNativeMainnetWallet && !!walletId && /^[a-f0-9]{64}$/.test(txid ?? '');
  const [checking, setChecking] = useState(valid);
  useEffect(() => {
    if (!valid) { setChecking(false); return; }
    let live = true;
    setChecking(true);
    void refreshCustody(walletId!, txid!, true).catch(() => undefined).finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, [valid, walletId, txid]);
  return checking;
}
