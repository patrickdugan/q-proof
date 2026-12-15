import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shadowIdentity } from '../src/shadow-key';
import { seed } from './fixtures';
import {
  assessQuorumSafety,
  buildRolloverStatement,
  channelSnapshotV2Digest,
  dualJson,
  evaluateChannelSnapshotV2,
  inspectHistory,
  inspectHistoryV3,
  rangeManifestV3,
  ROLLOVER_IN_CONTEXT,
  ROLLOVER_OUT_CONTEXT,
  signQuorumVotesB64,
  stateCheckpoint,
  stateId,
  stateIdV3,
  STATE_RANGE_V3_CONTEXT,
  verifyContractRollover,
  verifyFullRangeV3,
  type CommitmentChannelSnapshotV2,
  type ContractScope,
  type ContractState,
  type ThresholdContractScopeV3,
  type ThresholdContractStateV3,
} from '../src/contracts';

function makeThresholdRoster(seedTags: number[]) {
  const members = seedTags
    .map(t => {
      const sk = seed(t);
      return { seed: sk, id: shadowIdentity(sk) };
    })
    .sort((a, b) => (a.id.key_id < b.id.key_id ? -1 : 1));
  return {
    seeds: members.map(m => m.seed),
    pubKeys: members.map(m => m.id.public_key),
    keyIds: members.map(m => m.id.key_id),
  };
}

test('v3 k-of-n threshold lifecycle (3-of-4 BFT quorum): signing, verification, conflicts, and safety bounds', () => {
  // Combinatorial quorum safety assessment matching Lean theorems (quorumHonestIntersection / quorumObstruction)
  const q43 = assessQuorumSafety(4, 3);
  assert.equal(q43.max_equivocators_for_uniqueness, 1);
  assert.equal(q43.max_absent_for_liveness, 1);
  assert.equal(q43.bft_safe_for_f(1), true);
  assert.equal(q43.bft_safe_for_f(2), false);

  const q32 = assessQuorumSafety(3, 2);
  assert.equal(q32.max_equivocators_for_uniqueness, 0);
  assert.equal(q32.bft_safe_for_f(1), false);

  const q75 = assessQuorumSafety(7, 5);
  assert.equal(q75.max_equivocators_for_uniqueness, 2);
  assert.equal(q75.bft_safe_for_f(2), true);

  const roster4 = makeThresholdRoster([501, 502, 503, 504]);
  const scope: ThresholdContractScopeV3 = {
    format: 'qproof-state-scope-v3',
    network: '11'.repeat(32),
    contract: '22'.repeat(32),
    funding_txid: '33'.repeat(32),
    vout: 0,
    policy: '44'.repeat(64),
    total: 400_000,
    roster: roster4.keyIds,
    threshold: 3,
  };
  const genesis: ThresholdContractStateV3 = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '55'.repeat(64),
    alloc: [100_000, 100_000, 100_000, 99_000],
    fee: 1000,
  };
  const s1: ThresholdContractStateV3 = {
    seq: 1,
    prev: stateIdV3(scope, genesis),
    kind: 'amend',
    application: dualJson('v3', 'step-1'),
    alloc: [110_000, 90_000, 100_000, 99_000],
    fee: 1000,
  };
  const s2: ThresholdContractStateV3 = {
    seq: 2,
    prev: stateIdV3(scope, s1),
    kind: 'final',
    application: dualJson('v3', 'step-2'),
    alloc: [120_000, 80_000, 105_000, 94_000],
    fee: 1000,
  };

  const manifest = rangeManifestV3(scope, genesis, [s1, s2]);
  // Any 3 of the 4 members satisfy the threshold (member 1 absent -> members 0, 2, 3 sign)
  const votes023 = signQuorumVotesB64(roster4.seeds, [0, 2, 3], manifest, STATE_RANGE_V3_CONTEXT);
  assert.equal(verifyFullRangeV3(scope, genesis, [s1, s2], manifest, roster4.pubKeys, votes023), true);

  // Only 2 votes rejected (< threshold 3)
  assert.equal(verifyFullRangeV3(scope, genesis, [s1, s2], manifest, roster4.pubKeys, votes023.slice(0, 2)), false);
  // Duplicate member index rejected even if length is 3
  assert.equal(
    verifyFullRangeV3(scope, genesis, [s1, s2], manifest, roster4.pubKeys, [votes023[0], votes023[0], votes023[1]]),
    false,
  );
  // Out-of-order member indices rejected
  assert.equal(
    verifyFullRangeV3(scope, genesis, [s1, s2], manifest, roster4.pubKeys, [votes023[2], votes023[0], votes023[1]]),
    false,
  );
  // Wrong context rejected
  const wrongCtx = signQuorumVotesB64(roster4.seeds, [0, 2, 3], manifest, 'QPROOF/STATE-RANGE/v2');
  assert.equal(verifyFullRangeV3(scope, genesis, [s1, s2], manifest, roster4.pubKeys, wrongCtx), false);

  // Pure replay verifies terminal intent & detects conflict across overlapping ranges
  const rep = inspectHistoryV3(scope, genesis, [[s1], [s1, s2]]);
  assert.equal(rep.status, 'terminal-intent');
  if (rep.status === 'terminal-intent') {
    assert.deepEqual(rep.allocation, [120_000, 80_000, 105_000, 94_000]);
    assert.equal(rep.approved_states, 2);
  }
  const s2Fork: ThresholdContractStateV3 = { ...s2, application: dualJson('v3', 'fork') };
  assert.equal(inspectHistoryV3(scope, genesis, [[s1, s2], [s2Fork]]).status, 'conflict');
});

test('Successor-outpoint rollover & dual-quorum roster rotation (2-of-2 -> 3-of-4 with top-up and fee)', () => {
  const oldRoster = makeThresholdRoster([511, 512]);
  const newRoster = makeThresholdRoster([511, 513, 514, 515]);

  const oldScope: ThresholdContractScopeV3 = {
    format: 'qproof-state-scope-v3',
    network: '11'.repeat(32),
    contract: 'aa'.repeat(32),
    funding_txid: '22'.repeat(32),
    vout: 0,
    policy: '44'.repeat(64),
    total: 200_000,
    roster: oldRoster.keyIds,
    threshold: 2,
  };
  const oldGenesis: ThresholdContractStateV3 = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '55'.repeat(64),
    alloc: [100_000, 99_000],
    fee: 1000,
  };
  const oldAmend: ThresholdContractStateV3 = {
    seq: 1,
    prev: stateIdV3(oldScope, oldGenesis),
    kind: 'amend',
    application: dualJson('roll', 'mid'),
    alloc: [120_000, 79_000],
    fee: 1000,
  };
  const oldFinal: ThresholdContractStateV3 = {
    seq: 2,
    prev: stateIdV3(oldScope, oldAmend),
    kind: 'final',
    application: dualJson('roll', 'close-for-rollover'),
    alloc: [120_000, 79_000],
    fee: 1000,
  };

  // New scope: distinct outpoint, rotated 3-of-4 roster, topup=+150,000, exit=48,000, fee=2,000 => new_total = 300,000
  const newScope: ThresholdContractScopeV3 = {
    format: 'qproof-state-scope-v3',
    network: '11'.repeat(32),
    contract: 'bb'.repeat(32),
    funding_txid: '99'.repeat(32),
    vout: 1,
    policy: '66'.repeat(64),
    total: 300_000,
    roster: newRoster.keyIds,
    threshold: 3,
  };
  const newGenesis: ThresholdContractStateV3 = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '77'.repeat(64),
    alloc: [100_000, 100_000, 50_000, 48_000],
    fee: 2000,
  };

  const stmt = buildRolloverStatement({
    oldScope,
    oldFinalState: oldFinal,
    newScope,
    newGenesisState: newGenesis,
    topupSats: 150_000,
    exitSats: 48_000,
    rolloverFeeSats: 2_000,
  });
  const outVotes = signQuorumVotesB64(oldRoster.seeds, [0, 1], stmt, ROLLOVER_OUT_CONTEXT);
  const inVotes = signQuorumVotesB64(newRoster.seeds, [0, 1, 3], stmt, ROLLOVER_IN_CONTEXT);

  const ok = verifyContractRollover(
    oldScope,
    oldFinal,
    oldRoster.pubKeys,
    newScope,
    newGenesis,
    newRoster.pubKeys,
    { statement: stmt, outgoing_votes: outVotes, incoming_votes: inVotes },
  );
  assert.equal(ok.status, 'rollover-authenticated');
  if (ok.status === 'rollover-authenticated') {
    assert.equal(ok.roster_rotated, true);
    assert.equal(ok.outpoint_changed, true);
    assert.equal(ok.settlement, 'not-evaluated');
  }

  // Negative controls:
  // 1) Non-final outgoing state refused
  assert.equal(
    verifyContractRollover(oldScope, oldAmend, oldRoster.pubKeys, newScope, newGenesis, newRoster.pubKeys, {
      statement: stmt,
      outgoing_votes: outVotes,
      incoming_votes: inVotes,
    }).status,
    'rejected',
  );
  // 2) Cross-context swap (OUT signatures presented as IN, or IN as OUT) refused
  const sameScopeNewOut: ThresholdContractScopeV3 = { ...oldScope, funding_txid: '88'.repeat(32) };
  const sameStmt = buildRolloverStatement({
    oldScope,
    oldFinalState: oldFinal,
    newScope: sameScopeNewOut,
    newGenesisState: oldGenesis,
  });
  const outOnly = signQuorumVotesB64(oldRoster.seeds, [0, 1], sameStmt, ROLLOVER_OUT_CONTEXT);
  assert.equal(
    verifyContractRollover(oldScope, oldFinal, oldRoster.pubKeys, sameScopeNewOut, oldGenesis, oldRoster.pubKeys, {
      statement: sameStmt,
      outgoing_votes: outOnly,
      incoming_votes: outOnly, // wrong context for incoming!
    }).status,
    'rejected',
  );
  // 3) Conservation mismatch refused
  assert.throws(() =>
    buildRolloverStatement({
      oldScope,
      oldFinalState: oldFinal,
      newScope,
      newGenesisState: newGenesis,
      topupSats: 150_001,
      exitSats: 48_000,
      rolloverFeeSats: 2_000,
    }),
  );
  // 4) Same funding outpoint refused
  assert.throws(() =>
    buildRolloverStatement({
      oldScope,
      oldFinalState: oldFinal,
      newScope: { ...newScope, funding_txid: oldScope.funding_txid, vout: oldScope.vout },
      newGenesisState: newGenesis,
      topupSats: 150_000,
      exitSats: 48_000,
      rolloverFeeSats: 2_000,
    }),
  );
});

test('Commitment-bound HTLC-aware channel snapshot v2 preserves off-chain checkpoint boundary', () => {
  const roster = makeThresholdRoster([521, 522]);
  const scope: ContractScope = {
    network: '11'.repeat(32),
    contract: 'aa'.repeat(32),
    funding_txid: 'bb'.repeat(32),
    vout: 0,
    policy: 'cc'.repeat(64),
    total: 500_000,
    roster: [roster.keyIds[0], roster.keyIds[1]],
  };
  const genesis: ContractState = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '00'.repeat(64),
    alloc: [250_000, 248_000],
    fee: 2000,
  };
  const snapV2: CommitmentChannelSnapshotV2 = {
    format: 'qproof-channel-snapshot-v2',
    network: scope.network,
    channel_id: scope.contract,
    snapshot_seq: 1,
    commitment_number: 42,
    commitment_txid: '77'.repeat(32),
    party_ids: ['10'.repeat(32), '20'.repeat(32)],
    to_local_sats: 200_000,
    to_remote_sats: 223_000,
    fee_reserve: 2000,
    pending_htlcs: [
      { htlc_id: 1, direction: 'offered', payment_hash: 'a1'.repeat(32), amount_sats: 50_000, cltv_expiry: 900_100 },
      { htlc_id: 2, direction: 'received', payment_hash: 'b2'.repeat(32), amount_sats: 25_000, cltv_expiry: 900_144 },
    ],
    terms_digest: 'dd'.repeat(64),
  };
  // Party 0 committed + offered = 250_000; Party 1 committed + received = 248_000; fee = 2_000; total = 500_000
  const s1: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'amend',
    application: channelSnapshotV2Digest(snapV2),
    alloc: [250_000, 248_000],
    fee: 2000,
  };
  const floor0 = stateCheckpoint(scope, genesis);
  const lc = inspectHistory(scope, genesis, [[s1]], floor0, floor0);
  const res = evaluateChannelSnapshotV2(scope, snapV2, lc, s1);
  assert.equal(res.status, 'commitment-snapshot-authenticated');
  assert.equal(res.lightning_protocol_scope, 'commitment-bound-htlc-snapshot-only');
  assert.equal(res.lightning_enforcement, 'off-chain-checkpoint-only');
  assert.equal(res.settlement, 'not-evaluated');
  if (res.status === 'commitment-snapshot-authenticated') {
    assert.equal(res.pending_htlc_count, 2);
    assert.equal(res.pending_htlc_total_sats, 75_000);
    assert.equal(res.commitment_txid, '77'.repeat(32));
  }

  // Unsorted HTLC IDs rejected
  assert.equal(
    evaluateChannelSnapshotV2(scope, { ...snapV2, pending_htlcs: [...snapV2.pending_htlcs].reverse() }, lc, s1).status,
    'rejected',
  );
  // Conservation violation rejected
  assert.equal(
    evaluateChannelSnapshotV2(scope, { ...snapV2, to_local_sats: 200_001 }, lc, s1).status,
    'rejected',
  );
});
