/**
 * Native TypeScript contract lifecycle, signed-batch (v1), and compact signed-range (v2)
 * verification over Q-Proof's existing canonical JSON, dual SHA-256/SHA3-256 fingerprints,
 * SHA-384 shadow-key identifiers, and SLH-DSA-SHA2-128f verifier.
 *
 * Strictly separates:
 *  - Full semantic replay (`verifyFullRange`, `inspectHistory`)
 *  - Authenticated compact index (`verifyCompactIndex`)
 *  - Authenticated slot commitment membership (`verifySelectiveOpening`)
 *  - Independently established contract standing (`evaluateContractWithStanding`)
 */
import { canonical, hasExactKeys } from '../canonical';
import { bytesEqual, concat, dualHex, fromHex, sha256, sha3_256, toHex, utf8 } from '../hash';
import { base64url, decode64url, keyAlgorithm, keyId, shadowSign, shadowVerify } from '../shadow-key';
import type { ContractVerdict } from '../taproot/standing';
import {
  CAPACITY_EXPANSION_CONTEXT,
  DEFAULT_CATALOG_CAPACITY,
  DOMAIN_CATALOG_EMPTY,
  DOMAIN_CATALOG_EXPAND,
  DOMAIN_CATALOG_STEP,
  DOMAIN_EXPANSION_ID,
  DOMAIN_RANGE_ARCHIVE,
  DOMAIN_RANGE_ID,
  DOMAIN_RANGE_LEAF,
  DOMAIN_RANGE_NODE,
  DOMAIN_RANGE_PAD,
  DOMAIN_STATE_BATCH_ID,
  DOMAIN_STATE_ID,
  DOMAIN_STATE_SCOPE,
  DOMAIN_STATE_TRANSCRIPT,
  MAX_EXPANDED_CATALOG_CAPACITY,
  MAX_RANGE_STATES,
  MAX_SATS,
  MAX_SEQ,
  SLH_DER_BYTES,
  SLH_DER_PREFIX_HEX,
  SLH_PUBKEY_B64URL_LEN,
  SLH_SIG_B64URL_LEN,
  SLH_SIG_BYTES,
  STATE_BATCH_CONTEXT,
  STATE_DIRECT_CONTEXT,
  STATE_HEAD_CONTEXT,
  STATE_RANGE_CONTEXT,
  type BatchManifestV1,
  type CapacityExpansionStatementV1,
  type CatalogPin,
  type ContractEvidenceComposite,
  type ContractScope,
  type ContractState,
  type DirectStateV1,
  type HeadAttestationV1,
  type HistoryReplayVerdict,
  type RangeManifestV2,
  type RawSignaturePair,
  type RosterPublicKeys,
  type SelectiveOpeningRecord,
  type SignedCapacityExpansion,
  type StateHeadCheckpoint,
} from './types';

export const hexOf = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value);

export const safeIntInRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0) && value >= min && value <= max;

export const isShadowKeyId = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 100 && value.startsWith('key_') && hexOf(value.slice(4), 96);

export function u32be(n: number): Uint8Array {
  if (!safeIntInRange(n, 0, MAX_SEQ)) throw new Error('uint32 out of range');
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, false);
  return out;
}

export function rangeTreeDepth(count: number): number {
  if (!safeIntInRange(count, 1, MAX_RANGE_STATES)) throw new Error('range count out of bounds');
  return count <= 1 ? 0 : 32 - Math.clz32(count - 1);
}

/** Domain-separated canonical JSON dual digest (SHA-256 || SHA3-256, 128 hex chars). */
export function dualJson(domain: string, value: unknown): string {
  return dualHex(utf8(domain + '\n' + canonical(value)));
}

/** Domain-separated raw binary dual digest (SHA-256 || SHA3-256, 64 raw bytes). */
export function dualBinary(domain: string, data: Uint8Array): Uint8Array {
  const input = concat(utf8(domain + '\n'), data);
  return concat(sha256(input), sha3_256(input));
}

/** Validate a 50-byte SLH-DSA-SHA2-128f DER public key (raw Uint8Array or base64url) and return canonical base64url. */
export function normalizeSlhPublicKey(input: string | Uint8Array): string {
  if (typeof input === 'string') {
    if (input.length !== SLH_PUBKEY_B64URL_LEN || keyAlgorithm(input) !== 'SLH-DSA-SHA2-128f') {
      throw new Error('Invalid SLH-DSA-SHA2-128f public key');
    }
    return input;
  }
  if (!(input instanceof Uint8Array) || input.length !== SLH_DER_BYTES) {
    throw new Error('Invalid SLH-DSA-SHA2-128f DER length');
  }
  const prefix = fromHex(SLH_DER_PREFIX_HEX);
  if (!bytesEqual(input.subarray(0, prefix.length), prefix)) {
    throw new Error('Invalid SLH-DSA-SHA2-128f DER prefix');
  }
  return base64url(input);
}

/** Compute canonical key_ + SHA-384 ID from a validated SLH-DSA-SHA2-128f key. */
export function slhKeyId(input: string | Uint8Array): string {
  return keyId(normalizeSlhPublicKey(input));
}

export function validateScope(scope: unknown): ContractScope {
  if (!hasExactKeys(scope, ['network', 'contract', 'funding_txid', 'vout', 'policy', 'total', 'roster'])) {
    throw new Error('Invalid scope fields');
  }
  const s = scope as Record<string, unknown>;
  if (
    !hexOf(s.network, 64) ||
    !hexOf(s.contract, 64) ||
    !hexOf(s.funding_txid, 64) ||
    !hexOf(s.policy, 128) ||
    !safeIntInRange(s.vout, 0, MAX_SEQ) ||
    !safeIntInRange(s.total, 1, MAX_SATS) ||
    !Array.isArray(s.roster) ||
    s.roster.length !== 2 ||
    !isShadowKeyId(s.roster[0]) ||
    !isShadowKeyId(s.roster[1]) ||
    !(s.roster[0] < s.roster[1])
  ) {
    throw new Error('Invalid scope values');
  }
  return scope as unknown as ContractScope;
}

export function scopeId(scope: ContractScope): string {
  return dualJson(DOMAIN_STATE_SCOPE, validateScope(scope));
}

export function validateState(scope: ContractScope, state: unknown): ContractState {
  const validScope = validateScope(scope);
  if (!hasExactKeys(state, ['seq', 'prev', 'kind', 'application', 'alloc', 'fee'])) {
    throw new Error('Invalid state fields');
  }
  const st = state as Record<string, unknown>;
  if (
    !safeIntInRange(st.seq, 0, MAX_SEQ) ||
    !hexOf(st.application, 128) ||
    (st.kind !== 'genesis' && st.kind !== 'amend' && st.kind !== 'final') ||
    !Array.isArray(st.alloc) ||
    st.alloc.length !== 2 ||
    !safeIntInRange(st.alloc[0], 0, MAX_SATS) ||
    !safeIntInRange(st.alloc[1], 0, MAX_SATS) ||
    !safeIntInRange(st.fee, 0, MAX_SATS) ||
    st.alloc[0] + st.alloc[1] + st.fee !== validScope.total
  ) {
    throw new Error('Invalid state values or conservation violation');
  }
  if (st.seq === 0) {
    if (st.kind !== 'genesis' || st.prev !== '') throw new Error('Invalid genesis state');
  } else if (st.kind === 'genesis' || !hexOf(st.prev, 128)) {
    throw new Error('Invalid predecessor state reference');
  }
  return state as unknown as ContractState;
}

export function stateId(scope: ContractScope, state: ContractState): string {
  const validScope = validateScope(scope);
  const validState = validateState(validScope, state);
  return dualJson(DOMAIN_STATE_ID, { scope: scopeId(validScope), state: validState });
}

export function stateCheckpoint(scope: ContractScope, state: ContractState): StateHeadCheckpoint {
  return { seq: state.seq, id: stateId(scope, state) };
}

export function isValidStateCheckpoint(c: unknown): c is StateHeadCheckpoint {
  return hasExactKeys(c, ['seq', 'id']) && safeIntInRange(c.seq, 0, MAX_SEQ) && hexOf(c.id, 128);
}

/** STATE-02 v1 flat batch manifest over a contiguous state transcript. */
export function batchMessageV1(
  scope: ContractScope,
  previous: ContractState,
  states: readonly ContractState[],
): BatchManifestV1 {
  const sidScope = scopeId(scope);
  const prevId = stateId(scope, previous);
  if (!Array.isArray(states) || states.length < 1 || states.length > MAX_RANGE_STATES) {
    throw new Error('Batch state count out of bounds');
  }
  let last = previous;
  let lastId = prevId;
  for (const st of states) {
    const curId = stateId(scope, st);
    if (last.kind === 'final' || st.seq !== last.seq + 1 || st.prev !== lastId) {
      throw new Error('Noncontiguous or post-terminal state transition');
    }
    last = st;
    lastId = curId;
  }
  return {
    format: 'qproof-state-batch-v1',
    scope: sidScope,
    first: states[0].seq,
    count: states.length,
    previous: prevId,
    head: lastId,
    transcript: dualJson(DOMAIN_STATE_TRANSCRIPT, states),
  };
}

export function headMessageV1(scope: ContractScope, state: ContractState): HeadAttestationV1 {
  return {
    format: 'qproof-state-head-v1',
    scope: scopeId(scope),
    head: stateId(scope, state),
    seq: state.seq,
  };
}

export function directMessageV1(scope: ContractScope, state: ContractState): DirectStateV1 {
  return {
    format: 'qproof-state-direct-v1',
    scope: scopeId(scope),
    state: validateState(scope, state),
  };
}

export function batchIdV1(manifest: BatchManifestV1): string {
  return dualJson(DOMAIN_STATE_BATCH_ID, manifest);
}

/** Verify both SLH-DSA-SHA2-128f signatures in roster order under an explicit FIPS 205 context. */
export function verifyRosterVotes(
  scope: ContractScope,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  message: unknown,
  signatures: RawSignaturePair | readonly [string, string],
  context: string,
): boolean {
  try {
    const validScope = validateScope(scope);
    if (!Array.isArray(rosterKeys) || rosterKeys.length !== 2 || !Array.isArray(signatures) || signatures.length !== 2) {
      return false;
    }
    const pubKeys = [normalizeSlhPublicKey(rosterKeys[0]), normalizeSlhPublicKey(rosterKeys[1])] as const;
    if (keyId(pubKeys[0]) !== validScope.roster[0] || keyId(pubKeys[1]) !== validScope.roster[1]) {
      return false;
    }
    for (let i = 0; i < 2; i++) {
      const sigRawOrB64: unknown = signatures[i];
      let sigB64: string;
      if (sigRawOrB64 instanceof Uint8Array) {
        if (sigRawOrB64.length !== SLH_SIG_BYTES) return false;
        sigB64 = base64url(sigRawOrB64);
      } else if (typeof sigRawOrB64 === 'string') {
        if (sigRawOrB64.length !== SLH_SIG_B64URL_LEN || decode64url(sigRawOrB64).length !== SLH_SIG_BYTES) {
          return false;
        }
        sigB64 = sigRawOrB64;
      } else {
        return false;
      }
      if (!shadowVerify(message, sigB64, pubKeys[i], context)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function verifyBatchV1(
  scope: ContractScope,
  previous: ContractState,
  states: readonly ContractState[],
  manifest: unknown,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  signatures: RawSignaturePair | readonly [string, string],
): boolean {
  try {
    if (!hasExactKeys(manifest, ['format', 'scope', 'first', 'count', 'previous', 'head', 'transcript'])) {
      return false;
    }
    const expected = batchMessageV1(scope, previous, states);
    return (
      canonical(manifest) === canonical(expected) &&
      verifyRosterVotes(scope, rosterKeys, expected, signatures, STATE_BATCH_CONTEXT)
    );
  } catch {
    return false;
  }
}

export function verifyHeadAttestationV1(
  scope: ContractScope,
  state: ContractState,
  attestation: unknown,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  signatures: RawSignaturePair | readonly [string, string],
): boolean {
  try {
    if (!hasExactKeys(attestation, ['format', 'scope', 'head', 'seq'])) return false;
    const expected = headMessageV1(scope, state);
    return (
      canonical(attestation) === canonical(expected) &&
      verifyRosterVotes(scope, rosterKeys, expected, signatures, STATE_HEAD_CONTEXT)
    );
  } catch {
    return false;
  }
}

export function verifyDirectStateV1(
  scope: ContractScope,
  state: ContractState,
  statement: unknown,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  signatures: RawSignaturePair | readonly [string, string],
): boolean {
  try {
    if (!hasExactKeys(statement, ['format', 'scope', 'state'])) return false;
    const expected = directMessageV1(scope, state);
    return (
      canonical(statement) === canonical(expected) &&
      verifyRosterVotes(scope, rosterKeys, expected, signatures, STATE_DIRECT_CONTEXT)
    );
  } catch {
    return false;
  }
}

/** Build the positional dual-hash Merkle tree levels for a v2 signed range. */
export function buildRangeTree(scopeHex: string, first: number, stateIds: readonly string[]): Uint8Array[][] {
  if (
    !hexOf(scopeHex, 128) ||
    !safeIntInRange(first, 1, MAX_SEQ) ||
    !Array.isArray(stateIds) ||
    stateIds.length < 1 ||
    stateIds.length > MAX_RANGE_STATES ||
    first + stateIds.length - 1 > MAX_SEQ
  ) {
    throw new Error('Range tree bounds invalid');
  }
  for (const sid of stateIds) {
    if (!hexOf(sid, 128)) throw new Error('Invalid state ID in range tree');
  }
  const n = stateIds.length;
  const depth = rangeTreeDepth(n);
  const width = 1 << depth;
  const prefix = concat(fromHex(scopeHex), u32be(first), u32be(n));
  const leaves: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    leaves.push(dualBinary(DOMAIN_RANGE_LEAF, concat(prefix, u32be(i), fromHex(stateIds[i]))));
  }
  for (let i = n; i < width; i++) {
    leaves.push(dualBinary(DOMAIN_RANGE_PAD, concat(prefix, u32be(i))));
  }
  const levels: Uint8Array[][] = [leaves];
  while (levels[levels.length - 1].length > 1) {
    const prev = levels[levels.length - 1];
    const next: Uint8Array[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      next.push(dualBinary(DOMAIN_RANGE_NODE, concat(prev[i], prev[i + 1])));
    }
    levels.push(next);
  }
  return levels;
}

/** Derive the canonical v2 signed range manifest from validated contiguous states. */
export function rangeManifestV2(
  scope: ContractScope,
  prior: ContractState,
  states: readonly ContractState[],
): RangeManifestV2 {
  const b = batchMessageV1(scope, prior, states);
  const ids = states.map(s => stateId(scope, s));
  const levels = buildRangeTree(b.scope, b.first, ids);
  return {
    format: 'qproof-state-range-v2',
    scope: b.scope,
    first: b.first,
    count: ids.length,
    previous: b.previous,
    head: ids[ids.length - 1],
    terminal: states[states.length - 1].kind === 'final',
    root: toHex(levels[levels.length - 1][0]),
  };
}

export function rangeId(manifest: RangeManifestV2): string {
  return dualJson(DOMAIN_RANGE_ID, manifest);
}

export function archiveId(rawFullBytes: Uint8Array): string {
  return toHex(dualBinary(DOMAIN_RANGE_ARCHIVE, rawFullBytes));
}

export function catalogAnchorEmpty(pin: CatalogPin): string {
  if (
    !hasExactKeys(pin, ['scope', 'genesis', 'capacity']) ||
    !hexOf(pin.scope, 128) ||
    !hexOf(pin.genesis, 128) ||
    !safeIntInRange(pin.capacity, 1, MAX_EXPANDED_CATALOG_CAPACITY)
  ) {
    throw new Error('Invalid catalog pin');
  }
  return dualJson(DOMAIN_CATALOG_EMPTY, pin);
}

export function catalogExtend(prevCatalog: string, bid: string, aid: string): string {
  if (!hexOf(prevCatalog, 128) || !hexOf(bid, 128) || !hexOf(aid, 128)) {
    throw new Error('Invalid catalog step arguments');
  }
  return dualJson(DOMAIN_CATALOG_STEP, [prevCatalog, bid, aid]);
}

export function capacityExpansionId(statement: CapacityExpansionStatementV1): string {
  return dualJson(DOMAIN_EXPANSION_ID, statement);
}

export function catalogExtendExpansion(
  prevCatalog: string,
  oldCapacity: number,
  newCapacity: number,
  expansionId: string,
): string {
  if (
    !hexOf(prevCatalog, 128) ||
    !safeIntInRange(oldCapacity, 1, MAX_EXPANDED_CATALOG_CAPACITY - 1) ||
    !safeIntInRange(newCapacity, oldCapacity + 1, MAX_EXPANDED_CATALOG_CAPACITY) ||
    !hexOf(expansionId, 128)
  ) {
    throw new Error('Invalid catalog expansion arguments');
  }
  return dualJson(DOMAIN_CATALOG_EXPAND, [prevCatalog, oldCapacity, newCapacity, expansionId]);
}

export function verifyCapacityExpansion(
  scope: ContractScope,
  genesisId: string,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  expansion: unknown,
  expectedOldCapacity: number,
  expectedCount: number,
  expectedCatalog: string,
  expectedPriorOverflow: boolean,
): expansion is SignedCapacityExpansion {
  try {
    if (!hasExactKeys(expansion, ['statement', 'signatures'])) return false;
    const { statement, signatures } = expansion as { statement: unknown; signatures: unknown };
    if (
      !hasExactKeys(statement, [
        'format',
        'scope',
        'genesis',
        'old_capacity',
        'new_capacity',
        'catalog_count',
        'catalog_commitment',
        'prior_overflow',
      ])
    ) {
      return false;
    }
    const st = statement as Record<string, unknown>;
    if (
      st.format !== 'qproof-capacity-expansion-v1' ||
      st.scope !== scopeId(scope) ||
      st.genesis !== genesisId ||
      st.old_capacity !== expectedOldCapacity ||
      !safeIntInRange(st.new_capacity, expectedOldCapacity + 1, MAX_EXPANDED_CATALOG_CAPACITY) ||
      st.catalog_count !== expectedCount ||
      st.catalog_commitment !== expectedCatalog ||
      st.prior_overflow !== expectedPriorOverflow
    ) {
      return false;
    }
    if (!Array.isArray(signatures) || signatures.length !== 2) return false;
    return verifyRosterVotes(
      scope,
      rosterKeys,
      st,
      signatures as [string, string],
      CAPACITY_EXPANSION_CONTEXT,
    );
  } catch {
    return false;
  }
}

export function isRangeHeaderValid(scope: ContractScope, manifest: unknown): manifest is RangeManifestV2 {
  try {
    if (!hasExactKeys(manifest, ['format', 'scope', 'first', 'count', 'previous', 'head', 'terminal', 'root'])) {
      return false;
    }
    const m = manifest as Record<string, unknown>;
    return (
      m.format === 'qproof-state-range-v2' &&
      m.scope === scopeId(scope) &&
      safeIntInRange(m.first, 1, MAX_SEQ) &&
      safeIntInRange(m.count, 1, MAX_RANGE_STATES) &&
      (m.first as number) + (m.count as number) - 1 <= MAX_SEQ &&
      typeof m.terminal === 'boolean' &&
      hexOf(m.previous, 128) &&
      hexOf(m.head, 128) &&
      hexOf(m.root, 128)
    );
  } catch {
    return false;
  }
}

export function verifySignedRangeHeader(
  scope: ContractScope,
  manifest: unknown,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  signatures: RawSignaturePair | readonly [string, string],
): manifest is RangeManifestV2 {
  return (
    isRangeHeaderValid(scope, manifest) &&
    verifyRosterVotes(scope, rosterKeys, manifest, signatures, STATE_RANGE_CONTEXT)
  );
}

/** Full semantic replay verification of a v2 signed range (bodies, conservation, continuity, and SLH votes). */
export function verifyFullRange(
  scope: ContractScope,
  prior: ContractState,
  states: readonly ContractState[],
  manifest: unknown,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  signatures: RawSignaturePair | readonly [string, string],
): boolean {
  try {
    if (!isRangeHeaderValid(scope, manifest)) return false;
    const expected = rangeManifestV2(scope, prior, states);
    return (
      canonical(manifest) === canonical(expected) &&
      verifySignedRangeHeader(scope, manifest, rosterKeys, signatures)
    );
  } catch {
    return false;
  }
}

/**
 * Verify a compact index record (manifest + ordered 64-byte state IDs + head body + SLH votes).
 * Authenticates the ID index and head body ONLY; does NOT verify omitted historical bodies.
 */
export function verifyCompactIndex(
  scope: ContractScope,
  manifest: unknown,
  stateIds: readonly string[],
  head: ContractState,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  signatures: RawSignaturePair | readonly [string, string],
): boolean {
  try {
    if (!isRangeHeaderValid(scope, manifest) || !Array.isArray(stateIds) || stateIds.length !== manifest.count) {
      return false;
    }
    const seen = new Set<string>();
    for (const sid of stateIds) {
      if (!hexOf(sid, 128) || seen.has(sid)) return false;
      seen.add(sid);
    }
    if (stateIds[stateIds.length - 1] !== manifest.head) return false;
    const levels = buildRangeTree(manifest.scope, manifest.first, stateIds);
    if (toHex(levels[levels.length - 1][0]) !== manifest.root) return false;
    const expectedPrev = stateIds.length > 1 ? stateIds[stateIds.length - 2] : manifest.previous;
    if (
      stateId(scope, head) !== manifest.head ||
      head.seq !== manifest.first + manifest.count - 1 ||
      (head.kind === 'final') !== manifest.terminal ||
      head.prev !== expectedPrev
    ) {
      return false;
    }
    return verifySignedRangeHeader(scope, manifest, rosterKeys, signatures);
  } catch {
    return false;
  }
}

/** Build the leaf-to-root Merkle sibling path for 0-based index `idx` within `stateIds`. */
export function buildRangeProof(manifest: RangeManifestV2, stateIds: readonly string[], idx: number): string[] {
  if (!safeIntInRange(idx, 0, stateIds.length - 1)) throw new Error('Proof index out of bounds');
  const levels = buildRangeTree(manifest.scope, manifest.first, stateIds);
  const path: string[] = [];
  let cursor = idx;
  for (let level = 0; level < levels.length - 1; level++) {
    path.push(toHex(levels[level][cursor ^ 1]));
    cursor >>>= 1;
  }
  return path;
}

/** Verify a Merkle membership path against an already-checked manifest header (no SLH signature verification). */
export function verifyRangePath(
  scope: ContractScope,
  manifest: unknown,
  seq: number,
  sid: string,
  path: readonly string[],
): boolean {
  try {
    if (!isRangeHeaderValid(scope, manifest)) return false;
    if (
      !safeIntInRange(seq, manifest.first, manifest.first + manifest.count - 1) ||
      !hexOf(sid, 128) ||
      !Array.isArray(path) ||
      path.length !== rangeTreeDepth(manifest.count) ||
      !path.every(x => hexOf(x, 128))
    ) {
      return false;
    }
    let idx = seq - manifest.first;
    if (idx === manifest.count - 1 && sid !== manifest.head) return false;
    const prefix = concat(fromHex(manifest.scope), u32be(manifest.first), u32be(manifest.count));
    let node = dualBinary(DOMAIN_RANGE_LEAF, concat(prefix, u32be(idx), fromHex(sid)));
    for (const siblingHex of path) {
      const sibling = fromHex(siblingHex);
      node = dualBinary(DOMAIN_RANGE_NODE, (idx & 1) === 1 ? concat(sibling, node) : concat(node, sibling));
      idx >>>= 1;
    }
    return toHex(node) === manifest.root;
  } catch {
    return false;
  }
}

/**
 * Verify a standalone selective opening (signed manifest + seq + state_id + Merkle path).
 * Proves signed slot commitment membership ONLY; conveys NO state-body or history validity.
 */
export function verifySelectiveOpening(
  scope: ContractScope,
  opening: Pick<SelectiveOpeningRecord, 'manifest' | 'signatures' | 'seq' | 'state_id' | 'path'>,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
): boolean {
  try {
    return (
      verifyRangePath(scope, opening.manifest, opening.seq, opening.state_id, opening.path) &&
      verifySignedRangeHeader(scope, opening.manifest, rosterKeys, opening.signatures)
    );
  } catch {
    return false;
  }
}

/** True iff both openings are independently valid for the same scope & seq with distinct state IDs. */
export function verifyCommitmentConflictPair(
  scope: ContractScope,
  left: Pick<SelectiveOpeningRecord, 'manifest' | 'signatures' | 'seq' | 'state_id' | 'path'>,
  right: Pick<SelectiveOpeningRecord, 'manifest' | 'signatures' | 'seq' | 'state_id' | 'path'>,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
): boolean {
  return (
    left.seq === right.seq &&
    left.state_id !== right.state_id &&
    verifySelectiveOpening(scope, left, rosterKeys) &&
    verifySelectiveOpening(scope, right, rosterKeys)
  );
}

/**
 * Pure full-history replay over independently verified complete state transcripts.
 * Exact STATE-03 / STATE-05 semantics:
 *  - Deduplicates identical state IDs across overlapping segmentations.
 *  - Detects same-seq, same-predecessor, and post-terminal conflicts (even across gaps).
 *  - Requires contiguous predecessor chain from pinned genesis.
 *  - Enforces both local and external head floor checkpoints.
 */
export function inspectHistory(
  scope: ContractScope,
  genesis: ContractState,
  transcripts: readonly (readonly ContractState[])[],
  localFloor: StateHeadCheckpoint,
  externalFloor: StateHeadCheckpoint,
): HistoryReplayVerdict {
  try {
    validateScope(scope);
    const validGenesis = validateState(scope, genesis);
    if (validGenesis.seq !== 0 || validGenesis.kind !== 'genesis') {
      return { evidence_level: 'full-history-replay', status: 'unresolved', settlement: 'not-evaluated' };
    }
    if (!isValidStateCheckpoint(localFloor) || !isValidStateCheckpoint(externalFloor)) {
      return { evidence_level: 'full-history-replay', status: 'checkpoint-invalid', settlement: 'not-evaluated' };
    }
    const byId = new Map<string, ContractState>();
    const bySeq = new Map<number, string>();
    const byParent = new Map<string, string>();
    let maxSeq = -1;
    for (const states of transcripts) {
      for (const s of states) {
        const sid = stateId(scope, s);
        if (byId.has(sid)) continue;
        if (bySeq.has(s.seq) || byParent.has(s.prev)) {
          return { evidence_level: 'full-history-replay', status: 'conflict', settlement: 'not-evaluated' };
        }
        byId.set(sid, s);
        bySeq.set(s.seq, sid);
        byParent.set(s.prev, sid);
        if (s.seq > maxSeq) maxSeq = s.seq;
      }
    }
    for (const s of byId.values()) {
      if (s.kind === 'final' && s.seq < maxSeq) {
        return { evidence_level: 'full-history-replay', status: 'conflict', settlement: 'not-evaluated' };
      }
    }
    const history = new Map<number, string>([[0, stateId(scope, validGenesis)]]);
    let head: ContractState = validGenesis;
    const sortedSeqs = [...bySeq.keys()].sort((a, b) => a - b);
    for (const seq of sortedSeqs) {
      const sid = bySeq.get(seq)!;
      const s = byId.get(sid)!;
      if (head.kind === 'final') {
        return { evidence_level: 'full-history-replay', status: 'conflict', settlement: 'not-evaluated' };
      }
      if (seq !== head.seq + 1 || s.prev !== history.get(head.seq)) {
        return { evidence_level: 'full-history-replay', status: 'incomplete', settlement: 'not-evaluated' };
      }
      history.set(seq, sid);
      head = s;
    }
    for (const floor of [localFloor, externalFloor]) {
      if (history.get(floor.seq) !== floor.id) {
        return { evidence_level: 'full-history-replay', status: 'checkpoint-missing', settlement: 'not-evaluated' };
      }
    }
    return {
      evidence_level: 'full-history-replay',
      status: head.kind === 'final' ? 'terminal-intent' : 'known-batch-prefix',
      head: stateCheckpoint(scope, head),
      allocation: [head.alloc[0], head.alloc[1]],
      fee: head.fee,
      approved_states: byId.size,
      settlement: 'not-evaluated',
    };
  } catch {
    return { evidence_level: 'full-history-replay', status: 'unresolved', settlement: 'not-evaluated' };
  }
}

/**
 * Compose independently verified original contract standing (`core/src/taproot/standing.ts`)
 * with an independently replayed lifecycle verdict. Keeps standing, approval, and settlement separate.
 */
export function evaluateContractWithStanding(
  scope: ContractScope,
  networkGenesisByName: Readonly<Record<string, string>>,
  standing: ContractVerdict,
  lifecycle: HistoryReplayVerdict,
): ContractEvidenceComposite {
  const validScope = validateScope(scope);
  const scopeMatchesStanding =
    standing.status === 'contract-standing' &&
    networkGenesisByName[standing.network] === validScope.network &&
    standing.target.txid === validScope.funding_txid &&
    standing.target.vout === validScope.vout &&
    standing.setup_fingerprint.slice(0, 64) === validScope.contract;
  const lifecycleRecognized =
    lifecycle.status === 'known-batch-prefix' || lifecycle.status === 'terminal-intent';
  return {
    standing,
    lifecycle,
    scope_matches_standing: scopeMatchesStanding,
    entitlement_recognized: scopeMatchesStanding && lifecycleRecognized,
    settlement: 'not-evaluated',
  };
}

/** Helper to sign a range manifest or statement with two synthetic 32-byte SLH-DSA seeds (test/fixture use). */
export function signRosterMessageRaw(
  seeds: readonly [Uint8Array, Uint8Array],
  message: unknown,
  context: string,
): RawSignaturePair {
  return [
    decode64url(shadowSign(seeds[0], message, context, 'SLH-DSA-SHA2-128f')),
    decode64url(shadowSign(seeds[1], message, context, 'SLH-DSA-SHA2-128f')),
  ];
}

export function signRosterMessageB64(
  seeds: readonly [Uint8Array, Uint8Array],
  message: unknown,
  context: string,
): [string, string] {
  return [
    shadowSign(seeds[0], message, context, 'SLH-DSA-SHA2-128f'),
    shadowSign(seeds[1], message, context, 'SLH-DSA-SHA2-128f'),
  ];
}

export { DEFAULT_CATALOG_CAPACITY };
