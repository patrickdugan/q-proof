/**
 * Operational storage primitives for Q-Proof contract evidence archives:
 *  - Authenticated encrypted backup & verified restore (`QBK1`: HKDF-SHA256 + AES-256-GCM + AAD + embedded QRC1)
 *  - Monotonic authenticated checkpoint transport monitor (`CheckpointTransportMonitor`)
 *
 * Uses Node built-in `node:crypto` and `node:sqlite`; zero external dependencies.
 * Backup keys remain caller-managed and are never logged or persisted by this module.
 */
import { Buffer } from 'buffer';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { canonical, hasExactKeys } from '../canonical';
import { bytesEqual, concat, utf8 } from '../hash';
import { ContractEvidenceStore, type ArchiveStorageMode } from './archive';
import { importCheckpoint, type CheckpointTrustConfig } from './codec';
import { scopeId, stateId, u32be } from './range';
import {
  BODY_ARCHIVE_MAX_BYTES,
  FULL_RECORD_MAX_BYTES,
  type CatalogCheckpoint,
  type CheckpointExport,
  type ContractScope,
  type ContractState,
  type RosterPublicKeys,
  type StateHeadCheckpoint,
} from './types';

const MAGIC_QBK1 = utf8('QBK1');
const BACKUP_HKDF_INFO = utf8('QPROOF/ARCHIVE-BACKUP-AEAD/v1');
const BACKUP_MAX_BYTES = 16 * 1024 * 1024;

export interface BackupHeaderV1 {
  format: 'qproof-archive-backup-v1';
  scope: string;
  genesis: string;
  storage_mode: ArchiveStorageMode;
  capacity: number;
  count: number;
  catalog: string;
  overflow: boolean;
  salt_hex: string;
  iv_hex: string;
}

/**
 * Create an authenticated, AES-256-GCM encrypted backup (`QBK1`) of a verified
 * `ContractEvidenceStore` together with an authenticated `QRC1` checkpoint.
 *
 * Frame layout:
 *   "QBK1" (4B) || u32be(headerLen) || headerJson (AAD) || gcmTag (16B) || u32be(ctLen) || ciphertext
 */
export function createEncryptedBackup(
  store: ContractEvidenceStore,
  externalCheckpoint: CatalogCheckpoint,
  headFloor: StateHeadCheckpoint | null,
  backupKey32: Uint8Array,
  checkpointAuth:
    | { mode: 'authority-signed'; authoritySeed: Uint8Array; authorityPublicKey: string }
    | { mode: 'local-pin' },
): {
  backup_bytes: Uint8Array;
  header: BackupHeaderV1;
  checkpoint_pin_digest?: string;
} {
  if (!(backupKey32 instanceof Uint8Array) || backupKey32.length !== 32) {
    throw new Error('Backup key must be 32 bytes');
  }
  const snap = store.exportVerifiedSnapshot(externalCheckpoint);
  const cpOut = store.exportCheckpoint(externalCheckpoint, headFloor, checkpointAuth);
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const derivedKey = new Uint8Array(hkdfSync('sha256', backupKey32, salt, BACKUP_HKDF_INFO, 32));
  try {
    const header: BackupHeaderV1 = {
      format: 'qproof-archive-backup-v1',
      scope: snap.meta.initial_pin.scope,
      genesis: snap.meta.initial_pin.genesis,
      storage_mode: snap.storage_mode,
      capacity: snap.meta.current_capacity,
      count: snap.checkpoint.count,
      catalog: snap.checkpoint.catalog,
      overflow: snap.meta.overflow,
      salt_hex: salt.toString('hex'),
      iv_hex: iv.toString('hex'),
    };
    const headerBytes = utf8(canonical(header));
    const plaintext = utf8(
      JSON.stringify({
        snapshot: snap,
        checkpoint_qrc1_b64: Buffer.from(cpOut.bytes).toString('base64'),
      }),
    );
    const cipher = createCipheriv('aes-256-gcm', derivedKey, iv);
    cipher.setAAD(headerBytes);
    const ct = concat(new Uint8Array(cipher.update(plaintext)), new Uint8Array(cipher.final()));
    const tag = new Uint8Array(cipher.getAuthTag());
    const framed = concat(MAGIC_QBK1, u32be(headerBytes.length), headerBytes, tag, u32be(ct.length), ct);
    if (framed.length > BACKUP_MAX_BYTES) throw new Error('Encrypted backup exceeds bound');
    return {
      backup_bytes: framed,
      header,
      checkpoint_pin_digest: cpOut.pin_digest,
    };
  } finally {
    derivedKey.fill(0);
  }
}

/**
 * Decrypt, authenticate, and restore a `QBK1` encrypted backup into a brand-new
 * `ContractEvidenceStore`, verifying the embedded `QRC1` checkpoint under `trust`
 * and re-verifying every restored catalog row and archive object before returning.
 */
export function restoreEncryptedBackup(opts: {
  backupBytes: Uint8Array;
  backupKey32: Uint8Array;
  dbPath: string;
  archiveDir: string;
  replicaArchiveDirs?: readonly string[];
  scope: ContractScope;
  genesis: ContractState;
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array];
  checkpointTrust: CheckpointTrustConfig;
}): {
  store: ContractEvidenceStore;
  checkpoint: CatalogCheckpoint;
  head_floor: StateHeadCheckpoint | null;
} {
  const { backupBytes, backupKey32, scope, genesis, rosterKeys, checkpointTrust } = opts;
  if (!(backupKey32 instanceof Uint8Array) || backupKey32.length !== 32) {
    throw new Error('Backup key must be 32 bytes');
  }
  if (
    !(backupBytes instanceof Uint8Array) ||
    backupBytes.length < 32 ||
    backupBytes.length > BACKUP_MAX_BYTES ||
    !bytesEqual(backupBytes.subarray(0, 4), MAGIC_QBK1)
  ) {
    throw new Error('Invalid QBK1 backup envelope');
  }
  const view = new DataView(backupBytes.buffer, backupBytes.byteOffset, backupBytes.byteLength);
  let pos = 4;
  const headerLen = view.getUint32(pos, false);
  pos += 4;
  if (headerLen < 2 || pos + headerLen + 20 > backupBytes.length) throw new Error('Truncated QBK1 header');
  const headerBytes = backupBytes.subarray(pos, pos + headerLen);
  pos += headerLen;
  const tag = backupBytes.subarray(pos, pos + 16);
  pos += 16;
  const ctLen = view.getUint32(pos, false);
  pos += 4;
  if (pos + ctLen !== backupBytes.length) throw new Error('Truncated or trailing QBK1 ciphertext');
  const ct = backupBytes.subarray(pos, pos + ctLen);

  const headerParsed: unknown = JSON.parse(new TextDecoder('ascii', { fatal: true }).decode(headerBytes));
  if (!bytesEqual(utf8(canonical(headerParsed)), headerBytes)) throw new Error('Noncanonical QBK1 header');
  if (
    !hasExactKeys(headerParsed, [
      'format',
      'scope',
      'genesis',
      'storage_mode',
      'capacity',
      'count',
      'catalog',
      'overflow',
      'salt_hex',
      'iv_hex',
    ])
  ) {
    throw new Error('Malformed QBK1 header fields');
  }
  const header = headerParsed as unknown as BackupHeaderV1;
  const expectedScope = scopeId(scope);
  const expectedGenesis = stateId(scope, genesis);
  if (
    header.format !== 'qproof-archive-backup-v1' ||
    header.scope !== expectedScope ||
    header.genesis !== expectedGenesis
  ) {
    throw new Error('QBK1 backup scope/genesis mismatch');
  }

  const salt = Buffer.from(header.salt_hex, 'hex');
  const iv = Buffer.from(header.iv_hex, 'hex');
  if (salt.length !== 32 || iv.length !== 12) throw new Error('Invalid QBK1 salt/iv');

  const derivedKey = new Uint8Array(hkdfSync('sha256', backupKey32, salt, BACKUP_HKDF_INFO, 32));
  let decryptedText: string;
  try {
    const decipher = createDecipheriv('aes-256-gcm', derivedKey, iv);
    decipher.setAAD(headerBytes);
    decipher.setAuthTag(tag);
    const pt = concat(new Uint8Array(decipher.update(ct)), new Uint8Array(decipher.final()));
    decryptedText = new TextDecoder('utf-8', { fatal: true }).decode(pt);
  } finally {
    derivedKey.fill(0);
  }

  const body = JSON.parse(decryptedText) as {
    snapshot: ReturnType<ContractEvidenceStore['exportVerifiedSnapshot']>;
    checkpoint_qrc1_b64: string;
  };
  const qrc1Bytes = new Uint8Array(Buffer.from(body.checkpoint_qrc1_b64, 'base64'));
  const verifiedCp = importCheckpoint(scope, expectedGenesis, qrc1Bytes, checkpointTrust);
  const st = verifiedCp.statement;
  if (
    st.catalog !== header.catalog ||
    st.count !== header.count ||
    st.overflow !== header.overflow ||
    st.capacity !== header.capacity
  ) {
    throw new Error('QBK1 header disagrees with embedded QRC1 checkpoint');
  }

  const snap = body.snapshot;
  const store = new ContractEvidenceStore({
    dbPath: opts.dbPath,
    archiveDir: opts.archiveDir,
    replicaArchiveDirs: opts.replicaArchiveDirs,
    scope,
    genesis,
    rosterKeys,
    create: true,
    capacity: snap.meta.initial_pin.capacity,
    storageMode: snap.storage_mode,
  });

  try {
    const maxObj = snap.storage_mode === 'raw-qrf2' ? FULL_RECORD_MAX_BYTES : BODY_ARCHIVE_MAX_BYTES;
    for (const [aid, b64] of Object.entries(snap.archive_objects)) {
      store.publishRawObject(aid, new Uint8Array(Buffer.from(b64, 'base64')), maxObj);
    }
    store.close();
    // Populate restored catalog rows atomically, then reopen & cryptographically verify!
    const rawDb = new DatabaseSync(opts.dbPath);
    try {
      rawDb.exec('PRAGMA synchronous = FULL');
      rawDb.exec('BEGIN IMMEDIATE');
      rawDb
        .prepare('UPDATE meta SET current_capacity = ?, overflow = ? WHERE slot = 1')
        .run(snap.meta.current_capacity, snap.meta.overflow ? 1 : 0);
      const ins = rawDb.prepare(
        'INSERT INTO catalog_events (ord, kind, bid, aid, idx, expansion_json) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const ev of snap.events) {
        ins.run(
          ev.ord,
          ev.kind,
          ev.bid,
          ev.aid,
          ev.idx_b64 ? Buffer.from(ev.idx_b64, 'base64') : null,
          ev.expansion_json_b64 ? Buffer.from(ev.expansion_json_b64, 'base64') : null,
        );
      }
      rawDb.exec('COMMIT');
    } finally {
      rawDb.close();
    }

    const reopened = new ContractEvidenceStore({
      dbPath: opts.dbPath,
      archiveDir: opts.archiveDir,
      replicaArchiveDirs: opts.replicaArchiveDirs,
      scope,
      genesis,
      rosterKeys,
      capacity: snap.meta.initial_pin.capacity,
      storageMode: snap.storage_mode,
    });
    const cp: CatalogCheckpoint = {
      count: st.count,
      catalog: st.catalog,
      overflow: st.overflow,
      capacity: st.capacity,
    };
    // Cryptographically re-verify entire restored catalog AND all archive objects!
    const cv = reopened.commitments(cp);
    if (cv.status === 'unresolved') {
      reopened.close();
      throw new Error('Restored catalog failed commitment verification');
    }
    const rep = reopened.replay(cp, st.head_floor ?? { seq: 0, id: expectedGenesis });
    if (rep.status === 'unresolved') {
      reopened.close();
      throw new Error('Restored archive failed full replay verification');
    }
    return { store: reopened, checkpoint: cp, head_floor: st.head_floor };
  } catch (err) {
    store.close();
    throw err;
  }
}

export type CheckpointTransportResult =
  | { accepted: true; advanced: boolean; checkpoint: CheckpointExport }
  | { accepted: false; reason: 'unauthenticated' | 'rollback-rejected' | 'equivocation-rejected' | 'overflow-regression' };

/**
 * Stateful monotonic checkpoint transport verifier.
 * Accepts only authentically signed/pinned QRC1 checkpoints that never roll back `count`,
 * never equivocate at the same `count`, and never clear `overflow` without advancing `count`.
 */
export class CheckpointTransportMonitor {
  private readonly expectedGenesis: string;
  private latest: CheckpointExport | null = null;

  constructor(
    private readonly scope: ContractScope,
    genesis: ContractState,
  ) {
    this.expectedGenesis = stateId(scope, genesis);
  }

  getLatest(): CheckpointExport | null {
    return this.latest;
  }

  acceptCheckpoint(rawQrc1: Uint8Array, trust: CheckpointTrustConfig): CheckpointTransportResult {
    let imported: CheckpointExport;
    try {
      imported = importCheckpoint(this.scope, this.expectedGenesis, rawQrc1, trust);
    } catch {
      return { accepted: false, reason: 'unauthenticated' };
    }
    if (this.latest === null) {
      this.latest = imported;
      return { accepted: true, advanced: true, checkpoint: imported };
    }
    const cur = this.latest.statement;
    const next = imported.statement;
    if (next.count < cur.count) {
      return { accepted: false, reason: 'rollback-rejected' };
    }
    if (next.count === cur.count) {
      if (next.catalog !== cur.catalog || next.capacity !== cur.capacity) {
        return { accepted: false, reason: 'equivocation-rejected' };
      }
      if (cur.overflow && !next.overflow) {
        return { accepted: false, reason: 'overflow-regression' };
      }
      if (!cur.overflow && next.overflow) {
        this.latest = imported;
        return { accepted: true, advanced: true, checkpoint: imported };
      }
      return { accepted: true, advanced: false, checkpoint: this.latest };
    }
    // Strictly greater count: reject capacity regression
    if (next.capacity < cur.capacity) {
      return { accepted: false, reason: 'rollback-rejected' };
    }
    this.latest = imported;
    return { accepted: true, advanced: true, checkpoint: imported };
  }
}
