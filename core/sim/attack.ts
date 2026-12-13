/**
 * Randomized attack runs against the real verifier code, old and new, with real cryptography.
 *
 * Each trial builds a fresh chain and plays a random schedule: an honest owner who may or may not commit
 * and timestamp; a Q-Day after which the attacker holds the output's secp256k1 key; attacker receipts with
 * or without timestamps, with forged height hints and junk proofs; attacker and honest custody links,
 * mined or left unconfirmed; tampered amounts; proofs shown on the wrong page; sources that do or do not
 * hold every receipt; verifier cutoffs before, after or absent. After every trial the invariants below are
 * checked against the new core (core/src). The shipped verifier (kept in cloud/src/vendor/qproof/custody.ts) is run on the
 * same attacker chains and its "verified" answers are counted.
 *
 *   I1 (THM 1)   An attacker chain reaches "standing" or "partial" only if the owner had no timestamp
 *                before Q-Day, or the source is incomplete and the cutoff is later than Q-Day.
 *   I2 (INV 14)  0 ≤ standing_sats ≤ claimed_qproof_sats ≤ value_sats.
 *   I3 (INV 10)  A link whose transaction is unconfirmed never reaches "standing" or "partial".
 *   I4 (INV 15)  A proof checked against another transaction's page is "invalid".
 *   I5 (INV 13)  A link with any amount changed is "invalid".
 *   I6 (THM 2)   An honest, confirmed link whose root was timestamped before Q-Day reaches "standing" when
 *                the verifier set a cutoff at or after the root's anchor (and the verifier's
 *                headers reach back to that anchor, and the output is not flooded).
 *   I7 (INV 22)  A second signed transfer of the same coins makes the honest link "invalid".
 *   I8 (3.1)     A flooded output (more receipts than a verifier checks) never gives the attacker standing.
 *   I9 (3.2)     A verifier whose headers start after the owner's timestamp never gives the attacker standing
 *                when it relies on completeness.
 *
 * Run: npm run sim -- [trials=300] [seed=1]
 * Every failure prints its trial number and seed; rerunning with that seed replays it exactly.
 */
import { Buffer } from 'buffer';
import { verifyCustody, custodyDigest, custodyContext, receiptDigest, shadowSign, type Proof, type Receipt } from '../src/index';
import { FakeChain, TEST_ALG, fund, makeReceipt, policy, publish, publishAndStamp, shadow, spend } from '../test/fixtures';
import { verifyCustody as oldVerifyCustody } from '../../cloud/src/vendor/qproof/custody';

const trials = Number(process.argv[2] ?? 300);
const seed0 = Number(process.argv[3] ?? 1);

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const failures: string[] = [];
const stats = { trials: 0, flooded: 0, lateHeaders: 0, equivocation: 0, attackerChains: 0, newAttackerStanding: 0, oldAttackerVerified: 0, oldAttackerVerifiedWhenProtected: 0, honestChains: 0, honestStanding: 0, tamper: 0, wrongPage: 0, unconfirmed: 0 };

async function trial(n: number, seed: number) {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const fail = (what: string) => failures.push(`trial ${n} seed ${seed}: ${what}`);
  const c = new FakeChain();
  const out = fund(c, 1 + Math.floor(r() * 90), 10_000 + Math.floor(r() * 90_000));
  c.mine(6);

  // Honest owner.
  const ownerMode = pick(['stamped', 'stamped', 'unstamped', 'none']);
  let honest: Receipt | null = null;
  if (ownerMode === 'stamped') honest = await publishAndStamp(c, makeReceipt(out, 31), 6);
  else if (ownerMode === 'unstamped') { honest = makeReceipt(out, 31); publish(c, honest); }
  const ownerAnchor = ownerMode === 'stamped' ? c.tip - 6 : null;
  c.mine(Math.floor(r() * 3));
  const qday = c.tip; // the attacker learns the key after this block

  // Attacker receipt, made after Q-Day.
  c.mine(1);
  const atkMode = pick(['stamped', 'unstamped', 'hint', 'junk']);
  let atk = makeReceipt(out, 66, 'mainnet', '2001-01-01T00:00:00Z');
  if (atkMode === 'stamped') atk = await publishAndStamp(c, atk, 6);
  else {
    if (atkMode === 'hint' || atkMode === 'junk')
      atk = { ...atk, anchor: { type: 'opentimestamps', digest: receiptDigest(atk), proof: atkMode === 'junk' ? 'eA==' : Buffer.from('not a proof').toString('base64'), bitcoin_block_height: 1 } };
    publish(c, atk);
    c.mine(6);
  }

  // Flooding: the attacker fills the output with junk receipts ahead of the owner's (in 5% of trials).
  const flood = r() < 0.05;
  if (flood) for (let i = 0; i <= 256; i++) publish(c, makeReceipt(out, 66, 'mainnet', `2026-12-09T09:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`));
  if (flood) { const k = out.txid + ':0'; const all = c.receipts.get(k)!; c.receipts.set(k, [...all.filter(x => x.claim.qproof_key !== shadow(31).public_key), ...all.filter(x => x.claim.qproof_key === shadow(31).public_key)]); }
  // A verifier whose header source starts after the owner's anchor (in 20% of trials).
  const lateHeaders = ownerAnchor !== null && r() < 0.2;
  if (lateHeaders) { const real = c.headers; const from = ownerAnchor! + 1; c.headers = { kind: 'trusted', merkleRootAt: async (h: number) => (h < from ? null : real.merkleRootAt(h)), tipHeight: real.tipHeight }; }
  const complete = r() < 0.5;
  const cutoff = pick<number | null>([null, qday, qday + 3, ownerAnchor ?? qday]);
  const pol = policy(cutoff);
  c.complete = complete;
  if (!complete && honest && r() < 0.7) c.receipts.set(out.txid + ':0', (c.receipts.get(out.txid + ':0') ?? []).filter(x => x !== honest && receiptDigest(x) !== receiptDigest(honest!)));

  // Attacker chain from its own root.
  const evil = spend(c, [{ txid: out.txid, vout: 0, value: out.value, qproof_sats: out.value, proof: { type: 'B', receipt: atk } }], [out.value - 500], 66, [shadow(67).key_id]);
  const attackerSpends = r() < 0.5;
  const minedEvil = attackerSpends && r() < 0.8;
  if (minedEvil) c.mine(6);
  else c.dropPending(evil.txid);
  stats.attackerChains++;
  const rep = await verifyCustody(evil.link, c, pol, { txid: evil.txid, vout: 0 });
  const stood = rep.verdict === 'standing' || rep.verdict === 'partial';
  if (stood) stats.newAttackerStanding++;
  const ownerBefore = ownerAnchor !== null && ownerAnchor <= qday;
  if (stood && ownerBefore && !(!complete && cutoff !== null && cutoff > qday)) fail(`I1: attacker standing (${JSON.stringify({ ownerMode, atkMode, complete, cutoff, qday, ownerAnchor, flood, lateHeaders })})`);
  if (stood && flood) fail('I8: flooded output gave the attacker standing');
  if (stood && lateHeaders && ownerBefore && cutoff === null) fail('I9: attacker standing with headers that cannot see the owner');
  if (flood) stats.flooded++;
  if (lateHeaders) stats.lateHeaders++;
  if (rep.output && !(0 <= rep.output.standing_sats && rep.output.standing_sats <= rep.output.claimed_qproof_sats && rep.output.claimed_qproof_sats <= rep.output.value_sats)) fail('I2');
  if (!minedEvil) { stats.unconfirmed++; if (stood) fail('I3: unconfirmed attacker link has standing'); }

  // The shipped verifier on the same chain.
  const oldSource = { txHex: async (id: string) => (await c.transaction(id))?.hex ?? null, proof: async (d: string) => (await c.proof(d)) as any };
  const old = await oldVerifyCustody(evil.link as any, oldSource);
  if (old.ok) { stats.oldAttackerVerified++; if (ownerBefore) stats.oldAttackerVerifiedWhenProtected++; }

  // Honest chain, if the owner committed.
  if (honest) {
    const ownerProof: Proof = { type: 'B', receipt: honest };
    // The honest spend competes with the attacker's for the same output; only one can confirm.
    if (!attackerSpends) {
      const good = spend(c, [{ txid: out.txid, vout: 0, value: out.value, qproof_sats: out.value, proof: ownerProof }], [out.value - 300], 31, [shadow(32).key_id]);
      const minedGood = r() < 0.8;
      if (minedGood) c.mine(6);
      else c.dropPending(good.txid);
      c.proofs.set(custodyDigest(good.link), { type: 'C', link: good.link });
      if (complete) c.receipts.set(out.txid + ':0', [...(c.receipts.get(out.txid + ':0') ?? []).filter(x => receiptDigest(x) !== receiptDigest(honest!)), honest]);
      stats.honestChains++;
      const g = await verifyCustody(good.link, c, pol, { txid: good.txid, vout: 0 });
      if (g.verdict === 'standing') stats.honestStanding++;
      if (!minedGood && (g.verdict === 'standing' || g.verdict === 'partial')) fail('I3: unconfirmed honest link has standing');
      if (minedGood && ownerBefore && !flood && !lateHeaders && cutoff !== null && cutoff >= ownerAnchor! && g.verdict !== 'standing')
        fail(`I6: honest chain lacks standing (${g.verdict}, ${g.reason}, ${JSON.stringify({ complete, cutoff, ownerAnchor, roots: g.roots.map(x => x.status) })})`);
      // I4: the honest proof shown on the attacker's page.
      stats.wrongPage++;
      if ((await verifyCustody(good.link, c, pol, { txid: evil.txid, vout: 0 })).verdict !== 'invalid') fail('I4');
      // I5: any amount changed.
      stats.tamper++;
      const t = structuredClone(good.link);
      const field = pick(['qproof_sats', 'value_sats'] as const);
      t.transfer.outputs[0][field] += pick([1, -1, 1000]);
      if ((await verifyCustody(t, c, pol, { txid: good.txid, vout: 0 })).verdict !== 'invalid') fail('I5');
      // I7: the owner signs a second, different transfer of the same coins; both links become invalid.
      if (r() < 0.25) {
        stats.equivocation++;
        const twin = structuredClone(good.link);
        twin.transfer.outputs[0].recipient_key_id = shadow(77).key_id;
        twin.transfer.issued_at = '2026-12-09T12:00:00Z';
        twin.signature = shadowSign(new Uint8Array(32).fill(31), twin.transfer, custodyContext(twin.transfer), TEST_ALG);
        c.proofs.set(custodyDigest(twin), { type: 'C', link: twin });
        if ((await verifyCustody(good.link, c, pol, { txid: good.txid, vout: 0 })).verdict !== 'invalid') fail('I7');
      }
    }
  }
  stats.trials++;
}

const start = Date.now();
for (let i = 0; i < trials; i++) await trial(i, seed0 * 100_003 + i);
console.log(JSON.stringify({ seed: seed0, seconds: Math.round((Date.now() - start) / 1000), ...stats, failures: failures.length }, null, 1));
for (const f of failures.slice(0, 20)) console.log('FAIL ' + f);
process.exit(failures.length ? 1 : 0);
