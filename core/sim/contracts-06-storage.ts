/**
 * Reproducible storage footprint benchmark for QPROOF-CONTRACTS-06 Phase B.
 *
 * Compares four matched layouts over the exact STATE-05 two-range fixture
 * (one 256-state full range + one 3-state overlapping range) plus a conflict-retaining
 * three-range fixture, including working SQLite DB, archive files, and QRC1 checkpoints.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { shadowIdentity } from '../src/shadow-key';
import {
  ContractEvidenceStore,
  dualJson,
  encodeFullRange,
  rangeManifestV2,
  signRosterMessageRaw,
  stateCheckpoint,
  stateId,
  STATE_RANGE_CONTEXT,
  type ArchiveStorageMode,
  type ContractScope,
  type ContractState,
} from '../src/contracts';

function deterministicSeed(tag: number): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (tag * 37 + i * 13) & 0xff;
  return out;
}

function pctDelta(value: number, baseline: number): number {
  return Number((((value - baseline) / baseline) * 100).toFixed(2));
}

function main() {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-c06-storage-'));
  try {
    const sA = deterministicSeed(1), sB = deterministicSeed(2), authSeed = deterministicSeed(3);
    const idA = shadowIdentity(sA), idB = shadowIdentity(sB), authId = shadowIdentity(authSeed);
    const ordered = [
      { seed: sA, id: idA },
      { seed: sB, id: idB },
    ].sort((x, y) => (x.id.key_id < y.id.key_id ? -1 : 1));
    const seeds: [Uint8Array, Uint8Array] = [ordered[0].seed, ordered[1].seed];
    const pubKeys: [string, string] = [ordered[0].id.public_key, ordered[1].id.public_key];
    const scope: ContractScope = {
      network: '11'.repeat(32),
      contract: '22'.repeat(32),
      funding_txid: '33'.repeat(32),
      vout: 0,
      policy: '44'.repeat(64),
      total: 100_000,
      roster: [ordered[0].id.key_id, ordered[1].id.key_id],
    };
    const genesis: ContractState = {
      seq: 0,
      prev: '',
      kind: 'genesis',
      application: '55'.repeat(64),
      alloc: [50_000, 49_000],
      fee: 1000,
    };
    const nextState = (prior: ContractState, name: string): ContractState => {
      const seq = prior.seq + 1;
      return {
        seq,
        prev: stateId(scope, prior),
        kind: 'amend',
        application: dualJson('fixture', name),
        alloc: [50_000 - seq, 49_000 + seq],
        fee: 1000,
      };
    };
    const signRange = (prior: ContractState, ss: ContractState[]): Uint8Array => {
      const m = rangeManifestV2(scope, prior, ss);
      return encodeFullRange(m, signRosterMessageRaw(seeds, m, STATE_RANGE_CONTEXT), prior, ss);
    };

    const states: ContractState[] = [];
    let prior = genesis;
    for (let i = 0; i < 256; i++) {
      prior = nextState(prior, String(i));
      states.push(prior);
    }
    const raw256 = signRange(genesis, states);
    const overlap3 = signRange(states[126], states.slice(127, 130));
    const fork1 = signRange(states[126], [nextState(states[126], 'other')]);
    const head256 = stateCheckpoint(scope, states[255]);

    const measureLayout = (label: string, records: Uint8Array[], modes: ArchiveStorageMode[]) => {
      const subDir = join(dir, label);
      const layouts: Record<string, unknown> = {};
      let checkpointAuthorityBytes = 0;
      let checkpointLocalPinBytes = 0;
      let rawDbForClone = '';
      let rawArForClone = '';

      for (const mode of modes) {
        const dbPath = join(dir, `${label}-${mode}.sqlite`);
        const arDir = join(dir, `${label}-${mode}-ar`);
        const store = new ContractEvidenceStore({
          dbPath,
          archiveDir: arDir,
          scope,
          genesis,
          rosterKeys: pubKeys,
          create: true,
          storageMode: mode,
        });
        const cp0 = store.initialCheckpoint();
        for (const r of records) {
          const res = store.ingest(r, cp0);
          if (res !== 'retained') throw new Error(`unexpected ingest result: ${res}`);
        }
        const rep = store.replay(cp0, stateCheckpoint(scope, genesis));
        const fp = store.measureFootprint();
        if (mode === 'raw-qrf2') {
          rawDbForClone = dbPath;
          rawArForClone = arDir;
          checkpointAuthorityBytes = store.exportCheckpoint(cp0, head256, {
            mode: 'authority-signed',
            authoritySeed: authSeed,
            authorityPublicKey: authId.public_key,
          }).bytes.length;
          checkpointLocalPinBytes = store.exportCheckpoint(cp0, head256, { mode: 'local-pin' }).bytes.length;
        }
        layouts[mode] = {
          ...fp,
          replay_status: rep.status,
          combined_plus_local_pin_checkpoint_bytes: fp.combined_logical_bytes + checkpointLocalPinBytes,
          combined_plus_authority_checkpoint_bytes: fp.combined_logical_bytes + checkpointAuthorityBytes,
        };
        store.close();
      }

      // Build vacuumed full-record SQLite baseline matching schema and catalog rows
      const fullDbPath = join(dir, `${label}-full-baseline.sqlite`);
      const fullDb = new DatabaseSync(fullDbPath);
      const srcDb = new DatabaseSync(rawDbForClone);
      fullDb.exec(`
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
      const metaRow = srcDb.prepare('SELECT * FROM meta').get() as Record<string, unknown>;
      fullDb
        .prepare('INSERT INTO meta VALUES (?, ?, ?, ?, ?)')
        .run(metaRow.slot as number, metaRow.initial_pin as Uint8Array, metaRow.current_capacity as number, metaRow.overflow as number, 'full-sqlite-baseline');
      const rows = srcDb.prepare('SELECT * FROM catalog_events ORDER BY ord').all() as Array<Record<string, unknown>>;
      for (const r of rows) {
        const blob = readFileSync(join(rawArForClone, r.aid as string));
        fullDb
          .prepare('INSERT INTO catalog_events VALUES (?, ?, ?, ?, ?, NULL)')
          .run(r.ord as number, r.kind as string, r.bid as string, r.aid as string, blob);
      }
      fullDb.exec('VACUUM');
      srcDb.close();
      fullDb.close();
      const fullBaselineBytes = statSync(fullDbPath).size;
      void subDir;

      const summary: Record<string, unknown> = {
        full_sqlite_baseline_bytes: fullBaselineBytes,
        checkpoint_local_pin_bytes: checkpointLocalPinBytes,
        checkpoint_authority_signed_bytes: checkpointAuthorityBytes,
        layouts: {},
      };
      const sumLayouts = summary.layouts as Record<string, unknown>;
      for (const mode of modes) {
        const m = layouts[mode] as Record<string, number | string>;
        sumLayouts[mode] = {
          ...m,
          working_db_delta_pct_vs_full_sqlite: pctDelta(Number(m.sqlite_file_bytes), fullBaselineBytes),
          combined_delta_pct_vs_full_sqlite: pctDelta(Number(m.combined_logical_bytes), fullBaselineBytes),
          combined_plus_local_pin_delta_pct_vs_full_sqlite: pctDelta(
            Number(m.combined_plus_local_pin_checkpoint_bytes),
            fullBaselineBytes,
          ),
          combined_plus_authority_cp_delta_pct_vs_full_sqlite: pctDelta(
            Number(m.combined_plus_authority_checkpoint_bytes),
            fullBaselineBytes,
          ),
        };
      }
      return summary;
    };

    const modes: ArchiveStorageMode[] = ['raw-qrf2', 'body-raw', 'body-deflate'];
    const report = {
      campaign: 'QPROOF-CONTRACTS-06',
      phase: 'phase-b-storage',
      platform: process.platform,
      node: process.version,
      dir_sync_mode: process.platform === 'win32' ? 'windows-file-fsync-only' : 'posix-dir-fsync',
      single_record_sizes_bytes: {
        qrf2_256_states: raw256.length,
        qrf2_3_states_overlap: overlap3.length,
        qrf2_1_state_fork: fork1.length,
      },
      two_range_state05_fixture: measureLayout('two-range', [overlap3, raw256], modes),
      three_range_with_conflict_fixture: measureLayout('three-range-conflict', [overlap3, raw256, fork1], modes),
      notes: [
        'All layouts retain full replayable evidence and never discard conflicting records.',
        'QRB2 body-raw and body-deflate omit duplicate manifest and 34,176 B SLH signatures already stored in QRI2 while reconstructing bit-exact QRF2 bytes verified against archive_id on every replay.',
        'Sizes are logical file sizes excluding filesystem block allocation overhead, WAL/journal transients, and external backup replication.',
      ],
    };
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

main();
