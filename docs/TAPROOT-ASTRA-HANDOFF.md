# Taproot adjunct: Astra qualification handoff

> Historical preparation notes. See the [current opt-in protocol](TAPROOT-STANDING.md) and [verification report](TAPROOT-QUALIFICATION.md) for the subsequent implementation, tests and remaining limits.

Status: REFERENCE_REPLAY_PASS / TYPESCRIPT_STAGED_SYNTAX_PASS / RUNTIME_UNQUALIFIED.

This is a generic Q-Proof extension in the contributor fork of timechainimmortality/q-proof. It has no QproofVM, EspressoVM, BitVM, bridge or proof-backend dependency. The upstream base is 6ba3979066d9c4773f98c1cbf34d3df65dbbedb6; the staged implementation and tests are at 468d511992a83f8b29b98b5c8aa1661695a28509. The existing production entry point, Type B/C formats, standing algorithm and wallet/explorer code are unchanged.

## Prepared files

- docs/TAPROOT-ADJUNCT.md: fixed-width, 273-byte setup and 66-byte dual-fingerprint adjunct; independent timestamp and explicit limitations.
- docs/TAPROOT-FUNDING-EVIDENCE.md: actual SLH-DSA reference funding statement.
- core/sim/taproot_adjunct.py and core/sim/taproot_funding_evidence.py: independently runnable Python/OpenSSL references and committed receipts.
- core/src/taproot-adjunct.ts: experimental construction, exact funding-byte/outpoint checks, typed pinned evidence, upstream shadowVerify, candidate signed-record OTS digest. Not exported from index.ts.
- core/test/taproot-adjunct.test.ts: official BIP341 vector, both reference fixtures, actual upstream SLH signatures and malformed/replayed evidence, fake-chain SPV/OTS primitives and explicitly opt-in bidirectional OpenSSL interoperability.

The TypeScript candidate pins the setup and expected outpoint independently of the presented evidence. It verifies the actual parsed transaction bytes, value, output script and shadow signature. Its ok verdict is conditional on independently authenticated pins and is not a standing or confirmation verdict. The new candidate OTS digest is SHA256 of the dual fingerprint of setup salt || ASCII("QPROOF/TAPROOT-FUNDING-RECORD/v1\n") || canonical({statement,shadow_key,signature,control_block}). The setup salt reuse is a proposed domain-separated convention, not a finalized wire decision. Review privacy, independent salt derivation and compatibility before publication. The opening and final funding signature do not establish role consent. They do not establish when compromise occurred.

## Evidence replayed in the preparatory environment

| Gate | Status |
| --- | --- |
| Python BIP341/adjunct reference | 196/196, exact receipt replay |
| Python/OpenSSL 3.5.5 real SLH funding reference | 58/58, exact receipt replay |
| TypeScript source and new test syntax | PASS, Node v22.16.0 --experimental-strip-types --check |
| Full TypeScript typecheck, npm tests, OpenSSL/noble interoperability | NOT RUN |
| Native Bitcoin Core regtest | NOT RUN |
| Consensus-enforced PQ payout | Not claimed |

The container could not resolve github.com, and offline npm lookup returned ENOTCACHED for bitcoinjs-lib@7.0.5 and @noble/secp256k1@3.1.0. No bitcoind or bitcoin-cli executable was available. Syntax parsing is not dependency resolution, typechecking or runtime testing. The TypeScript code needs qualification against the actual locked dependencies. An upstream draft PR attempt returned HTTP 403 Resource not accessible by integration. Do not repeat or bypass the write restriction; the maintainer or authorized contributor can open a PR from the fork.

Git blob identities of the preparatory sources and receipts:

| Path | Git blob SHA-1 |
| --- | --- |
| core/sim/taproot_adjunct.py | f492c01884e8917cdc3342bc1b0276f81ae04ccc |
| docs/verification/taproot-adjunct-reference.json | e7882a5f279720b09b02f3f0159388259d09b014 |
| core/sim/taproot_funding_evidence.py | 3bd4f5b6ddb74976c29517b3fafedc711f81f637 |
| docs/verification/taproot-funding-evidence.json | 94255e7c1ac133457a0092ceed28295b224be02e |
| core/src/taproot-adjunct.ts | 59f9e456827bcaa023de72d0bef764e929bb2925 |
| core/test/taproot-adjunct.test.ts | 769a56a79a6cdc6fe364fdbe89eba32ea41977bf |

## Qualification campaign

Use Node >=22, the existing core package lock, Python 3.13.5 (or record actual version) and OpenSSL 3.5+ with FIPS 205 context support. Pin a supported Bitcoin Core version and verify its release checksum. Run only synthetic fixtures and isolated regtest. No production keys or live funds. Read any applicable AGENTS.md, SECURITY.md, core/CORE.md, core/VERIFICATION.md and the two Taproot design documents.

From repository root:

    python3 core/sim/taproot_adjunct.py > /tmp/adjunct.json
    cmp /tmp/adjunct.json docs/verification/taproot-adjunct-reference.json
    python3 core/sim/taproot_funding_evidence.py > /tmp/funding.json
    cmp /tmp/funding.json docs/verification/taproot-funding-evidence.json
    cd core
    npm ci
    npm run typecheck
    npm test
    QPROOF_TAPROOT_OPENSSL=1 node --import tsx --test test/taproot-adjunct.test.ts
    npm run model
    npm run sim -- 2000 1

The OpenSSL receipt contains a version string; an alternate version must be recorded rather than treated as a cryptographic mismatch. The opt-in interop test must execute, not skip. Record stdout, exact versions, counts, timing, hashes and failures. Fix actual defects without weakening checks. Preserve the original references and receipts.

### Gate A: native core and exact evidence

Qualify the candidate against the pinned dependencies. Check all official BIP341 vectors applicable to its supported shape; test odd/even parity, lexicographic branch order, invalid points, exact leaf/version and CompactSize, control paths at depth 0/6/127/128, malformed encoding and bounded work. Add independent implementation differential checks. Cross-verify SLH in both directions with the actual upstream shadow-key.ts and OpenSSL. Exercise full transaction parsing, multi-output funding and wrong vout, amount, script, outpoint, network, nonce, key, policy, context and evidence digest. Test exact input size bounds and reject malformed or unsupported objects. Distinguish public test fixture keys from secrets.

### Gate B: timestamp and chain relation

Extract or reuse a narrowly typed digest-to-OTS anchor verifier without changing existing receipt verification behavior. Independently derive the digest of the exact signed record and check detached OTS proof against a verifier-pinned header snapshot. Reuse spv.confirmations and policyProblem where applicable. Explicitly pin the mapping between the candidate's genesis hash and the existing Network/Policy/ChainSource. Mainnet requires validated headers; regtest is an isolated harness, not a new production network. Enforce confirmation depth and cutoff for funding and timestamps, separate test-chain/main-chain anchor cutoffs, and distinguish missing, malformed, immature, after-cutoff and unchecked evidence. Verify that both anchor and funding inclusion are from consistent local chain views. Test reorg and evidence withholding, and never infer provenance from a timestamp alone. A successful signature, supplied boolean, claimed height, or proof of script-tree inclusion alone must never promote an output to standing.

### Gate C: generic contract authority

Propose a small, versioned canonical setup-consent policy for a constrained class of contracts, with explicit independently authenticated original participant identities, roles, eligible Bitcoin authorization relation, required consent threshold and shadow-key policy. Commit this policy to the setup fingerprint. Separate the pre-funding agreement from the actual funding statement to avoid self-reference. Decide and document whether finalized graph intent belongs in a new signed domain; keep generic application policy opaque to the core until separately validated. If role authority cannot be derived from a supported script/identity relation, return unresolved. Permissionless dispute paths and arbitrary satisfiable scripts are not owner authority. Explicitly state the pre-compromise provenance assumptions and what the verifier must already know. Test missing consent, unrelated signatures, wrong threshold, duplicates, conflicting agreements, overlapping keys, nonce reuse, repeated funding, reorg and cutoffs. Analyze whether a Type B extension is justified, including the existing INV 11/12/23 and Type C conservation; if not, retain a separate typed contract-evidence result. Do not weaken legacy Type B or C.

### Gate D: native regtest

Build two small independent synthetic P2TR trees (a keypath control and a multi-leaf script-path contract), with and without the adjunct. Generate actual isolated-regtest funding transactions and confirm them. Verify the exact BIP341 script path and control block against Core and exercise ordinary authorized script-path spends. The adjunct must never be usable as a spend. Test wrong control, wrong script, wrong parity and genuine reorg invalidation, and compare key-path compatibility. Rebuild affected transaction IDs and signatures; no retrofit of an existing funded output. Measure stripped bytes, witness bytes, weight and vsize against a matched baseline, including depth-six CompactSize and rounding; document any extra independent timestamp publication. Keep the test isolated, use public synthetic fixtures, and retain only safe public receipts. Do not claim a key-path or economic recovery guarantee after full ECC compromise.

### Gate E: upstream-quality delivery

Keep the implementation opt-in until reviewed. Do not mix application-specific VMs into the generic core. Preserve legacy results and run the complete baseline tests. Add concise protocol rationale, test coverage, trust assumptions, negative results and reproducible native receipts, and consider a small bounded formal model for authorization/standing invariants. Commit and push all shareable partial or positive results to the named research branch; verify remote commit and evidence blobs. Open/update an upstream draft PR only with authorized access, otherwise provide the manual compare URL. No release, mainnet spend or claim of consensus-level post-quantum enforcement.
