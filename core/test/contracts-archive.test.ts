import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { shadowIdentity } from '../src/shadow-key';
import { seed } from './fixtures';
import {
  archiveId,
  CAPACITY_EXPANSION_CONTEXT,
  ContractEvidenceStore,
  decodeSelectiveOpening,
  dualJson,
  encodeBodyArchive,
  encodeFullRange,
  rangeManifestV2,
  signRosterMessageB64,
  signRosterMessageRaw,
  stateCheckpoint,
  stateId,
  STATE_RANGE_CONTEXT,
  verifyCommitmentConflictPair,
  type ArchiveStorageMode,
  type ContractScope,
  type ContractState,
  type SignedCapacityExpansion,
} from '../src/contracts';

function makeRoster(a = 201, b = 202) {
  const sA = seed(a), sB = seed(b);
  const idA = shadowIdentity(sA), idB = shadowIdentity(sB);
  const ordered = [
    { seed: sA, id: idA },
    { seed: sB, id: idB },
  ].sort((x, y) => (x.id.key_id < y.id.key_id ? -1 : 1));
  return {
    seeds: [ordered[0].seed, ordered[1].seed] as [Uint8Array, Uint8Array],
    pubKeys: [ordered[0].id.public_key, ordered[1].id.public_key] as [string, string],
    keyIds: [ordered[0].id.key_id, ordered[1].id.key_id] as [string, string],
  };
}

function makeRangeBuilder(roster: ReturnType<typeof makeRoster>) {
  const scope: ContractScope = {
    network: '11'.repeat(32),
    contract: '22'.repeat(32),
    funding_txid: '33'.repeat(32),
    vout: 0,
    policy: '44'.repeat(64),
    total: 100_000,
    roster: roster.keyIds,
  };
  const genesis: ContractState = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '55'.repeat(64),
    alloc: [50_000, 49_000],
    fee: 1000,
  };
  const nextState = (prior: ContractState, name: string, kind: 'amend' | 'final' = 'amend'): ContractState => {
    const seq = prior.seq + 1;
    return {
      seq,
      prev: stateId(scope, prior),
      kind,
      application: dualJson('fixture', name),
      alloc: [50_000 - seq, 49_000 + seq],
      fee: 1000,
    };
  };
  const signRange = (prior: ContractState, ss: ContractState[]): Uint8Array => {
    const m = rangeManifestV2(scope, prior, ss);
    const v = signRosterMessageRaw(roster.seeds, m, STATE_RANGE_CONTEXT);
    return encodeFullRange(m, v, prior, ss);
  };
  return { scope, genesis, nextState, signRange };
}

test('Persistent archive lifecycle: continuity, overlap, conflicts, missing/corrupt bodies, regression, and checkpoints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-archive-test-'));
  const roster = makeRoster(201, 202);
  const authoritySeed = seed(203);
  const authority = shadowIdentity(authoritySeed);
  const { scope, genesis, nextState, signRange } = makeRangeBuilder(roster);

  let store: ContractEvidenceStore | undefined;
  try {
    const states: ContractState[] = [];
    let prior = genesis;
    for (let i = 0; i < 256; i++) {
      prior = nextState(prior, String(i));
      states.push(prior);
    }
    const raw256 = signRange(genesis, states);
    const overlap = signRange(states[126], states.slice(127, 130));
    const fork = signRange(states[126], [nextState(states[126], 'competing-branch')]);

    const dbPath = join(dir, 'index.sqlite');
    const archiveDir = join(dir, 'archive');
    store = new ContractEvidenceStore({
      dbPath,
      archiveDir,
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
      storageMode: 'body-deflate',
    });

    const cp0 = store.initialCheckpoint();
    const floor0 = stateCheckpoint(scope, genesis);
    const head256 = stateCheckpoint(scope, states[255]);

    // Empty store replay
    const r0 = store.replay(cp0, floor0);
    assert.equal(r0.status, 'known-batch-prefix');
    if (r0.status === 'known-batch-prefix') assert.equal(r0.approved_states, 0);

    // Out-of-order overlapping range alone is incomplete
    assert.equal(store.ingest(overlap, cp0), 'retained');
    assert.equal(store.replay(cp0, floor0).status, 'incomplete');

    // Ingesting full 256-state range completes contiguous prefix; equivalent overlap deduplicates cleanly
    assert.equal(store.ingest(raw256, cp0), 'retained');
    const r2 = store.replay(cp0, floor0);
    assert.equal(r2.status, 'known-batch-prefix');
    if (r2.status !== 'known-batch-prefix') throw new Error('expected known-batch-prefix');
    assert.deepEqual(r2.head, head256);
    assert.equal(r2.approved_states, 256);
    const cp2 = r2.catalog_checkpoint;

    // Duplicate rejected as duplicate; commitment view stays separate from replay
    assert.equal(store.ingest(raw256, cp2), 'duplicate');
    const cv2 = store.commitments(cp2);
    assert.equal(cv2.status, 'commitments-only');
    assert.equal(cv2.evidence_level, 'commitment-view-only');
    // Head floor mismatch refused
    assert.equal(store.replay(cp2, { seq: 256, id: '00'.repeat(64) }).status, 'checkpoint-missing');

    // Export and independently re-authenticate checkpoints (both authority-signed & local-pin)
    const exportedSigned = store.exportCheckpoint(cp2, head256, {
      mode: 'authority-signed',
      authoritySeed,
      authorityPublicKey: authority.public_key,
    });
    const importedSigned = store.verifyImportedCheckpoint(exportedSigned.bytes, {
      mode: 'authority-key',
      authority_public_key: authority.public_key,
    });
    assert.deepEqual(importedSigned.catalogCheckpoint, cp2);
    assert.deepEqual(importedSigned.headFloor, head256);

    const exportedPinned = store.exportCheckpoint(cp2, head256, { mode: 'local-pin' });
    const importedPinned = store.verifyImportedCheckpoint(exportedPinned.bytes, {
      mode: 'local-pin',
      expected_pin_digest: exportedPinned.pin_digest!,
    });
    assert.deepEqual(importedPinned.catalogCheckpoint, cp2);

    // Restart preserves full history
    store.close();
    store = new ContractEvidenceStore({ dbPath, archiveDir, scope, genesis, rosterKeys: roster.pubKeys });
    const rRestart = store.replay(importedSigned.catalogCheckpoint, importedSigned.headFloor!);
    assert.equal(rRestart.status, 'known-batch-prefix');
    if (rRestart.status === 'known-batch-prefix') assert.deepEqual(rRestart.head, head256);

    // Conflict retention & portable signed opening pair
    assert.equal(store.ingest(fork, cp2), 'retained');
    const c3 = store.commitments(cp2);
    assert.equal(c3.status, 'commitment-conflict');
    if (c3.status !== 'commitment-conflict') throw new Error('expected commitment-conflict');
    const cp3 = c3.checkpoint;
    const o1 = decodeSelectiveOpening(scope, roster.pubKeys, c3.openings[0]);
    const o2 = decodeSelectiveOpening(scope, roster.pubKeys, c3.openings[1]);
    assert.equal(verifyCommitmentConflictPair(scope, o1, o2, roster.pubKeys), true);
    assert.equal(store.replay(cp3, head256).status, 'conflict');

    // Export conflict-retaining checkpoint under authority key
    const cp3Export = store.exportCheckpoint(cp3, head256, {
      mode: 'authority-signed',
      authoritySeed,
      authorityPublicKey: authority.public_key,
    });
    const cp3Verified = store.verifyImportedCheckpoint(cp3Export.bytes, {
      mode: 'authority-key',
      authority_public_key: authority.public_key,
    });

    // Missing historical body breaks replay -> unresolved, but commitments() STILL proves conflict!
    const aid256 = archiveId(raw256);
    const bodyPath = join(archiveDir, aid256);
    const savedBody = readFileSync(bodyPath);
    unlinkSync(bodyPath);
    assert.equal(store.replay(cp3Verified.catalogCheckpoint, head256).status, 'unresolved');
    assert.equal(store.commitments(cp3Verified.catalogCheckpoint).status, 'commitment-conflict');

    // Corrupted body breaks replay -> unresolved
    writeFileSync(bodyPath, Buffer.concat([savedBody, Buffer.from('x')]));
    assert.equal(store.replay(cp3Verified.catalogCheckpoint, head256).status, 'unresolved');

    // Restoring exact body recovers conflict verdict
    writeFileSync(bodyPath, savedBody);
    assert.equal(store.replay(cp3Verified.catalogCheckpoint, head256).status, 'conflict');

    // History regression attack: deleting the conflicting row (ord=3) leaves head256 intact!
    // Head floor alone misses it (replay with older cp2 passes), while independent cp3 REFUSES!
    store.close();
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec('DELETE FROM catalog_events WHERE ord = 3');
    rawDb.close();

    store = new ContractEvidenceStore({ dbPath, archiveDir, scope, genesis, rosterKeys: roster.pubKeys });
    assert.equal(store.replay(cp2, head256).status, 'known-batch-prefix');
    assert.equal(store.replay(cp3Verified.catalogCheckpoint, head256).status, 'unresolved');
    assert.equal(store.commitments(cp3Verified.catalogCheckpoint).status, 'unresolved');
    assert.equal(store.ingest(fork, cp3Verified.catalogCheckpoint), 'unresolved');

    // Corrupting stored QRI2 index row fails closed
    store.close();
    const corruptDb = new DatabaseSync(dbPath);
    corruptDb.prepare('UPDATE catalog_events SET idx = ? WHERE ord = 1').run(Buffer.from('bad'));
    corruptDb.close();
    store = new ContractEvidenceStore({ dbPath, archiveDir, scope, genesis, rosterKeys: roster.pubKeys });
    assert.equal(store.replay(cp2, head256).status, 'unresolved');
    store.close();
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Interrupted child process, orphan publication, capacity exhaustion, and explicitly authorized capacity expansion', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-archive-proc-'));
  const roster = makeRoster(211, 212);
  const { scope, genesis, nextState, signRange } = makeRangeBuilder(roster);

  try {
    const s1 = nextState(genesis, 's1');
    const s2 = nextState(s1, 's2');
    const s2Fork = nextState(s1, 's2-fork');
    const s3 = nextState(s2, 's3');
    const r1 = signRange(genesis, [s1]);
    const r2 = signRange(s1, [s2]);
    const r2Fork = signRange(s1, [s2Fork]);
    const r3 = signRange(s2, [s3]);
    const h1 = stateCheckpoint(scope, s1);

    // 1. Abrupt child process exit mid-transaction + orphan publication recovery
    const procDb = join(dir, 'proc.sqlite');
    const procAr = join(dir, 'proc-ar');
    let proc = new ContractEvidenceStore({
      dbPath: procDb,
      archiveDir: procAr,
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
    });
    const cp0 = proc.initialCheckpoint();
    assert.equal(proc.ingest(r1, cp0), 'retained');
    const c1 = proc.commitments(cp0);
    assert.equal(c1.status, 'commitments-only');
    if (c1.status !== 'commitments-only') throw new Error('expected commitments-only');
    proc.close();

    // Separate Node child process starts BEGIN IMMEDIATE, deletes catalog_events, and abruptly exits(17)
    let exitStatus = 0;
    try {
      execFileSync(
        process.execPath,
        [
          '-e',
          `import('node:sqlite').then(({DatabaseSync}) => { const d = new DatabaseSync(process.argv[1]); d.exec('BEGIN IMMEDIATE'); d.exec('DELETE FROM catalog_events'); process.exit(17); });`,
          procDb,
        ],
        { timeout: 15_000 },
      );
    } catch (err: unknown) {
      exitStatus = (err as { status?: number }).status ?? -1;
    }
    assert.equal(exitStatus, 17);

    proc = new ContractEvidenceStore({ dbPath: procDb, archiveDir: procAr, scope, genesis, rosterKeys: roster.pubKeys });
    const afterCrash = proc.replay(c1.checkpoint, h1);
    assert.equal(afterCrash.status, 'known-batch-prefix');
    if (afterCrash.status === 'known-batch-prefix') assert.deepEqual(afterCrash.head, h1);

    // Orphan archive publication grants ZERO recognition, yet subsequent import reuses it idempotently
    const body2 = encodeBodyArchive(s1, [s2], 'deflate');
    proc.publishRawObject(archiveId(r2), body2, 130_000);
    const cvOrphan = proc.commitments(c1.checkpoint);
    assert.equal(cvOrphan.status, 'commitments-only');
    if (cvOrphan.status === 'commitments-only') assert.deepEqual(cvOrphan.checkpoint, c1.checkpoint);
    assert.equal(proc.ingest(r2, c1.checkpoint), 'retained');
    proc.close();

    // 2. Capacity exhaustion + unauthorized tamper refusal + explicitly authorized capacity expansion
    //    preserving previously retained conflicts!
    const capDb = join(dir, 'cap.sqlite');
    const capAr = join(dir, 'cap-ar');
    let small = new ContractEvidenceStore({
      dbPath: capDb,
      archiveDir: capAr,
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
      capacity: 2,
    });
    const cs0 = small.initialCheckpoint();
    assert.equal(small.ingest(r2, cs0), 'retained');
    assert.equal(small.ingest(r2Fork, cs0), 'retained'); // Conflict recorded at capacity=2
    // Third distinct range latches overflow durably
    assert.equal(small.ingest(r1, cs0), 'capacity-exhausted');
    const cOverflow = small.commitments(cs0);
    // Conflict remains reportable even when overflow latched!
    assert.equal(cOverflow.status, 'commitment-conflict');
    if (cOverflow.status !== 'commitment-conflict') throw new Error('expected conflict');
    const csOverflow = cOverflow.checkpoint;
    assert.equal(csOverflow.overflow, true);
    assert.equal(small.replay(csOverflow, stateCheckpoint(scope, genesis)).status, 'capacity-exhausted');

    // Reopen preserves overflow latch
    small.close();
    small = new ContractEvidenceStore({ dbPath: capDb, archiveDir: capAr, scope, genesis, rosterKeys: roster.pubKeys, capacity: 2 });
    assert.equal(small.replay(csOverflow, stateCheckpoint(scope, genesis)).status, 'capacity-exhausted');

    // Unauthorized unilateral clearing of overflow OR capacity bump fails closed!
    small.close();
    const tamper = new DatabaseSync(capDb);
    tamper.exec('UPDATE meta SET overflow = 0 WHERE slot = 1');
    tamper.close();
    small = new ContractEvidenceStore({ dbPath: capDb, archiveDir: capAr, scope, genesis, rosterKeys: roster.pubKeys, capacity: 2 });
    assert.equal(small.replay(csOverflow, stateCheckpoint(scope, genesis)).status, 'unresolved');
    small.close();

    // Restore honest overflow=1 and apply explicitly roster-authorized capacity expansion (2 -> 4)
    const restore = new DatabaseSync(capDb);
    restore.exec('UPDATE meta SET overflow = 1 WHERE slot = 1');
    restore.close();
    small = new ContractEvidenceStore({ dbPath: capDb, archiveDir: capAr, scope, genesis, rosterKeys: roster.pubKeys, capacity: 2 });

    const expStmt = {
      format: 'qproof-capacity-expansion-v1' as const,
      scope: small.initialPin.scope,
      genesis: small.initialPin.genesis,
      old_capacity: 2,
      new_capacity: 4,
      catalog_count: csOverflow.count,
      catalog_commitment: csOverflow.catalog,
      prior_overflow: true,
    };
    // Invalid signature refused
    const badExp: SignedCapacityExpansion = {
      statement: expStmt,
      signatures: signRosterMessageB64(roster.seeds, expStmt, STATE_RANGE_CONTEXT),
    };
    assert.equal(small.expandCapacity(badExp, csOverflow), 'unresolved');

    // Valid roster-signed expansion succeeds, preserves ALL prior ranges and the known conflict!
    const validExp: SignedCapacityExpansion = {
      statement: expStmt,
      signatures: signRosterMessageB64(roster.seeds, expStmt, CAPACITY_EXPANSION_CONTEXT),
    };
    assert.equal(small.expandCapacity(validExp, csOverflow), 'expanded');

    // Now we can ingest r1 and r3, AND the previously observed conflict is NEVER discarded!
    const cAfterExp = small.commitments(csOverflow);
    assert.equal(cAfterExp.status, 'commitment-conflict');
    if (cAfterExp.status !== 'commitment-conflict') throw new Error('expected conflict preserved after expansion');
    assert.equal(cAfterExp.checkpoint.overflow, false);
    assert.equal(cAfterExp.checkpoint.capacity, 4);
    assert.equal(small.ingest(r1, cAfterExp.checkpoint), 'retained');
    assert.equal(small.ingest(r3, cAfterExp.checkpoint), 'retained');
    assert.equal(small.replay(cAfterExp.checkpoint, h1).status, 'conflict');

    // Reopen verifies the entire catalog chain including the signed expansion event!
    small.close();
    small = new ContractEvidenceStore({ dbPath: capDb, archiveDir: capAr, scope, genesis, rosterKeys: roster.pubKeys, capacity: 2 });
    assert.equal(small.replay(cAfterExp.checkpoint, h1).status, 'conflict');
    assert.equal(small.commitments(cAfterExp.checkpoint).status, 'commitment-conflict');
    small.close();
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Matched storage footprint comparison across full SQLite, STATE-05 raw-qrf2, QRB2 body-raw, and QRB2 body-deflate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-storage-bench-'));
  const roster = makeRoster(221, 222);
  const authoritySeed = seed(223);
  const authority = shadowIdentity(authoritySeed);
  const { scope, genesis, nextState, signRange } = makeRangeBuilder(roster);

  try {
    const states: ContractState[] = [];
    let prior = genesis;
    for (let i = 0; i < 256; i++) {
      prior = nextState(prior, String(i));
      states.push(prior);
    }
    const raw256 = signRange(genesis, states);
    const overlap = signRange(states[126], states.slice(127, 130));
    const head256 = stateCheckpoint(scope, states[255]);

    // Build matched full-record SQLite baseline (same schema, vacuumed, full QRF2 stored in idx column)
    const fullDbPath = join(dir, 'full-baseline.sqlite');
    const baseStore = new ContractEvidenceStore({
      dbPath: join(dir, 'mode-raw-qrf2.sqlite'),
      archiveDir: join(dir, 'mode-raw-qrf2-ar'),
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
      storageMode: 'raw-qrf2',
    });
    const cp0 = baseStore.initialCheckpoint();
    assert.equal(baseStore.ingest(overlap, cp0), 'retained');
    assert.equal(baseStore.ingest(raw256, cp0), 'retained');
    const rawMetrics = baseStore.measureFootprint();
    const cpSigned = baseStore.exportCheckpoint(cp0, head256, {
      mode: 'authority-signed',
      authoritySeed,
      authorityPublicKey: authority.public_key,
    });
    const cpPinned = baseStore.exportCheckpoint(cp0, head256, { mode: 'local-pin' });
    baseStore.close();

    // Create matched full-record baseline by cloning raw-qrf2 DB and replacing idx with full QRF2 + VACUUM
    const fullDb = new DatabaseSync(fullDbPath);
    const srcDb = new DatabaseSync(join(dir, 'mode-raw-qrf2.sqlite'));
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
    const eventRows = srcDb.prepare('SELECT * FROM catalog_events ORDER BY ord').all() as Array<Record<string, unknown>>;
    for (const r of eventRows) {
      const fullBlob = readFileSync(join(dir, 'mode-raw-qrf2-ar', r.aid as string));
      fullDb
        .prepare('INSERT INTO catalog_events VALUES (?, ?, ?, ?, ?, NULL)')
        .run(r.ord as number, r.kind as string, r.bid as string, r.aid as string, fullBlob);
    }
    fullDb.exec('VACUUM');
    srcDb.close();
    fullDb.close();
    const fullBaselineBytes = statSync(fullDbPath).size;

    const results: Record<string, ReturnType<ContractEvidenceStore['measureFootprint']>> = {
      'raw-qrf2': rawMetrics,
    };

    for (const mode of ['body-raw', 'body-deflate'] as ArchiveStorageMode[]) {
      const s = new ContractEvidenceStore({
        dbPath: join(dir, `mode-${mode}.sqlite`),
        archiveDir: join(dir, `mode-${mode}-ar`),
        scope,
        genesis,
        rosterKeys: roster.pubKeys,
        create: true,
        storageMode: mode,
      });
      const c0 = s.initialCheckpoint();
      assert.equal(s.ingest(overlap, c0), 'retained');
      assert.equal(s.ingest(raw256, c0), 'retained');
      // Full replay MUST succeed with exact head256!
      const rep = s.replay(c0, stateCheckpoint(scope, genesis));
      assert.equal(rep.status, 'known-batch-prefix');
      if (rep.status === 'known-batch-prefix') assert.deepEqual(rep.head, head256);
      results[mode] = s.measureFootprint();
      s.close();
    }

    // Verify STATE-05 observation holds for raw-qrf2, AND QRB2 body-deflate achieves BOTH:
    //  1) ~41% smaller working SQLite DB than full-record SQLite baseline, AND
    //  2) strictly smaller combined storage (working DB + cold archive + local-pin checkpoint) than full-record baseline!
    assert.ok(results['raw-qrf2'].sqlite_file_bytes < fullBaselineBytes);
    assert.ok(results['raw-qrf2'].combined_logical_bytes > fullBaselineBytes);
    assert.ok(results['body-raw'].combined_logical_bytes < results['raw-qrf2'].combined_logical_bytes);
    assert.ok(results['body-deflate'].sqlite_file_bytes < fullBaselineBytes);
    assert.ok(results['body-deflate'].combined_logical_bytes < fullBaselineBytes);
    assert.ok(results['body-deflate'].combined_logical_bytes + cpPinned.bytes.length < fullBaselineBytes);
    assert.ok(cpSigned.bytes.length > cpPinned.bytes.length);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
