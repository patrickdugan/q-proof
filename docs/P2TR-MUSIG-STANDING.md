# QPROOF-P2TR-02 / QPROOF-MUSIG-01: public verification baseline

Status: PUBLIC_REFERENCE_PASS; receipt and contract integration remain unqualified. This parallel branch starts at qualified Taproot contract standing commit cf0de7edc4ae8804169efe32a9736470f56f128e. The DLC application work remains on its own branch. No production source, existing wire format or wallet behavior changes.

## Ordinary P2TR enrollment

An existing P2TR output can authenticate a Q-Proof claim with a BIP322 key-path message signature. This option needs no new output or adjunct. Enrollment must still use the actual funding output, shadow signature and independently verified timestamp, under the verifier's pre-compromise policy. A valid message signature only establishes authorization under the output key at the time of signing. It cannot determine how many people control that key or whether there is a hidden script tree.

The standalone Python experiment verifies the explicit simple (smp) P2TR key-path profile against public BIP322 vectors. It accepts one canonical witness item, with a 64-byte Schnorr signature or a 65-byte signature ending in SIGHASH_ALL; only the former has a positive public fixture in this experiment. The BIP322 virtual transactions and BIP341 signing digest bind the message to the exact output script. The candidate intentionally refuses prefixless fallback, full signatures, proof-of-funds signatures, script-path witnesses and annexes. This is a conservative local profile, not a complete BIP322 implementation. One official prefixless fixture was also tested after adding its explicit smp prefix; the original form is deliberately refused.

A key-only output and an output with a hidden script tree have the same P2TR script template. For Q-Proof, the key-path verifier should therefore describe output-level authorization. An assertion of sole ownership needs independent evidence; individual participation in an aggregate key needs a separate enrollment policy. Arbitrary script satisfiability is not owner identity.

For newly constructed single-key outputs an adjunct-only tree is another possibility. BIP341 treats an absent root and a leaf root differently. It changes the funded output key while keeping the output length and ordinary key-path witness length unchanged. The existing generic graft requires a nonempty original tree; support for an adjunct-only tree needs a separately specified format and native qualification. Retrofitting a funded output requires a new transaction.

## MuSig2 consent

The public KeyAgg reference implements ordered compressed BIP327 keys and public tweaks. All five positive and five error cases from the pinned official key-aggregation vector file pass. The candidate enrollment filter then restricts the public aggregation relation to 2–16 distinct BIP340 identities. It deliberately rejects repeated keys and opposite-parity encodings of the same x-coordinate as separate participants, even where raw BIP327 allows them. This is a policy on counting independent consent, not a modification to MuSig2. It does not prove that distinct keys have distinct controllers.

Use the exact ordered compressed list, including parity, when recomputing the aggregate. Sorting must be explicit and agreed before consent. Preserve the x-only aggregate internal key and the exact applicable tweak/root context. The present public aggregation tests cover the untweaked aggregate and two official invalid tweaks; BIP341 output tests separately cover no tree and one leaf. No signing sessions, secret-key processing or nonce handling are included.

Proposed future contract policy: authenticated participant identities and ordered compressed keys, n-of-n consent to one canonical agreement, exact public aggregate/internal-key and output relation, and the existing shadow authority and timestamp evidence. Each participant's approval must be independently verified. A single aggregate signature alone is not a proof of the asserted identity mapping. Preserve the existing threshold-leaf policy separately. For a contract with a script tree use the existing adjunct if the profile and original root are qualified. For a key-only MuSig2 contract independent timestamped consent can avoid a tree modification altogether.

## Evidence

Reference code: [core/sim/p2tr_musig_reference.py](../core/sim/p2tr_musig_reference.py). Python 3.13.5, standard library only. Two local executions produced identical JSON receipts.

| Check family | Passed |
| --- | ---: |
| BIP322 public messages | 2 |
| Restricted-profile rejection checks | 18 |
| BIP327 positive official vectors | 5 |
| BIP327 official error cases | 5 |
| Participant policy | 7 |
| BIP341 output derivation | 2 |
| Total | 39 |

Reproduce from repository root:

    python3 core/sim/p2tr_musig_reference.py > /tmp/p2tr-musig.json
    cmp /tmp/p2tr-musig.json docs/verification/p2tr-musig-reference.json

Tested LF source SHA-256: 1e5477db68e83e3bc9c6d5c993e0a3640f5bca4b51b237e873b9889dcac273f2
Receipt SHA-256: 6d74b3d904ac2052635c965fd526bb6d31d5a8e93706f316a7ba362d461d23c6

Sources: bitcoin/bips at c1adae92e056679a24d0849d46a9909e5f3cbf93, BIP322 2.1.0, BIP327 1.0.5 and BIP341. Public fixture projections from bip-0322/basic-test-vectors.json (blob f32a5bf45ae8b19ca33d0763669f5718879c82f4), bip-0322/generated-test-vectors.json (blob 4677eea4544b9fef4814c85640ff109a4d887264), bip-0327/vectors/key_agg_vectors.json (blob 45d12e9430b080dafaaeb63cbd4c9f9a61f09255), and bip-0341/wallet-test-vectors.json (blob 11261b00ba24afb90b62109505d9ca5ddd773b3b). Only public data are included in this reference. Variable-time code is unsuitable for secret data.

## Native integration gate

1. Implement a narrowly scoped, reviewed TypeScript BIP322 key-path verification arm using pinned upstream libraries. Verify exact claim binding, actual output script, network/address, canonical signature encoding and the existing PQ receipt signature. Qualify both allowed hash types, including a positive explicit SIGHASH_ALL fixture. Decide whether a new receipt format is needed; preserve all legacy rules. Review how this new receipt authority interacts with competing roots, cutoff, Type C conservation and script-control requirements.
2. Add opt-in MuSig2 public aggregate consent through a reviewed BIP327 library with pinned versions. Independently verify the original identity-to-key mapping and each consent, preserve canonical key ordering and relevant tweak policy, and integrate with the existing contract-standing verifier. Count distinct authenticated participants, not repeated keys. Qualify all applicable public vector cases and malformed inputs; no new signing or nonce-generation implementation is required.
3. Exercise ordinary key-path outputs, aggregated key-path outputs and adjunct-only trees with public synthetic fixtures and isolated regtest. Compare matched costs and distinguish output-level standing from contract entitlement. Do not promote an application-specific entitlement to a transferable custody balance without a separate conservation and authority argument.

This campaign does not perform TypeScript or native Core tests, verify actual Q-Proof receipts or signatures under the consent relation, or rerun the earlier Taproot/DLC campaigns. The local container could not resolve github.com for git access and had no bitcoind executable; commits use the authenticated GitHub connector. All production and independent review gates remain open. No ECC-compromise protection at Bitcoin consensus or guaranteed recovery is claimed.
