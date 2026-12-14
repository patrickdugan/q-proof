/**
 * Persistent opt-in contract evidence store advancing STATE-05 into a cross-platform
 * (Windows NTFS + POSIX) independent evidence subsystem.
 *
 * Key properties:
 *  - Only cryptographically verified full QRF2 ranges may be imported.
 *  - SQLite catalog retains independently verifiable QRI2 compact indexes and an ordered
 *    append-only catalog commitment chain (`anchor0`, `extend`, `extendExpansion`).
 *  - Cold historical bodies live separately in a content-addressed archive directory,
 *    published archive-first with no-overwrite link semantics before SQLite commit.
 *  - Supports three archive storage layouts:
 *      * 'raw-qrf2'     : exact STATE-05 full QRF2 files (duplicates manifest & 34,176 B sigs)
 *      * 'body-raw'     : deduplicated QRB2 raw bodies (omits duplicate manifest/sigs)
 *      * 'body-deflate' : deduplicated QRB2 zlib-compressed bodies (lossless bit-exact QRF2 reconstruction)
 *  - Never automatically discards conflicting evidence during compaction or capacity expansion.
 *  - Supports bounded QRC1 checkpoint export/import (authority-signed or locally-pinned).
 *  - Supports explicitly roster-authorized capacity expansion without losing prior ranges/conflicts.
 *  - Preserves the qualified POSIX Python reference (core/sim/contract_range_archive.py) separately.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical, hasExactKeys } from '../canonical';
import { bytesEqual, utf8 } from '../hash';
import {
  compactIndexFromFull,
  decodeCompactIndex,
  decodeFullRange,
  encodeBodyArchive,
  encodeSelectiveOpening,
  exportAuthoritySignedCheckpoint,
  exportLocallyPinnedCheckpoint,
  importCheckpoint,
  reconstructFullFromIndexAndBody,
  type CheckpointTrustConfig,
} from './codec';
import {
  archiveId,
  buildRangeProof,
  capacityExpansionId,
  catalogAnchorEmpty,
  catalogExtend,
  catalogExtendExpansion,
  hexOf,
  inspectHistory,
  normalizeSlhPublicKey,
  rangeId,
  safeIntInRange,
  scopeId,
  slhKeyId,
  stateCheckpoint,
  stateId,
  validateScope,
  validateState,
  verifyCapacityExpansion,
} from './range';
import {
  BODY_ARCHIVE_MAX_BYTES,
  DEFAULT_CATALOG_CAPACITY,
  FULL_RECORD_MAX_BYTES,
  INDEX_RECORD_MAX_BYTES,
  MAX_EXPANDED_CATALOG_CAPACITY,
  type CatalogCheckpoint,
  type CatalogPin,
  type CheckpointExport,
  type CheckpointStatementV1,
  type CompactIndexRecord,
  type ContractScope,
  type ContractState,
  type HistoryReplayVerdict,
  type RosterPublicKeys,
  type SignedCapacityExpansion,
  type StateHeadCheckpoint,
} from './types';

export type ArchiveStorageMode = 'raw-qrf2' | 'body-raw' | 'body-deflate';
export type DirSyncMode = 'posix-dir-fsync' | 'windows-file-fsync-only';

export interface ContractArchiveOptions {
  dbPath: string;
  archiveDir: string;
  scope: ContractScope;
  genesis: ContractState;
  rosterKeys: RosterPublicKeys | readonly [Uint8Array, Uint8Array];
  create?: boolean;
  capacity?: number;
  storageMode?: ArchiveStorageMode;
}

export type IngestResult = 'retained' | 'duplicate' | 'capacity-exhausted' | 'unresolved';
export type ExpandResult = 'expanded' | 'unresolved';

export type CommitmentViewResult =
  | {
      evidence_level: 'commitment-view-only';
      status: 'commitments-only' | 'capacity-exhausted';
      checkpoint: CatalogCheckpoint;
      slots: number;
      settlement: 'not-evaluated';
    }
  | {
      evidence_level: 'commitment-view-only';
      status: 'commitment-conflict';
      checkpoint: CatalogCheckpoint;
      seq: number;
      openings: [Uint8Array, Uint8Array];
      settlement: 'not-evaluated';
    }
  | {
      evidence_level: 'commitment-view-only';
      status: 'unresolved';
      settlement: 'not-evaluated';
    };

export type ArchiveReplayResult =
  | (HistoryReplayVerdict & { catalog_checkpoint: CatalogCheckpoint })
  | {
      evidence_level: 'full-history-replay';
      status: 'unresolved';
      settlement: 'not-evaluated';
    };

interface CatalogRowDecoded {
  ord: number;
  bid: string;
  aid: string;
  idxBytes: Uint8Array;
  decoded: CompactIndexRecord;
}

interface MetaState {
  initialCapacity: number;
  currentCapacity: number;
  overflow: boolean;
  storageMode: ArchiveStorageMode;
}

function toUint8Array(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  if (ArrayBuffer.isView(value)) {
    return Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }
  throw new Error('Expected BLOB bytes');
}

function isStorageMode(v: unknown): v is ArchiveStorageMode {
  return v === 'raw-qrf2' || v === 'body-raw' || v === 'body-deflate';
}

export class ContractEvidenceStore {
  readonly dbPath: string;
  readonly archiveDir: string;
  readonly scope: ContractScope;
  readonly genesis: ContractState;
  readonly rosterPubKeys: [string, string];
  readonly initialPin: CatalogPin;
  readonly dirSyncMode: DirSyncMode;
  private readonly storageMode: ArchiveStorageMode;
  private db: DatabaseSync;
  private closed = false;

  constructor(opts: ContractArchiveOptions) {
    this.scope = structuredClone(validateScope(opts.scope));
    this.genesis = structuredClone(validateState(this.scope, opts.genesis));
    if (this.genesis.seq !== 0 || this.genesis.kind !== 'genesis') {
      throw new Error('Invalid genesis state pin');
    }
    const pk0 = normalizeSlhPublicKey(opts.rosterKeys[0]);
    const pk1 = normalizeSlhPublicKey(opts.rosterKeys[1]);
    if (slhKeyId(pk0) !== this.scope.roster[0] || slhKeyId(pk1) !== this.scope.roster[1]) {
      throw new Error('Roster public keys do not match scope');
    }
    this.rosterPubKeys = [pk0, pk1];
    const initialCap = opts.capacity ?? DEFAULT_CATALOG_CAPACITY;
    if (!safeIntInRange(initialCap, 1, DEFAULT_CATALOG_CAPACITY)) {
      throw new Error('Initial catalog capacity must be 1..32');
    }
    this.initialPin = {
      scope: scopeId(this.scope),
      genesis: stateId(this.scope, this.genesis),
      capacity: initialCap,
    };
    const requestedMode: ArchiveStorageMode = opts.storageMode ?? 'body-deflate';
    if (!isStorageMode(requestedMode)) throw new Error('Invalid storageMode');
    this.dirSyncMode = process.platform === 'win32' ? 'windows-file-fsync-only' : 'posix-dir-fsync';
    this.archiveDir = resolve(opts.archiveDir);
    this.dbPath = resolve(opts.dbPath);

    if (opts.create) {
      if (existsSync(this.archiveDir) || existsSync(this.dbPath)) {
        throw new Error('Refusing to overwrite existing store');
      }
      mkdirSync(this.archiveDir, { recursive: false });
      const fd = openSync(this.dbPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY);
      closeSync(fd);
    } else {
      if (!existsSync(this.archiveDir) || !statSync(this.archiveDir).isDirectory()) {
        throw new Error('Missing archive directory');
      }
      if (!existsSync(this.dbPath) || !statSync(this.dbPath).isFile()) {
        throw new Error('Missing catalog database');
      }
    }

    this.db = new DatabaseSync(this.dbPath);
    try {
      this.db.exec('PRAGMA synchronous = FULL');
      if (opts.create) {
        this.withTx(() => {
          this.db.exec(`
            CREATE TABLE meta (
              slot INTEGER PRIMARY KEY CHECK(slot = 1),
              initial_pin BLOB NOT NULL,
              current_capacity INTEGER NOT NULL,
              overflow INTEGER NOT NULL CHECK(overflow IN (0, 1)),
              storage_mode TEXT NOT NULL
            );
            CREATE TABLE catalog_events (
              ord INTEGER PRIMARY KEY,
              kind TEXT NOT NULL CHECK(kind IN ('range', 'expand')),
              bid TEXT UNIQUE,
              aid TEXT,
              idx BLOB,
              expansion_json BLOB
            );
          `);
          this.db
            .prepare('INSERT INTO meta (slot, initial_pin, current_capacity, overflow, storage_mode) VALUES (1, ?, ?, 0, ?)')
            .run(utf8(canonical(this.initialPin)), initialCap, requestedMode);
        });
      }
      const meta = this.readMeta();
      if (opts.storageMode !== undefined && meta.storageMode !== opts.storageMode) {
        throw new Error('Storage mode mismatch with existing store');
      }
      this.storageMode = meta.storageMode;
    } catch (err) {
      this.db.close();
      this.closed = true;
      throw err;
    }
  }

  getStorageMode(): ArchiveStorageMode {
    return this.storageMode;
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error('Store is closed');
  }

  private withTx<T>(fn: () => T): T {
    this.ensureOpen();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error if transaction already aborted
      }
      throw err;
    }
  }

  private readMeta(): MetaState {
    const rows = this.db
      .prepare('SELECT slot, initial_pin, current_capacity, overflow, storage_mode FROM meta LIMIT 2')
      .all() as Array<Record<string, unknown>>;
    if (rows.length !== 1) throw new Error('Corrupted meta table');
    const row = rows[0];
    const pinBytes = toUint8Array(row.initial_pin);
    const expectedPinBytes = utf8(canonical(this.initialPin));
    if (
      row.slot !== 1 ||
      !bytesEqual(pinBytes, expectedPinBytes) ||
      !safeIntInRange(row.current_capacity, this.initialPin.capacity, MAX_EXPANDED_CATALOG_CAPACITY) ||
      (row.overflow !== 0 && row.overflow !== 1) ||
      !isStorageMode(row.storage_mode)
    ) {
      throw new Error('Archive pin or metadata mismatch');
    }
    return {
      initialCapacity: this.initialPin.capacity,
      currentCapacity: row.current_capacity as number,
      overflow: row.overflow === 1,
      storageMode: row.storage_mode,
    };
  }

  private syncArchiveDir(): void {
    if (this.dirSyncMode === 'posix-dir-fsync') {
      const dirFd = openSync(this.archiveDir, fsConstants.O_RDONLY);
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    }
  }

  /**
   * Publish an immutable content-addressed object to the archive directory with no-overwrite semantics.
   * Exposed as a method to permit explicit orphan-publication interruption tests (as in STATE-05).
   */
  publishRawObject(aid: string, objectBytes: Uint8Array, maxBytes: number): void {
    if (!hexOf(aid, 128) || objectBytes.length < 1 || objectBytes.length > maxBytes) {
      throw new Error('Invalid archive publication');
    }
    const dest = join(this.archiveDir, aid);
    if (existsSync(dest)) {
      const existing = new Uint8Array(readFileSync(dest));
      if (!bytesEqual(existing, objectBytes)) {
        throw new Error('Archive object collision/corruption');
      }
      this.syncArchiveDir();
      return;
    }
    const tmp = join(this.archiveDir, `.pending-${randomBytes(12).toString('hex')}`);
    const fd = openSync(tmp, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY);
    try {
      let written = 0;
      while (written < objectBytes.length) {
        written += writeSync(fd, objectBytes, written, objectBytes.length - written);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      try {
        linkSync(tmp, dest);
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code === 'EEXIST') {
          const existing = new Uint8Array(readFileSync(dest));
          if (!bytesEqual(existing, objectBytes)) {
            throw new Error('Archive object collision on publish');
          }
        } else {
          throw err;
        }
      }
      this.syncArchiveDir();
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  }

  private readArchiveObject(aid: string, maxBytes: number): Uint8Array {
    if (!hexOf(aid, 128)) throw new Error('Invalid archive identifier');
    const target = join(this.archiveDir, aid);
    const st = statSync(target);
    if (!st.isFile() || st.size < 1 || st.size > maxBytes) {
      throw new Error('Archive file missing or out of bounds');
    }
    return new Uint8Array(readFileSync(target));
  }

  private readAndVerifyFullBytes(row: CatalogRowDecoded): Uint8Array {
    if (this.storageMode === 'raw-qrf2') {
      const raw = this.readArchiveObject(row.aid, FULL_RECORD_MAX_BYTES);
      if (archiveId(raw) !== row.aid) throw new Error('Archive digest mismatch');
      return raw;
    }
    const bodyObj = this.readArchiveObject(row.aid, BODY_ARCHIVE_MAX_BYTES);
    const reconstructed = reconstructFullFromIndexAndBody(row.decoded, bodyObj);
    if (archiveId(reconstructed) !== row.aid) throw new Error('Reconstructed archive digest mismatch');
    return reconstructed;
  }

  private checkExternalCheckpointShape(external: unknown, maxCapacity: number): CatalogCheckpoint {
    const keys = external && typeof external === 'object' ? Object.keys(external) : [];
    const allowed3 = hasExactKeys(external, ['count', 'catalog', 'overflow']);
    const allowed4 = hasExactKeys(external, ['count', 'catalog', 'overflow', 'capacity']);
    if (!allowed3 && !allowed4) throw new Error('Invalid external checkpoint shape');
    const cp = external as Record<string, unknown>;
    if (
      !safeIntInRange(cp.count, 0, maxCapacity + MAX_EXPANDED_CATALOG_CAPACITY) ||
      !hexOf(cp.catalog, 128) ||
      typeof cp.overflow !== 'boolean'
    ) {
      throw new Error('Invalid external checkpoint values');
    }
    if (allowed4 && !safeIntInRange(cp.capacity, this.initialPin.capacity, MAX_EXPANDED_CATALOG_CAPACITY)) {
      throw new Error('Invalid external checkpoint capacity');
    }
    void keys;
    return cp as unknown as CatalogCheckpoint;
  }

  /**
   * Replay the entire ordered catalog event log, re-verifying every QRI2 index and every
   * authorized capacity-expansion signature, and enforce prefix continuity against `external`.
   */
  private loadCatalog(external: CatalogCheckpoint): {
    ranges: CatalogRowDecoded[];
    checkpoint: CatalogCheckpoint;
    meta: MetaState;
    eventCount: number;
  } {
    const meta = this.readMeta();
    const ext = this.checkExternalCheckpointShape(external, meta.currentCapacity);
    const maxEvents = meta.currentCapacity + MAX_EXPANDED_CATALOG_CAPACITY;
    const sizeRows = this.db
      .prepare(
        'SELECT ord, kind, length(bid) AS blen, length(aid) AS alen, length(idx) AS ilen, length(expansion_json) AS elen FROM catalog_events ORDER BY ord LIMIT ?',
      )
      .all(maxEvents + 1) as Array<Record<string, unknown>>;

    if (sizeRows.length > maxEvents) throw new Error('Catalog event bound exceeded');
    for (let i = 0; i < sizeRows.length; i++) {
      const r = sizeRows[i];
      if (r.ord !== i + 1) throw new Error('Non-contiguous catalog ordinals');
      if (r.kind === 'range') {
        if (r.blen !== 128 || r.alen !== 128 || !safeIntInRange(r.ilen, 1, INDEX_RECORD_MAX_BYTES) || r.elen !== null) {
          throw new Error('Malformed range catalog row bounds');
        }
      } else if (r.kind === 'expand') {
        if (r.blen !== null || r.alen !== null || r.ilen !== null || !safeIntInRange(r.elen, 1, 60_000)) {
          throw new Error('Malformed expand catalog row bounds');
        }
      } else {
        throw new Error('Unknown catalog event kind');
      }
    }

    const fullRows = this.db
      .prepare('SELECT ord, kind, bid, aid, idx, expansion_json FROM catalog_events ORDER BY ord')
      .all() as Array<Record<string, unknown>>;

    const ranges: CatalogRowDecoded[] = [];
    const chain: string[] = [catalogAnchorEmpty(this.initialPin)];
    let replayedCapacity = this.initialPin.capacity;
    let expandedAfterExternal = false;

    for (const row of fullRows) {
      const ord = row.ord as number;
      if (row.kind === 'range') {
        if (ranges.length >= replayedCapacity) {
          throw new Error('Stored range rows exceed authorized capacity');
        }
        const bid = row.bid as string;
        const aid = row.aid as string;
        const idxBytes = toUint8Array(row.idx);
        const decoded = decodeCompactIndex(this.scope, this.rosterPubKeys, idxBytes);
        if (decoded.range_id !== bid || !hexOf(aid, 128)) {
          throw new Error('Catalog range_id mismatch');
        }
        chain.push(catalogExtend(chain[chain.length - 1], bid, aid));
        ranges.push({ ord, bid, aid, idxBytes, decoded });
      } else {
        const expRaw = toUint8Array(row.expansion_json);
        const expText = new TextDecoder('ascii', { fatal: true }).decode(expRaw);
        const parsed: unknown = JSON.parse(expText);
        if (!bytesEqual(utf8(canonical(parsed)), expRaw)) {
          throw new Error('Noncanonical expansion record');
        }
        const prevCat = chain[chain.length - 1];
        // Expansion may be authorized either before or after overflow was latched.
        const okWithoutOverflow = verifyCapacityExpansion(
          this.scope,
          this.initialPin.genesis,
          this.rosterPubKeys,
          parsed,
          replayedCapacity,
          chain.length - 1,
          prevCat,
          false,
        );
        const okWithOverflow =
          !okWithoutOverflow &&
          verifyCapacityExpansion(
            this.scope,
            this.initialPin.genesis,
            this.rosterPubKeys,
            parsed,
            replayedCapacity,
            chain.length - 1,
            prevCat,
            true,
          );
        if (!okWithoutOverflow && !okWithOverflow) {
          throw new Error('Invalid capacity expansion authorization');
        }
        const exp = parsed as SignedCapacityExpansion;
        const expId = capacityExpansionId(exp.statement);
        chain.push(catalogExtendExpansion(prevCat, replayedCapacity, exp.statement.new_capacity, expId));
        replayedCapacity = exp.statement.new_capacity;
        if (ord > ext.count) expandedAfterExternal = true;
      }
    }

    if (replayedCapacity !== meta.currentCapacity) {
      throw new Error('Unauthorized capacity modification detected');
    }
    if (ext.count >= chain.length || chain[ext.count] !== ext.catalog) {
      throw new Error('Catalog checkpoint regression or mismatch');
    }
    if (ext.overflow && !meta.overflow && !expandedAfterExternal) {
      throw new Error('Overflow latch illegally reverted without authorized expansion');
    }
    if (ext.capacity !== undefined && ext.capacity > replayedCapacity) {
      throw new Error('Capacity regressed below external checkpoint');
    }

    const checkpoint: CatalogCheckpoint = {
      count: chain.length - 1,
      catalog: chain[chain.length - 1],
      overflow: meta.overflow,
      capacity: replayedCapacity,
    };
    return { ranges, checkpoint, meta, eventCount: chain.length - 1 };
  }

  /** Initial empty checkpoint matching STATE-05 (`count: 0, catalog: anchor0(pin), overflow: false`). */
  initialCheckpoint(): CatalogCheckpoint {
    return {
      count: 0,
      catalog: catalogAnchorEmpty(this.initialPin),
      overflow: false,
      capacity: this.initialPin.capacity,
    };
  }

  /** Import a verified full QRF2 range into the persistent archive and catalog. */
  ingest(rawQrf2: Uint8Array, external: CatalogCheckpoint): IngestResult {
    try {
      const rec = decodeFullRange(this.scope, this.rosterPubKeys, rawQrf2);
      const idxBytes = compactIndexFromFull(this.scope, rec);
      const objectToStore =
        this.storageMode === 'raw-qrf2'
          ? rawQrf2
          : encodeBodyArchive(rec.prior, rec.states, this.storageMode === 'body-deflate' ? 'deflate' : 'raw');
      const maxObjBytes = this.storageMode === 'raw-qrf2' ? FULL_RECORD_MAX_BYTES : BODY_ARCHIVE_MAX_BYTES;

      return this.withTx(() => {
        const { ranges, checkpoint, meta, eventCount } = this.loadCatalog(external);
        if (checkpoint.overflow) return 'capacity-exhausted';
        if (ranges.some(r => r.bid === rec.range_id)) return 'duplicate';
        if (ranges.length >= meta.currentCapacity) {
          this.db.prepare('UPDATE meta SET overflow = 1 WHERE slot = 1').run();
          return 'capacity-exhausted';
        }
        this.publishRawObject(rec.archive_id, objectToStore, maxObjBytes);
        this.db
          .prepare('INSERT INTO catalog_events (ord, kind, bid, aid, idx, expansion_json) VALUES (?, ?, ?, ?, ?, NULL)')
          .run(eventCount + 1, 'range', rec.range_id, rec.archive_id, idxBytes);
        return 'retained';
      });
    } catch {
      return 'unresolved';
    }
  }

  /**
   * Apply a roster-authorized capacity expansion.
   * Preserves all previously retained ranges and conflicts, records the signed expansion in the
   * append-only catalog chain, raises capacity, and clears an existing overflow latch.
   */
  expandCapacity(expansion: SignedCapacityExpansion, external: CatalogCheckpoint): ExpandResult {
    try {
      return this.withTx(() => {
        const { checkpoint, meta, eventCount } = this.loadCatalog(external);
        const ok = verifyCapacityExpansion(
          this.scope,
          this.initialPin.genesis,
          this.rosterPubKeys,
          expansion,
          meta.currentCapacity,
          checkpoint.count,
          checkpoint.catalog,
          meta.overflow,
        );
        if (!ok) return 'unresolved';
        const canonicalBytes = utf8(canonical(expansion));
        this.db
          .prepare('INSERT INTO catalog_events (ord, kind, bid, aid, idx, expansion_json) VALUES (?, ?, NULL, NULL, NULL, ?)')
          .run(eventCount + 1, 'expand', canonicalBytes);
        this.db
          .prepare('UPDATE meta SET current_capacity = ?, overflow = 0 WHERE slot = 1')
          .run(expansion.statement.new_capacity);
        return 'expanded';
      });
    } catch {
      return 'unresolved';
    }
  }

  /**
   * Commitment-only view over retained QRI2 catalog rows (requires ZERO archive reads).
   * Produces portable pairs of signed QRO2 openings on same-slot commitment conflict.
   */
  commitments(external: CatalogCheckpoint): CommitmentViewResult {
    try {
      return this.withTx(() => {
        const { ranges, checkpoint } = this.loadCatalog(external);
        const slots = new Map<
          number,
          { rec: CompactIndexRecord; idxInRange: number; sid: string }
        >();
        for (const row of ranges) {
          const rec = row.decoded;
          for (let i = 0; i < rec.state_ids.length; i++) {
            const seq = rec.manifest.first + i;
            const sid = rec.state_ids[i];
            const prev = slots.get(seq);
            if (prev && prev.sid !== sid) {
              const o1 = encodeSelectiveOpening({
                manifest: prev.rec.manifest,
                signatures: prev.rec.signatures,
                seq,
                state_id: prev.sid,
                path: buildRangeProof(prev.rec.manifest, prev.rec.state_ids, prev.idxInRange),
              });
              const o2 = encodeSelectiveOpening({
                manifest: rec.manifest,
                signatures: rec.signatures,
                seq,
                state_id: sid,
                path: buildRangeProof(rec.manifest, rec.state_ids, i),
              });
              return {
                evidence_level: 'commitment-view-only',
                status: 'commitment-conflict',
                checkpoint,
                seq,
                openings: [o1, o2],
                settlement: 'not-evaluated',
              };
            }
            slots.set(seq, { rec, idxInRange: i, sid });
          }
        }
        return {
          evidence_level: 'commitment-view-only',
          status: checkpoint.overflow ? 'capacity-exhausted' : 'commitments-only',
          checkpoint,
          slots: slots.size,
          settlement: 'not-evaluated',
        };
      });
    } catch {
      return {
        evidence_level: 'commitment-view-only',
        status: 'unresolved',
        settlement: 'not-evaluated',
      };
    }
  }

  /**
   * Independent full-history replay: recovers every referenced historical body from the cold
   * archive, checks bit-exact archive_id and QRI2 consistency, and replays complete state bodies.
   */
  replay(external: CatalogCheckpoint, headFloor: StateHeadCheckpoint): ArchiveReplayResult {
    try {
      return this.withTx(() => {
        const { ranges, checkpoint } = this.loadCatalog(external);
        if (checkpoint.overflow) {
          return {
            evidence_level: 'full-history-replay',
            status: 'capacity-exhausted',
            catalog_checkpoint: checkpoint,
            settlement: 'not-evaluated',
          };
        }
        const transcripts: ContractState[][] = [];
        for (const row of ranges) {
          const fullBytes = this.readAndVerifyFullBytes(row);
          const fullRec = decodeFullRange(this.scope, this.rosterPubKeys, fullBytes);
          if (
            fullRec.range_id !== row.bid ||
            !bytesEqual(compactIndexFromFull(this.scope, fullRec), row.idxBytes)
          ) {
            throw new Error('Archive/index consistency mismatch');
          }
          transcripts.push(fullRec.states);
        }
        const verdict = inspectHistory(
          this.scope,
          this.genesis,
          transcripts,
          stateCheckpoint(this.scope, this.genesis),
          headFloor,
        );
        return { ...verdict, catalog_checkpoint: checkpoint };
      });
    } catch {
      return {
        evidence_level: 'full-history-replay',
        status: 'unresolved',
        settlement: 'not-evaluated',
      };
    }
  }

  /** Export the current verified catalog checkpoint as a bounded QRC1 envelope. */
  exportCheckpoint(
    external: CatalogCheckpoint,
    headFloor: StateHeadCheckpoint | null,
    auth:
      | { mode: 'authority-signed'; authoritySeed: Uint8Array; authorityPublicKey: string }
      | { mode: 'local-pin' },
  ): { bytes: Uint8Array; statement: CheckpointStatementV1; pin_digest?: string } {
    const view = this.commitments(external);
    if (view.status === 'unresolved') throw new Error('Cannot export checkpoint from unresolved store');
    const cp = view.checkpoint;
    const statement: CheckpointStatementV1 = {
      format: 'qproof-catalog-checkpoint-v1',
      scope: this.initialPin.scope,
      genesis: this.initialPin.genesis,
      capacity: cp.capacity ?? this.initialPin.capacity,
      count: cp.count,
      catalog: cp.catalog,
      overflow: cp.overflow,
      head_floor: headFloor,
    };
    if (auth.mode === 'authority-signed') {
      return {
        bytes: exportAuthoritySignedCheckpoint(statement, auth.authoritySeed, auth.authorityPublicKey),
        statement,
      };
    }
    const pinned = exportLocallyPinnedCheckpoint(statement);
    return { bytes: pinned.bytes, statement, pin_digest: pinned.pin_digest };
  }

  /** Authenticate an imported QRC1 checkpoint against an independent trust configuration. */
  verifyImportedCheckpoint(rawQrc1: Uint8Array, trust: CheckpointTrustConfig): {
    exported: CheckpointExport;
    catalogCheckpoint: CatalogCheckpoint;
    headFloor: StateHeadCheckpoint | null;
  } {
    const exported = importCheckpoint(this.scope, this.initialPin.genesis, rawQrc1, trust);
    const st = exported.statement;
    return {
      exported,
      catalogCheckpoint: {
        count: st.count,
        catalog: st.catalog,
        overflow: st.overflow,
        capacity: st.capacity,
      },
      headFloor: st.head_floor,
    };
  }

  /** Measure exact logical storage footprint across SQLite DB, archive directory, and payloads. */
  measureFootprint(): {
    storage_mode: ArchiveStorageMode;
    dir_sync_mode: DirSyncMode;
    range_count: number;
    index_payload_bytes: number;
    archive_file_count: number;
    archive_payload_bytes: number;
    sqlite_file_bytes: number;
    combined_logical_bytes: number;
  } {
    this.ensureOpen();
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(length(idx)), 0) AS total_idx FROM catalog_events WHERE kind = 'range'")
      .get() as Record<string, unknown>;
    const files = readdirSync(this.archiveDir).filter(f => !f.startsWith('.pending-'));
    let archiveBytes = 0;
    for (const f of files) {
      archiveBytes += statSync(join(this.archiveDir, f)).size;
    }
    const dbBytes = statSync(this.dbPath).size;
    return {
      storage_mode: this.storageMode,
      dir_sync_mode: this.dirSyncMode,
      range_count: Number(row.cnt),
      index_payload_bytes: Number(row.total_idx),
      archive_file_count: files.length,
      archive_payload_bytes: archiveBytes,
      sqlite_file_bytes: dbBytes,
      combined_logical_bytes: dbBytes + archiveBytes,
    };
  }
}
