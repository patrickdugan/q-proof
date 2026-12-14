/**
 * Long-lived two-party contract / channel authenticated balance-snapshot adapter.
 *
 * Deliberately limited to authenticated balance snapshots and mutually approved contract-state
 * evidence bound to a verified Q-Proof lifecycle history.
 *
 * Does NOT implement Lightning commitment transactions, HTLC scripts, revocation secrets,
 * breach remedies, splices, or unilateral closes.
 */
import { canonical, hasExactKeys } from '../../canonical';
import { dualHex, utf8 } from '../../hash';
import { hexOf, safeIntInRange, stateId, validateScope } from '../range';
import { MAX_SATS, MAX_SEQ, type ContractScope, type ContractState, type HistoryReplayVerdict } from '../types';
import type { AdapterVerdictBase, LifecycleBindingCheck } from './interface';

export const CHANNEL_SNAPSHOT_DOMAIN = 'QPROOF/CHANNEL-SNAPSHOT/v1\n';

export interface MutualChannelSnapshotV1 {
  format: 'qproof-channel-snapshot-v1';
  network: string;
  channel_id: string;
  snapshot_seq: number;
  party_ids: [string, string];
  balances: [number, number];
  fee_reserve: number;
  /** Must be 0 in the balance-snapshot-only profile (HTLCs remain out of scope). */
  htlc_count: 0;
  terms_digest: string;
}

export type ChannelSnapshotVerdict =
  | (AdapterVerdictBase<'mutual-channel-snapshot'> & {
      status: 'balance-snapshot-authenticated';
      lightning_protocol_scope: 'authenticated-balance-snapshot-only';
      terminal_intent: boolean;
      snapshot_seq: number;
      balances: [number, number];
      fee_reserve: number;
      snapshot_digest: string;
      lifecycle: LifecycleBindingCheck;
    })
  | (AdapterVerdictBase<'mutual-channel-snapshot'> & {
      status: 'rejected';
      lightning_protocol_scope: 'authenticated-balance-snapshot-only';
      reason: string;
      lifecycle: LifecycleBindingCheck;
    });

export function isChannelSnapshotValid(snap: unknown): snap is MutualChannelSnapshotV1 {
  if (
    !hasExactKeys(snap, [
      'format',
      'network',
      'channel_id',
      'snapshot_seq',
      'party_ids',
      'balances',
      'fee_reserve',
      'htlc_count',
      'terms_digest',
    ])
  ) {
    return false;
  }
  const s = snap as Record<string, unknown>;
  if (
    s.format !== 'qproof-channel-snapshot-v1' ||
    !hexOf(s.network, 64) ||
    !hexOf(s.channel_id, 64) ||
    !safeIntInRange(s.snapshot_seq, 1, MAX_SEQ) ||
    !Array.isArray(s.party_ids) ||
    s.party_ids.length !== 2 ||
    !hexOf(s.party_ids[0], 64) ||
    !hexOf(s.party_ids[1], 64) ||
    !(s.party_ids[0] < s.party_ids[1]) ||
    !Array.isArray(s.balances) ||
    s.balances.length !== 2 ||
    !safeIntInRange(s.balances[0], 0, MAX_SATS) ||
    !safeIntInRange(s.balances[1], 0, MAX_SATS) ||
    !safeIntInRange(s.fee_reserve, 0, MAX_SATS) ||
    s.htlc_count !== 0 ||
    !hexOf(s.terms_digest, 128)
  ) {
    return false;
  }
  return true;
}

export function channelSnapshotDigest(snap: MutualChannelSnapshotV1): string {
  if (!isChannelSnapshotValid(snap)) throw new Error('Invalid channel snapshot');
  return dualHex(utf8(CHANNEL_SNAPSHOT_DOMAIN + canonical(snap)));
}

export function evaluateChannelSnapshot(
  scope: ContractScope,
  snapshot: unknown,
  lifecycle: HistoryReplayVerdict,
  headState: ContractState,
): ChannelSnapshotVerdict {
  const recognized = lifecycle.status === 'known-batch-prefix' || lifecycle.status === 'terminal-intent';
  const baseBinding: LifecycleBindingCheck = {
    lifecycle_status: lifecycle.status,
    head_seq: recognized ? lifecycle.head.seq : null,
    head_id: recognized ? lifecycle.head.id : null,
    application_bound: false,
  };
  const reject = (reason: string): ChannelSnapshotVerdict => ({
    adapter: 'mutual-channel-snapshot',
    lightning_protocol_scope: 'authenticated-balance-snapshot-only',
    status: 'rejected',
    reason,
    lifecycle: baseBinding,
    settlement: 'not-evaluated',
  });

  try {
    const validScope = validateScope(scope);
    if (!recognized) return reject('lifecycle-not-recognized');
    if (!isChannelSnapshotValid(snapshot)) return reject('invalid-snapshot-schema');
    if (snapshot.network !== validScope.network || snapshot.channel_id !== validScope.contract) {
      return reject('scope-mismatch');
    }
    if (snapshot.balances[0] + snapshot.balances[1] + snapshot.fee_reserve !== validScope.total) {
      return reject('conservation-violation');
    }
    const digest = channelSnapshotDigest(snapshot);
    const headId = stateId(validScope, headState);
    if (headState.seq !== lifecycle.head.seq || headId !== lifecycle.head.id || headState.seq !== snapshot.snapshot_seq) {
      return reject('head-state-mismatch');
    }
    if (headState.application !== digest) return reject('application-digest-mismatch');
    if (
      headState.alloc[0] !== snapshot.balances[0] ||
      headState.alloc[1] !== snapshot.balances[1] ||
      headState.fee !== snapshot.fee_reserve
    ) {
      return reject('allocation-mismatch');
    }

    return {
      adapter: 'mutual-channel-snapshot',
      lightning_protocol_scope: 'authenticated-balance-snapshot-only',
      status: 'balance-snapshot-authenticated',
      terminal_intent: lifecycle.status === 'terminal-intent',
      snapshot_seq: snapshot.snapshot_seq,
      balances: [snapshot.balances[0], snapshot.balances[1]],
      fee_reserve: snapshot.fee_reserve,
      snapshot_digest: digest,
      lifecycle: { ...baseBinding, application_bound: true },
      settlement: 'not-evaluated',
    };
  } catch {
    return reject('verification-error');
  }
}
