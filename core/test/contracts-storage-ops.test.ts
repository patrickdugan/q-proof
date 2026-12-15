import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shadowIdentity } from '../src/shadow-key';
import { seed } from './fixtures';
import {
  archiveId,
  CheckpointTransportMonitor,
  ContractEvidenceStore,
  createEncryptedBackup,
  dualJson,
  encodeBodyArchive,
  encodeFullRange,
  rangeManifestV2,
  restoreEncryptedBackup,
  signRosterMessageRaw,
  stateCheckpoint,
  stateId,
  STATE_RANGE_CONTEXT,
  type ContractScope,
  type ContractState,
} from '../src/contracts';

function makeRoster(a = 401, b = 402) {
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

function makeBuilder(roster: ReturnType<typeof makeRoster>) {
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
      application: dualJson('ops', name),
      alloc: [50_000 - seq, 49_000 + seq],
      fee: 1000,
    };
  };
  const signRange = (prior: ContractState, ss: ContractState[]): Uint8Array => {
    const m = rangeManifestV2(scope, prior, ss);
    return encodeFullRange(m, signRosterMessageRaw(roster.seeds, m, STATE_RANGE_CONTEXT), prior, ss);
  };
  return { scope, genesis, nextState, signRange };
}

test('Archive replication failover, self-healing, and safe orphan garbage collection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-ops-rep-'));
  const roster = makeRoster(401, 402);
  const { scope, genesis, nextState, signRange } = makeBuilder(roster);
  let store: ContractEvidenceStore | undefined;

  try {
    const s1 = nextState(genesis, 'r1');
    const s2 = nextState(s1, 'r2');
    const s2Fork = nextState(s1, 'r2-fork');
    const r1 = signRange(genesis, [s1]);
    const r2 = signRange(s1, [s2]);
    const r2Fork = signRange(s1, [s2Fork]);

    const dbPath = join(dir, 'catalog.sqlite');
    const primaryAr = join(dir, 'ar-primary');
    const replicaAr = join(dir, 'ar-replica');
    store = new ContractEvidenceStore({
      dbPath,
      archiveDir: primaryAr,
      replicaArchiveDirs: [replicaAr],
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
    });
    const cp0 = store.initialCheckpoint();
    assert.equal(store.ingest(r1, cp0), 'retained');
    assert.equal(store.ingest(r2, cp0), 'retained');

    // Primary archive loses r1 -> replay STILL succeeds via verified replica failover!
    const aid1 = archiveId(r1);
    unlinkSync(join(primaryAr, aid1));
    assert.equal(existsSync(join(primaryAr, aid1)), false);
    const repAfterPrimaryLoss = store.replay(cp0, stateCheckpoint(scope, s2));
    assert.equal(repAfterPrimaryLoss.status, 'known-batch-prefix');

    // Corrupt r2 in replica while primary r1 is missing -> verifyAndHealReplicas heals BOTH!
    const aid2 = archiveId(r2);
    writeFileSync(join(replicaAr, aid2), Buffer.from('corrupt-replica-bytes'));
    const heal = store.verifyAndHealReplicas(cp0);
    assert.equal(heal.checked_objects, 2);
    assert.equal(heal.healed_copies, 2);
    assert.equal(existsSync(join(primaryAr, aid1)), true);
    assert.deepEqual(readFileSync(join(primaryAr, aid2)), readFileSync(join(replicaAr, aid2)));

    // Add a conflicting range AND an unreferenced orphan object + active .pending file
    assert.equal(store.ingest(r2Fork, cp0), 'retained');
    const orphanBody = encodeBodyArchive(genesis, [nextState(genesis, 'orphan-only')], 'deflate');
    const orphanAid = 'aa'.repeat(64);
    store.publishRawObject(orphanAid, orphanBody, 130_000);
    writeFileSync(join(primaryAr, '.pending-active-temp'), Buffer.from('in-flight'));

    const gc = store.collectOrphanArchives(cp0);
    assert.equal(gc.removed_count, 2); // orphan removed from primary + replica
    assert.equal(gc.retained_referenced_count, 3); // r1, r2, AND conflicting r2Fork all retained!
    assert.equal(existsSync(join(primaryAr, orphanAid)), false);
    assert.equal(existsSync(join(replicaAr, orphanAid)), false);
    assert.equal(existsSync(join(primaryAr, '.pending-active-temp')), true); // active pending untouched
    // Conflict MUST remain intact after GC!
    assert.equal(store.replay(cp0, stateCheckpoint(scope, genesis)).status, 'conflict');
    store.close();
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Authenticated AES-256-GCM encrypted backup/restore (QBK1) and monotonic checkpoint transport', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-ops-bkp-'));
  const roster = makeRoster(411, 412);
  const authSeed = seed(413);
  const authId = shadowIdentity(authSeed);
  const { scope, genesis, nextState, signRange } = makeBuilder(roster);
  let store: ContractEvidenceStore | undefined;
  let restoredStore: ContractEvidenceStore | undefined;

  try {
    const s1 = nextState(genesis, 'b1');
    const s2 = nextState(s1, 'b2');
    const r1 = signRange(genesis, [s1]);
    const r2 = signRange(s1, [s2]);

    store = new ContractEvidenceStore({
      dbPath: join(dir, 'orig.sqlite'),
      archiveDir: join(dir, 'orig-ar'),
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
    });
    const cp0 = store.initialCheckpoint();
    assert.equal(store.ingest(r1, cp0), 'retained');
    const cp1Bytes = store.exportCheckpoint(cp0, stateCheckpoint(scope, s1), {
      mode: 'authority-signed',
      authoritySeed: authSeed,
      authorityPublicKey: authId.public_key,
    }).bytes;

    assert.equal(store.ingest(r2, cp0), 'retained');
    const cp2Bytes = store.exportCheckpoint(cp0, stateCheckpoint(scope, s2), {
      mode: 'authority-signed',
      authoritySeed: authSeed,
      authorityPublicKey: authId.public_key,
    }).bytes;

    // Monotonic checkpoint transport monitor: accepts cp1 -> advances to cp2 -> rejects rollback to cp1 & wrong key!
    const monitor = new CheckpointTransportMonitor(scope, genesis);
    const trust = { mode: 'authority-key' as const, authority_public_key: authId.public_key };
    assert.equal(monitor.acceptCheckpoint(cp1Bytes, trust).accepted, true);
    const adv = monitor.acceptCheckpoint(cp2Bytes, trust);
    assert.equal(adv.accepted, true);
    if (adv.accepted) assert.equal(adv.advanced, true);
    // Rollback to older authentic cp1 rejected!
    const rb = monitor.acceptCheckpoint(cp1Bytes, trust);
    assert.equal(rb.accepted, false);
    if (!rb.accepted) assert.equal(rb.reason, 'rollback-rejected');
    // Unauthenticated wrong key rejected!
    const unauth = monitor.acceptCheckpoint(cp2Bytes, { mode: 'authority-key', authority_public_key: roster.pubKeys[0] });
    assert.equal(unauth.accepted, false);
    if (!unauth.accepted) assert.equal(unauth.reason, 'unauthenticated');

    // Create encrypted QBK1 backup
    const backupKey = seed(419);
    const bkp = createEncryptedBackup(store, cp0, stateCheckpoint(scope, s2), backupKey, {
      mode: 'authority-signed',
      authoritySeed: authSeed,
      authorityPublicKey: authId.public_key,
    });
    // Ciphertext must not leak plaintext state application string
    assert.equal(Buffer.from(bkp.backup_bytes).includes(Buffer.from(s2.application)), false);

    // Wrong key & tampered ciphertext MUST fail closed!
    assert.throws(() =>
      restoreEncryptedBackup({
        backupBytes: bkp.backup_bytes,
        backupKey32: seed(420),
        dbPath: join(dir, 'wrongkey.sqlite'),
        archiveDir: join(dir, 'wrongkey-ar'),
        scope,
        genesis,
        rosterKeys: roster.pubKeys,
        checkpointTrust: trust,
      }),
    );
    const tampered = Uint8Array.from(bkp.backup_bytes);
    tampered[tampered.length - 3] ^= 1;
    assert.throws(() =>
      restoreEncryptedBackup({
        backupBytes: tampered,
        backupKey32: backupKey,
        dbPath: join(dir, 'tampered.sqlite'),
        archiveDir: join(dir, 'tampered-ar'),
        scope,
        genesis,
        rosterKeys: roster.pubKeys,
        checkpointTrust: trust,
      }),
    );

    // Valid restore recovers exact verified store & head!
    const restored = restoreEncryptedBackup({
      backupBytes: bkp.backup_bytes,
      backupKey32: backupKey,
      dbPath: join(dir, 'restored.sqlite'),
      archiveDir: join(dir, 'restored-ar'),
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      checkpointTrust: trust,
    });
    restoredStore = restored.store;
    const replay = restoredStore.replay(restored.checkpoint, restored.head_floor!);
    assert.equal(replay.status, 'known-batch-prefix');
    if (replay.status === 'known-batch-prefix') {
      assert.deepEqual(replay.head, stateCheckpoint(scope, s2));
      assert.equal(replay.approved_states, 2);
    }
    store.close();
    restoredStore.close();
  } finally {
    store?.close();
    restoredStore?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Concurrent multi-process writer contention serializes cleanly with zero corruption or lost rows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-ops-mp-'));
  const roster = makeRoster(421, 422);
  const { scope, genesis, nextState, signRange } = makeBuilder(roster);
  let store: ContractEvidenceStore | undefined;

  try {
    const states: ContractState[] = [];
    let prev = genesis;
    for (let i = 0; i < 6; i++) {
      prev = nextState(prev, 'mp-' + i);
      states.push(prev);
    }
    // Six distinct single-state ranges ingested concurrently by 6 separate OS processes!
    const rangeFiles: string[] = [];
    for (let i = 0; i < 6; i++) {
      const prior = i === 0 ? genesis : states[i - 1];
      const raw = signRange(prior, [states[i]]);
      const fp = join(dir, `range-${i}.qrf2`);
      writeFileSync(fp, raw);
      rangeFiles.push(fp);
    }

    const dbPath = join(dir, 'shared.sqlite');
    const archiveDir = join(dir, 'shared-ar');
    store = new ContractEvidenceStore({
      dbPath,
      archiveDir,
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
      create: true,
    });
    const cp0 = store.initialCheckpoint();
    store.close();

    const cfgPath = join(dir, 'worker-cfg.json');
    writeFileSync(cfgPath, JSON.stringify({ dbPath, archiveDir, scope, genesis, pubKeys: roster.pubKeys, cp0 }), 'utf8');
    const workerScript = join(dir, 'worker.ts');
    writeFileSync(
      workerScript,
      `import { readFileSync } from 'node:fs';
import { ContractEvidenceStore } from ${JSON.stringify(join(process.cwd(), 'src/contracts/archive.ts'))};
const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const raw = new Uint8Array(readFileSync(process.argv[3]));
const s = new ContractEvidenceStore({ dbPath: cfg.dbPath, archiveDir: cfg.archiveDir, scope: cfg.scope, genesis: cfg.genesis, rosterKeys: cfg.pubKeys, busyTimeoutMs: 10000 });
const r1 = s.ingest(raw, cfg.cp0);
const r2 = s.ingest(raw, cfg.cp0);
s.close();
if (r1 !== 'retained' || r2 !== 'duplicate') { console.error('BAD', r1, r2); process.exit(2); }
`,
      'utf8',
    );

    const runWorker = (rf: string) =>
      new Promise<number>((resolveCode, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', workerScript, cfgPath, rf], {
          cwd: process.cwd(),
          stdio: 'pipe',
        });
        let stderr = '';
        child.stderr.on('data', d => {
          stderr += d.toString();
        });
        child.on('error', reject);
        child.on('exit', code => {
          if (code !== 0) reject(new Error(`Worker exited ${code}: ${stderr}`));
          else resolveCode(0);
        });
      });

    await Promise.all(rangeFiles.map(rf => runWorker(rf)));

    // Reopen and verify ALL 6 ranges landed cleanly, contiguous 1..6, zero lost updates or corruption!
    store = new ContractEvidenceStore({
      dbPath,
      archiveDir,
      scope,
      genesis,
      rosterKeys: roster.pubKeys,
    });
    const rep = store.replay(cp0, stateCheckpoint(scope, states[5]));
    assert.equal(rep.status, 'known-batch-prefix');
    if (rep.status === 'known-batch-prefix') {
      assert.equal(rep.approved_states, 6);
      assert.deepEqual(rep.head, stateCheckpoint(scope, states[5]));
      assert.equal(rep.catalog_checkpoint.count, 6);
    }
    store.close();
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
