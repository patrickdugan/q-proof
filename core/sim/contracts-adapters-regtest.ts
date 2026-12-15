/**
 * Isolated offline Bitcoin Core 31.1 regtest qualification for QPROOF-CONTRACTS-06 adapters.
 *
 * No wallet, no peer networking, private temporary datadir, deterministic public test scalars only.
 * Verifies real consensus acceptance, exact sizes/weight/vsize, and negative mempool rejection controls for:
 *  1. Ordinary P2TR BIP322 simple enrollment + key-path spend
 *  2. MuSig2 3-of-3 BIP327 aggregate key-path funding + aggregate Schnorr spend
 *  3. Standard P2WSH 2-of-2 Enumerated DLC (p2wsh-dlc-v0): funding + CET payout + refund locktime
 *  4. Experimental Taproot DLC (taproot-dlc-experimental): grafted Q-Proof adjunct + script-path CET
 *  5. Vault: allowlisted withdrawal spend + BIP68 CSV timelocked recovery path
 *
 * Run from `core/`:
 *   BITCOIND=/path/to/bitcoind.exe node --import tsx sim/contracts-adapters-regtest.ts
 */
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { spawn } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as btc from 'bitcoinjs-lib';
import { getPublicKey, schnorr } from '@noble/secp256k1';
import { signCompact } from '../src/ecc';
import { bytesEqual, concat, dualHex, fromHex, sha256, toHex, utf8 } from '../src/hash';
import { decode64url, shadowIdentity, shadowSign } from '../src/shadow-key';
import {
  deriveTaprootAdjunct,
  graftTaprootPath,
  tapBranch,
  tapLeaf,
  taprootPublicOutput,
} from '../src/taproot/adjunct';
import { makeSetupAgreement, type ContractPolicy } from '../src/taproot/consent';
import {
  bip322SimpleDigest,
  dlcApplicationDigest,
  dlcOutcomeMessage,
  DLC_ORACLE_OUTCOME_CONTEXT,
  enrolledMusig2InternalKey,
  evaluateDlcEntitlement,
  evaluateVaultWithdrawalIntent,
  inspectHistory,
  MUSIG2_ENROLLMENT_CONTEXT,
  musig2ConsentDigest,
  musig2KeyAgg,
  P2TR_ENROLLMENT_CONTEXT,
  p2trClaimMessage,
  stateCheckpoint,
  stateId,
  vaultPolicyDigest,
  vaultWithdrawalDigest,
  verifyMusig2ContractEnrollment,
  verifyOrdinaryP2trEnrollment,
  type ContractScope,
  type ContractState,
  type EnumeratedDlcTermsV1,
  type Musig2Agreement,
  type OrdinaryP2trEnrollmentClaim,
  type VaultPolicyV1,
  type VaultWithdrawalIntentV1,
} from '../src/contracts';

const executable = resolve(process.env.BITCOIND || '');
const binarySha256 = createHash('sha256').update(readFileSync(executable)).digest('hex');
assert.equal(
  binarySha256,
  'f79eeb94e1379986df9f7be4c78c8fc8e18dc9be64a31cbaa8acad249d3db77a',
  'Expected checksum-verified Bitcoin Core 31.1 win64 bitcoind.exe',
);

const REGTEST_GENESIS = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const scalar = (n: bigint): Uint8Array => fromHex(n.toString(16).padStart(64, '0'));
const zero = scalar(0n);

function tweakedPrivKey(n: bigint, root?: Uint8Array): Uint8Array {
  const pk = getPublicKey(scalar(n), true);
  const msg = root ? concat(pk.subarray(1), root) : pk.subarray(1);
  const t = BigInt('0x' + toHex(btc.crypto.taggedHash('TapTweak', msg)));
  const d = pk[0] === 3 ? ORDER - n : n;
  return scalar((d + t) % ORDER);
}

/** Test-only aggregate private scalar for verifying MuSig2 key-path spends on regtest. */
function musig2AggregateTweakedScalar(privScalars: readonly bigint[], root?: Uint8Array): Uint8Array {
  const compKeys = privScalars.map(n => getPublicKey(scalar(n), true));
  const first = compKeys[0];
  let second: Uint8Array = new Uint8Array(33);
  for (const k of compKeys) {
    if (!bytesEqual(k, first)) {
      second = k;
      break;
    }
  }
  const L = btc.crypto.taggedHash('KeyAgg list', concat(...compKeys));
  let aggPriv = 0n;
  for (let i = 0; i < privScalars.length; i++) {
    const k = compKeys[i];
    const coeff = bytesEqual(k, second)
      ? 1n
      : BigInt('0x' + toHex(btc.crypto.taggedHash('KeyAgg coefficient', concat(L, k)))) % ORDER;
    aggPriv = (aggPriv + coeff * privScalars[i]) % ORDER;
  }
  const aggComp = getPublicKey(scalar(aggPriv), true);
  const expectedAgg = musig2KeyAgg(compKeys);
  assert.equal(bytesEqual(aggComp, expectedAgg.compressed), true);
  return tweakedPrivKey(aggPriv, root);
}

function makeSeed(tag: number): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (tag * 53 + i * 19) & 0xff;
  return out;
}

const minerPriv = tweakedPrivKey(2n);
const minerScript = concat(Uint8Array.of(0x51, 0x20), schnorr.getPublicKey(minerPriv));
const minerAddress = btc.address.toBech32(minerScript.subarray(2), 1, btc.networks.regtest.bech32);

const dir = mkdtempSync(join(tmpdir(), 'qproof-c06-regtest-'));
const port = randomInt(25000, 45000);
const node = spawn(
  executable,
  [
    '-regtest',
    '-datadir=' + dir,
    '-rpcport=' + port,
    '-rpcbind=127.0.0.1',
    '-rpcallowip=127.0.0.1',
    '-listen=0',
    '-connect=0',
    '-networkactive=0',
    '-disablewallet',
    '-printtoconsole=0',
    '-fallbackfee=0.0001',
  ],
  { stdio: 'ignore' },
);

async function rpc(method: string, ...params: unknown[]): Promise<any> {
  const auth = readFileSync(join(dir, 'regtest', '.cookie'), 'utf8').trim();
  const res = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: 'Basic ' + Buffer.from(auth).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const reply = (await res.json()) as { result: any; error?: { message: string } };
  if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
  return reply.result;
}

const generate = (n: number): Promise<string[]> => rpc('generatetoaddress', n, minerAddress);

interface TxMeasure {
  txid: string;
  stripped: number;
  witness: number;
  size: number;
  weight: number;
  vsize: number;
}

async function measure(tx: btc.Transaction): Promise<TxMeasure> {
  const dec = await rpc('decoderawtransaction', tx.toHex());
  assert.deepEqual([dec.txid, dec.size, dec.weight, dec.vsize], [tx.getId(), tx.byteLength(), tx.weight(), tx.virtualSize()]);
  const stripped = tx.byteLength(false);
  return { txid: dec.txid, stripped, witness: dec.size - stripped, size: dec.size, weight: dec.weight, vsize: dec.vsize };
}

async function broadcastAndMine(tx: btc.Transaction): Promise<{ block: string; height: number; metrics: TxMeasure }> {
  const [acc] = await rpc('testmempoolaccept', [tx.toHex()]);
  assert.equal(acc.allowed, true, JSON.stringify(acc));
  assert.equal(await rpc('sendrawtransaction', tx.toHex()), tx.getId());
  const [block] = await generate(1);
  const blk = await rpc('getblock', block);
  assert.ok(blk.tx.includes(tx.getId()));
  return { block, height: blk.height, metrics: await measure(tx) };
}

async function expectMempoolReject(tx: btc.Transaction): Promise<string> {
  const [acc] = await rpc('testmempoolaccept', [tx.toHex()]);
  assert.equal(acc.allowed, false, 'Expected mempool rejection');
  return String(acc['reject-reason']);
}

async function fundFromCoinbase(coinBlock: string, outputs: { script: Uint8Array; value: bigint }[]) {
  const coin = (await rpc('getblock', coinBlock, 2)).tx[0];
  const amount = BigInt(Math.round(coin.vout[0].value * 1e8));
  const totalOut = outputs.reduce((a, o) => a + o.value, 0n);
  const fee = 2000n;
  const change = amount - totalOut - fee;
  assert.ok(change > 1000n);
  const tx = new btc.Transaction();
  tx.version = 2;
  tx.addInput(fromHex(coin.txid).reverse(), 0);
  for (const o of outputs) tx.addOutput(o.script, o.value);
  tx.addOutput(minerScript, change);
  tx.setWitness(0, [schnorr.sign(tx.hashForWitnessV1(0, [minerScript], [amount], 0), minerPriv, zero)]);
  const mined = await broadcastAndMine(tx);
  return { tx, ...mined };
}

async function runCampaign() {
  for (let i = 0; i < 300; i++) {
    if (node.exitCode !== null) throw new Error('Isolated bitcoind exited unexpectedly');
    try {
      await rpc('getblockchaininfo');
      break;
    } catch {
      await delay(100);
    }
  }
  assert.equal((await rpc('getblockchaininfo')).chain, 'regtest');
  assert.equal(await rpc('getblockhash', 0), REGTEST_GENESIS);
  const net = await rpc('getnetworkinfo');
  assert.equal(net.networkactive, false);
  assert.equal(net.version, 310100);

  const initialBlocks = await generate(120);
  let coinCursor = 0;
  const nextCoin = () => initialBlocks[coinCursor++];

  const negativeControls: Record<string, string> = {};

  // =========================================================================
  // 1. Ordinary P2TR BIP322 Simple Enrollment + Key-Path Spend
  // =========================================================================
  const p2trRawSk = 41n;
  const p2trTweakedSk = tweakedPrivKey(p2trRawSk);
  const p2trScript = concat(fromHex('5120'), schnorr.getPublicKey(p2trTweakedSk));
  const p2trValue = 250_000n;
  const p2trFund = await fundFromCoinbase(nextCoin(), [{ script: p2trScript, value: p2trValue }]);

  const p2trShadowSeed = makeSeed(11);
  const p2trShadow = shadowIdentity(p2trShadowSeed);
  const p2trClaim: OrdinaryP2trEnrollmentClaim = {
    format: 'qproof-p2tr-enrollment-v1',
    network: REGTEST_GENESIS,
    txid: p2trFund.tx.getId(),
    vout: 0,
    value_sats: Number(p2trValue),
    script_pubkey: toHex(p2trScript),
    shadow_key_id: p2trShadow.key_id,
    nonce: toHex(sha256(utf8('regtest-p2tr-nonce-1'))),
  };
  const p2trClaimMsg = p2trClaimMessage(p2trClaim);
  const p2trBip322Sig =
    'smp' + Buffer.from(concat(fromHex('0140'), schnorr.sign(bip322SimpleDigest(p2trScript, p2trClaimMsg, 0), p2trTweakedSk, zero))).toString('base64');
  const p2trShadowSig = shadowSign(p2trShadowSeed, { claim: p2trClaim, bip322_signature: p2trBip322Sig }, P2TR_ENROLLMENT_CONTEXT);
  const p2trVerdict = verifyOrdinaryP2trEnrollment({
    claim: p2trClaim,
    bip322_signature: p2trBip322Sig,
    shadow_public_key: p2trShadow.public_key,
    shadow_signature: p2trShadowSig,
  });
  assert.equal(p2trVerdict.status, 'output-key-authenticated');

  const p2trSpend = new btc.Transaction();
  p2trSpend.version = 2;
  p2trSpend.addInput(fromHex(p2trFund.tx.getId()).reverse(), 0);
  p2trSpend.addOutput(minerScript, p2trValue - 1000n);
  const p2trSighash = p2trSpend.hashForWitnessV1(0, [p2trScript], [p2trValue], 0);
  const badP2trSig = schnorr.sign(p2trSighash, tweakedPrivKey(42n), zero);
  p2trSpend.setWitness(0, [badP2trSig]);
  negativeControls.p2tr_wrong_key_spend = await expectMempoolReject(p2trSpend);
  p2trSpend.setWitness(0, [schnorr.sign(p2trSighash, p2trTweakedSk, zero)]);
  const p2trSpendMined = await broadcastAndMine(p2trSpend);

  // =========================================================================
  // 2. MuSig2 3-of-3 BIP327 Aggregate Key-Path Funding & Spend
  // =========================================================================
  const musigScalars = [51n, 52n, 53n] as const;
  const musigCompKeys = musigScalars.map(n => getPublicKey(scalar(n), true));
  const musigInternal = enrolledMusig2InternalKey(musigCompKeys);
  const musigOut = taprootPublicOutput(musigInternal);
  const musigValue = 500_000n;
  const musigFund = await fundFromCoinbase(nextCoin(), [{ script: musigOut.script, value: musigValue }]);

  const musigShadowSeed = makeSeed(12);
  const musigShadow = shadowIdentity(musigShadowSeed);
  const musigAgreement: Musig2Agreement = {
    format: 'qproof-musig2-enrollment-v1',
    network: REGTEST_GENESIS,
    nonce: toHex(sha256(utf8('regtest-musig2-nonce-1'))),
    participants: musigCompKeys.map((ck, i) => ({
      id: toHex(sha256(utf8(`musig2-member-${i}`))),
      compressed_key: toHex(ck),
    })),
    taproot_root: '',
    value_sats: Number(musigValue),
    shadow_key_id: musigShadow.key_id,
    application_digest: dualHex(utf8('regtest-musig2-app')),
  };
  const musigConsentHash = musig2ConsentDigest(musigAgreement);
  const musigConsents = musigScalars.map(n => toHex(schnorr.sign(musigConsentHash, scalar(n), zero)));
  const musigShadowSig = shadowSign(
    musigShadowSeed,
    { agreement: musigAgreement, participant_consents: musigConsents },
    MUSIG2_ENROLLMENT_CONTEXT,
  );
  const musigVerdict = verifyMusig2ContractEnrollment(
    {
      agreement: musigAgreement,
      participant_consents: musigConsents,
      shadow_public_key: musigShadow.public_key,
      shadow_signature: musigShadowSig,
    },
    toHex(musigOut.script),
  );
  assert.equal(musigVerdict.status, 'musig2-enrollment-authenticated');

  const musigAggTweakedPriv = musig2AggregateTweakedScalar(musigScalars);
  const musigSpend = new btc.Transaction();
  musigSpend.version = 2;
  musigSpend.addInput(fromHex(musigFund.tx.getId()).reverse(), 0);
  musigSpend.addOutput(minerScript, musigValue - 1000n);
  const musigSighash = musigSpend.hashForWitnessV1(0, [musigOut.script], [musigValue], 0);
  // Negative control: single-party signature cannot spend MuSig2 output
  musigSpend.setWitness(0, [schnorr.sign(musigSighash, tweakedPrivKey(musigScalars[0]), zero)]);
  negativeControls.musig2_single_party_spend = await expectMempoolReject(musigSpend);
  // Valid 3-of-3 aggregate Schnorr key-path spend
  musigSpend.setWitness(0, [schnorr.sign(musigSighash, musigAggTweakedPriv, zero)]);
  const musigSpendMined = await broadcastAndMine(musigSpend);

  // =========================================================================
  // 3. Standard P2WSH 2-of-2 Enumerated DLC (p2wsh-dlc-v0): CET + Refund
  // =========================================================================
  const dlcSkA = scalar(61n), dlcSkB = scalar(62n);
  const dlcPkA = getPublicKey(dlcSkA, true), dlcPkB = getPublicKey(dlcSkB, true);
  const p2wshWitnessScript = concat(
    Uint8Array.of(0x52, 33),
    dlcPkA,
    Uint8Array.of(33),
    dlcPkB,
    Uint8Array.of(0x52, 0xae), // OP_2 OP_CHECKMULTISIG
  );
  const p2wshScript = concat(fromHex('0020'), sha256(p2wshWitnessScript));
  const dlcFundingSats = 100_500n;
  const p2wshFund = await fundFromCoinbase(nextCoin(), [
    { script: p2wshScript, value: dlcFundingSats }, // vout 0 -> CET path
    { script: p2wshScript, value: dlcFundingSats }, // vout 1 -> Refund path
  ]);

  const tipAfterP2wsh = (await rpc('getblockcount')) as number;
  const cetHeight = tipAfterP2wsh + 1;
  const refundHeight = tipAfterP2wsh + 5;
  const partyAScript = concat(fromHex('5120'), schnorr.getPublicKey(tweakedPrivKey(63n)));
  const partyBScript = concat(fromHex('0014'), btc.crypto.hash160(getPublicKey(scalar(64n), true)));

  const oracleSeed = makeSeed(13);
  const oracle = shadowIdentity(oracleSeed);
  const dlcTerms: EnumeratedDlcTermsV1 = {
    format: 'qproof-enumerated-dlc-terms-v1',
    network: REGTEST_GENESIS,
    event_id: toHex(sha256(utf8('regtest-dlc-event-1'))),
    announcement: dualHex(utf8('regtest-dlc-announcement')),
    oracle_key_id: oracle.key_id,
    funding_sats: Number(dlcFundingSats),
    parties: [
      { id: '03'.repeat(32), payout_script: toHex(partyAScript), collateral_sats: 40_000 },
      { id: '04'.repeat(32), payout_script: toHex(partyBScript), collateral_sats: 60_000 },
    ],
    outcomes: [
      { label: 'DOWN', payouts: [100_000, 0] },
      { label: 'FLAT', payouts: [40_000, 60_000] },
      { label: 'UP', payouts: [0, 100_000] },
    ],
    cet_height: cetHeight,
    refund_height: refundHeight,
  };
  const dlcDigest = dlcApplicationDigest(dlcTerms);
  const upStmt = dlcOutcomeMessage(dlcTerms, 'UP');
  const upSig = decode64url(shadowSign(oracleSeed, upStmt, DLC_ORACLE_OUTCOME_CONTEXT));
  const dlcUpVerdict = evaluateDlcEntitlement(
    dlcTerms,
    dlcDigest,
    Number(dlcFundingSats),
    oracle.public_key,
    [{ statement: upStmt, signature: upSig }],
    cetHeight,
    'p2wsh-dlc-v0',
  );
  assert.equal(dlcUpVerdict.status, 'event-entitlement');
  if (dlcUpVerdict.status !== 'event-entitlement') throw new Error('expected event-entitlement');

  // Mine 1 block to reach cetHeight, then broadcast P2WSH CET paying [0, 100_000] (fee = 500)
  await generate(1);
  const p2wshCet = new btc.Transaction();
  p2wshCet.version = 2;
  p2wshCet.locktime = cetHeight;
  p2wshCet.addInput(fromHex(p2wshFund.tx.getId()).reverse(), 0, 0xfffffffe);
  p2wshCet.addOutput(partyBScript, BigInt(dlcUpVerdict.allocation.payouts[1].sats));
  const cetSighash = p2wshCet.hashForWitnessV0(0, p2wshWitnessScript, dlcFundingSats, btc.Transaction.SIGHASH_ALL);
  const sigCetA = btc.script.signature.encode(Buffer.from(signCompact(cetSighash, dlcSkA)), btc.Transaction.SIGHASH_ALL);
  const sigCetB = btc.script.signature.encode(Buffer.from(signCompact(cetSighash, dlcSkB)), btc.Transaction.SIGHASH_ALL);
  // Negative control: 1-of-2 witness rejected
  p2wshCet.setWitness(0, [new Uint8Array(0), sigCetA, new Uint8Array(0), p2wshWitnessScript]);
  negativeControls.p2wsh_dlc_single_sig_cet = await expectMempoolReject(p2wshCet);
  // Valid 2-of-2 P2WSH CET mined
  p2wshCet.setWitness(0, [new Uint8Array(0), sigCetA, sigCetB, p2wshWitnessScript]);
  const p2wshCetMined = await broadcastAndMine(p2wshCet);

  // Refund transaction (locktime = refundHeight): must be REJECTED before refundHeight, ACCEPTED at >= refundHeight!
  const p2wshRefund = new btc.Transaction();
  p2wshRefund.version = 2;
  p2wshRefund.locktime = refundHeight;
  p2wshRefund.addInput(fromHex(p2wshFund.tx.getId()).reverse(), 1, 0xfffffffe);
  p2wshRefund.addOutput(partyAScript, 40_000n);
  p2wshRefund.addOutput(partyBScript, 60_000n);
  const refSighash = p2wshRefund.hashForWitnessV0(0, p2wshWitnessScript, dlcFundingSats, btc.Transaction.SIGHASH_ALL);
  const sigRefA = btc.script.signature.encode(Buffer.from(signCompact(refSighash, dlcSkA)), btc.Transaction.SIGHASH_ALL);
  const sigRefB = btc.script.signature.encode(Buffer.from(signCompact(refSighash, dlcSkB)), btc.Transaction.SIGHASH_ALL);
  p2wshRefund.setWitness(0, [new Uint8Array(0), sigRefA, sigRefB, p2wshWitnessScript]);
  negativeControls.p2wsh_dlc_early_refund = await expectMempoolReject(p2wshRefund);

  const curHeight = (await rpc('getblockcount')) as number;
  if (curHeight < refundHeight) await generate(refundHeight - curHeight);
  const dlcRefundCheck = evaluateDlcEntitlement(
    dlcTerms,
    dlcDigest,
    Number(dlcFundingSats),
    oracle.public_key,
    [],
    refundHeight,
    'p2wsh-dlc-v0',
  );
  assert.equal(dlcRefundCheck.status, 'pending');
  if (dlcRefundCheck.status !== 'pending') throw new Error('expected pending');
  assert.notEqual(dlcRefundCheck.refund_schedule_eligible, null);
  const p2wshRefundMined = await broadcastAndMine(p2wshRefund);

  // =========================================================================
  // 4. Experimental Taproot DLC (taproot-dlc-experimental) with Q-Proof Adjunct
  // =========================================================================
  const trDlcScalars = [71n, 72n] as const;
  const trDlcComps = trDlcScalars.map(n => getPublicKey(scalar(n), true));
  const trDlcXOnly = trDlcScalars.map(n => schnorr.getPublicKey(scalar(n)));
  const trDlcInternal = enrolledMusig2InternalKey(trDlcComps);
  const trDlcCetLeaf = concat(
    Uint8Array.of(32),
    trDlcXOnly[0],
    Uint8Array.of(0xac), // OP_CHECKSIG
    Uint8Array.of(32),
    trDlcXOnly[1],
    Uint8Array.of(0xba), // OP_CHECKSIGADD
    Uint8Array.of(0x52, 0x9c), // OP_2 OP_NUMEQUAL
  );
  const baseRoot = tapLeaf(trDlcCetLeaf);
  const baseOut = taprootPublicOutput(trDlcInternal, baseRoot);
  const baseControl = concat(Uint8Array.of(0xc0 | baseOut.parity), trDlcInternal);

  const trDlcShadow = shadowIdentity(makeSeed(14));
  const trDlcPolicy: ContractPolicy = {
    format: 'qproof-taproot-consent-v1',
    relation: 'threshold-leaf',
    threshold: 2,
    participants: trDlcXOnly
      .map((x, i) => ({ id: toHex(sha256(utf8(`tr-dlc-p-${i}`))), key: toHex(x), role: 'owner' as const }))
      .sort((a, b) => (a.key < b.key ? -1 : 1)),
    path: [],
    application_digest: dlcDigest,
  };
  // Build policy leaf in sorted key order to match ownerScript if needed; here test arbitrary script graft
  const sortedLeaf = concat(
    Uint8Array.of(32),
    fromHex(trDlcPolicy.participants[0].key),
    Uint8Array.of(0xac),
    Uint8Array.of(32),
    fromHex(trDlcPolicy.participants[1].key),
    Uint8Array.of(0xba),
    Uint8Array.of(0x52, 0x9c),
  );
  const sortedRoot = tapLeaf(sortedLeaf);
  const sortedBaseOut = taprootPublicOutput(trDlcInternal, sortedRoot);
  const sortedBaseControl = concat(Uint8Array.of(0xc0 | sortedBaseOut.parity), trDlcInternal);
  void baseControl;

  const trDlcAgreement = makeSetupAgreement({
    salt: toHex(sha256(utf8('regtest-tr-dlc-salt'))),
    genesis: REGTEST_GENESIS,
    nonce: toHex(sha256(utf8('regtest-tr-dlc-nonce'))),
    internal: toHex(trDlcInternal),
    root: toHex(sortedRoot),
    shadow_key: trDlcShadow.public_key,
    policy: trDlcPolicy,
    value_sats: Number(dlcFundingSats),
  });
  const trDlcAdj = deriveTaprootAdjunct(trDlcAgreement.setup_hex);
  const trDlcScript = fromHex(trDlcAdj.script_pubkey);
  const graftedCetControl = graftTaprootPath(trDlcAgreement.setup_hex, sortedLeaf, sortedBaseControl);
  const trDlcFund = await fundFromCoinbase(nextCoin(), [{ script: trDlcScript, value: dlcFundingSats }]);

  const downStmt = dlcOutcomeMessage(dlcTerms, 'DOWN');
  const downSig = decode64url(shadowSign(oracleSeed, downStmt, DLC_ORACLE_OUTCOME_CONTEXT));
  const dlcDownVerdict = evaluateDlcEntitlement(
    dlcTerms,
    dlcDigest,
    Number(dlcFundingSats),
    oracle.public_key,
    [{ statement: downStmt, signature: downSig }],
    refundHeight + 1,
    'taproot-dlc-experimental',
  );
  assert.equal(dlcDownVerdict.status, 'event-entitlement');
  if (dlcDownVerdict.status !== 'event-entitlement') throw new Error('expected event-entitlement');

  // Negative control: trying to execute OP_RETURN adjunct leaf MUST fail mempool accept!
  const badAdjSpend = new btc.Transaction();
  badAdjSpend.version = 2;
  badAdjSpend.addInput(fromHex(trDlcFund.tx.getId()).reverse(), 0);
  badAdjSpend.addOutput(partyAScript, 100_000n);
  badAdjSpend.setWitness(0, [fromHex(trDlcAdj.adjunct_script_hex), fromHex(trDlcAdj.control_block)]);
  negativeControls.taproot_dlc_op_return_adjunct = await expectMempoolReject(badAdjSpend);

  // Valid script-path Taproot DLC CET paying [100_000, 0] via grafted control block!
  const trDlcCet = new btc.Transaction();
  trDlcCet.version = 2;
  trDlcCet.addInput(fromHex(trDlcFund.tx.getId()).reverse(), 0);
  trDlcCet.addOutput(partyAScript, BigInt(dlcDownVerdict.allocation.payouts[0].sats));
  const trCetHash = trDlcCet.hashForWitnessV1(0, [trDlcScript], [dlcFundingSats], 0, tapLeaf(sortedLeaf));
  const keyMap = new Map<string, Uint8Array>([
    [toHex(trDlcXOnly[0]), scalar(trDlcScalars[0])],
    [toHex(trDlcXOnly[1]), scalar(trDlcScalars[1])],
  ]);
  const skFirst = keyMap.get(trDlcPolicy.participants[0].key)!;
  const skSecond = keyMap.get(trDlcPolicy.participants[1].key)!;
  // Stack order for <pk0> CHECKSIG <pk1> CHECKSIGADD 2 NUMEQUAL: [sig1, sig0] (top of stack consumed by pk0 first)
  trDlcCet.setWitness(0, [
    schnorr.sign(trCetHash, skSecond, zero),
    schnorr.sign(trCetHash, skFirst, zero),
    sortedLeaf,
    graftedCetControl,
  ]);
  const trDlcCetMined = await broadcastAndMine(trDlcCet);

  // =========================================================================
  // 5. Vault: Allowlisted Withdrawal Spend + BIP68 CSV Timelocked Recovery
  // =========================================================================
  const vSkA = scalar(81n), vSkB = scalar(82n), vSkRec = scalar(83n);
  const vXOnlyA = schnorr.getPublicKey(vSkA), vXOnlyB = schnorr.getPublicKey(vSkB), vXOnlyRec = schnorr.getPublicKey(vSkRec);
  const vaultWithdrawLeaf = concat(
    Uint8Array.of(32), vXOnlyA, Uint8Array.of(0xac),
    Uint8Array.of(32), vXOnlyB, Uint8Array.of(0xba),
    Uint8Array.of(0x52, 0x9c),
  );
  const csvBlocks = 10; // OP_10 = 0x5a
  const vaultRecoveryLeaf = concat(
    Uint8Array.of(0x50 + csvBlocks, 0xb2, 0x75), // OP_10 OP_CHECKSEQUENCEVERIFY OP_DROP
    Uint8Array.of(32), vXOnlyRec, Uint8Array.of(0xac),
  );
  const hWithdraw = tapLeaf(vaultWithdrawLeaf);
  const hRecovery = tapLeaf(vaultRecoveryLeaf);
  const vaultRoot = tapBranch(hWithdraw, hRecovery);
  const vaultInternal = schnorr.getPublicKey(scalar(84n));
  const vaultOut = taprootPublicOutput(vaultInternal, vaultRoot);
  const vaultWithdrawControl = concat(Uint8Array.of(0xc0 | vaultOut.parity), vaultInternal, hRecovery);
  const vaultRecoveryControl = concat(Uint8Array.of(0xc0 | vaultOut.parity), vaultInternal, hWithdraw);

  const vaultTotal = 100_000n;
  const vaultFund = await fundFromCoinbase(nextCoin(), [
    { script: vaultOut.script, value: vaultTotal }, // vout 0 -> cooperative allowlisted withdrawal
    { script: vaultOut.script, value: vaultTotal }, // vout 1 -> CSV recovery after 10 blocks
  ]);

  const destAllowlisted = toHex(concat(fromHex('5120'), schnorr.getPublicKey(tweakedPrivKey(85n))));
  const destOther = toHex(concat(fromHex('0014'), btc.crypto.hash160(getPublicKey(scalar(86n), true))));
  const allowedDestinations = [destAllowlisted, destOther].sort();
  const recoveryDestScript = concat(fromHex('0020'), sha256(utf8('regtest-vault-recovery-script')));
  const vaultPolicy: VaultPolicyV1 = {
    format: 'qproof-vault-policy-v1',
    network: REGTEST_GENESIS,
    vault_id: toHex(sha256(utf8('regtest-vault-id'))),
    allowed_destinations: allowedDestinations,
    recovery_script: toHex(recoveryDestScript),
    max_withdrawal_sats: 60_000,
    timelock_blocks: csvBlocks,
  };
  const vRoster = [shadowIdentity(makeSeed(15)), shadowIdentity(makeSeed(16))].sort((a, b) =>
    a.key_id < b.key_id ? -1 : 1,
  );
  const vScope: ContractScope = {
    network: REGTEST_GENESIS,
    contract: vaultPolicy.vault_id,
    funding_txid: vaultFund.tx.getId(),
    vout: 0,
    policy: vaultPolicyDigest(vaultPolicy),
    total: Number(vaultTotal),
    roster: [vRoster[0].key_id, vRoster[1].key_id],
  };
  const vGenesis: ContractState = {
    seq: 0,
    prev: '',
    kind: 'genesis',
    application: '00'.repeat(64),
    alloc: [0, 99_000],
    fee: 1000,
  };
  const vIntent: VaultWithdrawalIntentV1 = {
    format: 'qproof-vault-withdrawal-v1',
    policy_digest: vScope.policy,
    destination_script: destAllowlisted,
    withdrawal_sats: 40_000,
    change_sats: 59_000,
    fee_sats: 1000,
    nonce: toHex(sha256(utf8('regtest-vault-withdraw-1'))),
  };
  const vState1: ContractState = {
    seq: 1,
    prev: stateId(vScope, vGenesis),
    kind: 'final',
    application: vaultWithdrawalDigest(vIntent),
    alloc: [40_000, 59_000],
    fee: 1000,
  };
  const vFloor0 = stateCheckpoint(vScope, vGenesis);
  const vLifecycle = inspectHistory(vScope, vGenesis, [[vState1]], vFloor0, vFloor0);
  const vVerdict = evaluateVaultWithdrawalIntent(vScope, vaultPolicy, vIntent, vLifecycle, vState1);
  assert.equal(vVerdict.status, 'withdrawal-intent-approved');

  // Broadcast & mine actual vault withdrawal matching vIntent exact outputs!
  const vaultWithdrawTx = new btc.Transaction();
  vaultWithdrawTx.version = 2;
  vaultWithdrawTx.addInput(fromHex(vaultFund.tx.getId()).reverse(), 0);
  vaultWithdrawTx.addOutput(fromHex(vIntent.destination_script), BigInt(vIntent.withdrawal_sats));
  vaultWithdrawTx.addOutput(vaultOut.script, BigInt(vIntent.change_sats));
  const vwHash = vaultWithdrawTx.hashForWitnessV1(0, [vaultOut.script], [vaultTotal], 0, hWithdraw);
  vaultWithdrawTx.setWitness(0, [
    schnorr.sign(vwHash, vSkB, zero),
    schnorr.sign(vwHash, vSkA, zero),
    vaultWithdrawLeaf,
    vaultWithdrawControl,
  ]);
  const vaultWithdrawMined = await broadcastAndMine(vaultWithdrawTx);

  // CSV recovery path on vout 1: REJECTED before 10 blocks elapsed, ACCEPTED after 10 blocks!
  const vaultRecTx = new btc.Transaction();
  vaultRecTx.version = 2;
  vaultRecTx.addInput(fromHex(vaultFund.tx.getId()).reverse(), 1, csvBlocks);
  vaultRecTx.addOutput(recoveryDestScript, vaultTotal - 1000n);
  const vrHash = vaultRecTx.hashForWitnessV1(0, [vaultOut.script], [vaultTotal], 0, hRecovery);
  vaultRecTx.setWitness(0, [schnorr.sign(vrHash, vSkRec, zero), vaultRecoveryLeaf, vaultRecoveryControl]);
  negativeControls.vault_early_csv_recovery = await expectMempoolReject(vaultRecTx);

  await generate(csvBlocks - 1); // 1 block was already mined for vaultWithdrawTx
  const vaultRecMined = await broadcastAndMine(vaultRecTx);

  return {
    campaign: 'QPROOF-CONTRACTS-06',
    gate: 'gate-2-native-regtest-adapters',
    bitcoind_version: net.version,
    bitcoind_sha256: binarySha256,
    network_active: net.networkactive,
    genesis: REGTEST_GENESIS,
    fixtures: {
      ordinary_p2tr: {
        verdict: p2trVerdict.status,
        authority_scope: p2trVerdict.status === 'output-key-authenticated' ? p2trVerdict.authority_scope : null,
        funding: p2trFund.metrics,
        spend: p2trSpendMined.metrics,
      },
      musig2_3of3: {
        verdict: musigVerdict.status,
        internal_key: toHex(musigInternal),
        script_pubkey: toHex(musigOut.script),
        funding: musigFund.metrics,
        keypath_spend: musigSpendMined.metrics,
      },
      p2wsh_dlc_v0: {
        funding_profile: 'p2wsh-dlc-v0',
        funding: p2wshFund.metrics,
        cet_up_verdict: dlcUpVerdict.status,
        cet_up_tx: p2wshCetMined.metrics,
        refund_tx: p2wshRefundMined.metrics,
      },
      taproot_dlc_experimental: {
        funding_profile: 'taproot-dlc-experimental',
        adjunct_control_bytes: fromHex(trDlcAdj.control_block).length,
        grafted_cet_control_bytes: graftedCetControl.length,
        funding: trDlcFund.metrics,
        cet_down_verdict: dlcDownVerdict.status,
        cet_down_tx: trDlcCetMined.metrics,
      },
      vault_allowlist_and_csv: {
        verdict: vVerdict.status,
        funding: vaultFund.metrics,
        withdrawal_tx: vaultWithdrawMined.metrics,
        csv_recovery_tx: vaultRecMined.metrics,
      },
    },
    negative_mempool_controls: negativeControls,
    negative_controls_count: Object.keys(negativeControls).length,
    status: 'REGTEST_ADAPTERS_PASS',
  };
}

runCampaign()
  .then(res => {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  })
  .finally(async () => {
    try {
      await rpc('stop');
    } catch {
      node.kill();
    }
    await new Promise(r => node.once('exit', r));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
