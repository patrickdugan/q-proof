import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical } from '../src/canonical';
import { concat, fromHex, utf8 } from '../src/hash';
import { shadowIdentity, shadowSign } from '../src/shadow-key';
import { seed } from './fixtures';
import {
  archiveId,
  buildRolloverStatement,
  CAPACITY_EXPANSION_CONTEXT,
  CATALOG_CHECKPOINT_CONTEXT,
  ContractEvidenceStore,
  createEncryptedBackup,
  decodeCompactIndex,
  decodeFullRange,
  decodeSelectiveOpening,
  DLC_ORACLE_OUTCOME_CONTEXT,
  dualJson,
  encodeBodyArchive,
  encodeFullRange,
  importCheckpoint,
  MAX_SATS,
  MAX_SEQ,
  MUSIG2_ENROLLMENT_CONTEXT,
  P2TR_ENROLLMENT_CONTEXT,
  rangeManifestV2,
  rangeManifestV3,
  reconstructFullFromIndexAndBody,
  restoreEncryptedBackup,
  ROLLOVER_IN_CONTEXT,
  ROLLOVER_OUT_CONTEXT,
  signQuorumVotesB64,
  signRosterMessageRaw,
  STATE_BATCH_CONTEXT,
  STATE_DIRECT_CONTEXT,
  STATE_HEAD_CONTEXT,
  STATE_RANGE_CONTEXT,
  STATE_RANGE_V3_CONTEXT,
  stateCheckpoint,
  stateId,
  stateIdV3,
  u32be,
  validateScope,
  validateScopeV3,
  validateState,
  verifyBatchV1,
  verifyCompactIndex,
  verifyContractRollover,
  verifyFullRange,
  verifyFullRangeV3,
  type ContractScope,
  type ContractState,
  type ThresholdContractScopeV3,
  type ThresholdContractStateV3,
} from '../src/contracts';

function makeRoster(a = 601, b = 602) {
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

test('Security audit: pairwise disjointness of all 12 FIPS 205 signing contexts and cross-context replay rejection', () => {
  const allContexts = [
    STATE_BATCH_CONTEXT,
    STATE_HEAD_CONTEXT,
    STATE_DIRECT_CONTEXT,
    STATE_RANGE_CONTEXT,
    STATE_RANGE_V3_CONTEXT,
    CATALOG_CHECKPOINT_CONTEXT,
    CAPACITY_EXPANSION_CONTEXT,
    ROLLOVER_OUT_CONTEXT,
    ROLLOVER_IN_CONTEXT,
    P2TR_ENROLLMENT_CONTEXT,
    MUSIG2_ENROLLMENT_CONTEXT,
    DLC_ORACLE_OUTCOME_CONTEXT,
  ];
  assert.equal(new Set(allContexts).size, allContexts.length, 'Every signing context must be unique');
  for (const ctx of allContexts) {
    assert.match(ctx, /^QPROOF\/[A-Z0-9-]+\/v[1-9]$/);
    assert.ok(ctx.length <= 255, 'FIPS 205 context must fit in 1-byte length prefix');
  }

  // Cross-context replay: valid SLH signatures under every wrong context MUST be rejected by verifyFullRange!
  const roster = makeRoster(601, 602);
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
  const s1: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'amend',
    application: dualJson('sec', 'ctx'),
    alloc: [49_000, 50_000],
    fee: 1000,
  };
  const m = rangeManifestV2(scope, genesis, [s1]);
  for (const wrongCtx of allContexts.filter(c => c !== STATE_RANGE_CONTEXT)) {
    const wrongVotes = signRosterMessageRaw(roster.seeds, m, wrongCtx);
    assert.equal(verifyFullRange(scope, genesis, [s1], m, roster.pubKeys, wrongVotes), false, `ctx=${wrongCtx}`);
  }
  const goodVotes = signRosterMessageRaw(roster.seeds, m, STATE_RANGE_CONTEXT);
  assert.equal(verifyFullRange(scope, genesis, [s1], m, roster.pubKeys, goodVotes), true);
  // Good v2 range signatures cannot verify as v1 batch or vice-versa
  assert.equal(verifyBatchV1(scope, genesis, [s1], m, roster.pubKeys, goodVotes), false);
});

test('Security audit: prototype pollution, numeric boundaries, non-canonical JSON, and decompression bomb defense', () => {
  const roster = makeRoster(611, 612);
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
  const s1: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'amend',
    application: dualJson('sec', 'bounds'),
    alloc: [49_000, 50_000],
    fee: 1000,
  };

  // Numeric boundary attacks: -0, NaN, Infinity, > MAX_SATS, > MAX_SEQ, floats
  for (const badNum of [-0, -1, 1.5, NaN, Infinity, -Infinity, MAX_SEQ + 1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateScope({ ...scope, vout: badNum }));
  }
  for (const badTotal of [0, -0, -1, 1.5, NaN, Infinity, MAX_SATS + 1]) {
    assert.throws(() => validateScope({ ...scope, total: badTotal }));
  }
  assert.throws(() => validateState(scope, { ...s1, seq: -0 }));
  assert.throws(() => validateState(scope, { ...s1, alloc: [-1, 100_001], fee: 0 }));
  assert.throws(() => validateState(scope, { ...s1, alloc: [50_000, 50_000], fee: -0 }));
  // Prototype pollution attempts in scope/v3/QRC1 JSON frames
  const polluted = JSON.parse('{"__proto__":{"polluted":true},"network":"' + scope.network + '"}');
  assert.throws(() => validateScope(polluted));
  assert.throws(() => validateScopeV3(polluted));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  // Non-canonical JSON frames: duplicate keys, whitespace, unicode escapes, non-ASCII bytes
  const m = rangeManifestV2(scope, genesis, [s1]);
  const v = signRosterMessageRaw(roster.seeds, m, STATE_RANGE_CONTEXT);
  const validQrf2 = encodeFullRange(m, v, genesis, [s1]);
  const dupKeyManifest = utf8(canonical(m).replace('"count":1', '"count":1,"count":1'));
  const badDupFrame = concat(
    utf8('QRF2'),
    u32be(dupKeyManifest.length),
    dupKeyManifest,
    v[0],
    v[1],
    u32be(utf8(canonical(genesis)).length),
    utf8(canonical(genesis)),
    u32be(utf8(canonical([s1])).length),
    utf8(canonical([s1])),
  );
  assert.throws(() => decodeFullRange(scope, roster.pubKeys, badDupFrame), /Noncanonical/);

  const wsManifest = utf8(' ' + canonical(m));
  const badWsFrame = concat(utf8('QRF2'), u32be(wsManifest.length), wsManifest, validQrf2.subarray(8 + utf8(canonical(m)).length));
  assert.throws(() => decodeFullRange(scope, roster.pubKeys, badWsFrame), /Noncanonical/);

  const nonAsciiQrc1 = concat(utf8('QRC1'), u32be(10), Uint8Array.from([0x7b, 0x22, 0xc3, 0xa9, 0x22, 0x3a, 0x31, 0x7d, 0x20, 0x20]));
  assert.throws(() =>
    importCheckpoint(scope, stateId(scope, genesis), nonAsciiQrc1, {
      mode: 'local-pin',
      expected_pin_digest: '00'.repeat(64),
    }),
  );

  // Decompression bomb defense in QRB2: 1 MiB all-zero buffer compresses to ~1 KiB!
  const decFull = decodeFullRange(scope, roster.pubKeys, validQrf2);
  const ids = [stateId(scope, s1)];
  const decIdx = decodeCompactIndex(
    scope,
    roster.pubKeys,
    concat(
      utf8('QRI2'),
      u32be(utf8(canonical(m)).length),
      utf8(canonical(m)),
      v[0],
      v[1],
      fromHex(ids[0]),
      u32be(utf8(canonical(s1)).length),
      utf8(canonical(s1)),
    ),
  );
  const bombPlain = new Uint8Array(1024 * 1024); // 1 MiB zeros
  const bombDeflated = Uint8Array.from(deflateSync(bombPlain, { level: 9 }));
  assert.ok(bombDeflated.length < 2048, 'Bomb should be tiny on wire');
  // 1) Claiming true 1 MiB uncompressed len -> rejected immediately by header bound
  const bombFrame1 = concat(utf8('QRB2'), Uint8Array.of(1), u32be(bombPlain.length), u32be(bombDeflated.length), bombDeflated);
  assert.throws(() => reconstructFullFromIndexAndBody(decIdx, bombFrame1));
  // 2) Lying about uncompressed len (claiming 100 bytes while stream expands to 1 MiB) -> rejected by maxOutputLength!
  const bombFrame2 = concat(utf8('QRB2'), Uint8Array.of(1), u32be(100), u32be(bombDeflated.length), bombDeflated);
  assert.throws(() => reconstructFullFromIndexAndBody(decIdx, bombFrame2));

  // Verify normal opening/index/full sanity still passes
  assert.equal(verifyCompactIndex(scope, decIdx.manifest, decIdx.state_ids, decIdx.head, roster.pubKeys, decIdx.signatures), true);
  assert.throws(() => decodeSelectiveOpening(scope, roster.pubKeys, concat(utf8('QRO2'), new Uint8Array(10))));
  void decFull;
});

test('Crash & dirty fault-injection matrix: torn pending files, asymmetric replicas, torn backups, and aborted expansion', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-crash-matrix-'));
  const roster = makeRoster(621, 622);
  const authSeed = seed(623);
  const auth = shadowIdentity(authSeed);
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
  const nextState = (prior: ContractState, name: string): ContractState => {
    const seq = prior.seq + 1;
    return {
      seq,
      prev: stateId(scope, prior),
      kind: 'amend',
      application: dualJson('crash', name),
      alloc: [50_000 - seq, 49_000 + seq],
      fee: 1000,
    };
  };
  const signRange = (prior: ContractState, ss: ContractState[]): Uint8Array => {
    const m = rangeManifestV2(scope, prior, ss);
    return encodeFullRange(m, signRosterMessageRaw(roster.seeds, m, STATE_RANGE_CONTEXT), prior, ss);
  };

  let store: ContractEvidenceStore | undefined;
  try {
    const s1 = nextState(genesis, 'c1');
    const s2 = nextState(s1, 'c2');
    const r1 = signRange(genesis, [s1]);
    const r2 = signRange(s1, [s2]);

    const dbPath = join(dir, 'crash.sqlite');
    const arPrimary = join(dir, 'ar-primary');
    const arReplica = join(dir, 'ar-replica');
    store = new ContractEvidenceStore({
      dbPath,
      archiveDir: arPrimary,
      replicaArchiveDirs: [arReplica],
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
      capacity: 1,
    });
    const cp0 = store.initialCheckpoint();
    assert.equal(store.ingest(r1, cp0), 'retained');
    const cp1 = store.commitments(cp0);
    assert.equal(cp1.status, 'commitments-only');
    if (cp1.status !== 'commitments-only') throw new Error('expected commitments-only');

    // Fault 1: Simulated power-cut mid-write leaves a truncated `.pending-*` file AND asymmetric orphan in primary only
    writeFileSync(join(arPrimary, '.pending-torn-write'), Buffer.from('partial-garbage'));
    writeFileSync(join(arPrimary, archiveId(r2)), encodeBodyArchive(s1, [s2], 'deflate'));
    // Store remains completely valid at cp1; orphan grants zero recognition
    const rAfterTorn = store.replay(cp1.checkpoint, stateCheckpoint(scope, s1));
    assert.equal(rAfterTorn.status, 'known-batch-prefix');
    // Stale pending removal (age >= 0ms) + orphan removal cleans both without hurting r1!
    const gc = store.collectOrphanArchives(cp1.checkpoint, { removeStalePendingOlderThanMs: 0 });
    assert.equal(gc.removed_count, 2);
    assert.equal(gc.retained_referenced_count, 1);
    assert.equal(existsSync(join(arPrimary, '.pending-torn-write')), false);
    assert.equal(existsSync(join(arPrimary, archiveId(r2))), false);

    // Fault 2: Asymmetric replica loss (primary corrupted to truncated bytes while replica is intact) -> replay fails over & heal restores!
    const aid1 = archiveId(r1);
    const origObj = readFileSync(join(arPrimary, aid1));
    writeFileSync(join(arPrimary, aid1), origObj.subarray(0, Math.floor(origObj.length / 2)));
    assert.equal(store.replay(cp1.checkpoint, stateCheckpoint(scope, s1)).status, 'known-batch-prefix');
    const heal = store.verifyAndHealReplicas(cp1.checkpoint);
    assert.equal(heal.healed_copies, 1);
    assert.deepEqual(readFileSync(join(arPrimary, aid1)), origObj);

    // Fault 3: Torn QBK1 encrypted backup truncated at every structural boundary MUST fail closed!
    const bkpKey = seed(629);
    const bkp = createEncryptedBackup(store, cp1.checkpoint, stateCheckpoint(scope, s1), bkpKey, {
      mode: 'authority-signed',
      authoritySeed: authSeed,
      authorityPublicKey: auth.public_key,
    });
    const trust = { mode: 'authority-key' as const, authority_public_key: auth.public_key };
    for (const cut of [0, 3, 7, 20, 100, bkp.backup_bytes.length - 20, bkp.backup_bytes.length - 1]) {
      assert.throws(() =>
        restoreEncryptedBackup({
          backupBytes: bkp.backup_bytes.subarray(0, cut),
          backupKey32: bkpKey,
          dbPath: join(dir, `cut-${cut}.sqlite`),
          archiveDir: join(dir, `cut-${cut}-ar`),
          scope,
          genesis,
          rosterKeys: roster.pubKeys,
          checkpointTrust: trust,
        }),
      );
    }

    // Fault 4: Simulated crash inserting an unverified expansion row directly into SQLite MUST fail closed on reopen!
    store.close();
    const rawDb = new DatabaseSync(dbPath);
    rawDb
      .prepare('INSERT INTO catalog_events (ord, kind, bid, aid, idx, expansion_json) VALUES (2, ?, NULL, NULL, NULL, ?)')
      .run('expand', utf8('{"forged":true}'));
    rawDb.exec('UPDATE meta SET current_capacity = 8 WHERE slot = 1');
    rawDb.close();

    store = new ContractEvidenceStore({ dbPath, archiveDir: arPrimary, scope, genesis, rosterKeys: roster.pubKeys, capacity: 1 });
    assert.equal(store.replay(cp1.checkpoint, stateCheckpoint(scope, s1)).status, 'unresolved');
    assert.equal(store.commitments(cp1.checkpoint).status, 'unresolved');
    store.close();
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Security audit: v3 k-of-n and rollover refuse forged/mismatched thresholds and cross-member replay', () => {
  const r = [631, 632, 633].map(t => ({ seed: seed(t), id: shadowIdentity(seed(t)) })).sort((a, b) => (a.id.key_id < b.id.key_id ? -1 : 1));
  const scope: ThresholdContractScopeV3 = {
    format: 'qproof-state-scope-v3',
    network: '11'.repeat(32),
    contract: '22'.repeat(32),
    funding_txid: '33'.repeat(32),
    vout: 0,
    policy: '44'.repeat(64),
    total: 300_000,
    roster: r.map(x => x.id.key_id),
    threshold: 2,
  };
  const g: ThresholdContractStateV3 = { seq: 0, prev: '', kind: 'genesis', application: '00'.repeat(64), alloc: [100_000, 100_000, 99_000], fee: 1000 };
  const s1: ThresholdContractStateV3 = { seq: 1, prev: stateIdV3(scope, g), kind: 'final', application: dualJson('s', 1), alloc: [100_000, 100_000, 99_000], fee: 1000 };
  const m = rangeManifestV3(scope, g, [s1]);
  // Member 0 signs, but signature is attributed to member_index 1 -> MUST fail!
  const sig0 = shadowSign(r[0].seed, m, STATE_RANGE_V3_CONTEXT);
  const sig2 = shadowSign(r[2].seed, m, STATE_RANGE_V3_CONTEXT);
  assert.equal(
    verifyFullRangeV3(
      scope,
      g,
      [s1],
      m,
      r.map(x => x.id.public_key),
      [
        { member_index: 1, signature: sig0 },
        { member_index: 2, signature: sig2 },
      ],
    ),
    false,
  );
  // Threshold tampered in manifest -> MUST fail!
  assert.equal(
    verifyFullRangeV3(
      scope,
      g,
      [s1],
      { ...m, threshold: 1 },
      r.map(x => x.id.public_key),
      signQuorumVotesB64(r.map(x => x.seed), [0, 2], m, STATE_RANGE_V3_CONTEXT),
    ),
    false,
  );
  // Rollover with incoming signature forged by outgoing-only key -> MUST fail!
  const newScope: ThresholdContractScopeV3 = { ...scope, funding_txid: '99'.repeat(32), vout: 1 };
  const stmt = buildRolloverStatement({ oldScope: scope, oldFinalState: s1, newScope, newGenesisState: g });
  const outVotes = signQuorumVotesB64(r.map(x => x.seed), [0, 1], stmt, ROLLOVER_OUT_CONTEXT);
  const badInVotes = signQuorumVotesB64(r.map(x => x.seed), [0], stmt, ROLLOVER_IN_CONTEXT);
  assert.equal(
    verifyContractRollover(
      scope,
      s1,
      r.map(x => x.id.public_key),
      newScope,
      g,
      r.map(x => x.id.public_key),
      { statement: stmt, outgoing_votes: outVotes, incoming_votes: badInVotes },
    ).status,
    'rejected',
  );
});

test('Hard OS SIGKILL mid-transaction leaves SQLite rollback journal intact and recovers verified catalog on reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-sigkill-'));
  const roster = makeRoster(641, 642);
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
  const s1: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'amend',
    application: dualJson('sigkill', 1),
    alloc: [49_000, 50_000],
    fee: 1000,
  };
  const m1 = rangeManifestV2(scope, genesis, [s1]);
  const r1 = encodeFullRange(m1, signRosterMessageRaw(roster.seeds, m1, STATE_RANGE_CONTEXT), genesis, [s1]);
  const dbPath = join(dir, 'kill.sqlite');
  const arDir = join(dir, 'kill-ar');
  let store: ContractEvidenceStore | undefined;

  try {
    store = new ContractEvidenceStore({
      dbPath,
      archiveDir: arDir,
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
    });
    const cp0 = store.initialCheckpoint();
    assert.equal(store.ingest(r1, cp0), 'retained');
    const c1 = store.commitments(cp0);
    assert.equal(c1.status, 'commitments-only');
    if (c1.status !== 'commitments-only') throw new Error('expected commitments-only');
    store.close();

    // Spawn a child process that opens BEGIN IMMEDIATE, mutates catalog_events & meta, prints READY, then pauses
    // while the parent delivers a real OS SIGKILL (non-catchable hard termination mid-transaction!).
    await new Promise<void>((resolveDone, rejectDone) => {
      const child = spawn(
        process.execPath,
        [
          '-e',
          `import('node:sqlite').then(({DatabaseSync}) => {
            const d = new DatabaseSync(process.argv[1]);
            d.exec('PRAGMA synchronous = FULL');
            d.exec('BEGIN IMMEDIATE');
            d.exec('DELETE FROM catalog_events');
            d.exec('UPDATE meta SET overflow = 1 WHERE slot = 1');
            process.stdout.write('READY\\n');
            setInterval(() => {}, 1000);
          });`,
          dbPath,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      child.stdout.on('data', chunk => {
        if (chunk.toString().includes('READY')) {
          child.kill('SIGKILL');
        }
      });
      child.on('error', rejectDone);
      child.on('exit', () => resolveDone());
    });

    // Reopen must hot-recover SQLite rollback journal and verify exact pre-crash catalog & head!
    store = new ContractEvidenceStore({
      dbPath,
      archiveDir: arDir,
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
    });
    const rep = store.replay(c1.checkpoint, stateCheckpoint(scope, s1));
    assert.equal(rep.status, 'known-batch-prefix');
    if (rep.status === 'known-batch-prefix') {
      assert.deepEqual(rep.head, stateCheckpoint(scope, s1));
      assert.equal(rep.catalog_checkpoint.overflow, false);
    }
    store.close();
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
