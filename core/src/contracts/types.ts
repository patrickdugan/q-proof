/**
 * Opt-in post-quantum contract lifecycle evidence types and bounds.
 *
 * Keeps three evidence layers strictly separate:
 *  1. Original contract standing (independently verified enrollment / chain / OTS).
 *  2. Mutually signed state approvals (commitment membership vs compact index vs full replay).
 *  3. Actual Bitcoin settlement (never inferred from off-chain approval records).
 *
 * Does not modify Q-Proof's production entry point, Type B receipts, or Type C custody links.
 */
import type { ContractVerdict } from '../taproot/standing';

export const MAX_SATS = 2_100_000_000_000_000;
export const MAX_SEQ = 0xffff_ffff;
export const MAX_RANGE_STATES = 256;
export const DEFAULT_CATALOG_CAPACITY = 32;
export const MAX_EXPANDED_CATALOG_CAPACITY = 256;

export const SLH_DER_PREFIX_HEX = '3030300b0609608648016503040315032100';
export const SLH_DER_BYTES = 50;
export const SLH_PUBKEY_B64URL_LEN = 67;
export const SLH_SIG_BYTES = 17_088;
export const SLH_SIG_B64URL_LEN = 22_784;

export const FULL_RECORD_MAX_BYTES = 160_000;
export const INDEX_RECORD_MAX_BYTES = 60_000;
export const OPENING_RECORD_MAX_BYTES = 40_000;
export const CHECKPOINT_EXPORT_MAX_BYTES = 40_000;
export const BODY_ARCHIVE_MAX_BYTES = 130_000;
export const MANIFEST_JSON_MAX_BYTES = 1024;
export const STATE_JSON_MAX_BYTES = 1024;
export const STATES_JSON_MAX_BYTES = 120_000;

export const STATE_BATCH_CONTEXT = 'QPROOF/STATE-BATCH/v1';
export const STATE_HEAD_CONTEXT = 'QPROOF/STATE-HEAD/v1';
export const STATE_DIRECT_CONTEXT = 'QPROOF/STATE-DIRECT/v1';
export const STATE_RANGE_CONTEXT = 'QPROOF/STATE-RANGE/v2';
export const CATALOG_CHECKPOINT_CONTEXT = 'QPROOF/CATALOG-CHECKPOINT/v1';
export const CAPACITY_EXPANSION_CONTEXT = 'QPROOF/CAPACITY-EXPANSION/v1';

export const DOMAIN_STATE_SCOPE = 'QPROOF/STATE-SCOPE/v1';
export const DOMAIN_STATE_ID = 'QPROOF/STATE-ID/v1';
export const DOMAIN_STATE_TRANSCRIPT = 'QPROOF/STATE-TRANSCRIPT/v1';
export const DOMAIN_STATE_BATCH_ID = 'QPROOF/STATE-BATCH-ID/v1';
export const DOMAIN_RANGE_LEAF = 'QPROOF/RANGE-LEAF/v2';
export const DOMAIN_RANGE_PAD = 'QPROOF/RANGE-PAD/v2';
export const DOMAIN_RANGE_NODE = 'QPROOF/RANGE-NODE/v2';
export const DOMAIN_RANGE_ID = 'QPROOF/RANGE-ID/v2';
export const DOMAIN_RANGE_ARCHIVE = 'QPROOF/RANGE-ARCHIVE/v2';
export const DOMAIN_CATALOG_EMPTY = 'QPROOF/INDEX-CATALOG-EMPTY/v1';
export const DOMAIN_CATALOG_STEP = 'QPROOF/INDEX-CATALOG-STEP/v1';
export const DOMAIN_CATALOG_EXPAND = 'QPROOF/INDEX-CATALOG-EXPAND/v1';
export const DOMAIN_EXPANSION_ID = 'QPROOF/CAPACITY-EXPANSION-ID/v1';

export type StateKind = 'genesis' | 'amend' | 'final';

/** Independently pinned contract scope for a fixed two-party unanimous SLH roster. */
export interface ContractScope {
  network: string;
  contract: string;
  funding_txid: string;
  vout: number;
  policy: string;
  total: number;
  roster: [string, string];
}

export interface ContractState {
  seq: number;
  prev: string;
  kind: StateKind;
  application: string;
  alloc: [number, number];
  fee: number;
}

export interface StateHeadCheckpoint {
  seq: number;
  id: string;
}

export interface BatchManifestV1 {
  format: 'qproof-state-batch-v1';
  scope: string;
  first: number;
  count: number;
  previous: string;
  head: string;
  transcript: string;
}

export interface HeadAttestationV1 {
  format: 'qproof-state-head-v1';
  scope: string;
  head: string;
  seq: number;
}

export interface DirectStateV1 {
  format: 'qproof-state-direct-v1';
  scope: string;
  state: ContractState;
}

export interface RangeManifestV2 {
  format: 'qproof-state-range-v2';
  scope: string;
  first: number;
  count: number;
  previous: string;
  head: string;
  terminal: boolean;
  root: string;
}

/** Raw pair of fixed-width 17,088-byte SLH-DSA-SHA2-128f signatures in roster order. */
export type RawSignaturePair = [Uint8Array, Uint8Array];

/** Pair of 50-byte DER public keys in roster order (or canonical base64url strings). */
export type RosterPublicKeys = readonly [string, string];

export interface FullRangeRecord {
  evidence_level: 'full-range-replay';
  manifest: RangeManifestV2;
  signatures: RawSignaturePair;
  prior: ContractState;
  states: ContractState[];
  range_id: string;
  archive_id: string;
}

/** Authenticates ordered state IDs and head body only; does NOT validate omitted bodies. */
export interface CompactIndexRecord {
  evidence_level: 'compact-index-only';
  manifest: RangeManifestV2;
  signatures: RawSignaturePair;
  state_ids: string[];
  head: ContractState;
  range_id: string;
}

/** Authenticates signed commitment membership for one slot only; no body or history validity. */
export interface SelectiveOpeningRecord {
  evidence_level: 'commitment-membership-only';
  manifest: RangeManifestV2;
  signatures: RawSignaturePair;
  seq: number;
  state_id: string;
  path: string[];
}

export interface CommitmentConflictWitness {
  evidence_level: 'commitment-conflict';
  scope: string;
  seq: number;
  left: SelectiveOpeningRecord;
  right: SelectiveOpeningRecord;
  left_bytes: Uint8Array;
  right_bytes: Uint8Array;
}

export interface CatalogPin {
  scope: string;
  genesis: string;
  capacity: number;
}

export interface CatalogCheckpoint {
  count: number;
  catalog: string;
  overflow: boolean;
  capacity?: number;
}

export interface CheckpointStatementV1 {
  format: 'qproof-catalog-checkpoint-v1';
  scope: string;
  genesis: string;
  capacity: number;
  count: number;
  catalog: string;
  overflow: boolean;
  head_floor: StateHeadCheckpoint | null;
}

export type CheckpointExport =
  | {
      authentication: 'authority-signed';
      statement: CheckpointStatementV1;
      authority_key_id: string;
      authority_public_key: string;
      signature: string;
    }
  | {
      authentication: 'local-pin';
      statement: CheckpointStatementV1;
      pin_digest: string;
    };

export interface CapacityExpansionStatementV1 {
  format: 'qproof-capacity-expansion-v1';
  scope: string;
  genesis: string;
  old_capacity: number;
  new_capacity: number;
  catalog_count: number;
  catalog_commitment: string;
  prior_overflow: boolean;
}

export interface SignedCapacityExpansion {
  statement: CapacityExpansionStatementV1;
  signatures: [string, string];
}

export type HistoryReplayVerdict =
  | {
      evidence_level: 'full-history-replay';
      status: 'known-batch-prefix' | 'terminal-intent';
      head: StateHeadCheckpoint;
      allocation: [number, number];
      fee: number;
      approved_states: number;
      settlement: 'not-evaluated';
    }
  | {
      evidence_level: 'full-history-replay';
      status: 'incomplete' | 'conflict' | 'checkpoint-missing' | 'checkpoint-invalid' | 'capacity-exhausted' | 'unresolved';
      settlement: 'not-evaluated';
    };

export interface ContractEvidenceComposite {
  standing: ContractVerdict;
  lifecycle: HistoryReplayVerdict;
  entitlement_recognized: boolean;
  scope_matches_standing: boolean;
  settlement: 'not-evaluated';
}
