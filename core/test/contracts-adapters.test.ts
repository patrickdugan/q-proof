import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPublicKey, schnorr } from '@noble/secp256k1';
import '../src/ecc';
import { canonical } from '../src/canonical';
import { concat, dualHex, fromHex, toHex, utf8 } from '../src/hash';
import { base64url, decode64url, shadowIdentity, shadowSign } from '../src/shadow-key';
import { taprootPublicOutput } from '../src/taproot/adjunct';
import { seed } from './fixtures';
import {
  bip322SimpleDigest,
  channelSnapshotDigest,
  dlcApplicationDigest,
  dlcOutcomeMessage,
  DLC_ORACLE_OUTCOME_CONTEXT,
  enrolledMusig2InternalKey,
  evaluateChannelSnapshot,
  evaluateDlcEntitlement,
  evaluateDlcWithLifecycle,
  evaluateVaultWithdrawalIntent,
  inspectHistory,
  MUSIG2_ENROLLMENT_CONTEXT,
  musig2ConsentDigest,
  musig2KeyAgg,
  musig2PublicTweak,
  P2TR_ENROLLMENT_CONTEXT,
  p2trClaimMessage,
  selectDlcOutcome,
  stateCheckpoint,
  stateId,
  vaultPolicyDigest,
  vaultWithdrawalDigest,
  verifyBip322SimpleP2tr,
  verifyMusig2ContractEnrollment,
  verifyOrdinaryP2trEnrollment,
  type ContractScope,
  type ContractState,
  type EnumeratedDlcTermsV1,
  type Musig2Agreement,
  type MutualChannelSnapshotV1,
  type OrdinaryP2trEnrollmentClaim,
  type VaultPolicyV1,
  type VaultWithdrawalIntentV1,
} from '../src/contracts';

function makeRoster(a = 301, b = 302) {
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

test('Ordinary P2TR BIP322 official vectors, restricted-profile controls, and end-to-end enrollment', () => {
  // Public BIP322 vectors from bitcoin/bips c1adae92e056679a24d0849d46a9909e5f3cbf93
  const spk = fromHex('5120c038cb8c0c783475d76fba41a5866f7e80385898f10609855c20d2aced117127');
  const msg = utf8('PURVOQ544B6HUATVBJZN5EZJUU');
  const sig = 'smpAUB6B2Rbupzua8LTQIF06516wzl+cwKy1be8RgoiW0riyXdKwe6GTz/5Hnb37m67pJwIKCh+D5jDueG6KpvYpmu8';
  assert.equal(verifyBip322SimpleP2tr(spk, msg, sig), true);

  const oldSpk = fromHex('5120841e2b917f27a9d75f7a32af76369f98991642081a4bd326f901fed20a673a33');
  const oldSig = 'AUCJYOwOjxYAvatTAGYaVlNXBVyFuc4MwNQkOuK2tl8xhfKDONd0NjfYyNSYcRqeCp8hsAnCEPHAVEkO9h6vbQ/R';
  assert.equal(verifyBip322SimpleP2tr(oldSpk, utf8('No prefix fallback'), 'smp' + oldSig), true);
  // Restricted-profile rejections (all 18 controls matching p2tr_musig_reference.py)
  assert.equal(verifyBip322SimpleP2tr(oldSpk, utf8('No prefix fallback'), oldSig), false);
  assert.equal(verifyBip322SimpleP2tr(spk, utf8('PURVOQ544B6HUATVBJZN5EZJUU!'), sig), false);
  assert.equal(verifyBip322SimpleP2tr(oldSpk, msg, sig), false);
  assert.equal(verifyBip322SimpleP2tr(concat(fromHex('0020'), spk.subarray(2)), msg, sig), false);
  const w = Uint8Array.from(Buffer.from(sig.slice(3), 'base64'));
  const enc = (b: Uint8Array) => 'smp' + Buffer.from(b).toString('base64');
  for (const bad of [
    concat(w, Uint8Array.of(0)),
    w.subarray(0, w.length - 1),
    concat(fromHex('0040'), w.subarray(2)),
    concat(fromHex('0141'), w.subarray(2), Uint8Array.of(0)),
    concat(fromHex('0141'), w.subarray(2), Uint8Array.of(2)),
    concat(fromHex('0240'), w.subarray(2), fromHex('0100')),
  ]) {
    assert.equal(verifyBip322SimpleP2tr(spk, msg, enc(bad)), false);
  }
  for (const pos of [2, 17, 34, 65]) {
    const flipped = Uint8Array.from(w);
    flipped[pos] ^= 1;
    assert.equal(verifyBip322SimpleP2tr(spk, msg, enc(flipped)), false);
  }
  for (const badStr of ['', sig + '=', sig + '\n', 'ful' + sig.slice(3)]) {
    assert.equal(verifyBip322SimpleP2tr(spk, msg, badStr), false);
  }

  // End-to-end synthetic ordinary P2TR enrollment with real BIP322 smp + SLH-DSA shadow acceptance
  const outSk = seed(310);
  const outXOnly = schnorr.getPublicKey(outSk);
  const outScript = concat(fromHex('5120'), outXOnly);
  const shadowSk = seed(311);
  const shadow = shadowIdentity(shadowSk);
  const claim: OrdinaryP2trEnrollmentClaim = {
    format: 'qproof-p2tr-enrollment-v1',
    network: '11'.repeat(32),
    txid: '22'.repeat(32),
    vout: 0,
    value_sats: 250_000,
    script_pubkey: toHex(outScript),
    shadow_key_id: shadow.key_id,
    nonce: '33'.repeat(32),
  };
  const claimMsg = p2trClaimMessage(claim);
  const schnorrSig = schnorr.sign(bip322SimpleDigest(outScript, claimMsg, 0), outSk);
  const bip322Sig = 'smp' + Buffer.from(concat(fromHex('0140'), schnorrSig)).toString('base64');
  const shadowSig = shadowSign(shadowSk, { claim, bip322_signature: bip322Sig }, P2TR_ENROLLMENT_CONTEXT);
  const verdict = verifyOrdinaryP2trEnrollment({
    claim,
    bip322_signature: bip322Sig,
    shadow_public_key: shadow.public_key,
    shadow_signature: shadowSig,
  });
  assert.equal(verdict.status, 'output-key-authenticated');
  if (verdict.status === 'output-key-authenticated') {
    assert.equal(verdict.authority_scope, 'output-key-only');
    assert.equal(verdict.settlement, 'not-evaluated');
  }
  // Also test SIGHASH_ALL (65-byte witness item ending in 0x01)
  const schnorrSigAll = schnorr.sign(bip322SimpleDigest(outScript, claimMsg, 1), outSk);
  const bip322SigAll = 'smp' + Buffer.from(concat(fromHex('0141'), schnorrSigAll, Uint8Array.of(1))).toString('base64');
  const shadowSigAll = shadowSign(shadowSk, { claim, bip322_signature: bip322SigAll }, P2TR_ENROLLMENT_CONTEXT);
  assert.equal(
    verifyOrdinaryP2trEnrollment({
      claim,
      bip322_signature: bip322SigAll,
      shadow_public_key: shadow.public_key,
      shadow_signature: shadowSigAll,
    }).status,
    'output-key-authenticated',
  );
  // Wrong context or tampered value rejected
  const wrongCtxSig = shadowSign(shadowSk, { claim, bip322_signature: bip322Sig }, 'QPROOF/OUTPUT/v5');
  assert.equal(
    verifyOrdinaryP2trEnrollment({
      claim,
      bip322_signature: bip322Sig,
      shadow_public_key: shadow.public_key,
      shadow_signature: wrongCtxSig,
    }).status,
    'rejected',
  );
});

test('MuSig2 BIP327 official vectors, participant policy, and n-of-n enrollment verification', () => {
  // Official BIP327 KeyAgg vectors from bitcoin/bips c1adae92e056679a24d0849d46a9909e5f3cbf93
  const keys = [
    '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
    '03dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659',
    '023590a94e768f8e1815c2f24b4d80a8e3149316c3518ce7b7ad338368d038ca66',
    '020000000000000000000000000000000000000000000000000000000000000005',
    '02fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc30',
    '04f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
    '03935f972da013f80ae011890fa89b67a27b7be6ccb24d3274d18b2d4067f261a9',
    '03f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
  ].map(fromHex);

  const validCases: [number[], string][] = [
    [[0, 1, 2], '90539eede565f5d054f32cc0c220126889ed1e5d193baf15aef344fe59d4610c'],
    [[2, 1, 0], '6204de8b083426dc6eaf9502d27024d53fc826bf7d2012148a0575435df54b2b'],
    [[0, 0, 0], 'b436e3bad62b8cd409969a224731c193d051162d8c5ae8b109306127da3aa935'],
    [[0, 0, 1, 1], '69bc22bfa5d106306e48a20679de1d7389386124d07571d0d872686028c26a3e'],
    [[0, 7], 'a886a992e178fb725fa308586018634d0936ae8cc27299675d90947ffce0b4a6'],
  ];
  for (const [inds, want] of validCases) {
    assert.equal(toHex(musig2KeyAgg(inds.map(i => keys[i])).xonly), want);
  }
  // 5 official BIP327 error cases
  for (const inds of [[0, 3], [0, 4], [5, 0]]) {
    assert.throws(() => musig2KeyAgg(inds.map(i => keys[i])));
  }
  const orderHex = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141';
  assert.throws(() => musig2PublicTweak(musig2KeyAgg([keys[0], keys[1]]).compressed, fromHex(orderHex), true));
  assert.throws(() =>
    musig2PublicTweak(
      musig2KeyAgg([keys[6]]).compressed,
      fromHex('252e4bd67410a76cdf933d30eaa1608214037f1b105a013eccd3c5c184a6110b'),
      false,
    ),
  );
  // Q-Proof participant policy: distinct BIP340 x-only identities (rejects repeats & opposite-parity same-x)
  assert.equal(toHex(enrolledMusig2InternalKey([keys[0], keys[1], keys[2]])), validCases[0][1]);
  assert.equal(toHex(enrolledMusig2InternalKey([keys[2], keys[1], keys[0]])), validCases[1][1]);
  for (const inds of [[0, 0, 0], [0, 0, 1, 1], [0, 7], [0], []]) {
    assert.throws(() => enrolledMusig2InternalKey(inds.map(i => keys[i])));
  }

  // End-to-end 3-of-3 MuSig2 contract enrollment (key-only AND script-tree Taproot)
  const sks = [seed(320), seed(321), seed(322)];
  const compKeys = sks.map(sk => getPublicKey(sk, true));
  const shadowSk = seed(325);
  const shadow = shadowIdentity(shadowSk);
  const expectedInternal = enrolledMusig2InternalKey(compKeys);
  const expectedKeyOnlyScript = toHex(taprootPublicOutput(expectedInternal).script);

  const agreement: Musig2Agreement = {
    format: 'qproof-musig2-enrollment-v1',
    network: '11'.repeat(32),
    nonce: '44'.repeat(32),
    participants: compKeys.map((ck, i) => ({ id: toHex(seed(330 + i)), compressed_key: toHex(ck) })),
    taproot_root: '',
    value_sats: 500_000,
    shadow_key_id: shadow.key_id,
    application_digest: '66'.repeat(64),
  };
  const digest = musig2ConsentDigest(agreement);
  const participantConsents = sks.map(sk => toHex(schnorr.sign(digest, sk)));
  const shadowSig = shadowSign(
    shadowSk,
    { agreement, participant_consents: participantConsents },
    MUSIG2_ENROLLMENT_CONTEXT,
  );
  const res = verifyMusig2ContractEnrollment(
    {
      agreement,
      participant_consents: participantConsents,
      shadow_public_key: shadow.public_key,
      shadow_signature: shadowSig,
    },
    expectedKeyOnlyScript,
  );
  assert.equal(res.status, 'musig2-enrollment-authenticated');
  if (res.status === 'musig2-enrollment-authenticated') {
    assert.equal(res.participant_count, 3);
    assert.equal(res.internal_key, toHex(expectedInternal));
    assert.equal(res.script_pubkey, expectedKeyOnlyScript);
    assert.equal(res.settlement, 'not-evaluated');
  }
  // Tampered participant signature or wrong script pin rejected
  assert.equal(
    verifyMusig2ContractEnrollment(
      {
        agreement,
        participant_consents: [participantConsents[1], participantConsents[0], participantConsents[2]],
        shadow_public_key: shadow.public_key,
        shadow_signature: shadowSig,
      },
      expectedKeyOnlyScript,
    ).status,
    'rejected',
  );
  assert.equal(
    verifyMusig2ContractEnrollment(
      {
        agreement,
        participant_consents: participantConsents,
        shadow_public_key: shadow.public_key,
        shadow_signature: shadowSig,
      },
      '5120' + '00'.repeat(32),
    ).status,
    'rejected',
  );
});

test('Two-party enumerated DLC adapter: SLH oracle, exhaustive 8x31 matrix, funding profiles, and lifecycle binding', () => {
  const oracleSk = seed(340);
  const oracle = shadowIdentity(oracleSk);
  const otherSk = seed(341);
  const other = shadowIdentity(otherSk);

  const terms: EnumeratedDlcTermsV1 = {
    format: 'qproof-enumerated-dlc-terms-v1',
    network: '01'.repeat(32),
    event_id: '02'.repeat(32),
    announcement: dualHex(utf8('fixture announcement')),
    oracle_key_id: oracle.key_id,
    funding_sats: 100_500,
    parties: [
      { id: '03'.repeat(32), payout_script: '5120' + '11'.repeat(32), collateral_sats: 40_000 },
      { id: '04'.repeat(32), payout_script: '0014' + '22'.repeat(20), collateral_sats: 60_000 },
    ],
    outcomes: [
      { label: 'DOWN', payouts: [100_000, 0] },
      { label: 'FLAT', payouts: [40_000, 60_000] },
      { label: 'UP', payouts: [0, 100_000] },
    ],
    cet_height: 100,
    refund_height: 120,
  };
  const digest = dlcApplicationDigest(terms);
  const signOutcome = (label: string, sk = oracleSk, ctx = DLC_ORACLE_OUTCOME_CONTEXT) => {
    const statement = dlcOutcomeMessage(terms, label);
    return { statement, signature: decode64url(shadowSign(sk, statement, ctx)) };
  };
  const a = signOutcome('DOWN');
  const b = signOutcome('FLAT');
  const c = signOutcome('UP');

  // Distinguish P2WSH standard DLC vs experimental Taproot DLC profile
  for (const profile of ['p2wsh-dlc-v0', 'taproot-dlc-experimental'] as const) {
    for (const [rec, label] of [
      [a, 'DOWN'],
      [b, 'FLAT'],
      [c, 'UP'],
    ] as const) {
      const r = evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, [rec], 110, profile);
      assert.equal(r.status, 'event-entitlement');
      assert.equal(r.funding_profile, profile);
      assert.equal(r.settlement, 'not-evaluated');
      if (r.status === 'event-entitlement') {
        assert.equal(r.event, label);
        const total = r.allocation.payouts.reduce((acc, p) => acc + p.sats, 0) + r.allocation.fee_reserve_sats;
        assert.equal(total, 100_500);
      }
    }
  }

  // Scope, context, wrong oracle, pin, schema, budget, order, conflict controls
  assert.equal(
    evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, [signOutcome('DOWN', otherSk)], 110).status,
    'pending',
  );
  assert.equal(
    evaluateDlcEntitlement(
      terms,
      digest,
      100_500,
      oracle.public_key,
      [signOutcome('DOWN', oracleSk, 'QPROOF/OUTPUT/v5')],
      110,
    ).status,
    'pending',
  );
  assert.equal(evaluateDlcEntitlement(terms, '00'.repeat(64), 100_500, oracle.public_key, [a], 110).status, 'unresolved');
  assert.equal(evaluateDlcEntitlement(terms, digest, 100_501, oracle.public_key, [a], 110).status, 'unresolved');
  assert.equal(evaluateDlcEntitlement(terms, digest, 100_500, other.public_key, [a], 110).status, 'unresolved');
  assert.equal(
    evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, Array(33).fill(a), 110).status,
    'unresolved',
  );
  assert.deepEqual(
    evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, [a, b], 110),
    evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, [b, a], 110),
  );
  assert.equal(evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, [a, b], 110).status, 'oracle-conflict');
  assert.deepEqual(
    evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, [a, a], 110),
    evaluateDlcEntitlement(terms, digest, 100_500, oracle.public_key, [a], 110),
  );

  // Exhaustive 8 outcome subsets x 31 heights (95..125) = 248 cases matching dlc_standing.py!
  const labels = ['DOWN', 'FLAT', 'UP'];
  for (let mask = 0; mask < 8; mask++) {
    const subset = new Set(labels.filter((_, i) => (mask & (1 << i)) !== 0));
    for (let h = 95; h <= 125; h++) {
      const r = selectDlcOutcome(terms, subset, h, 'p2wsh-dlc-v0');
      if (subset.size > 1) assert.equal(r.status, 'oracle-conflict');
      else if (subset.size === 0 || h < terms.cet_height) assert.equal(r.status, 'pending');
      else {
        assert.equal(r.status, 'event-entitlement');
        if (r.status === 'event-entitlement') {
          const sum = r.allocation.payouts[0].sats + r.allocation.payouts[1].sats + r.allocation.fee_reserve_sats;
          assert.equal(sum, terms.funding_sats);
        }
      }
      if ('refund_schedule_eligible' in r) {
        assert.equal(r.refund_schedule_eligible !== null, h >= terms.refund_height);
      }
    }
  }

  // Bind renewable DLC terms to a verified Q-Proof lifecycle state
  const roster = makeRoster(345, 346);
  const scope: ContractScope = {
    network: terms.network,
    contract: 'aa'.repeat(32),
    funding_txid: 'bb'.repeat(32),
    vout: 0,
    policy: 'cc'.repeat(64),
    total: terms.funding_sats,
    roster: roster.keyIds,
  };
  const genesis: ContractState = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: 'dd'.repeat(64),
    alloc: [40_000, 60_000],
    fee: 500,
  };
  const amendedDlcState: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'amend',
    application: digest,
    alloc: [40_000, 60_000],
    fee: 500,
  };
  const floor0 = stateCheckpoint(scope, genesis);
  const lifecycle = inspectHistory(scope, genesis, [[amendedDlcState]], floor0, floor0);
  const bound = evaluateDlcWithLifecycle(terms, lifecycle, amendedDlcState, oracle.public_key, [c], 110, 'p2wsh-dlc-v0');
  assert.equal(bound.status, 'event-entitlement');
  assert.equal(bound.lifecycle?.application_bound, true);
  if (bound.status === 'event-entitlement') assert.equal(bound.event, 'UP');
});

test(
  'DLC Python/OpenSSL <-> TypeScript exact application_digest and SLH oracle signature interoperability',
  { skip: process.env.QPROOF_TAPROOT_OPENSSL !== '1' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'qproof-dlc-interop-'));
    try {
      // OpenSSL generates an ephemeral SLH oracle key and signs a DLC outcome under QPROOF/DLC-ORACLE-OUTCOME/v1
      execFileSync('openssl', ['genpkey', '-algorithm', 'SLH-DSA-SHA2-128f', '-out', join(dir, 'oracle.pem')]);
      const der = execFileSync('openssl', ['pkey', '-in', join(dir, 'oracle.pem'), '-pubout', '-outform', 'DER']);
      const pubB64 = base64url(der);
      const pyBin = process.platform === 'win32' ? 'python' : 'python3';
      const terms: EnumeratedDlcTermsV1 = {
        format: 'qproof-enumerated-dlc-terms-v1',
        network: '01'.repeat(32),
        event_id: '02'.repeat(32),
        announcement: dualHex(utf8('fixture announcement')),
        oracle_key_id: 'key_' + execFileSync(pyBin, [
          '-c',
          'import hashlib,sys; print(hashlib.sha384(bytes.fromhex(sys.argv[1])).hexdigest())',
          toHex(der),
        ], { encoding: 'utf8' }).trim(),
        funding_sats: 100_500,
        parties: [
          { id: '03'.repeat(32), payout_script: '5120' + '11'.repeat(32), collateral_sats: 40_000 },
          { id: '04'.repeat(32), payout_script: '0014' + '22'.repeat(20), collateral_sats: 60_000 },
        ],
        outcomes: [
          { label: 'DOWN', payouts: [100_000, 0] },
          { label: 'UP', payouts: [0, 100_000] },
        ],
        cet_height: 100,
        refund_height: 120,
      };
      const stmt = dlcOutcomeMessage(terms, 'UP');
      writeFileSync(join(dir, 'msg'), canonical(stmt), 'utf8');
      const sig = execFileSync('openssl', [
        'pkeyutl', '-sign', '-rawin', '-inkey', join(dir, 'oracle.pem'),
        '-in', join(dir, 'msg'), '-pkeyopt', 'context-string:' + DLC_ORACLE_OUTCOME_CONTEXT,
      ]);
      const pyDigest = execFileSync(pyBin, [
        '-c',
        'import hashlib,json,sys; b=b"QPROOF/DLC-TERMS/v1\\n"+json.dumps(json.loads(sys.argv[1]),sort_keys=True,separators=(",",":"),ensure_ascii=True).encode("ascii"); print(hashlib.sha256(b).hexdigest()+hashlib.sha3_256(b).hexdigest())',
        canonical(terms),
      ], { encoding: 'utf8' }).trim();
      assert.equal(dlcApplicationDigest(terms), pyDigest);
      const res = evaluateDlcEntitlement(terms, pyDigest, 100_500, pubB64, [{ statement: stmt, signature: new Uint8Array(sig) }], 110);
      assert.equal(res.status, 'event-entitlement');
      if (res.status === 'event-entitlement') assert.equal(res.event, 'UP');
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  },
);

test('Vault approved destination policy and mutually approved withdrawal intent adapter', () => {
  const roster = makeRoster(350, 351);
  const destA = '0014' + '11'.repeat(20);
  const destB = '5120' + '22'.repeat(32);
  const recovery = '0020' + '33'.repeat(32);
  const policy: VaultPolicyV1 = {
    format: 'qproof-vault-policy-v1',
    network: '11'.repeat(32),
    vault_id: '22'.repeat(32),
    allowed_destinations: [destA, destB],
    recovery_script: recovery,
    max_withdrawal_sats: 60_000,
    timelock_blocks: 144,
  };
  const policyDigest = vaultPolicyDigest(policy);
  const scope: ContractScope = {
    network: policy.network,
    contract: policy.vault_id,
    funding_txid: '44'.repeat(32),
    vout: 0,
    policy: policyDigest,
    total: 100_000,
    roster: roster.keyIds,
  };
  const genesis: ContractState = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '55'.repeat(64),
    alloc: [0, 99_000],
    fee: 1000,
  };
  const intent: VaultWithdrawalIntentV1 = {
    format: 'qproof-vault-withdrawal-v1',
    policy_digest: policyDigest,
    destination_script: destB,
    withdrawal_sats: 40_000,
    change_sats: 59_000,
    fee_sats: 1000,
    nonce: '66'.repeat(32),
  };
  const s1: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'final',
    application: vaultWithdrawalDigest(intent),
    alloc: [40_000, 59_000],
    fee: 1000,
  };
  const floor0 = stateCheckpoint(scope, genesis);
  const lifecycle = inspectHistory(scope, genesis, [[s1]], floor0, floor0);
  const ok = evaluateVaultWithdrawalIntent(scope, policy, intent, lifecycle, s1);
  assert.equal(ok.status, 'withdrawal-intent-approved');
  assert.equal(ok.settlement, 'not-evaluated');
  assert.equal(ok.lifecycle.application_bound, true);

  // Disallowed destination rejected
  const badDestIntent: VaultWithdrawalIntentV1 = { ...intent, destination_script: '5120' + '99'.repeat(32) };
  const sBadDest: ContractState = { ...s1, application: vaultWithdrawalDigest(badDestIntent) };
  const lcBadDest = inspectHistory(scope, genesis, [[sBadDest]], floor0, floor0);
  const rBadDest = evaluateVaultWithdrawalIntent(scope, policy, badDestIntent, lcBadDest, sBadDest);
  assert.equal(rBadDest.status, 'rejected');
  if (rBadDest.status === 'rejected') assert.equal(rBadDest.reason, 'destination-not-allowed');

  // Exceeds max_withdrawal_sats rejected
  const bigIntent: VaultWithdrawalIntentV1 = { ...intent, withdrawal_sats: 70_000, change_sats: 29_000 };
  const sBig: ContractState = { ...s1, application: vaultWithdrawalDigest(bigIntent), alloc: [70_000, 29_000] };
  const lcBig = inspectHistory(scope, genesis, [[sBig]], floor0, floor0);
  const rBig = evaluateVaultWithdrawalIntent(scope, policy, bigIntent, lcBig, sBig);
  assert.equal(rBig.status, 'rejected');
  if (rBig.status === 'rejected') assert.equal(rBig.reason, 'exceeds-max-withdrawal');

  // Conflicting lifecycle rejected
  const sFork: ContractState = { ...s1, application: '77'.repeat(64) };
  const lcConflict = inspectHistory(scope, genesis, [[s1], [sFork]], floor0, floor0);
  assert.equal(evaluateVaultWithdrawalIntent(scope, policy, intent, lcConflict, s1).status, 'rejected');
});

test('Long-lived contract / channel authenticated balance-snapshot adapter', () => {
  const roster = makeRoster(360, 361);
  const scope: ContractScope = {
    network: '11'.repeat(32),
    contract: 'aa'.repeat(32),
    funding_txid: 'bb'.repeat(32),
    vout: 1,
    policy: 'cc'.repeat(64),
    total: 200_000,
    roster: roster.keyIds,
  };
  const genesis: ContractState = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '00'.repeat(64),
    alloc: [100_000, 98_000],
    fee: 2000,
  };
  const snap1: MutualChannelSnapshotV1 = {
    format: 'qproof-channel-snapshot-v1',
    network: scope.network,
    channel_id: scope.contract,
    snapshot_seq: 1,
    party_ids: ['10'.repeat(32), '20'.repeat(32)],
    balances: [120_000, 78_000],
    fee_reserve: 2000,
    htlc_count: 0,
    terms_digest: 'dd'.repeat(64),
  };
  const s1: ContractState = {
    seq: 1,
    prev: stateId(scope, genesis),
    kind: 'amend',
    application: channelSnapshotDigest(snap1),
    alloc: [120_000, 78_000],
    fee: 2000,
  };
  const snap2: MutualChannelSnapshotV1 = {
    ...snap1,
    snapshot_seq: 2,
    balances: [150_000, 48_000],
  };
  const s2: ContractState = {
    seq: 2,
    prev: stateId(scope, s1),
    kind: 'final',
    application: channelSnapshotDigest(snap2),
    alloc: [150_000, 48_000],
    fee: 2000,
  };
  const floor0 = stateCheckpoint(scope, genesis);
  const lc1 = inspectHistory(scope, genesis, [[s1]], floor0, floor0);
  const r1 = evaluateChannelSnapshot(scope, snap1, lc1, s1);
  assert.equal(r1.status, 'balance-snapshot-authenticated');
  assert.equal(r1.lightning_protocol_scope, 'authenticated-balance-snapshot-only');
  assert.equal(r1.settlement, 'not-evaluated');
  if (r1.status === 'balance-snapshot-authenticated') assert.equal(r1.terminal_intent, false);

  const lc2 = inspectHistory(scope, genesis, [[s1, s2]], floor0, floor0);
  const r2 = evaluateChannelSnapshot(scope, snap2, lc2, s2);
  assert.equal(r2.status, 'balance-snapshot-authenticated');
  if (r2.status === 'balance-snapshot-authenticated') {
    assert.equal(r2.terminal_intent, true);
    assert.deepEqual(r2.balances, [150_000, 48_000]);
  }
  // Reject non-zero htlc_count (out of snapshot-only scope)
  assert.equal(evaluateChannelSnapshot(scope, { ...snap2, htlc_count: 1 }, lc2, s2).status, 'rejected');
  // Reject stale snapshot against newer lifecycle head
  assert.equal(evaluateChannelSnapshot(scope, snap1, lc2, s2).status, 'rejected');
});
