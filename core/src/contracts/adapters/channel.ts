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

export const CHANNEL_SNAPSHOT_V2_DOMAIN = 'QPROOF/CHANNEL-SNAPSHOT/v2\n';
export const MAX_SNAPSHOT_HTLCS = 32;

export interface PendingHtlcCommitment {
  htlc_id: number;
  direction: 'offered' | 'received';
  payment_hash: string;
  amount_sats: number;
  cltv_expiry: number;
}

/**
 * Commitment-bound, HTLC-aware channel snapshot v2 (`qproof-channel-snapshot-v2`).
 * Binds an exact unsigned/signed commitment transaction ID and bounded pending HTLC vector
 * into a Q-Proof lifecycle state while explicitly keeping Lightning revocation secrets,
 * watchtower penalty transactions, and splice rules outside this verifier.
 */
export interface CommitmentChannelSnapshotV2 {
  format: 'qproof-channel-snapshot-v2';
  network: string;
  channel_id: string;
  snapshot_seq: number;
  commitment_number: number;
  commitment_txid: string;
  party_ids: [string, string];
  to_local_sats: number;
  to_remote_sats: number;
  fee_reserve: number;
  pending_htlcs: PendingHtlcCommitment[];
  terms_digest: string;
}

export type ChannelSnapshotV2Verdict =
  | (AdapterVerdictBase<'mutual-channel-snapshot'> & {
      status: 'commitment-snapshot-authenticated';
      lightning_protocol_scope: 'commitment-bound-htlc-snapshot-only';
      lightning_enforcement: 'off-chain-checkpoint-only';
      terminal_intent: boolean;
      commitment_txid: string;
      to_local_sats: number;
      to_remote_sats: number;
      pending_htlc_total_sats: number;
      pending_htlc_count: number;
      fee_reserve: number;
      snapshot_digest: string;
      lifecycle: LifecycleBindingCheck;
    })
  | (AdapterVerdictBase<'mutual-channel-snapshot'> & {
      status: 'rejected';
      lightning_protocol_scope: 'commitment-bound-htlc-snapshot-only';
      lightning_enforcement: 'off-chain-checkpoint-only';
      reason: string;
      lifecycle: LifecycleBindingCheck;
    });

export function isChannelSnapshotV2Valid(snap: unknown): snap is CommitmentChannelSnapshotV2 {
  if (
    !hasExactKeys(snap, [
      'format',
      'network',
      'channel_id',
      'snapshot_seq',
      'commitment_number',
      'commitment_txid',
      'party_ids',
      'to_local_sats',
      'to_remote_sats',
      'fee_reserve',
      'pending_htlcs',
      'terms_digest',
    ])
  ) {
    return false;
  }
  const s = snap as Record<string, unknown>;
  if (
    s.format !== 'qproof-channel-snapshot-v2' ||
    !hexOf(s.network, 64) ||
    !hexOf(s.channel_id, 64) ||
    !safeIntInRange(s.snapshot_seq, 1, MAX_SEQ) ||
    !safeIntInRange(s.commitment_number, 0, MAX_SEQ) ||
    !hexOf(s.commitment_txid, 64) ||
    !Array.isArray(s.party_ids) ||
    s.party_ids.length !== 2 ||
    !hexOf(s.party_ids[0], 64) ||
    !hexOf(s.party_ids[1], 64) ||
    !(s.party_ids[0] < s.party_ids[1]) ||
    !safeIntInRange(s.to_local_sats, 0, MAX_SATS) ||
    !safeIntInRange(s.to_remote_sats, 0, MAX_SATS) ||
    !safeIntInRange(s.fee_reserve, 0, MAX_SATS) ||
    !Array.isArray(s.pending_htlcs) ||
    s.pending_htlcs.length > MAX_SNAPSHOT_HTLCS ||
    !hexOf(s.terms_digest, 128)
  ) {
    return false;
  }
  let prevId = -1;
  for (const h of s.pending_htlcs) {
    if (
      !hasExactKeys(h, ['htlc_id', 'direction', 'payment_hash', 'amount_sats', 'cltv_expiry']) ||
      !safeIntInRange(h.htlc_id, 0, MAX_SEQ) ||
      h.htlc_id <= prevId ||
      (h.direction !== 'offered' && h.direction !== 'received') ||
      !hexOf(h.payment_hash, 64) ||
      !safeIntInRange(h.amount_sats, 1, MAX_SATS) ||
      !safeIntInRange(h.cltv_expiry, 1, 499_999_999)
    ) {
      return false;
    }
    prevId = h.htlc_id;
  }
  return true;
}

export function channelSnapshotV2Digest(snap: CommitmentChannelSnapshotV2): string {
  if (!isChannelSnapshotV2Valid(snap)) throw new Error('Invalid channel snapshot v2');
  return dualHex(utf8(CHANNEL_SNAPSHOT_V2_DOMAIN + canonical(snap)));
}

/**
 * Evaluate a commitment-bound HTLC-aware channel snapshot v2 against a verified Q-Proof lifecycle state.
 * Accounting convention:
 *  - `alloc[0] = to_local_sats + offered_htlc_sats` (party 0's committed + offered balance)
 *  - `alloc[1] = to_remote_sats + received_htlc_sats` (party 1's committed + received balance)
 *  - `fee = fee_reserve`
 *  - `to_local_sats + to_remote_sats + sum(pending_htlcs) + fee_reserve === scope.total`
 */
export function evaluateChannelSnapshotV2(
  scope: ContractScope,
  snapshot: unknown,
  lifecycle: HistoryReplayVerdict,
  headState: ContractState,
): ChannelSnapshotV2Verdict {
  const recognized = lifecycle.status === 'known-batch-prefix' || lifecycle.status === 'terminal-intent';
  const baseBinding: LifecycleBindingCheck = {
    lifecycle_status: lifecycle.status,
    head_seq: recognized ? lifecycle.head.seq : null,
    head_id: recognized ? lifecycle.head.id : null,
    application_bound: false,
  };
  const reject = (reason: string): ChannelSnapshotV2Verdict => ({
    adapter: 'mutual-channel-snapshot',
    lightning_protocol_scope: 'commitment-bound-htlc-snapshot-only',
    lightning_enforcement: 'off-chain-checkpoint-only',
    status: 'rejected',
    reason,
    lifecycle: baseBinding,
    settlement: 'not-evaluated',
  });

  try {
    const validScope = validateScope(scope);
    if (!recognized) return reject('lifecycle-not-recognized');
    if (!isChannelSnapshotV2Valid(snapshot)) return reject('invalid-snapshot-v2-schema');
    if (snapshot.network !== validScope.network || snapshot.channel_id !== validScope.contract) {
      return reject('scope-mismatch');
    }
    let offeredSum = 0;
    let receivedSum = 0;
    for (const h of snapshot.pending_htlcs) {
      if (h.direction === 'offered') offeredSum += h.amount_sats;
      else receivedSum += h.amount_sats;
    }
    const htlcTotal = offeredSum + receivedSum;
    if (snapshot.to_local_sats + snapshot.to_remote_sats + htlcTotal + snapshot.fee_reserve !== validScope.total) {
      return reject('conservation-violation');
    }
    const digest = channelSnapshotV2Digest(snapshot);
    const headId = stateId(validScope, headState);
    if (headState.seq !== lifecycle.head.seq || headId !== lifecycle.head.id || headState.seq !== snapshot.snapshot_seq) {
      return reject('head-state-mismatch');
    }
    if (headState.application !== digest) return reject('application-digest-mismatch');
    if (
      headState.alloc[0] !== snapshot.to_local_sats + offeredSum ||
      headState.alloc[1] !== snapshot.to_remote_sats + receivedSum ||
      headState.fee !== snapshot.fee_reserve
    ) {
      return reject('allocation-mismatch');
    }

    return {
      adapter: 'mutual-channel-snapshot',
      lightning_protocol_scope: 'commitment-bound-htlc-snapshot-only',
      lightning_enforcement: 'off-chain-checkpoint-only',
      status: 'commitment-snapshot-authenticated',
      terminal_intent: lifecycle.status === 'terminal-intent',
      commitment_txid: snapshot.commitment_txid,
      to_local_sats: snapshot.to_local_sats,
      to_remote_sats: snapshot.to_remote_sats,
      pending_htlc_total_sats: htlcTotal,
      pending_htlc_count: snapshot.pending_htlcs.length,
      fee_reserve: snapshot.fee_reserve,
      snapshot_digest: digest,
      lifecycle: { ...baseBinding, application_bound: true },
      settlement: 'not-evaluated',
    };
  } catch {
    return reject('verification-error');
  }
}
