import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonical } from '../src/canonical';
import { bytesEqual, fromHex, sha256Hex, toHex, utf8 } from '../src/hash';
import { decode64url } from '../src/shadow-key';
import {
  archiveId,
  buildRangeProof,
  catalogAnchorEmpty,
  catalogExtend,
  channelSnapshotDigest,
  compactIndexFromFull,
  decodeCompactIndex,
  decodeFullRange,
  decodeSelectiveOpening,
  dlcApplicationDigest,
  encodeBodyArchive,
  encodeFullRange,
  encodeSelectiveOpening,
  enrolledMusig2InternalKey,
  evaluateDlcEntitlement,
  exportLocallyPinnedCheckpoint,
  importCheckpoint,
  rangeId,
  rangeManifestV2,
  reconstructFullFromIndexAndBody,
  scopeId,
  stateId,
  vaultPolicyDigest,
  vaultWithdrawalDigest,
  verifyBip322SimpleP2tr,
} from '../src/contracts';

const bundle = JSON.parse(
  readFileSync(new URL('../../docs/verification/contracts-06-interop-fixtures.json', import.meta.url), 'utf8'),
);

test('Canonical cross-language interop fixture bundle verifies end-to-end in TypeScript', () => {
  assert.equal(bundle.format, 'qproof-contracts-06-interop-bundle-v1');
  assert.equal(bundle.secret_material_included, false);

  // 1. Range v2 hashes, SLH signatures, QRF2/QRI2/QRO2/QRB2 exact byte hashes, and catalog chain
  const r = bundle.range_v2;
  assert.equal(scopeId(r.scope), r.scope_id);
  assert.equal(stateId(r.scope, r.genesis), r.genesis_id);
  assert.deepEqual(r.states.map((s: typeof r.genesis) => stateId(r.scope, s)), r.state_ids);
  const manifest = rangeManifestV2(r.scope, r.genesis, r.states);
  assert.equal(canonical(manifest), canonical(r.manifest));
  assert.equal(rangeId(manifest), r.range_id);

  const sigs: [Uint8Array, Uint8Array] = [
    decode64url(r.signatures_b64url[0]),
    decode64url(r.signatures_b64url[1]),
  ];
  const qrf2 = encodeFullRange(manifest, sigs, r.genesis, r.states);
  assert.equal(qrf2.length, r.frame_measurements.qrf2_bytes);
  assert.equal(sha256Hex(qrf2), r.frame_measurements.qrf2_sha256);
  assert.equal(archiveId(qrf2), r.archive_id);

  const decFull = decodeFullRange(r.scope, r.roster_public_keys_b64url, qrf2);
  const qri2 = compactIndexFromFull(r.scope, decFull);
  assert.equal(qri2.length, r.frame_measurements.qri2_bytes);
  assert.equal(sha256Hex(qri2), r.frame_measurements.qri2_sha256);
  const decIdx = decodeCompactIndex(r.scope, r.roster_public_keys_b64url, qri2);

  const path = buildRangeProof(manifest, r.state_ids, 1);
  assert.deepEqual(path, r.opening_seq2_path);
  const qro2 = encodeSelectiveOpening({
    manifest,
    signatures: sigs,
    seq: 2,
    state_id: r.state_ids[1],
    path,
  });
  assert.equal(qro2.length, r.frame_measurements.qro2_bytes);
  assert.equal(sha256Hex(qro2), r.frame_measurements.qro2_sha256);
  decodeSelectiveOpening(r.scope, r.roster_public_keys_b64url, qro2);

  const qrb2 = encodeBodyArchive(r.genesis, r.states, 'deflate');
  assert.equal(bytesEqual(reconstructFullFromIndexAndBody(decIdx, qrb2), qrf2), true);

  const a0 = catalogAnchorEmpty({ scope: r.scope_id, genesis: r.genesis_id, capacity: 32 });
  assert.equal(a0, r.catalog_anchor0);
  assert.equal(catalogExtend(a0, r.range_id, r.archive_id), r.catalog_step_1);

  // 2. QRC1 checkpoint (authority-signed and local-pin)
  const cp = bundle.checkpoint_qrc1;
  const authPayload = {
    authentication: 'authority-signed' as const,
    statement: cp.statement,
    authority_key_id: cp.authority_key_id,
    authority_public_key: cp.authority_public_key_b64url,
    signature: cp.authority_signature_b64url,
  };
  const authJson = utf8(canonical(authPayload));
  const lenBuf = new Uint8Array(4);
  new DataView(lenBuf.buffer).setUint32(0, authJson.length, false);
  const qrc1Auth = new Uint8Array(8 + authJson.length);
  qrc1Auth.set(utf8('QRC1'), 0);
  qrc1Auth.set(lenBuf, 4);
  qrc1Auth.set(authJson, 8);
  assert.equal(sha256Hex(qrc1Auth), cp.qrc1_authority_sha256);
  const impAuth = importCheckpoint(r.scope, r.genesis_id, qrc1Auth, {
    mode: 'authority-key',
    authority_public_key: cp.authority_public_key_b64url,
  });
  assert.deepEqual(impAuth.statement, cp.statement);

  const localExp = exportLocallyPinnedCheckpoint(cp.statement);
  assert.equal(localExp.pin_digest, cp.local_pin_digest);
  assert.equal(sha256Hex(localExp.bytes), cp.qrc1_local_pin_sha256);

  // 3. DLC v1 oracle SLH signature & application_digest
  const d = bundle.dlc_v1;
  assert.equal(dlcApplicationDigest(d.terms), d.application_digest);
  const dlcVerdict = evaluateDlcEntitlement(
    d.terms,
    d.application_digest,
    d.terms.funding_sats,
    d.oracle_public_key_b64url,
    [{ statement: d.outcome_statement, signature: d.outcome_signature_b64url }],
    110,
    d.funding_profile,
  );
  assert.equal(dlcVerdict.status, 'event-entitlement');
  if (dlcVerdict.status === 'event-entitlement') assert.equal(dlcVerdict.event, 'UP');

  // 4. BIP322 & BIP327 public vectors
  const pm = bundle.p2tr_musig2_public;
  assert.equal(
    verifyBip322SimpleP2tr(fromHex(pm.bip322_script_pubkey), utf8(pm.bip322_message), pm.bip322_signature),
    true,
  );
  assert.equal(toHex(enrolledMusig2InternalKey(pm.musig2_compressed_keys.map(fromHex))), pm.musig2_xonly_aggregate);

  // 5. Vault & Channel canonical digests
  const vc = bundle.vault_and_channel;
  assert.equal(vaultPolicyDigest(vc.vault_policy), vc.vault_policy_digest);
  assert.equal(vaultWithdrawalDigest(vc.vault_intent), vc.vault_intent_digest);
  assert.equal(channelSnapshotDigest(vc.channel_snapshot), vc.channel_snapshot_digest);
});
