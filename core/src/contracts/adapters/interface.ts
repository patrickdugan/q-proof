/**
 * Shared application evidence interface for Q-Proof Bitcoin contract adapters.
 *
 * Strictly separates:
 *  - Original enrollment / standing authority (`standing_evidence`)
 *  - Mutually approved off-chain contract state (`lifecycle_evidence`)
 *  - Application-specific entitlement verdict (`entitlement`)
 *  - Actual Bitcoin on-chain settlement (`settlement: 'not-evaluated'`)
 */
import type { HistoryReplayVerdict } from '../types';

export type ContractAdapterKind =
  | 'ordinary-p2tr-enrollment'
  | 'musig2-enrollment'
  | 'enumerated-dlc'
  | 'vault-withdrawal'
  | 'mutual-channel-snapshot';

export interface AdapterVerdictBase<K extends ContractAdapterKind> {
  adapter: K;
  /** Off-chain entitlement verdict never evaluates or guarantees Bitcoin consensus settlement. */
  settlement: 'not-evaluated';
}

export interface LifecycleBindingCheck {
  lifecycle_status: HistoryReplayVerdict['status'];
  head_seq: number | null;
  head_id: string | null;
  application_bound: boolean;
}
