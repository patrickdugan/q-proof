import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as bitcoin from 'bitcoinjs-lib';
import { schnorr } from '@noble/secp256k1';
import '../src/ecc';
import { canonical } from '../src/canonical';
import { bytesEqual, concat, fromHex, sha256Hex, toHex, utf8 } from '../src/hash';
import { base64url, decode64url, keyId, shadowIdentity, shadowSign } from '../src/shadow-key';
import { deriveTaprootAdjunct, expectedTaprootFunding, TAPROOT_FUNDING_CONTEXT, type TaprootFundingEvidence } from '../src/taproot/adjunct';
import { ACCEPT_CONTEXT, acceptanceMessage, consentDigest, makeSetupAgreement, type ContractPolicy } from '../src/taproot/consent';
import { GENESIS, verifyContractStanding, type Enrollment } from '../src/taproot/standing';
import { defaultPolicy } from '../src/policy';
import { FakeChain, seed } from './fixtures';
import {
  batchMessageV1,
  buildRangeProof,
  buildRangeTree,
  catalogAnchorEmpty,
  catalogExtend,
  compactIndexFromFull,
  decodeCompactIndex,
  decodeFullRange,
  decodeSelectiveOpening,
  directMessageV1,
  dualJson,
  encodeBodyArchive,
  encodeCompactIndex,
  encodeFullRange,
  encodeSelectiveOpening,
  evaluateContractWithStanding,
  exportAuthoritySignedCheckpoint,
  exportLocallyPinnedCheckpoint,
  headMessageV1,
  importCheckpoint,
  inspectHistory,
  rangeId,
  rangeManifestV2,
  reconstructFullFromIndexAndBody,
  scopeId,
  signRosterMessageRaw,
  stateCheckpoint,
  stateId,
  STATE_BATCH_CONTEXT,
  STATE_DIRECT_CONTEXT,
  STATE_HEAD_CONTEXT,
  STATE_RANGE_CONTEXT,
  verifyBatchV1,
  verifyCommitmentConflictPair,
  verifyCompactIndex,
  verifyDirectStateV1,
  verifyFullRange,
  verifyHeadAttestationV1,
  verifyRangePath,
  verifySelectiveOpening,
  archiveId,
  type CheckpointStatementV1,
  type ContractScope,
  type ContractState,
} from '../src/contracts';

function makeRoster(a = 101, b = 102) {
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

function makeFixture(roster: ReturnType<typeof makeRoster>) {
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
  return { scope, genesis, nextState };
}

test('STATE-02 v1 signed batch, head attestation, direct state, and context isolation', () => {
  const roster = makeRoster(101, 102);
  const outsider = makeRoster(103, 104);
  const { scope, genesis, nextState } = makeFixture(roster);
  const states: ContractState[] = [];
  let prev = genesis;
  for (let i = 1; i <= 8; i++) {
    prev = nextState(prev, 'v1-' + i);
    states.push(prev);
  }
  const ss = states.slice(0, 4);
  const m = batchMessageV1(scope, genesis, ss);
  const votes = signRosterMessageRaw(roster.seeds, m, STATE_BATCH_CONTEXT);
  assert.equal(verifyBatchV1(scope, genesis, ss, m, roster.pubKeys, votes), true);
  assert.equal(verifyBatchV1(scope, genesis, ss.slice(0, 3), m, roster.pubKeys, votes), false);
  assert.equal(verifyBatchV1(scope, genesis, [...ss].reverse(), m, roster.pubKeys, votes), false);
  assert.equal(verifyBatchV1(scope, genesis, ss, m, [roster.pubKeys[1], roster.pubKeys[0]], votes), false);
  assert.equal(verifyBatchV1(scope, genesis, ss, m, roster.pubKeys, [votes[1], votes[0]]), false);
  assert.equal(verifyBatchV1(scope, genesis, ss, m, [roster.pubKeys[0], outsider.pubKeys[0]], votes), false);
  // Conservation and scope tamper
  const badAlloc: ContractState[] = ss.map((s, idx) => (idx === 1 ? { ...s, alloc: [1, 2] as [number, number] } : s));
  assert.equal(verifyBatchV1(scope, genesis, badAlloc, m, roster.pubKeys, votes), false);
  assert.equal(verifyBatchV1({ ...scope, total: 100_001 }, genesis, ss, m, roster.pubKeys, votes), false);
  // Cross-context separation: head and direct signatures cannot verify as batch
  const hm = headMessageV1(scope, ss[3]);
  const hv = signRosterMessageRaw(roster.seeds, hm, STATE_HEAD_CONTEXT);
  assert.equal(verifyHeadAttestationV1(scope, ss[3], hm, roster.pubKeys, hv), true);
  assert.equal(verifyBatchV1(scope, genesis, ss, m, roster.pubKeys, hv), false);
  const dm = directMessageV1(scope, ss[0]);
  const dv = signRosterMessageRaw(roster.seeds, dm, STATE_DIRECT_CONTEXT);
  assert.equal(verifyDirectStateV1(scope, ss[0], dm, roster.pubKeys, dv), true);
  assert.equal(verifyBatchV1(scope, genesis, ss, m, roster.pubKeys, dv), false);
  // Terminal cannot be extended
  const terminal = [...ss.slice(0, 3), { ...ss[3], kind: 'final' as const }];
  const tm = batchMessageV1(scope, genesis, terminal);
  const tv = signRosterMessageRaw(roster.seeds, tm, STATE_BATCH_CONTEXT);
  assert.equal(verifyBatchV1(scope, genesis, terminal, tm, roster.pubKeys, tv), true);
  assert.throws(() => batchMessageV1(scope, terminal[3], [states[4]]));
});

test('STATE-04 v2 signed ranges, compact indexes, selective openings, conflicts, and evidence separation', () => {
  const roster = makeRoster(111, 112);
  const { scope, genesis, nextState } = makeFixture(roster);
  const states: ContractState[] = [];
  let prev = genesis;
  for (let i = 0; i < 256; i++) {
    prev = nextState(prev, 'state-' + i);
    states.push(prev);
  }
  // Exact byte-accounting sizes matching STATE-04
  const expectedSizes: Record<number, { full: number; index: number; opening: number; path: number }> = {
    1: { full: 35_376, index: 35_220, opening: 34_880, path: 0 },
    3: { full: 36_058, index: 35_348, opening: 35_008, path: 128 },
    16: { full: 40_499, index: 36_182, opening: 35_137, path: 256 },
    64: { full: 56_915, index: 39_254, opening: 35_265, path: 384 },
    255: { full: 122_394, index: 51_480, opening: 35_394, path: 512 },
    256: { full: 122_737, index: 51_544, opening: 35_394, path: 512 },
  };
  let fullManifest256 = rangeManifestV2(scope, genesis, states);
  let fullVotes256 = signRosterMessageRaw(roster.seeds, fullManifest256, STATE_RANGE_CONTEXT);
  const allIds = states.map(s => stateId(scope, s));

  for (const n of [1, 3, 16, 64, 255, 256]) {
    const ss = states.slice(0, n);
    const ids = allIds.slice(0, n);
    const m = n === 256 ? fullManifest256 : rangeManifestV2(scope, genesis, ss);
    const v = n === 256 ? fullVotes256 : signRosterMessageRaw(roster.seeds, m, STATE_RANGE_CONTEXT);
    assert.equal(verifyFullRange(scope, genesis, ss, m, roster.pubKeys, v), true);
    assert.equal(verifyCompactIndex(scope, m, ids, ss[n - 1], roster.pubKeys, v), true);
    for (let i = 0; i < n; i++) {
      assert.equal(verifyRangePath(scope, m, m.first + i, ids[i], buildRangeProof(m, ids, i)), true);
    }
    const opening = { manifest: m, signatures: v, seq: m.first, state_id: ids[0], path: buildRangeProof(m, ids, 0) };
    assert.equal(verifySelectiveOpening(scope, opening, roster.pubKeys), true);
    const fb = encodeFullRange(m, v, genesis, ss);
    const ib = encodeCompactIndex(m, v, ids, ss[n - 1]);
    const ob = encodeSelectiveOpening(opening);
    assert.equal(fb.length, expectedSizes[n].full, `full size for n=${n}`);
    assert.equal(ib.length, expectedSizes[n].index, `index size for n=${n}`);
    assert.equal(ob.length, expectedSizes[n].opening, `opening size for n=${n}`);
    assert.equal(opening.path.length * 64, expectedSizes[n].path, `path size for n=${n}`);
  }

  // Overlapping equivalent segmentation vs conflicting slot commitment
  const m2 = rangeManifestV2(scope, states[6], states.slice(7, 10));
  const v2 = signRosterMessageRaw(roster.seeds, m2, STATE_RANGE_CONTEXT);
  const ids2 = states.slice(7, 10).map(s => stateId(scope, s));
  const openA = {
    manifest: fullManifest256,
    signatures: fullVotes256,
    seq: 8,
    state_id: allIds[7],
    path: buildRangeProof(fullManifest256, allIds, 7),
  };
  const openB = {
    manifest: m2,
    signatures: v2,
    seq: 8,
    state_id: ids2[0],
    path: buildRangeProof(m2, ids2, 0),
  };
  assert.equal(verifySelectiveOpening(scope, openA, roster.pubKeys), true);
  assert.equal(verifySelectiveOpening(scope, openB, roster.pubKeys), true);
  assert.equal(verifyCommitmentConflictPair(scope, openA, openB, roster.pubKeys), false);

  const alt = nextState(states[6], 'different approved fixture');
  const mf = rangeManifestV2(scope, states[6], [alt]);
  const vf = signRosterMessageRaw(roster.seeds, mf, STATE_RANGE_CONTEXT);
  const openFork = { manifest: mf, signatures: vf, seq: 8, state_id: stateId(scope, alt), path: [] };
  assert.equal(verifyCommitmentConflictPair(scope, openA, openFork, roster.pubKeys), true);
  assert.equal(verifyCommitmentConflictPair(scope, openFork, openA, roster.pubKeys), true);
  assert.equal(encodeSelectiveOpening(openA).length + encodeSelectiveOpening(openFork).length, 70_274);

  // Evidence-level separation negative control: invented slot commitment has valid opening,
  // but CANNOT pass full replay or compact index body verification.
  const invalidId = 'aa'.repeat(64);
  const inventedManifest = {
    ...mf,
    head: invalidId,
    root: toHex(buildRangeTree(mf.scope, 8, [invalidId]).at(-1)![0]),
  };
  const inventedVotes = signRosterMessageRaw(roster.seeds, inventedManifest, STATE_RANGE_CONTEXT);
  assert.equal(
    verifySelectiveOpening(
      scope,
      { manifest: inventedManifest, signatures: inventedVotes, seq: 8, state_id: invalidId, path: [] },
      roster.pubKeys,
    ),
    true,
  );
  assert.equal(verifyFullRange(scope, states[6], [alt], inventedManifest, roster.pubKeys, inventedVotes), false);
  assert.equal(verifyCompactIndex(scope, inventedManifest, [invalidId], alt, roster.pubKeys, inventedVotes), false);

  // Wrong context rejected
  const batchCtxVotes = signRosterMessageRaw(roster.seeds, fullManifest256, STATE_BATCH_CONTEXT);
  assert.equal(verifyCompactIndex(scope, fullManifest256, allIds, states[255], roster.pubKeys, batchCtxVotes), false);
});

test('Bounded binary decoders QRF2/QRI2/QRO2/QRB2/QRC1 round trips and negative controls', () => {
  const roster = makeRoster(121, 122);
  const authority = shadowIdentity(seed(123));
  const { scope, genesis, nextState } = makeFixture(roster);
  const states: ContractState[] = [];
  let prev = genesis;
  for (let i = 0; i < 16; i++) {
    prev = nextState(prev, 'dec-' + i);
    states.push(prev);
  }
  const m = rangeManifestV2(scope, genesis, states);
  const v = signRosterMessageRaw(roster.seeds, m, STATE_RANGE_CONTEXT);
  const rawFull = encodeFullRange(m, v, genesis, states);
  const decodedFull = decodeFullRange(scope, roster.pubKeys, rawFull);
  assert.equal(decodedFull.evidence_level, 'full-range-replay');
  assert.equal(decodedFull.range_id, rangeId(m));
  assert.equal(decodedFull.archive_id, archiveId(rawFull));

  const rawIdx = compactIndexFromFull(scope, decodedFull);
  const decodedIdx = decodeCompactIndex(scope, roster.pubKeys, rawIdx);
  assert.equal(decodedIdx.evidence_level, 'compact-index-only');
  assert.deepEqual(encodeCompactIndex(decodedIdx.manifest, decodedIdx.signatures, decodedIdx.state_ids, decodedIdx.head), rawIdx);

  const openObj = {
    manifest: m,
    signatures: v,
    seq: 8,
    state_id: decodedIdx.state_ids[7],
    path: buildRangeProof(m, decodedIdx.state_ids, 7),
  };
  const rawOpen = encodeSelectiveOpening(openObj);
  const decodedOpen = decodeSelectiveOpening(scope, roster.pubKeys, rawOpen);
  assert.equal(decodedOpen.evidence_level, 'commitment-membership-only');
  assert.deepEqual(encodeSelectiveOpening(decodedOpen), rawOpen);

  // QRB2 deduplicated cold body archive lossless round trip (raw and deflate)
  for (const mode of ['raw', 'deflate'] as const) {
    const bodyBytes = encodeBodyArchive(genesis, states, mode);
    const reconstructed = reconstructFullFromIndexAndBody(decodedIdx, bodyBytes);
    assert.equal(bytesEqual(reconstructed, rawFull), true, `QRB2 ${mode} bit-exact QRF2 reconstruction`);
    assert.equal(archiveId(reconstructed), decodedFull.archive_id);
  }
  // Tampered QRB2 fails archiveId / inflation
  const deflatedBody = encodeBodyArchive(genesis, states, 'deflate');
  const badBody = Uint8Array.from(deflatedBody);
  badBody[badBody.length - 1] ^= 1;
  assert.throws(() => {
    const rec = reconstructFullFromIndexAndBody(decodedIdx, badBody);
    if (archiveId(rec) !== decodedFull.archive_id) throw new Error('archiveId mismatch');
  });

  // Negative controls across all three range decoders
  const decoders: [Uint8Array, (raw: Uint8Array) => unknown][] = [
    [rawFull, raw => decodeFullRange(scope, roster.pubKeys, raw)],
    [rawIdx, raw => decodeCompactIndex(scope, roster.pubKeys, raw)],
    [rawOpen, raw => decodeSelectiveOpening(scope, roster.pubKeys, raw)],
  ];
  for (const [data, dec] of decoders) {
    assert.throws(() => dec(new Uint8Array(0)));
    assert.throws(() => dec(data.subarray(0, data.length - 1)));
    assert.throws(() => dec(concat(data, Uint8Array.of(0))));
    assert.throws(() => dec(concat(utf8('XXXX'), data.subarray(4))));
    assert.throws(() => dec(concat(data.subarray(0, 4), Uint8Array.of(0xff, 0xff, 0xff, 0xff), data.subarray(8))));
    for (const pos of [12, 700, 1000, data.length - 5]) {
      const flipped = Uint8Array.from(data);
      flipped[pos] ^= 1;
      assert.throws(() => dec(flipped));
    }
  }
  // Index cannot be accepted by full decoder
  assert.throws(() => decodeFullRange(scope, roster.pubKeys, rawIdx));

  // QRC1 checkpoint export/import: authority-signed & local-pin modes
  const gid = stateId(scope, genesis);
  const pin = { scope: scopeId(scope), genesis: gid, capacity: 32 };
  const cat1 = catalogExtend(catalogAnchorEmpty(pin), decodedFull.range_id, decodedFull.archive_id);
  const stmt: CheckpointStatementV1 = {
    format: 'qproof-catalog-checkpoint-v1',
    scope: scopeId(scope),
    genesis: gid,
    capacity: 32,
    count: 1,
    catalog: cat1,
    overflow: false,
    head_floor: stateCheckpoint(scope, states[15]),
  };
  const signedCp = exportAuthoritySignedCheckpoint(stmt, seed(123), authority.public_key);
  const importedSigned = importCheckpoint(scope, gid, signedCp, {
    mode: 'authority-key',
    authority_public_key: authority.public_key,
  });
  assert.equal(importedSigned.authentication, 'authority-signed');
  assert.deepEqual(importedSigned.statement, stmt);
  // Wrong authority key rejected
  assert.throws(() =>
    importCheckpoint(scope, gid, signedCp, {
      mode: 'authority-key',
      authority_public_key: roster.pubKeys[0],
    }),
  );
  // Local pin mode
  const pinnedCp = exportLocallyPinnedCheckpoint(stmt);
  const importedPinned = importCheckpoint(scope, gid, pinnedCp.bytes, {
    mode: 'local-pin',
    expected_pin_digest: pinnedCp.pin_digest,
  });
  assert.equal(importedPinned.authentication, 'local-pin');
  assert.deepEqual(importedPinned.statement, stmt);
  assert.throws(() =>
    importCheckpoint(scope, gid, pinnedCp.bytes, {
      mode: 'local-pin',
      expected_pin_digest: '00'.repeat(64),
    }),
  );
});

test('Pure history replay and standing composition preserve separation of standing, approval, and settlement', async () => {
  const roster = makeRoster(131, 132);
  const ownerSk = seed(133);
  const ownerPk = toHex(schnorr.getPublicKey(ownerSk));
  const shadowSeed = seed(134);
  const shadow = shadowIdentity(shadowSeed);
  const policy: ContractPolicy = {
    format: 'qproof-taproot-consent-v1',
    relation: 'internal',
    threshold: 1,
    participants: [{ id: 'aa'.repeat(32), key: ownerPk, role: 'owner' }],
    path: [],
    application_digest: 'bb'.repeat(64),
  };
  const agreement = makeSetupAgreement({
    salt: '12'.repeat(32),
    genesis: GENESIS.signet,
    nonce: '34'.repeat(32),
    internal: ownerPk,
    root: '56'.repeat(32),
    shadow_key: shadow.public_key,
    policy,
    value_sats: 100_000,
  });
  const consents = [{ key: ownerPk, signature: toHex(schnorr.sign(consentDigest(agreement), ownerSk)) }];
  const acceptance = shadowSign(shadowSeed, acceptanceMessage(agreement, consents), ACCEPT_CONTEXT);
  const adj = deriveTaprootAdjunct(agreement.setup_hex);
  const tx = new bitcoin.Transaction();
  tx.addInput(new Uint8Array(32).fill(9), 0);
  tx.addOutput(fromHex(adj.script_pubkey), 100_000n);
  const txid = tx.getId();
  const txHex = tx.toHex();
  const chain = new FakeChain();
  chain.mine();
  const { verifySetupConsent } = await import('../src/taproot/consent');
  const { verifyPinnedTaprootFunding } = await import('../src/taproot/adjunct');
  const setupDigest = verifySetupConsent(agreement, { consents, acceptance }, shadow.public_key);
  const setupProof = chain.stamp(setupDigest);
  const setup_by = chain.mine(5);
  const enrollment: Enrollment = {
    ...agreement,
    txid,
    vout: 0,
    setup_by,
    funding_sha256: sha256Hex(fromHex(txHex)),
  };
  chain.addTx(tx);
  chain.mine();
  const fundingStatement = expectedTaprootFunding(
    { setup_hex: agreement.setup_hex, network_genesis: GENESIS.signet, txid, vout: 0 },
    txHex,
  );
  const fundingEvidence: TaprootFundingEvidence = {
    statement: fundingStatement,
    shadow_key: shadow.public_key,
    signature: shadowSign(shadowSeed, fundingStatement, TAPROOT_FUNDING_CONTEXT),
    control_block: adj.control_block,
  };
  const checkedFund = verifyPinnedTaprootFunding(
    fundingEvidence,
    { setup_hex: agreement.setup_hex, network_genesis: GENESIS.signet, txid, vout: 0 },
    txHex,
  );
  if (!checkedFund.ok) throw new Error(checkedFund.reason);
  const fundingProof = chain.stamp(checkedFund.stamp_digest);
  const tip = chain.mine(6);
  const verPolicy = { ...defaultPolicy('signet'), cutoffHeight: tip };
  const standing = await verifyContractStanding(
    { txid, vout: 0 },
    [enrollment],
    {
      consent: { consents, acceptance },
      funding: fundingEvidence,
      setup_proof: await setupProof,
      funding_proof: await fundingProof,
    },
    chain,
    verPolicy,
  );
  assert.equal(standing.status, 'contract-standing');

  // Bind lifecycle scope to the exact standing verdict
  const scope: ContractScope = {
    network: GENESIS.signet,
    contract: adj.setup_fingerprint.slice(0, 64),
    funding_txid: txid,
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
    application: dualJson('app', 'step-1'),
    alloc: [45_000, 54_000],
    fee: 1000,
  };
  const s1Fork: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'amend',
    application: dualJson('app', 'step-1-fork'),
    alloc: [40_000, 59_000],
    fee: 1000,
  };
  const floor0 = stateCheckpoint(scope, genesis);
  const validLifecycle = inspectHistory(scope, genesis, [[s1]], floor0, floor0);
  const goodComposite = evaluateContractWithStanding(scope, GENESIS, standing, validLifecycle);
  assert.equal(goodComposite.scope_matches_standing, true);
  assert.equal(goodComposite.entitlement_recognized, true);
  assert.equal(goodComposite.settlement, 'not-evaluated');

  // When standing is unrecognized, entitlement is false, yet lifecycle conflict remains reported!
  const conflictLifecycle = inspectHistory(scope, genesis, [[s1], [s1Fork]], floor0, floor0);
  assert.equal(conflictLifecycle.status, 'conflict');
  const lostStandingComposite = evaluateContractWithStanding(
    scope,
    GENESIS,
    { status: 'unrecognized', reason: 'chain' },
    conflictLifecycle,
  );
  assert.equal(lostStandingComposite.entitlement_recognized, false);
  assert.equal(lostStandingComposite.lifecycle.status, 'conflict');
  assert.equal(lostStandingComposite.settlement, 'not-evaluated');
});

test(
  'Bidirectional Python/OpenSSL <-> TypeScript exact byte, commitment, and SLH-DSA signature interoperability',
  { skip: process.env.QPROOF_TAPROOT_OPENSSL !== '1' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'qproof-contracts-interop-'));
    const simDir = resolve(process.cwd(), 'sim');
    try {
      // 1. Python + OpenSSL generates ephemeral SLH keys, builds QRF2/QRI2/QRO2, and emits exact hashes + bytes.
      const pyScript = `
import json, pathlib, sys
sys.path.insert(0, sys.argv[1])
from contract_batch_reference import enc, dual, keyid, scope_id, state_id, ssl
from contract_range_reference import CONTEXT, manifest, proof, full_bytes, index_bytes, opening_bytes
from contract_range_archive import range_id, archive_id, anchor0, extend, decode_full, decode_index, decode_open

out = pathlib.Path(sys.argv[2])
mode = sys.argv[3]
if mode == 'emit':
    def gen(i):
        k = out / f'py-{i}.pem'
        ssl('genpkey', '-algorithm', 'SLH-DSA-SHA2-128f', '-out', k)
        der = ssl('pkey', '-in', k, '-pubout', '-outform', 'DER')
        return keyid(der), der, k
    keys = sorted(gen(0) for _ in [0]) # placeholder
    keys = sorted([gen(0), gen(1)])
    ders = [k[1] for k in keys]
    p = {'network':'11'*32,'contract':'22'*32,'funding_txid':'33'*32,'vout':0,'policy':'44'*64,'total':100000,'roster':[k[0] for k in keys]}
    g = {'seq':0,'prev':'','kind':'genesis','application':'55'*64,'alloc':[50000,49000],'fee':1000}
    states = []
    prior = g
    for i in range(1, 5):
        s = {'seq':i,'prev':state_id(p,prior),'kind':'final' if i==4 else 'amend','application':dual('interop',i),'alloc':[50000-i*100,49000+i*100],'fee':1000}
        states.append(s); prior = s
    m = manifest(p, g, states)
    (out / 'msg').write_bytes(enc(m))
    votes = [ssl('pkeyutl','-sign','-rawin','-inkey',k[2],'-in',out/'msg','-pkeyopt','context-string:'+CONTEXT) for k in keys]
    ids = [state_id(p, s) for s in states]
    fb = full_bytes(m, votes, g, states)
    ib = index_bytes(m, votes, ids, states[-1])
    op = opening_bytes((m, votes, 2, ids[1], proof(m, ids, 1)))
    (out / 'py.qrf2').write_bytes(fb)
    (out / 'py.qri2').write_bytes(ib)
    (out / 'py.qro2').write_bytes(op)
    pin = {'scope': scope_id(p), 'genesis': state_id(p, g), 'capacity': 32}
    print(json.dumps({
        'ders_hex': [d.hex() for d in ders],
        'scope': p,
        'genesis': g,
        'states': states,
        'manifest': m,
        'scope_id': scope_id(p),
        'genesis_id': state_id(p, g),
        'state_ids': ids,
        'range_id': range_id(m),
        'archive_id': archive_id(fb),
        'anchor0': anchor0(pin),
        'cat1': extend(anchor0(pin), range_id(m), archive_id(fb)),
    }))
elif mode == 'verify_ts':
    meta = json.loads((out / 'ts-meta.json').read_text())
    p = meta['scope']
    ders = [bytes.fromhex(h) for h in meta['ders_hex']]
    fb = (out / 'ts.qrf2').read_bytes()
    ib = (out / 'ts.qri2').read_bytes()
    op = (out / 'ts.qro2').read_bytes()
    rf = decode_full(p, ders, fb)
    ri = decode_index(p, ders, ib)
    ro = decode_open(p, ders, op)
    assert range_id(rf[0]) == meta['range_id']
    assert archive_id(fb) == meta['archive_id']
    assert ri[0] == rf[0]
    assert ro[2] == 2
    print('PY_VERIFY_TS_OK')
`;
      writeFileSync(join(dir, 'bridge.py'), pyScript, 'utf8');
      const pyBin = process.platform === 'win32' ? 'python' : 'python3';
      const emitted = JSON.parse(execFileSync(pyBin, [join(dir, 'bridge.py'), simDir, dir, 'emit'], { encoding: 'utf8', timeout: 60_000 }));
      const pyDers: [Uint8Array, Uint8Array] = [fromHex(emitted.ders_hex[0]), fromHex(emitted.ders_hex[1])];
      const pyScope: ContractScope = emitted.scope;
      const pyGenesis: ContractState = emitted.genesis;
      const pyStates: ContractState[] = emitted.states;

      // Verify exact byte-for-byte hash & manifest equality in TypeScript
      assert.equal(scopeId(pyScope), emitted.scope_id);
      assert.equal(stateId(pyScope, pyGenesis), emitted.genesis_id);
      assert.deepEqual(pyStates.map(s => stateId(pyScope, s)), emitted.state_ids);
      const tsManifest = rangeManifestV2(pyScope, pyGenesis, pyStates);
      assert.equal(canonical(tsManifest), canonical(emitted.manifest));
      assert.equal(rangeId(tsManifest), emitted.range_id);

      // Decode & cryptographically verify Python/OpenSSL-signed QRF2, QRI2, QRO2 in TypeScript!
      const pyQrf2 = new Uint8Array(readFileSync(join(dir, 'py.qrf2')));
      const pyQri2 = new Uint8Array(readFileSync(join(dir, 'py.qri2')));
      const pyQro2 = new Uint8Array(readFileSync(join(dir, 'py.qro2')));
      const decFull = decodeFullRange(pyScope, pyDers, pyQrf2);
      const decIdx = decodeCompactIndex(pyScope, pyDers, pyQri2);
      const decOpen = decodeSelectiveOpening(pyScope, pyDers, pyQro2);
      assert.equal(decFull.archive_id, emitted.archive_id);
      assert.equal(decIdx.range_id, emitted.range_id);
      assert.equal(decOpen.seq, 2);
      assert.equal(decOpen.state_id, emitted.state_ids[1]);
      // Exact re-encoding matches Python bytes bit-for-bit!
      assert.equal(bytesEqual(encodeFullRange(decFull.manifest, decFull.signatures, decFull.prior, decFull.states), pyQrf2), true);
      assert.equal(bytesEqual(compactIndexFromFull(pyScope, decFull), pyQri2), true);
      assert.equal(bytesEqual(encodeSelectiveOpening(decOpen), pyQro2), true);
      // Catalog commitment matches bit-for-bit!
      const a0 = catalogAnchorEmpty({ scope: emitted.scope_id, genesis: emitted.genesis_id, capacity: 32 });
      assert.equal(a0, emitted.anchor0);
      assert.equal(catalogExtend(a0, decFull.range_id, decFull.archive_id), emitted.cat1);

      // 2. Reverse direction: TypeScript signs QRF2, QRI2, QRO2 with @noble/post-quantum SLH-DSA;
      // Python/OpenSSL independently decodes and verifies all three!
      const tsRoster = makeRoster(141, 142);
      const tsFix = makeFixture(tsRoster);
      const tsStates: ContractState[] = [];
      let prev = tsFix.genesis;
      for (let i = 1; i <= 4; i++) {
        prev = tsFix.nextState(prev, 'ts-to-py-' + i, i === 4 ? 'final' : 'amend');
        tsStates.push(prev);
      }
      const m = rangeManifestV2(tsFix.scope, tsFix.genesis, tsStates);
      const v = signRosterMessageRaw(tsRoster.seeds, m, STATE_RANGE_CONTEXT);
      const tsIds = tsStates.map(s => stateId(tsFix.scope, s));
      const tsQrf2 = encodeFullRange(m, v, tsFix.genesis, tsStates);
      const tsQri2 = encodeCompactIndex(m, v, tsIds, tsStates[3]);
      const tsQro2 = encodeSelectiveOpening({
        manifest: m,
        signatures: v,
        seq: 2,
        state_id: tsIds[1],
        path: buildRangeProof(m, tsIds, 1),
      });
      writeFileSync(join(dir, 'ts.qrf2'), tsQrf2);
      writeFileSync(join(dir, 'ts.qri2'), tsQri2);
      writeFileSync(join(dir, 'ts.qro2'), tsQro2);
      writeFileSync(
        join(dir, 'ts-meta.json'),
        JSON.stringify({
          scope: tsFix.scope,
          ders_hex: tsRoster.pubKeys.map(pk => toHex(decode64url(pk))),
          range_id: rangeId(m),
          archive_id: archiveId(tsQrf2),
        }),
        'utf8',
      );
      const pyVerOut = execFileSync(pyBin, [join(dir, 'bridge.py'), simDir, dir, 'verify_ts'], { encoding: 'utf8', timeout: 60_000 });
      assert.match(pyVerOut, /PY_VERIFY_TS_OK/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
