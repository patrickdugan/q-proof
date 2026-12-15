/**
 * Generalized k-of-n threshold contract lifecycle (v3) and successor-outpoint rollover / key rotation (v1).
 *
 * Keeps v1/v2 two-party unanimous formats untouched; introduces strictly separate versioned domains:
 *  - `qproof-state-scope-v3`: 1..16 distinct sorted SLH-DSA-SHA2-128f roster members, threshold k (1..n)
 *  - `qproof-state-range-v3`: range manifest + explicit sorted voter indices + k SLH signatures
 *    under FIPS 205 context `QPROOF/STATE-RANGE/v3`
 *  - `qproof-contract-rollover-v1`: successor-outpoint & roster rotation from a `final` terminal state,
 *    requiring qualifying quorums from BOTH the outgoing roster (`QPROOF/CONTRACT-ROLLOVER-OUT/v1`)
 *    and the incoming roster (`QPROOF/CONTRACT-ROLLOVER-IN/v1`), with explicit funding conservation
 *    (`old_total + topup_sats === new_total + exit_sats + rollover_fee_sats`) and `settlement: 'not-evaluated'`.
 */
import { canonical, hasExactKeys } from '../canonical';
import { toHex } from '../hash';
import { base64url, decode64url, keyId, shadowSign, shadowVerify } from '../shadow-key';
import {
  buildRangeTree,
  dualJson,
  hexOf,
  isShadowKeyId,
  normalizeSlhPublicKey,
  safeIntInRange,
} from './range';
import {
  MAX_RANGE_STATES,
  MAX_SATS,
  MAX_SEQ,
  SLH_SIG_B64URL_LEN,
  SLH_SIG_BYTES,
  type StateKind,
} from './types';

export const MAX_ROSTER_SIZE = 16;
export const STATE_RANGE_V3_CONTEXT = 'QPROOF/STATE-RANGE/v3';
export const ROLLOVER_OUT_CONTEXT = 'QPROOF/CONTRACT-ROLLOVER-OUT/v1';
export const ROLLOVER_IN_CONTEXT = 'QPROOF/CONTRACT-ROLLOVER-IN/v1';

export const DOMAIN_SCOPE_V3 = 'QPROOF/STATE-SCOPE/v3';
export const DOMAIN_STATE_V3 = 'QPROOF/STATE-ID/v3';
export const DOMAIN_RANGE_V3_ID = 'QPROOF/RANGE-ID/v3';
export const DOMAIN_ROLLOVER_ID = 'QPROOF/CONTRACT-ROLLOVER-ID/v1';

export interface ThresholdContractScopeV3 {
  format: 'qproof-state-scope-v3';
  network: string;
  contract: string;
  funding_txid: string;
  vout: number;
  policy: string;
  total: number;
  /** 1..16 strictly sorted distinct SLH-DSA-SHA2-128f shadow-key IDs. */
  roster: string[];
  /** Minimum distinct roster signatures required (1 <= threshold <= roster.length). */
  threshold: number;
}

export interface ThresholdContractStateV3 {
  seq: number;
  prev: string;
  kind: StateKind;
  application: string;
  /** Allocation vector in roster order; length === scope.roster.length. */
  alloc: number[];
  fee: number;
}

export interface ThresholdRangeManifestV3 {
  format: 'qproof-state-range-v3';
  scope: string;
  first: number;
  count: number;
  previous: string;
  head: string;
  terminal: boolean;
  root: string;
  threshold: number;
}

export interface QuorumVoteV3 {
  /** 0-based index into `scope.roster`, strictly increasing across votes. */
  member_index: number;
  /** Canonical unpadded base64url (22,784 chars) or raw 17,088-byte SLH signature. */
  signature: string | Uint8Array;
}

export interface QuorumSafetyAssessment {
  n: number;
  k: number;
  /** Maximum Byzantine equivocators `f` for which `2k > n + f` still guarantees an honest overlap (`max(0, 2k - n - 1)` when `2k > n`, else `-1`). */
  max_equivocators_for_uniqueness: number;
  /** Maximum absent members tolerated while remaining live (`n - k`). */
  max_absent_for_liveness: number;
  /** True iff `n > 3f` admits simultaneous uniqueness & liveness for `f >= 1` under this `(n, k)`. */
  bft_safe_for_f: (f: number) => boolean;
}

export function assessQuorumSafety(n: number, k: number): QuorumSafetyAssessment {
  if (!safeIntInRange(n, 1, MAX_ROSTER_SIZE) || !safeIntInRange(k, 1, n)) {
    throw new Error('Invalid (n, k) quorum parameters');
  }
  const maxEquiv = 2 * k > n ? 2 * k - n - 1 : -1;
  const maxAbsent = n - k;
  return {
    n,
    k,
    max_equivocators_for_uniqueness: maxEquiv,
    max_absent_for_liveness: maxAbsent,
    bft_safe_for_f: (f: number) => safeIntInRange(f, 0, n) && 2 * k > n + f && k <= n - f,
  };
}

export function validateScopeV3(scope: unknown): ThresholdContractScopeV3 {
  if (
    !hasExactKeys(scope, ['format', 'network', 'contract', 'funding_txid', 'vout', 'policy', 'total', 'roster', 'threshold'])
  ) {
    throw new Error('Invalid v3 scope fields');
  }
  const s = scope as Record<string, unknown>;
  if (
    s.format !== 'qproof-state-scope-v3' ||
    !hexOf(s.network, 64) ||
    !hexOf(s.contract, 64) ||
    !hexOf(s.funding_txid, 64) ||
    !hexOf(s.policy, 128) ||
    !safeIntInRange(s.vout, 0, MAX_SEQ) ||
    !safeIntInRange(s.total, 1, MAX_SATS) ||
    !Array.isArray(s.roster) ||
    s.roster.length < 1 ||
    s.roster.length > MAX_ROSTER_SIZE ||
    !safeIntInRange(s.threshold, 1, s.roster.length)
  ) {
    throw new Error('Invalid v3 scope values');
  }
  let prev = '';
  for (const k of s.roster) {
    if (!isShadowKeyId(k) || !(k > prev)) throw new Error('v3 roster must be strictly sorted distinct SLH key IDs');
    prev = k;
  }
  return scope as unknown as ThresholdContractScopeV3;
}

export function scopeIdV3(scope: ThresholdContractScopeV3): string {
  return dualJson(DOMAIN_SCOPE_V3, validateScopeV3(scope));
}

export function validateStateV3(scope: ThresholdContractScopeV3, state: unknown): ThresholdContractStateV3 {
  const validScope = validateScopeV3(scope);
  if (!hasExactKeys(state, ['seq', 'prev', 'kind', 'application', 'alloc', 'fee'])) {
    throw new Error('Invalid v3 state fields');
  }
  const st = state as Record<string, unknown>;
  if (
    !safeIntInRange(st.seq, 0, MAX_SEQ) ||
    !hexOf(st.application, 128) ||
    (st.kind !== 'genesis' && st.kind !== 'amend' && st.kind !== 'final') ||
    !Array.isArray(st.alloc) ||
    st.alloc.length !== validScope.roster.length ||
    !safeIntInRange(st.fee, 0, MAX_SATS)
  ) {
    throw new Error('Invalid v3 state values');
  }
  let sum = st.fee as number;
  for (const v of st.alloc) {
    if (!safeIntInRange(v, 0, MAX_SATS)) throw new Error('Invalid v3 allocation amount');
    sum += v;
    if (sum > MAX_SATS) throw new Error('Allocation overflow');
  }
  if (sum !== validScope.total) throw new Error('v3 allocation conservation violation');
  if (st.seq === 0) {
    if (st.kind !== 'genesis' || st.prev !== '') throw new Error('Invalid v3 genesis state');
  } else if (st.kind === 'genesis' || !hexOf(st.prev, 128)) {
    throw new Error('Invalid v3 predecessor reference');
  }
  return state as unknown as ThresholdContractStateV3;
}

export function stateIdV3(scope: ThresholdContractScopeV3, state: ThresholdContractStateV3): string {
  const vs = validateScopeV3(scope);
  const vst = validateStateV3(vs, state);
  return dualJson(DOMAIN_STATE_V3, { scope: scopeIdV3(vs), state: vst });
}

export function rangeManifestV3(
  scope: ThresholdContractScopeV3,
  prior: ThresholdContractStateV3,
  states: readonly ThresholdContractStateV3[],
): ThresholdRangeManifestV3 {
  const vs = validateScopeV3(scope);
  const sidScope = scopeIdV3(vs);
  const prevId = stateIdV3(vs, prior);
  if (!Array.isArray(states) || states.length < 1 || states.length > MAX_RANGE_STATES) {
    throw new Error('v3 range bound invalid');
  }
  let last = prior;
  let lastId = prevId;
  const ids: string[] = [];
  for (const s of states) {
    const cid = stateIdV3(vs, s);
    if (last.kind === 'final' || s.seq !== last.seq + 1 || s.prev !== lastId) {
      throw new Error('v3 noncontiguous or post-terminal state');
    }
    ids.push(cid);
    last = s;
    lastId = cid;
  }
  const root = toHex(buildRangeTree(sidScope, states[0].seq, ids).at(-1)![0]);
  return {
    format: 'qproof-state-range-v3',
    scope: sidScope,
    first: states[0].seq,
    count: states.length,
    previous: prevId,
    head: lastId,
    terminal: states[states.length - 1].kind === 'final',
    root,
    threshold: vs.threshold,
  };
}

export function rangeIdV3(manifest: ThresholdRangeManifestV3): string {
  return dualJson(DOMAIN_RANGE_V3_ID, manifest);
}

/**
 * Verify a k-of-n quorum of distinct SLH-DSA-SHA2-128f signatures over `message` under `context`.
 * Enforces strictly increasing `member_index`, exact roster key binding, and `votes.length >= scope.threshold`.
 */
export function verifyThresholdQuorumVotes(
  scope: ThresholdContractScopeV3,
  rosterPubKeys: readonly (string | Uint8Array)[],
  message: unknown,
  votes: readonly QuorumVoteV3[],
  context: string,
): boolean {
  try {
    const vs = validateScopeV3(scope);
    if (!Array.isArray(rosterPubKeys) || rosterPubKeys.length !== vs.roster.length) return false;
    const normKeys = rosterPubKeys.map(normalizeSlhPublicKey);
    for (let i = 0; i < normKeys.length; i++) {
      if (keyId(normKeys[i]) !== vs.roster[i]) return false;
    }
    if (!Array.isArray(votes) || votes.length < vs.threshold || votes.length > vs.roster.length) {
      return false;
    }
    let prevIdx = -1;
    for (const v of votes) {
      if (!hasExactKeys(v, ['member_index', 'signature'])) return false;
      if (!safeIntInRange(v.member_index, 0, vs.roster.length - 1) || v.member_index <= prevIdx) {
        return false;
      }
      prevIdx = v.member_index;
      let sigB64: string;
      if (v.signature instanceof Uint8Array) {
        if (v.signature.length !== SLH_SIG_BYTES) return false;
        sigB64 = base64url(v.signature);
      } else if (typeof v.signature === 'string') {
        if (v.signature.length !== SLH_SIG_B64URL_LEN || decode64url(v.signature).length !== SLH_SIG_BYTES) {
          return false;
        }
        sigB64 = v.signature;
      } else {
        return false;
      }
      if (!shadowVerify(message, sigB64, normKeys[v.member_index], context)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function verifyFullRangeV3(
  scope: ThresholdContractScopeV3,
  prior: ThresholdContractStateV3,
  states: readonly ThresholdContractStateV3[],
  manifest: unknown,
  rosterPubKeys: readonly (string | Uint8Array)[],
  votes: readonly QuorumVoteV3[],
): boolean {
  try {
    if (
      !hasExactKeys(manifest, [
        'format',
        'scope',
        'first',
        'count',
        'previous',
        'head',
        'terminal',
        'root',
        'threshold',
      ])
    ) {
      return false;
    }
    const expected = rangeManifestV3(scope, prior, states);
    return (
      canonical(manifest) === canonical(expected) &&
      verifyThresholdQuorumVotes(scope, rosterPubKeys, expected, votes, STATE_RANGE_V3_CONTEXT)
    );
  } catch {
    return false;
  }
}

/** Pure full-history replay for v3 k-of-n transcripts. */
export function inspectHistoryV3(
  scope: ThresholdContractScopeV3,
  genesis: ThresholdContractStateV3,
  transcripts: readonly (readonly ThresholdContractStateV3[])[],
):
  | {
      status: 'known-batch-prefix' | 'terminal-intent';
      head: { seq: number; id: string };
      allocation: number[];
      fee: number;
      approved_states: number;
      settlement: 'not-evaluated';
    }
  | {
      status: 'incomplete' | 'conflict' | 'unresolved';
      settlement: 'not-evaluated';
    } {
  try {
    const vs = validateScopeV3(scope);
    const vg = validateStateV3(vs, genesis);
    if (vg.seq !== 0 || vg.kind !== 'genesis') return { status: 'unresolved', settlement: 'not-evaluated' };
    const byId = new Map<string, ThresholdContractStateV3>();
    const bySeq = new Map<number, string>();
    const byParent = new Map<string, string>();
    let maxSeq = -1;
    for (const states of transcripts) {
      for (const s of states) {
        const sid = stateIdV3(vs, s);
        if (byId.has(sid)) continue;
        if (bySeq.has(s.seq) || byParent.has(s.prev)) return { status: 'conflict', settlement: 'not-evaluated' };
        byId.set(sid, s);
        bySeq.set(s.seq, sid);
        byParent.set(s.prev, sid);
        if (s.seq > maxSeq) maxSeq = s.seq;
      }
    }
    for (const s of byId.values()) {
      if (s.kind === 'final' && s.seq < maxSeq) return { status: 'conflict', settlement: 'not-evaluated' };
    }
    const history = new Map<number, string>([[0, stateIdV3(vs, vg)]]);
    let head = vg;
    for (const seq of [...bySeq.keys()].sort((a, b) => a - b)) {
      const sid = bySeq.get(seq)!;
      const s = byId.get(sid)!;
      if (head.kind === 'final') return { status: 'conflict', settlement: 'not-evaluated' };
      if (seq !== head.seq + 1 || s.prev !== history.get(head.seq)) {
        return { status: 'incomplete', settlement: 'not-evaluated' };
      }
      history.set(seq, sid);
      head = s;
    }
    return {
      status: head.kind === 'final' ? 'terminal-intent' : 'known-batch-prefix',
      head: { seq: head.seq, id: stateIdV3(vs, head) },
      allocation: [...head.alloc],
      fee: head.fee,
      approved_states: byId.size,
      settlement: 'not-evaluated',
    };
  } catch {
    return { status: 'unresolved', settlement: 'not-evaluated' };
  }
}

export interface ContractRolloverStatementV1 {
  format: 'qproof-contract-rollover-v1';
  network: string;
  old_scope_id: string;
  old_funding_txid: string;
  old_vout: number;
  old_final_state_id: string;
  old_final_seq: number;
  old_total: number;
  new_scope_id: string;
  new_funding_txid: string;
  new_vout: number;
  new_genesis_state_id: string;
  new_total: number;
  /** Additional external deposit added in the rollover funding transaction (>= 0). */
  topup_sats: number;
  /** Explicitly accounted payout/withdrawal exiting the contract during rollover (>= 0). */
  exit_sats: number;
  /** On-chain rollover transaction fee budget (>= 0). */
  rollover_fee_sats: number;
}

export interface SignedContractRolloverV1 {
  statement: ContractRolloverStatementV1;
  outgoing_votes: QuorumVoteV3[];
  incoming_votes: QuorumVoteV3[];
}

export type RolloverVerdict =
  | {
      status: 'rollover-authenticated';
      rollover_id: string;
      old_scope_id: string;
      new_scope_id: string;
      roster_rotated: boolean;
      outpoint_changed: boolean;
      settlement: 'not-evaluated';
    }
  | {
      status: 'rejected';
      reason: string;
      settlement: 'not-evaluated';
    };

export function buildRolloverStatement(opts: {
  oldScope: ThresholdContractScopeV3;
  oldFinalState: ThresholdContractStateV3;
  newScope: ThresholdContractScopeV3;
  newGenesisState: ThresholdContractStateV3;
  topupSats?: number;
  exitSats?: number;
  rolloverFeeSats?: number;
}): ContractRolloverStatementV1 {
  const os = validateScopeV3(opts.oldScope);
  const ns = validateScopeV3(opts.newScope);
  const oldFinal = validateStateV3(os, opts.oldFinalState);
  const newGen = validateStateV3(ns, opts.newGenesisState);
  if (os.network !== ns.network) throw new Error('Rollover cannot cross Bitcoin networks');
  if (oldFinal.kind !== 'final') throw new Error('Rollover requires a final outgoing state');
  if (newGen.seq !== 0 || newGen.kind !== 'genesis') throw new Error('Rollover requires a genesis incoming state');
  if (os.funding_txid === ns.funding_txid && os.vout === ns.vout) {
    throw new Error('Successor rollover must reference a distinct funding outpoint');
  }
  const topup = opts.topupSats ?? 0;
  const exit = opts.exitSats ?? 0;
  const fee = opts.rolloverFeeSats ?? 0;
  if (!safeIntInRange(topup, 0, MAX_SATS) || !safeIntInRange(exit, 0, MAX_SATS) || !safeIntInRange(fee, 0, MAX_SATS)) {
    throw new Error('Invalid rollover accounting amounts');
  }
  if (os.total + topup !== ns.total + exit + fee) {
    throw new Error('Rollover conservation violation: old_total + topup != new_total + exit + fee');
  }
  return {
    format: 'qproof-contract-rollover-v1',
    network: os.network,
    old_scope_id: scopeIdV3(os),
    old_funding_txid: os.funding_txid,
    old_vout: os.vout,
    old_final_state_id: stateIdV3(os, oldFinal),
    old_final_seq: oldFinal.seq,
    old_total: os.total,
    new_scope_id: scopeIdV3(ns),
    new_funding_txid: ns.funding_txid,
    new_vout: ns.vout,
    new_genesis_state_id: stateIdV3(ns, newGen),
    new_total: ns.total,
    topup_sats: topup,
    exit_sats: exit,
    rollover_fee_sats: fee,
  };
}

/**
 * Verify a dual-quorum successor-outpoint rollover / roster rotation.
 * Requires:
 *  - Outgoing state is `final` under `oldScope`
 *  - Incoming state is `genesis` under `newScope` on the same network with a new funding outpoint
 *  - Exact accounting conservation: `old_total + topup_sats === new_total + exit_sats + rollover_fee_sats`
 *  - Qualifying SLH quorum of `oldScope` signed under `QPROOF/CONTRACT-ROLLOVER-OUT/v1`
 *  - Qualifying SLH quorum of `newScope` signed under `QPROOF/CONTRACT-ROLLOVER-IN/v1`
 */
export function verifyContractRollover(
  oldScope: ThresholdContractScopeV3,
  oldFinalState: ThresholdContractStateV3,
  oldRosterPubKeys: readonly (string | Uint8Array)[],
  newScope: ThresholdContractScopeV3,
  newGenesisState: ThresholdContractStateV3,
  newRosterPubKeys: readonly (string | Uint8Array)[],
  rollover: unknown,
): RolloverVerdict {
  const reject = (reason: string): RolloverVerdict => ({ status: 'rejected', reason, settlement: 'not-evaluated' });
  try {
    if (!hasExactKeys(rollover, ['statement', 'outgoing_votes', 'incoming_votes'])) {
      return reject('malformed-rollover-envelope');
    }
    const r = rollover as unknown as SignedContractRolloverV1;
    const expected = buildRolloverStatement({
      oldScope,
      oldFinalState,
      newScope,
      newGenesisState,
      topupSats: r.statement?.topup_sats,
      exitSats: r.statement?.exit_sats,
      rolloverFeeSats: r.statement?.rollover_fee_sats,
    });
    if (canonical(r.statement) !== canonical(expected)) return reject('statement-mismatch');
    if (!verifyThresholdQuorumVotes(oldScope, oldRosterPubKeys, expected, r.outgoing_votes, ROLLOVER_OUT_CONTEXT)) {
      return reject('invalid-outgoing-quorum');
    }
    if (!verifyThresholdQuorumVotes(newScope, newRosterPubKeys, expected, r.incoming_votes, ROLLOVER_IN_CONTEXT)) {
      return reject('invalid-incoming-quorum');
    }
    const rosterRotated = canonical(oldScope.roster) !== canonical(newScope.roster) || oldScope.threshold !== newScope.threshold;
    return {
      status: 'rollover-authenticated',
      rollover_id: dualJson(DOMAIN_ROLLOVER_ID, expected),
      old_scope_id: expected.old_scope_id,
      new_scope_id: expected.new_scope_id,
      roster_rotated: rosterRotated,
      outpoint_changed: true,
      settlement: 'not-evaluated',
    };
  } catch (err) {
    return reject(err instanceof Error ? err.message : 'rollover-verification-error');
  }
}

/** Test/fixture helper to sign a v3 message with selected member indices. */
export function signQuorumVotesB64(
  allSeeds: readonly Uint8Array[],
  memberIndices: readonly number[],
  message: unknown,
  context: string,
): QuorumVoteV3[] {
  return [...memberIndices]
    .sort((a, b) => a - b)
    .map(member_index => ({
      member_index,
      signature: shadowSign(allSeeds[member_index], message, context, 'SLH-DSA-SHA2-128f'),
    }));
}
