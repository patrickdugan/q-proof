import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { type MainnetReceipt } from '../blue_modules/qproof/mainnet-receipt';
import { cachedRegistryState, registryConfigured, registryKey, subscribeToRegistry, syncRegistry, type RegistryState } from '../blue_modules/qproof/registry';

/** Registry state of a receipt (published, recorded, anchored...). Starts a sync when the receipt is shown. */
export function useQProofRegistry(receipt: MainnetReceipt | null | undefined): RegistryState | null {
  const real = receipt && typeof receipt === 'object' && 'claim' in receipt ? receipt : null;
  // QA sample rows (demo-transactions.ts) carry a placeholder receipt; show them as anchored so the screen can be reviewed.
  const demo = !!receipt && typeof receipt === 'object' && (receipt as { demo?: boolean }).demo === true;
  // Looked up under the same key syncRegistry stores it under.
  const digest = useMemo(() => {
    try { return real ? registryKey(real) : null; } catch { return null; }
  }, [real]);
  const get = () => (digest ? cachedRegistryState(digest) : null);
  const state = useSyncExternalStore(subscribeToRegistry, get, get);
  useEffect(() => {
    if (real) void syncRegistry(real).catch(() => undefined);
  }, [real]);
  if (demo) return DEMO_STATE;
  // Until the registry is deployed and its address ships in the app, say nothing rather than "not published yet" forever.
  if (!registryConfigured()) return null;
  return state;
}

const DEMO_STATE: RegistryState = {
  status: 'recorded', checked_at: 0, sequence: 6, head_height: 1,
  anchor: { type: 'opentimestamps', digest: '', proof: '', bitcoin_block_height: 899950 },
};
