# Q-Proof Cloud

The server side of Q-Proof on AWS: a **fingerprint registry**, a **signed append-only ledger** and **Bitcoin
timestamps** (OpenTimestamps), with the **public explorer**, as infrastructure-as-code (AWS CDK).

`npm run synth` only writes a CloudFormation template; `cdk deploy` creates billable resources and must be run
by someone with the AWS account's approval.

## What it does

The registry is an untrusted record-keeper. It accepts only the SHA-256 fingerprint of a receipt or custody
proof, never the proof itself, so it never sees a Bitcoin public key, address, shadow key or signature. The
proof stays with its owner and travels payer to payee; any surviving copy of the proof, with any surviving
copy of its timestamp, is enough to check it.

1. The app computes a proof's fingerprint on the phone and, if publishing is on, sends exactly
   `{"digest": "<64 hex>"}` to `POST /v1/fingerprints`. Any other field is refused.
2. Every 10 minutes the worker:
   - records each new fingerprint as a ledger event ("received by this registry at this time");
   - seals new events into a **ledger head** (SHA-384 Merkle tree) and signs it with an **ML-DSA-65 key that
     never leaves AWS KMS** (`ML_DSA_SHAKE_256`, RAW);
   - aggregates new fingerprints and heads into one OpenTimestamps submission to at least two public
     calendars, later upgrades them, and accepts a Bitcoin attestation only if it matches that block's Merkle
     root on two independent providers with 6 confirmations.
3. Public calendars attest only on Bitcoin mainnet, so a registry serving signet or testnet4 checks its
   timestamps against mainnet providers (`ANCHOR_PROVIDERS`, default Blockstream and mempool.space).
4. The app checks the head signature against the pinned key, checks the timestamp against block headers
   itself with the Q-Proof core, and recomputes the fingerprint from the proof it holds. Nothing the registry
   says is taken on trust.

## Layout

```
src/handlers.ts        Lambda entry points (api, worker); network and provider settings
src/lib/registry.ts    submit, status, feed, worker cycle
src/lib/ots.ts         OpenTimestamps format, aggregation, calendar submit/upgrade (allow-listed)
src/lib/merkle.ts      ledger Merkle tree
src/lib/esplora.ts     chain view; two-provider agreement
src/lib/signer.ts      KMS ML-DSA-65 signer (+ local signer for tests)
src/lib/store.ts       DynamoDB single-table store (+ memory store for tests)
src/vendor/            frozen copies used only to build test fixtures; a test fails if they drift
infra/stack.ts         CDK stack
scripts/dev-server.ts  local API + explorer on one origin (no AWS), `--demo` seeds sample data
```

## API

| Method | Path | |
| --- | --- | --- |
| POST | `/v1/fingerprints` | `{ "digest": "<64 hex>" }` → `{ digest, status, created }`; nothing else is accepted |
| GET | `/v1/fingerprints/{digest}` | status, ledger event and inclusion path, OpenTimestamps anchor |
| GET | `/v1/feed?limit=&before=` | newest first |
| GET | `/v1/stats` | counts and latest head height |
| GET | `/v1/heads/latest`, `/v1/heads/{n}` | signed head, its events, its anchor |
| GET | `/v1/service` | registry ML-DSA-65 public key and fingerprint, network, anchor network |

Head signature: ML-DSA-65 over UTF-8 `"QPROOF/REGISTRY-HEAD/v1\n" + canonical(head)`, empty context (KMS).

## Run locally

```sh
npm ci
npm test                         # registry, OpenTimestamps, Merkle, routing, CDK assertions
npx tsx scripts/dev-server.ts --demo
# open http://127.0.0.1:8787 ; Android emulator reaches it at http://10.0.2.2:8787
```

## Deploy (needs approval: creates billable resources)

Prerequisites: AWS CLI v2 with an SSO/role session, Node 22+, `npx cdk bootstrap` once per account/region.
The stack defaults to **us-east-1** because CloudFront's WAF and certificate must live there.

```sh
npm ci && npm run build
npx cdk diff
npx cdk deploy -c alarmEmail=ops@example.com            # optional: -c domainName=explorer.example.com -c certificateArn=arn:aws:acm:us-east-1:...
```

The network is `signet` unless `-c network=testnet4` or `-c network=mainnet` is given; each network gets its
own stack. `-c chainProviders=...` and `-c anchorProviders=...` override the default Esplora providers (at
least two each).

Recommended for production: create the ML-DSA-65 key in a **separate security account**, allow this account's
worker role `kms:Sign` and `kms:GetPublicKey` on it, and pass `-c signingKeyArn=...`. Publish the key
fingerprint (`/v1/service` → `service_id`) through an independent channel.

After deploying, set `QPROOF_CLOUD_URL` in `app/blue_modules/qproof/registry-config.ts` to the
`ExplorerUrl` output and ship new app builds. Until then the apps keep receipts on the device and say so.

### Rough monthly cost at pilot traffic

Lambda, API Gateway, DynamoDB on-demand and CloudFront stay within or near the free tier at a few thousand
requests a day. The fixed costs are the WAF web ACL (about $5 plus $1 per rule, 3 rules) and the KMS key
(about $1 plus signing requests). Expect roughly **$10–15 a month** before traffic grows. Check the
[AWS Pricing Calculator](https://calculator.aws/) for the chosen region; disable WAF with `-c enableWaf=false`
to drop most of the fixed cost.

## Known limits

- Confirmations come from two public Esplora providers that must agree. Wallets do not rely on this: they
  check timestamps against block headers themselves.
- The registry operator could show different ledgers to different clients. Heads are chained, signed and
  timestamped in Bitcoin, and the app pins the key, but clients do not yet gossip heads.
- A fingerprint reveals nothing about the coin, but publishing one tells the registry that someone used
  Q-Proof at that time. Users can turn publishing off; their proofs then never leave the phone.
- The OpenTimestamps proof format is implemented here and round-trip tested; it has not yet been checked with
  the official `ots` client.
