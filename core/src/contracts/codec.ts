/**
 * Bounded canonical binary encoders and decoders for:
 *  - QRF2: full signed range record (<= 160,000 B)
 *  - QRI2: compact authenticated range index with head body (<= 60,000 B)
 *  - QRO2: selective slot commitment opening (<= 40,000 B)
 *  - QRC1: independently authenticated catalog checkpoint export/import (<= 40,000 B)
 *  - QRB2: deduplicated cold historical body archive (raw or zlib-deflated, <= 130,000 B)
 *
 * Every JSON frame is strictly verified against exact ASCII canonical re-encoding.
 * Every record checks magic bytes, length bounds, trailing-byte absence, and the exact
 * cryptographic verification relation before returning typed evidence.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { canonical, hasExactKeys } from '../canonical';
import { bytesEqual, concat, dualHex, fromHex, toHex, utf8 } from '../hash';
import { decode64url, keyId, shadowSign, shadowVerify } from '../shadow-key';
import {
  archiveId,
  dualJson,
  hexOf,
  isRangeHeaderValid,
  isValidStateCheckpoint,
  normalizeSlhPublicKey,
  rangeId,
  rangeTreeDepth,
  safeIntInRange,
  scopeId,
  stateId,
  u32be,
  verifyCompactIndex,
  verifyFullRange,
  verifySelectiveOpening,
} from './range';
import {
  BODY_ARCHIVE_MAX_BYTES,
  CATALOG_CHECKPOINT_CONTEXT,
  CHECKPOINT_EXPORT_MAX_BYTES,
  FULL_RECORD_MAX_BYTES,
  INDEX_RECORD_MAX_BYTES,
  MANIFEST_JSON_MAX_BYTES,
  MAX_EXPANDED_CATALOG_CAPACITY,
  OPENING_RECORD_MAX_BYTES,
  SLH_SIG_B64URL_LEN,
  SLH_SIG_BYTES,
  STATE_JSON_MAX_BYTES,
  STATES_JSON_MAX_BYTES,
  type CheckpointExport,
  type CheckpointStatementV1,
  type CompactIndexRecord,
  type ContractScope,
  type ContractState,
  type FullRangeRecord,
  type RangeManifestV2,
  type RawSignaturePair,
  type RosterPublicKeys,
  type SelectiveOpeningRecord,
} from './types';

const MAGIC_QRF2 = utf8('QRF2');
const MAGIC_QRI2 = utf8('QRI2');
const MAGIC_QRO2 = utf8('QRO2');
const MAGIC_QRC1 = utf8('QRC1');
const MAGIC_QRB2 = utf8('QRB2');

const CHECKPOINT_PIN_DOMAIN = 'QPROOF/CATALOG-CHECKPOINT-PIN/v1';

function frameBytes(data: Uint8Array): Uint8Array {
  return concat(u32be(data.length), data);
}

function isPureAscii(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] > 0x7f) return false;
  }
  return true;
}

class BoundedReader {
  private pos = 4;
  constructor(
    private readonly raw: Uint8Array,
    cap: number,
    magic: Uint8Array,
  ) {
    if (!(raw instanceof Uint8Array) || raw.length < 4 || raw.length > cap || !bytesEqual(raw.subarray(0, 4), magic)) {
      throw new Error('Invalid frame header or length bound');
    }
  }

  take(n: number): Uint8Array {
    if (!Number.isSafeInteger(n) || n < 0 || this.pos + n > this.raw.length) {
      throw new Error('Truncated frame');
    }
    const out = this.raw.subarray(this.pos, this.pos + n);
    this.pos += n;
    return Uint8Array.from(out);
  }

  u32(): number {
    const b = this.take(4);
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, false);
  }

  json(cap: number): unknown {
    const n = this.u32();
    if (n < 1 || n > cap) throw new Error('JSON frame size out of bounds');
    const slice = this.take(n);
    if (!isPureAscii(slice)) throw new Error('Non-ASCII JSON frame');
    const text = new TextDecoder('ascii', { fatal: true }).decode(slice);
    const parsed: unknown = JSON.parse(text);
    const reencoded = utf8(canonical(parsed));
    if (!bytesEqual(reencoded, slice)) {
      throw new Error('Noncanonical JSON frame');
    }
    return parsed;
  }

  finish(): void {
    if (this.pos !== this.raw.length) throw new Error('Trailing bytes in frame');
  }
}

function readPrefix(scope: ContractScope, reader: BoundedReader): [RangeManifestV2, RawSignaturePair] {
  const manifest = reader.json(MANIFEST_JSON_MAX_BYTES);
  if (!isRangeHeaderValid(scope, manifest)) throw new Error('Invalid range manifest');
  const sig0 = reader.take(SLH_SIG_BYTES);
  const sig1 = reader.take(SLH_SIG_BYTES);
  return [manifest, [sig0, sig1]];
}

export function encodeFullRange(
  manifest: RangeManifestV2,
  signatures: RawSignaturePair,
  prior: ContractState,
  states: readonly ContractState[],
): Uint8Array {
  if (signatures[0].length !== SLH_SIG_BYTES || signatures[1].length !== SLH_SIG_BYTES) {
    throw new Error('Invalid SLH signature length');
  }
  const out = concat(
    MAGIC_QRF2,
    frameBytes(utf8(canonical(manifest))),
    signatures[0],
    signatures[1],
    frameBytes(utf8(canonical(prior))),
    frameBytes(utf8(canonical(states))),
  );
  if (out.length > FULL_RECORD_MAX_BYTES) throw new Error('QRF2 exceeds FULL_RECORD_MAX_BYTES');
  return out;
}

export function encodeCompactIndex(
  manifest: RangeManifestV2,
  signatures: RawSignaturePair,
  stateIds: readonly string[],
  head: ContractState,
): Uint8Array {
  if (signatures[0].length !== SLH_SIG_BYTES || signatures[1].length !== SLH_SIG_BYTES) {
    throw new Error('Invalid SLH signature length');
  }
  const out = concat(
    MAGIC_QRI2,
    frameBytes(utf8(canonical(manifest))),
    signatures[0],
    signatures[1],
    ...stateIds.map(sid => fromHex(sid)),
    frameBytes(utf8(canonical(head))),
  );
  if (out.length > INDEX_RECORD_MAX_BYTES) throw new Error('QRI2 exceeds INDEX_RECORD_MAX_BYTES');
  return out;
}

export function encodeSelectiveOpening(
  opening: Pick<SelectiveOpeningRecord, 'manifest' | 'signatures' | 'seq' | 'state_id' | 'path'>,
): Uint8Array {
  if (opening.signatures[0].length !== SLH_SIG_BYTES || opening.signatures[1].length !== SLH_SIG_BYTES) {
    throw new Error('Invalid SLH signature length');
  }
  const out = concat(
    MAGIC_QRO2,
    frameBytes(utf8(canonical(opening.manifest))),
    opening.signatures[0],
    opening.signatures[1],
    u32be(opening.seq),
    fromHex(opening.state_id),
    ...opening.path.map(h => fromHex(h)),
  );
  if (out.length > OPENING_RECORD_MAX_BYTES) throw new Error('QRO2 exceeds OPENING_RECORD_MAX_BYTES');
  return out;
}

export function compactIndexFromFull(scope: ContractScope, record: FullRangeRecord): Uint8Array {
  const ids = record.states.map(s => stateId(scope, s));
  return encodeCompactIndex(record.manifest, record.signatures, ids, record.states[record.states.length - 1]);
}

export function decodeFullRange(
  scope: ContractScope,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  raw: Uint8Array,
): FullRangeRecord {
  const reader = new BoundedReader(raw, FULL_RECORD_MAX_BYTES, MAGIC_QRF2);
  const [manifest, signatures] = readPrefix(scope, reader);
  const prior = reader.json(STATE_JSON_MAX_BYTES) as ContractState;
  const states = reader.json(STATES_JSON_MAX_BYTES) as ContractState[];
  reader.finish();
  if (!verifyFullRange(scope, prior, states, manifest, rosterKeys, signatures)) {
    throw new Error('Full range verification failed');
  }
  return {
    evidence_level: 'full-range-replay',
    manifest,
    signatures,
    prior,
    states,
    range_id: rangeId(manifest),
    archive_id: archiveId(raw),
  };
}

export function decodeCompactIndex(
  scope: ContractScope,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  raw: Uint8Array,
): CompactIndexRecord {
  const reader = new BoundedReader(raw, INDEX_RECORD_MAX_BYTES, MAGIC_QRI2);
  const [manifest, signatures] = readPrefix(scope, reader);
  const stateIds: string[] = [];
  for (let i = 0; i < manifest.count; i++) {
    stateIds.push(toHex(reader.take(64)));
  }
  const head = reader.json(STATE_JSON_MAX_BYTES) as ContractState;
  reader.finish();
  if (!verifyCompactIndex(scope, manifest, stateIds, head, rosterKeys, signatures)) {
    throw new Error('Compact index verification failed');
  }
  return {
    evidence_level: 'compact-index-only',
    manifest,
    signatures,
    state_ids: stateIds,
    head,
    range_id: rangeId(manifest),
  };
}

export function decodeSelectiveOpening(
  scope: ContractScope,
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array],
  raw: Uint8Array,
): SelectiveOpeningRecord {
  const reader = new BoundedReader(raw, OPENING_RECORD_MAX_BYTES, MAGIC_QRO2);
  const [manifest, signatures] = readPrefix(scope, reader);
  const seq = reader.u32();
  const sid = toHex(reader.take(64));
  const depth = rangeTreeDepth(manifest.count);
  const path: string[] = [];
  for (let i = 0; i < depth; i++) {
    path.push(toHex(reader.take(64)));
  }
  reader.finish();
  const opening: SelectiveOpeningRecord = {
    evidence_level: 'commitment-membership-only',
    manifest,
    signatures,
    seq,
    state_id: sid,
    path,
  };
  if (!verifySelectiveOpening(scope, opening, rosterKeys)) {
    throw new Error('Selective opening verification failed');
  }
  return opening;
}

/**
 * Deduplicated cold historical body archive (`QRB2`):
 * Stores ONLY `frame(prior) || frame(states)` (omitting the manifest and 34,176 B signatures
 * already verified and retained in the working SQLite `QRI2` catalog), optionally RFC-1950 zlib
 * compressed. On replay, reconstructs the bit-for-bit exact `QRF2` bytes and checks `archiveId`.
 */
export type BodyArchiveCompression = 'raw' | 'deflate';

export function encodeBodyArchive(
  prior: ContractState,
  states: readonly ContractState[],
  compression: BodyArchiveCompression = 'deflate',
): Uint8Array {
  const bodyPayload = concat(frameBytes(utf8(canonical(prior))), frameBytes(utf8(canonical(states))));
  if (bodyPayload.length > BODY_ARCHIVE_MAX_BYTES) {
    throw new Error('Body archive payload exceeds bound');
  }
  const modeByte = compression === 'deflate' ? 1 : 0;
  const stored = compression === 'deflate' ? Uint8Array.from(deflateSync(bodyPayload, { level: 9 })) : bodyPayload;
  const out = concat(MAGIC_QRB2, Uint8Array.of(modeByte), u32be(bodyPayload.length), u32be(stored.length), stored);
  if (out.length > BODY_ARCHIVE_MAX_BYTES) {
    throw new Error('Encoded body archive exceeds bound');
  }
  return out;
}

export function reconstructFullFromIndexAndBody(
  indexRecord: CompactIndexRecord,
  bodyArchiveBytes: Uint8Array,
): Uint8Array {
  const reader = new BoundedReader(bodyArchiveBytes, BODY_ARCHIVE_MAX_BYTES, MAGIC_QRB2);
  const mode = reader.take(1)[0];
  const expectedUncompressedLen = reader.u32();
  const storedLen = reader.u32();
  if (expectedUncompressedLen < 8 || expectedUncompressedLen > BODY_ARCHIVE_MAX_BYTES) {
    throw new Error('Invalid body archive uncompressed length');
  }
  if (storedLen < 1 || storedLen > BODY_ARCHIVE_MAX_BYTES) {
    throw new Error('Invalid body archive stored length');
  }
  const stored = reader.take(storedLen);
  reader.finish();
  let bodyPayload: Uint8Array;
  if (mode === 0) {
    if (stored.length !== expectedUncompressedLen) throw new Error('Raw body archive length mismatch');
    bodyPayload = stored;
  } else if (mode === 1) {
    bodyPayload = Uint8Array.from(inflateSync(stored, { maxOutputLength: BODY_ARCHIVE_MAX_BYTES }));
    if (bodyPayload.length !== expectedUncompressedLen) throw new Error('Inflated body archive length mismatch');
    // Refuse trailing bytes inside the deflate frame: a minimal RFC 1950 stream ends with its 4-byte Adler-32.
    let truncatedInflated = false;
    try {
      inflateSync(stored.subarray(0, stored.length - 1), { maxOutputLength: BODY_ARCHIVE_MAX_BYTES });
      truncatedInflated = true;
    } catch {
      // Expected: minimal zlib stream cannot inflate without its final Adler-32 byte.
    }
    if (truncatedInflated) throw new Error('Trailing bytes inside deflate body archive');
  } else {
    throw new Error('Unsupported body archive compression mode');
  }
  const reconstructed = concat(
    MAGIC_QRF2,
    frameBytes(utf8(canonical(indexRecord.manifest))),
    indexRecord.signatures[0],
    indexRecord.signatures[1],
    bodyPayload,
  );
  if (reconstructed.length > FULL_RECORD_MAX_BYTES) {
    throw new Error('Reconstructed QRF2 exceeds bound');
  }
  return reconstructed;
}

/** Validate checkpoint statement schema. */
export function isValidCheckpointStatement(st: unknown): st is CheckpointStatementV1 {
  if (
    !hasExactKeys(st, ['format', 'scope', 'genesis', 'capacity', 'count', 'catalog', 'overflow', 'head_floor'])
  ) {
    return false;
  }
  const s = st as Record<string, unknown>;
  return (
    s.format === 'qproof-catalog-checkpoint-v1' &&
    hexOf(s.scope, 128) &&
    hexOf(s.genesis, 128) &&
    safeIntInRange(s.capacity, 1, MAX_EXPANDED_CATALOG_CAPACITY) &&
    safeIntInRange(s.count, 0, s.capacity as number) &&
    hexOf(s.catalog, 128) &&
    typeof s.overflow === 'boolean' &&
    (s.head_floor === null || isValidStateCheckpoint(s.head_floor))
  );
}

export function checkpointLocalPinDigest(statement: CheckpointStatementV1): string {
  if (!isValidCheckpointStatement(statement)) throw new Error('Invalid checkpoint statement');
  return dualJson(CHECKPOINT_PIN_DOMAIN, statement);
}

/** Export a bounded canonical QRC1 checkpoint authenticated by an independent SLH authority key. */
export function exportAuthoritySignedCheckpoint(
  statement: CheckpointStatementV1,
  authoritySeed: Uint8Array,
  authorityPublicKey: string,
): Uint8Array {
  if (!isValidCheckpointStatement(statement)) throw new Error('Invalid checkpoint statement');
  const normPub = normalizeSlhPublicKey(authorityPublicKey);
  const signature = shadowSign(authoritySeed, statement, CATALOG_CHECKPOINT_CONTEXT, 'SLH-DSA-SHA2-128f');
  const payload: CheckpointExport = {
    authentication: 'authority-signed',
    statement,
    authority_key_id: keyId(normPub),
    authority_public_key: normPub,
    signature,
  };
  const encoded = concat(MAGIC_QRC1, frameBytes(utf8(canonical(payload))));
  if (encoded.length > CHECKPOINT_EXPORT_MAX_BYTES) throw new Error('QRC1 exceeds bound');
  return encoded;
}

/** Export a bounded canonical QRC1 checkpoint authenticated via a locally retained trusted pin digest. */
export function exportLocallyPinnedCheckpoint(statement: CheckpointStatementV1): {
  bytes: Uint8Array;
  pin_digest: string;
} {
  const pin_digest = checkpointLocalPinDigest(statement);
  const payload: CheckpointExport = {
    authentication: 'local-pin',
    statement,
    pin_digest,
  };
  const bytes = concat(MAGIC_QRC1, frameBytes(utf8(canonical(payload))));
  if (bytes.length > CHECKPOINT_EXPORT_MAX_BYTES) throw new Error('QRC1 exceeds bound');
  return { bytes, pin_digest };
}

export type CheckpointTrustConfig =
  | { mode: 'authority-key'; authority_public_key: string }
  | { mode: 'local-pin'; expected_pin_digest: string };

/**
 * Decode and authenticate an exported QRC1 checkpoint under an independently configured trust root.
 * Refuses unauthenticated, wrong-scope, wrong-authority, or corrupted exports.
 */
export function importCheckpoint(
  scope: ContractScope,
  genesisId: string,
  raw: Uint8Array,
  trust: CheckpointTrustConfig,
): CheckpointExport {
  const expectedScope = scopeId(scope);
  if (!hexOf(genesisId, 128)) throw new Error('Invalid genesis ID');
  const reader = new BoundedReader(raw, CHECKPOINT_EXPORT_MAX_BYTES, MAGIC_QRC1);
  const parsed = reader.json(CHECKPOINT_EXPORT_MAX_BYTES - 8);
  reader.finish();

  if (trust.mode === 'authority-key') {
    const pinnedPub = normalizeSlhPublicKey(trust.authority_public_key);
    if (
      !hasExactKeys(parsed, [
        'authentication',
        'statement',
        'authority_key_id',
        'authority_public_key',
        'signature',
      ])
    ) {
      throw new Error('Malformed authority-signed checkpoint export');
    }
    const exp = parsed as Record<string, unknown>;
    if (
      exp.authentication !== 'authority-signed' ||
      !isValidCheckpointStatement(exp.statement) ||
      exp.statement.scope !== expectedScope ||
      exp.statement.genesis !== genesisId ||
      exp.authority_public_key !== pinnedPub ||
      exp.authority_key_id !== keyId(pinnedPub) ||
      typeof exp.signature !== 'string' ||
      exp.signature.length !== SLH_SIG_B64URL_LEN ||
      decode64url(exp.signature).length !== SLH_SIG_BYTES ||
      !shadowVerify(exp.statement, exp.signature, pinnedPub, CATALOG_CHECKPOINT_CONTEXT)
    ) {
      throw new Error('Checkpoint authority verification failed');
    }
    return parsed as CheckpointExport;
  }

  if (!hexOf(trust.expected_pin_digest, 128)) throw new Error('Invalid local pin digest');
  if (!hasExactKeys(parsed, ['authentication', 'statement', 'pin_digest'])) {
    throw new Error('Malformed locally-pinned checkpoint export');
  }
  const exp = parsed as Record<string, unknown>;
  if (
    exp.authentication !== 'local-pin' ||
    !isValidCheckpointStatement(exp.statement) ||
    exp.statement.scope !== expectedScope ||
    exp.statement.genesis !== genesisId ||
    exp.pin_digest !== trust.expected_pin_digest ||
    checkpointLocalPinDigest(exp.statement) !== trust.expected_pin_digest
  ) {
    throw new Error('Checkpoint local pin verification failed');
  }
  return parsed as CheckpointExport;
}

export { dualHex };
