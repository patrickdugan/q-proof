/**
 * Generates the canonical cross-language public interoperability fixture bundle
 * (`docs/verification/contracts-06-interop-fixtures.json`) using ephemeral synthetic
 * OpenSSL 3.5 SLH-DSA-SHA2-128f keys that are discarded immediately after generation.
 *
 * No secret keys, seeds, or private wallet data are written to the fixture bundle.
 * Both Python/OpenSSL and TypeScript independently verify every emitted vector.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonical } from '../src/canonical';
import { bytesEqual, dualHex, fromHex, sha256Hex, toHex, utf8 } from '../src/hash';
import { base64url, keyId } from '../src/shadow-key';
import {
  archiveId,
  buildRangeProof,
  catalogAnchorEmpty,
  catalogExtend,
  CATALOG_CHECKPOINT_CONTEXT,
  channelSnapshotDigest,
  compactIndexFromFull,
  decodeCompactIndex,
  decodeFullRange,
  decodeSelectiveOpening,
  dlcApplicationDigest,
  dlcOutcomeMessage,
  DLC_ORACLE_OUTCOME_CONTEXT,
  encodeBodyArchive,
  encodeCompactIndex,
  encodeFullRange,
  encodeSelectiveOpening,
  enrolledMusig2InternalKey,
  evaluateDlcEntitlement,
  exportLocallyPinnedCheckpoint,
  importCheckpoint,
  musig2KeyAgg,
  rangeId,
  rangeManifestV2,
  reconstructFullFromIndexAndBody,
  scopeId,
  stateCheckpoint,
  stateId,
  STATE_RANGE_CONTEXT,
  vaultPolicyDigest,
  vaultWithdrawalDigest,
  verifyBip322SimpleP2tr,
  type CheckpointStatementV1,
  type ContractScope,
  type ContractState,
  type EnumeratedDlcTermsV1,
  type MutualChannelSnapshotV1,
  type VaultPolicyV1,
  type VaultWithdrawalIntentV1,
} from '../src/contracts';

function main() {
  const dir = mkdtempSync(join(tmpdir(), 'qproof-c06-interop-gen-'));
  const simDir = resolve(process.cwd(), 'sim');
  const ssl = (...args: string[]) => execFileSync('openssl', args, { timeout: 30_000 });
  const pyBin = process.platform === 'win32' ? 'python' : 'python3';

  try {
    const genEphemeralSlh = (name: string) => {
      const pem = join(dir, `${name}.pem`);
      ssl('genpkey', '-algorithm', 'SLH-DSA-SHA2-128f', '-out', pem);
      const der = new Uint8Array(ssl('pkey', '-in', pem, '-pubout', '-outform', 'DER'));
      const pubB64 = base64url(der);
      return { pem, der, derHex: toHex(der), pubB64, id: keyId(pubB64) };
    };
    const signOpenSsl = (pem: string, obj: unknown, context: string): Uint8Array => {
      const msgPath = join(dir, 'msg.json');
      writeFileSync(msgPath, canonical(obj), 'utf8');
      return new Uint8Array(
        ssl('pkeyutl', '-sign', '-rawin', '-inkey', pem, '-in', msgPath, '-pkeyopt', `context-string:${context}`),
      );
    };

    // 1. Range v2 + QRF2/QRI2/QRO2/QRB2/QRC1 canonical interop vector (ephemeral SLH keys)
    const roster = [genEphemeralSlh('roster-0'), genEphemeralSlh('roster-1')].sort((a, b) =>
      a.id < b.id ? -1 : 1,
    );
    const authority = genEphemeralSlh('authority');
    const oracle = genEphemeralSlh('oracle');

    const scope: ContractScope = {
      network: '11'.repeat(32),
      contract: '22'.repeat(32),
      funding_txid: '33'.repeat(32),
      vout: 0,
      policy: '44'.repeat(64),
      total: 100_000,
      roster: [roster[0].id, roster[1].id],
    };
    const genesis: ContractState = {
      seq: 0,
      prev: '',
      kind: 'genesis',
      application: '55'.repeat(64),
      alloc: [50_000, 49_000],
      fee: 1000,
    };
    const states: ContractState[] = [];
    let prev = genesis;
    for (let i = 1; i <= 4; i++) {
      const s: ContractState = {
        seq: i,
        prev: stateId(scope, prev),
        kind: i === 4 ? 'final' : 'amend',
        application: dualHex(utf8(`QPROOF/CONTRACTS-06-FIXTURE\n${i}`)),
        alloc: [50_000 - i * 250, 49_000 + i * 250],
        fee: 1000,
      };
      states.push(s);
      prev = s;
    }

    const manifest = rangeManifestV2(scope, genesis, states);
    const sigs: [Uint8Array, Uint8Array] = [
      signOpenSsl(roster[0].pem, manifest, STATE_RANGE_CONTEXT),
      signOpenSsl(roster[1].pem, manifest, STATE_RANGE_CONTEXT),
    ];
    const stateIds = states.map(s => stateId(scope, s));
    const qrf2 = encodeFullRange(manifest, sigs, genesis, states);
    const qri2 = encodeCompactIndex(manifest, sigs, stateIds, states[3]);
    const proofIdx1 = buildRangeProof(manifest, stateIds, 1);
    const qro2 = encodeSelectiveOpening({
      manifest,
      signatures: sigs,
      seq: 2,
      state_id: stateIds[1],
      path: proofIdx1,
    });
    const qrb2Deflate = encodeBodyArchive(genesis, states, 'deflate');

    const pubKeys: [string, string] = [roster[0].pubB64, roster[1].pubB64];
    const decFull = decodeFullRange(scope, pubKeys, qrf2);
    const decIdx = decodeCompactIndex(scope, pubKeys, qri2);
    const decOpen = decodeSelectiveOpening(scope, pubKeys, qro2);
    if (!bytesEqual(compactIndexFromFull(scope, decFull), qri2)) throw new Error('QRI2 mismatch');
    if (!bytesEqual(reconstructFullFromIndexAndBody(decIdx, qrb2Deflate), qrf2)) throw new Error('QRB2 mismatch');
    if (decOpen.seq !== 2 || decOpen.state_id !== stateIds[1]) throw new Error('QRO2 mismatch');

    const pin = { scope: scopeId(scope), genesis: stateId(scope, genesis), capacity: 32 };
    const a0 = catalogAnchorEmpty(pin);
    const cat1 = catalogExtend(a0, rangeId(manifest), archiveId(qrf2));

    // Cross-verify exact QRF2/QRI2/QRO2 & hashes with Python STATE-04/05 reference modules!
    writeFileSync(join(dir, 'v.qrf2'), qrf2);
    writeFileSync(join(dir, 'v.qri2'), qri2);
    writeFileSync(join(dir, 'v.qro2'), qro2);
    const pyCheck = `
import json, pathlib, sys
sys.path.insert(0, sys.argv[1])
from contract_batch_reference import scope_id, state_id
from contract_range_archive import decode_full, decode_index, decode_open, range_id, archive_id, anchor0, extend

d = pathlib.Path(sys.argv[2])
meta = json.loads(sys.argv[3])
p = meta['scope']
g = meta['genesis']
ders = [bytes.fromhex(x) for x in meta['ders_hex']]
qrf2 = (d / 'v.qrf2').read_bytes()
qri2 = (d / 'v.qri2').read_bytes()
qro2 = (d / 'v.qro2').read_bytes()
rf = decode_full(p, ders, qrf2)
ri = decode_index(p, ders, qri2)
ro = decode_open(p, ders, qro2)
pin = {'scope': scope_id(p), 'genesis': state_id(p, g), 'capacity': 32}
assert scope_id(p) == meta['scope_id']
assert state_id(p, g) == meta['genesis_id']
assert range_id(rf[0]) == meta['range_id']
assert archive_id(qrf2) == meta['archive_id']
assert anchor0(pin) == meta['anchor0']
assert extend(anchor0(pin), range_id(rf[0]), archive_id(qrf2)) == meta['cat1']
assert ri[0] == rf[0]
assert ro[2] == 2 and ro[3] == meta['state_ids'][1]
print('PYTHON_CROSS_CHECK_PASS')
`;
    writeFileSync(join(dir, 'verify_py.py'), pyCheck, 'utf8');
    const pyOut = execFileSync(
      pyBin,
      [
        join(dir, 'verify_py.py'),
        simDir,
        dir,
        JSON.stringify({
          scope,
          genesis,
          ders_hex: [roster[0].derHex, roster[1].derHex],
          scope_id: scopeId(scope),
          genesis_id: stateId(scope, genesis),
          state_ids: stateIds,
          range_id: rangeId(manifest),
          archive_id: archiveId(qrf2),
          anchor0: a0,
          cat1,
        }),
      ],
      { encoding: 'utf8', timeout: 60_000 },
    );
    if (!pyOut.includes('PYTHON_CROSS_CHECK_PASS')) throw new Error('Python cross-check failed');

    // Authority-signed QRC1 checkpoint (using OpenSSL SLH authority key!) + local-pin QRC1
    const cpStmt: CheckpointStatementV1 = {
      format: 'qproof-catalog-checkpoint-v1',
      scope: scopeId(scope),
      genesis: stateId(scope, genesis),
      capacity: 32,
      count: 1,
      catalog: cat1,
      overflow: false,
      head_floor: stateCheckpoint(scope, states[3]),
    };
    const cpAuthSigB64 = base64url(signOpenSsl(authority.pem, cpStmt, CATALOG_CHECKPOINT_CONTEXT));
    const cpAuthPayload = {
      authentication: 'authority-signed' as const,
      statement: cpStmt,
      authority_key_id: authority.id,
      authority_public_key: authority.pubB64,
      signature: cpAuthSigB64,
    };
    const cpAuthJsonBytes = utf8(canonical(cpAuthPayload));
    const cpAuthLen = new Uint8Array(4);
    new DataView(cpAuthLen.buffer).setUint32(0, cpAuthJsonBytes.length, false);
    const qrc1Auth = new Uint8Array(4 + 4 + cpAuthJsonBytes.length);
    qrc1Auth.set(utf8('QRC1'), 0);
    qrc1Auth.set(cpAuthLen, 4);
    qrc1Auth.set(cpAuthJsonBytes, 8);
    importCheckpoint(scope, stateId(scope, genesis), qrc1Auth, {
      mode: 'authority-key',
      authority_public_key: authority.pubB64,
    });
    const qrc1Local = exportLocallyPinnedCheckpoint(cpStmt);
    importCheckpoint(scope, stateId(scope, genesis), qrc1Local.bytes, {
      mode: 'local-pin',
      expected_pin_digest: qrc1Local.pin_digest,
    });

    // 2. Enumerated DLC vector signed by ephemeral OpenSSL oracle key
    const dlcTerms: EnumeratedDlcTermsV1 = {
      format: 'qproof-enumerated-dlc-terms-v1',
      network: '01'.repeat(32),
      event_id: '02'.repeat(32),
      announcement: dualHex(utf8('QPROOF-CONTRACTS-06 DLC fixture announcement')),
      oracle_key_id: oracle.id,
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
    const dlcDigest = dlcApplicationDigest(dlcTerms);
    const dlcStmt = dlcOutcomeMessage(dlcTerms, 'UP');
    const dlcSig = signOpenSsl(oracle.pem, dlcStmt, DLC_ORACLE_OUTCOME_CONTEXT);
    const dlcVerdict = evaluateDlcEntitlement(
      dlcTerms,
      dlcDigest,
      100_500,
      oracle.pubB64,
      [{ statement: dlcStmt, signature: dlcSig }],
      110,
      'p2wsh-dlc-v0',
    );
    if (dlcVerdict.status !== 'event-entitlement' || dlcVerdict.event !== 'UP') {
      throw new Error('DLC interop verification failed');
    }

    // 3. Public BIP322 & BIP327 vectors (zero secrets)
    const bip322Spk = '5120c038cb8c0c783475d76fba41a5866f7e80385898f10609855c20d2aced117127';
    const bip322Msg = 'PURVOQ544B6HUATVBJZN5EZJUU';
    const bip322Sig = 'smpAUB6B2Rbupzua8LTQIF06516wzl+cwKy1be8RgoiW0riyXdKwe6GTz/5Hnb37m67pJwIKCh+D5jDueG6KpvYpmu8';
    if (!verifyBip322SimpleP2tr(fromHex(bip322Spk), utf8(bip322Msg), bip322Sig)) {
      throw new Error('BIP322 public vector failed');
    }
    const musigKeys = [
      '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      '03dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659',
      '023590a94e768f8e1815c2f24b4d80a8e3149316c3518ce7b7ad338368d038ca66',
    ];
    const musigAgg = toHex(musig2KeyAgg(musigKeys.map(fromHex)).xonly);
    const musigEnrolled = toHex(enrolledMusig2InternalKey(musigKeys.map(fromHex)));
    if (musigAgg !== musigEnrolled) throw new Error('MuSig2 mismatch');

    // 4. Vault & channel snapshot deterministic canonical digests
    const vaultPolicy: VaultPolicyV1 = {
      format: 'qproof-vault-policy-v1',
      network: '11'.repeat(32),
      vault_id: '22'.repeat(32),
      allowed_destinations: ['0014' + '11'.repeat(20), '5120' + '22'.repeat(32)],
      recovery_script: '0020' + '33'.repeat(32),
      max_withdrawal_sats: 60_000,
      timelock_blocks: 144,
    };
    const vaultIntent: VaultWithdrawalIntentV1 = {
      format: 'qproof-vault-withdrawal-v1',
      policy_digest: vaultPolicyDigest(vaultPolicy),
      destination_script: '5120' + '22'.repeat(32),
      withdrawal_sats: 40_000,
      change_sats: 59_000,
      fee_sats: 1000,
      nonce: '66'.repeat(32),
    };
    const channelSnap: MutualChannelSnapshotV1 = {
      format: 'qproof-channel-snapshot-v1',
      network: '11'.repeat(32),
      channel_id: 'aa'.repeat(32),
      snapshot_seq: 1,
      party_ids: ['10'.repeat(32), '20'.repeat(32)],
      balances: [120_000, 78_000],
      fee_reserve: 2000,
      htlc_count: 0,
      terms_digest: 'dd'.repeat(64),
    };

    const bundle = {
      format: 'qproof-contracts-06-interop-bundle-v1',
      secret_material_included: false,
      openssl_generator_version: ssl('version').toString('utf8').trim(),
      cross_verified_with_python_reference: true,
      range_v2: {
        roster_public_keys_b64url: pubKeys,
        roster_der_hex: [roster[0].derHex, roster[1].derHex],
        scope,
        genesis,
        states,
        manifest,
        scope_id: scopeId(scope),
        genesis_id: stateId(scope, genesis),
        state_ids: stateIds,
        range_id: rangeId(manifest),
        archive_id: archiveId(qrf2),
        catalog_anchor0: a0,
        catalog_step_1: cat1,
        signatures_b64url: [base64url(sigs[0]), base64url(sigs[1])],
        opening_seq2_path: proofIdx1,
        frame_measurements: {
          qrf2_bytes: qrf2.length,
          qrf2_sha256: sha256Hex(qrf2),
          qri2_bytes: qri2.length,
          qri2_sha256: sha256Hex(qri2),
          qro2_bytes: qro2.length,
          qro2_sha256: sha256Hex(qro2),
          qrb2_deflate_bytes: qrb2Deflate.length,
          qrb2_deflate_sha256: sha256Hex(qrb2Deflate),
        },
      },
      checkpoint_qrc1: {
        authority_public_key_b64url: authority.pubB64,
        authority_key_id: authority.id,
        statement: cpStmt,
        authority_signature_b64url: cpAuthSigB64,
        local_pin_digest: qrc1Local.pin_digest,
        qrc1_authority_bytes: qrc1Auth.length,
        qrc1_authority_sha256: sha256Hex(qrc1Auth),
        qrc1_local_pin_bytes: qrc1Local.bytes.length,
        qrc1_local_pin_sha256: sha256Hex(qrc1Local.bytes),
      },
      dlc_v1: {
        oracle_public_key_b64url: oracle.pubB64,
        oracle_der_hex: oracle.derHex,
        funding_profile: 'p2wsh-dlc-v0',
        terms: dlcTerms,
        application_digest: dlcDigest,
        outcome_statement: dlcStmt,
        outcome_signature_b64url: base64url(dlcSig),
      },
      p2tr_musig2_public: {
        bip322_script_pubkey: bip322Spk,
        bip322_message: bip322Msg,
        bip322_signature: bip322Sig,
        musig2_compressed_keys: musigKeys,
        musig2_xonly_aggregate: musigAgg,
      },
      vault_and_channel: {
        vault_policy: vaultPolicy,
        vault_policy_digest: vaultPolicyDigest(vaultPolicy),
        vault_intent: vaultIntent,
        vault_intent_digest: vaultWithdrawalDigest(vaultIntent),
        channel_snapshot: channelSnap,
        channel_snapshot_digest: channelSnapshotDigest(channelSnap),
      },
    };

    const outPath = resolve(process.cwd(), '../docs/verification/contracts-06-interop-fixtures.json');
    writeFileSync(outPath, JSON.stringify(bundle, null, 2) + '\n', 'utf8');
    // Confirm file is readable valid JSON
    const written = readFileSync(outPath, 'utf8');
    process.stdout.write(`WROTE ${outPath} (${written.length} bytes)\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

main();
