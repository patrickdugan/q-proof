/**
 * Two-party enumerated DLC contract entitlement adapter.
 *
 * Direct TypeScript port of QPROOF-DLC-01 (`dlc_standing.py`) using Q-Proof's canonical JSON,
 * dual SHA-256/SHA3-256 fingerprints, SHA-384 shadow-key IDs, and SLH-DSA-SHA2-128f verifier.
 *
 * Explicitly separates:
 *  - Funding profile: standard P2WSH DLC (`p2wsh-dlc-v0`) vs experimental Taproot DLC (`taproot-dlc-experimental`)
 *  - Pre-funding terms & oracle announcement pin (conventional adaptor/CET metadata kept intact)
 *  - PQ oracle event signature (`QPROOF/DLC-ORACLE-OUTCOME/v1`)
 *  - Optional mutually approved renewable schedule update via Q-Proof lifecycle evidence
 *  - Actual Bitcoin CET/refund settlement (`settlement: 'not-evaluated'`)
 */
import { canonical, hasExactKeys } from '../../canonical';
import { dualHex, utf8 } from '../../hash';
import { base64url, decode64url, keyId, shadowVerify } from '../../shadow-key';
import { hexOf, isShadowKeyId, normalizeSlhPublicKey, safeIntInRange } from '../range';
import { MAX_SATS, SLH_SIG_B64URL_LEN, SLH_SIG_BYTES, type ContractState, type HistoryReplayVerdict } from '../types';
import type { AdapterVerdictBase, LifecycleBindingCheck } from './interface';

export const DLC_ORACLE_OUTCOME_CONTEXT = 'QPROOF/DLC-ORACLE-OUTCOME/v1';
export const DLC_TERMS_DOMAIN = 'QPROOF/DLC-TERMS/v1\n';
export const DLC_MAX_RECORDS = 32;
export const DLC_MAX_OUTCOMES = 256;
export const DLC_DUST_FLOOR_SATS = 1000;
export const DLC_MAX_HEIGHT = 499_999_999;

export type DlcFundingProfile = 'p2wsh-dlc-v0' | 'taproot-dlc-experimental';

export interface DlcParty {
  id: string;
  payout_script: string;
  collateral_sats: number;
}

export interface DlcOutcomeSpec {
  label: string;
  payouts: [number, number];
}

export interface EnumeratedDlcTermsV1 {
  format: 'qproof-enumerated-dlc-terms-v1';
  network: string;
  event_id: string;
  announcement: string;
  oracle_key_id: string;
  funding_sats: number;
  parties: [DlcParty, DlcParty];
  outcomes: DlcOutcomeSpec[];
  cet_height: number;
  refund_height: number;
}

export interface DlcOracleOutcomeStatement {
  format: 'qproof-dlc-oracle-outcome-v1';
  network: string;
  event_id: string;
  announcement: string;
  oracle_key_id: string;
  outcome: string;
}

export interface DlcOracleOutcomeRecord {
  statement: DlcOracleOutcomeStatement;
  /** Raw 17,088-byte SLH signature or canonical unpadded base64url (22,784 chars). */
  signature: Uint8Array | string;
}

export interface DlcAllocation {
  payouts: { id: string; script: string; sats: number }[];
  fee_reserve_sats: number;
}

export type DlcEntitlementVerdict =
  | (AdapterVerdictBase<'enumerated-dlc'> & {
      funding_profile: DlcFundingProfile;
      status: 'event-entitlement';
      event: string;
      allocation: DlcAllocation;
      refund_schedule_eligible: DlcAllocation | null;
      lifecycle?: LifecycleBindingCheck;
    })
  | (AdapterVerdictBase<'enumerated-dlc'> & {
      funding_profile: DlcFundingProfile;
      status: 'pending' | 'oracle-conflict';
      event: null;
      refund_schedule_eligible: DlcAllocation | null;
      lifecycle?: LifecycleBindingCheck;
    })
  | (AdapterVerdictBase<'enumerated-dlc'> & {
      funding_profile: DlcFundingProfile;
      status: 'unresolved';
      lifecycle?: LifecycleBindingCheck;
    });

const LABEL_RE = /^[A-Za-z0-9_.-]{1,64}$/;

export function isSupportedPayoutScript(s: unknown): s is string {
  return (hexOf(s, 68) && s.startsWith('5120')) || (hexOf(s, 44) && s.startsWith('0014'));
}

export function isDlcTermsValid(terms: unknown): terms is EnumeratedDlcTermsV1 {
  if (
    !hasExactKeys(terms, [
      'format',
      'network',
      'event_id',
      'announcement',
      'oracle_key_id',
      'funding_sats',
      'parties',
      'outcomes',
      'cet_height',
      'refund_height',
    ])
  ) {
    return false;
  }
  const t = terms as Record<string, unknown>;
  if (
    t.format !== 'qproof-enumerated-dlc-terms-v1' ||
    !hexOf(t.network, 64) ||
    !hexOf(t.event_id, 64) ||
    !hexOf(t.announcement, 128) ||
    !isShadowKeyId(t.oracle_key_id) ||
    !safeIntInRange(t.funding_sats, 1, MAX_SATS) ||
    !safeIntInRange(t.cet_height, 0, DLC_MAX_HEIGHT) ||
    !safeIntInRange(t.refund_height, (t.cet_height as number) + 1, DLC_MAX_HEIGHT)
  ) {
    return false;
  }
  if (
    !Array.isArray(t.parties) ||
    t.parties.length !== 2 ||
    !Array.isArray(t.outcomes) ||
    t.outcomes.length < 1 ||
    t.outcomes.length > DLC_MAX_OUTCOMES
  ) {
    return false;
  }
  for (const p of t.parties) {
    if (
      !hasExactKeys(p, ['id', 'payout_script', 'collateral_sats']) ||
      !hexOf(p.id, 64) ||
      !isSupportedPayoutScript(p.payout_script) ||
      !safeIntInRange(p.collateral_sats, DLC_DUST_FLOOR_SATS, MAX_SATS)
    ) {
      return false;
    }
  }
  const ps = t.parties as [DlcParty, DlcParty];
  if (!(ps[0].id < ps[1].id) || ps[0].payout_script === ps[1].payout_script) return false;
  const principal = ps[0].collateral_sats + ps[1].collateral_sats;
  if (principal > (t.funding_sats as number)) return false;

  let prevLabel = '';
  for (const o of t.outcomes) {
    if (
      !hasExactKeys(o, ['label', 'payouts']) ||
      typeof o.label !== 'string' ||
      !LABEL_RE.test(o.label) ||
      !(o.label > prevLabel) ||
      !Array.isArray(o.payouts) ||
      o.payouts.length !== 2
    ) {
      return false;
    }
    const [p0, p1] = o.payouts as unknown[];
    if (
      !safeIntInRange(p0, 0, MAX_SATS) ||
      !safeIntInRange(p1, 0, MAX_SATS) ||
      (p0 !== 0 && p0 < DLC_DUST_FLOOR_SATS) ||
      (p1 !== 0 && p1 < DLC_DUST_FLOOR_SATS) ||
      p0 + p1 !== principal
    ) {
      return false;
    }
    prevLabel = o.label;
  }
  return true;
}

/** Exact QPROOF-DLC-01 application_digest (bit-identical to `dlc_standing.py`). */
export function dlcApplicationDigest(terms: EnumeratedDlcTermsV1): string {
  if (!isDlcTermsValid(terms)) throw new Error('Invalid DLC terms');
  return dualHex(utf8(DLC_TERMS_DOMAIN + canonical(terms)));
}

/** Shared oracle event message: reveals no contract ID, payout schedule, or collateral to the oracle. */
export function dlcOutcomeMessage(terms: EnumeratedDlcTermsV1, outcome: string): DlcOracleOutcomeStatement {
  return {
    format: 'qproof-dlc-oracle-outcome-v1',
    network: terms.network,
    event_id: terms.event_id,
    announcement: terms.announcement,
    oracle_key_id: terms.oracle_key_id,
    outcome,
  };
}

export function verifyDlcOracleOutcome(
  terms: EnumeratedDlcTermsV1,
  oraclePublicKey: string | Uint8Array,
  record: unknown,
): string | null {
  try {
    if (!hasExactKeys(record, ['statement', 'signature'])) return null;
    const rec = record as unknown as DlcOracleOutcomeRecord;
    const s = rec.statement;
    if (
      !hasExactKeys(s, ['format', 'network', 'event_id', 'announcement', 'oracle_key_id', 'outcome']) ||
      typeof s.outcome !== 'string' ||
      !LABEL_RE.test(s.outcome)
    ) {
      return null;
    }
    const outcomeLabels = new Set(terms.outcomes.map(o => o.label));
    if (!outcomeLabels.has(s.outcome)) return null;
    const expected = dlcOutcomeMessage(terms, s.outcome);
    if (canonical(s) !== canonical(expected)) return null;

    const normPub = normalizeSlhPublicKey(oraclePublicKey);
    if (keyId(normPub) !== terms.oracle_key_id) return null;

    let sigB64: string;
    if (rec.signature instanceof Uint8Array) {
      if (rec.signature.length !== SLH_SIG_BYTES) return null;
      sigB64 = base64url(rec.signature);
    } else if (typeof rec.signature === 'string') {
      if (rec.signature.length !== SLH_SIG_B64URL_LEN || decode64url(rec.signature).length !== SLH_SIG_BYTES) {
        return null;
      }
      sigB64 = rec.signature;
    } else {
      return null;
    }

    return shadowVerify(expected, sigB64, normPub, DLC_ORACLE_OUTCOME_CONTEXT) ? s.outcome : null;
  } catch {
    return null;
  }
}

function buildAllocation(terms: EnumeratedDlcTermsV1, amounts: [number, number]): DlcAllocation {
  return {
    payouts: [
      { id: terms.parties[0].id, script: terms.parties[0].payout_script, sats: amounts[0] },
      { id: terms.parties[1].id, script: terms.parties[1].payout_script, sats: amounts[1] },
    ],
    fee_reserve_sats: terms.funding_sats - (amounts[0] + amounts[1]),
  };
}

/** Pure outcome-selection semantics for already authenticated outcome labels on one local chain height. */
export function selectDlcOutcome(
  terms: EnumeratedDlcTermsV1,
  observedOutcomes: ReadonlySet<string>,
  height: number,
  fundingProfile: DlcFundingProfile = 'p2wsh-dlc-v0',
): DlcEntitlementVerdict {
  const known = new Map<string, [number, number]>(terms.outcomes.map(o => [o.label, o.payouts]));
  for (const ev of observedOutcomes) {
    if (!known.has(ev)) throw new Error('Unsupported DLC outcome label');
  }
  const refund =
    height >= terms.refund_height
      ? buildAllocation(terms, [terms.parties[0].collateral_sats, terms.parties[1].collateral_sats])
      : null;

  if (observedOutcomes.size > 1) {
    return {
      adapter: 'enumerated-dlc',
      funding_profile: fundingProfile,
      status: 'oracle-conflict',
      event: null,
      refund_schedule_eligible: refund,
      settlement: 'not-evaluated',
    };
  }
  if (observedOutcomes.size === 0 || height < terms.cet_height) {
    return {
      adapter: 'enumerated-dlc',
      funding_profile: fundingProfile,
      status: 'pending',
      event: null,
      refund_schedule_eligible: refund,
      settlement: 'not-evaluated',
    };
  }
  const event = [...observedOutcomes][0];
  return {
    adapter: 'enumerated-dlc',
    funding_profile: fundingProfile,
    status: 'event-entitlement',
    event,
    allocation: buildAllocation(terms, known.get(event)!),
    refund_schedule_eligible: refund,
    settlement: 'not-evaluated',
  };
}

/**
 * Evaluate two-party DLC entitlement against independently pinned application_digest,
 * funding_sats, oracle SLH public key, observed oracle outcome records, and chain height.
 */
export function evaluateDlcEntitlement(
  terms: unknown,
  expectedApplicationDigest: string,
  expectedFundingSats: number,
  oraclePublicKey: string | Uint8Array,
  records: readonly unknown[],
  height: number,
  fundingProfile: DlcFundingProfile = 'p2wsh-dlc-v0',
): DlcEntitlementVerdict {
  try {
    if (
      !isDlcTermsValid(terms) ||
      dlcApplicationDigest(terms) !== expectedApplicationDigest ||
      !safeIntInRange(expectedFundingSats, 1, MAX_SATS) ||
      terms.funding_sats !== expectedFundingSats ||
      keyId(normalizeSlhPublicKey(oraclePublicKey)) !== terms.oracle_key_id ||
      !safeIntInRange(height, 0, DLC_MAX_HEIGHT) ||
      !Array.isArray(records) ||
      records.length > DLC_MAX_RECORDS
    ) {
      return { adapter: 'enumerated-dlc', funding_profile: fundingProfile, status: 'unresolved', settlement: 'not-evaluated' };
    }
    const observed = new Set<string>();
    for (const rec of records) {
      const ev = verifyDlcOracleOutcome(terms, oraclePublicKey, rec);
      if (ev !== null) observed.add(ev);
    }
    return selectDlcOutcome(terms, observed, height, fundingProfile);
  } catch {
    return { adapter: 'enumerated-dlc', funding_profile: fundingProfile, status: 'unresolved', settlement: 'not-evaluated' };
  }
}

/**
 * Bind a renewable/amended DLC schedule to an independently replayed Q-Proof lifecycle verdict.
 * Requires the lifecycle verdict to be recognized AND the head state's `application` digest
 * to equal `dlcApplicationDigest(terms)` and its collateral+fee total to match `terms.funding_sats`.
 */
export function evaluateDlcWithLifecycle(
  terms: EnumeratedDlcTermsV1,
  lifecycle: HistoryReplayVerdict,
  headState: ContractState,
  oraclePublicKey: string | Uint8Array,
  records: readonly unknown[],
  height: number,
  fundingProfile: DlcFundingProfile = 'p2wsh-dlc-v0',
): DlcEntitlementVerdict {
  const recognized = lifecycle.status === 'known-batch-prefix' || lifecycle.status === 'terminal-intent';
  const digest = isDlcTermsValid(terms) ? dlcApplicationDigest(terms) : '';
  const applicationBound =
    recognized &&
    headState.seq === lifecycle.head.seq &&
    headState.application === digest &&
    headState.alloc[0] + headState.alloc[1] + headState.fee === terms.funding_sats;

  const binding: LifecycleBindingCheck = {
    lifecycle_status: lifecycle.status,
    head_seq: recognized ? lifecycle.head.seq : null,
    head_id: recognized ? lifecycle.head.id : null,
    application_bound: applicationBound,
  };
  if (!applicationBound) {
    return {
      adapter: 'enumerated-dlc',
      funding_profile: fundingProfile,
      status: 'unresolved',
      lifecycle: binding,
      settlement: 'not-evaluated',
    };
  }
  const res = evaluateDlcEntitlement(terms, digest, terms.funding_sats, oraclePublicKey, records, height, fundingProfile);
  return { ...res, lifecycle: binding };
}
