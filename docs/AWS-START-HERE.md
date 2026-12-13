# Q-Proof server: what to set up on AWS

Everything the server side needs is in this folder. One command deploys all of it into one AWS account.

## What is what

| Folder | What it is | Deployed as |
| --- | --- | --- |
| `cloud/` | The Q-Proof registry: API, background worker, signing key, database, website hosting and firewall, written as AWS CDK code (TypeScript). | DynamoDB table, 2 Lambda functions, HTTP API, KMS ML-DSA-65 key, EventBridge schedule (every 10 min), private S3 bucket, CloudFront, WAF |
| `explorer/` | The public Q-Proof explorer website, already built (`explorer/dist`). | Uploaded to the S3 bucket by the same deploy; served by CloudFront |
| `docs/DEPLOY-AWS.md` | Step-by-step deploy guide (about 30 minutes). | |

Region: **us-east-1** (CloudFront's firewall and certificates must live there).
Cost: roughly **$10–15 a month** at pilot traffic (WAF about $8, KMS key about $1, the rest near the free tier).

## Steps, in short

Follow `docs/DEPLOY-AWS.md`. In short:

```sh
cd cloud
npm ci
npm run build            # bundles the server code (the tests need it)
npm test                 # 25 tests, all must pass
npx cdk bootstrap aws://<ACCOUNT_ID>/us-east-1     # once per account
npx cdk diff             # review what will be created
npx cdk deploy           # optional: -c alarmEmail=... -c domainName=... -c certificateArn=...
```

Then check it:

```sh
curl -s https://<ExplorerUrl host>/v1/service
curl -s https://<ExplorerUrl host>/v1/stats
```

## What to send back

When `cdk deploy` finishes it prints outputs. Send back these two values. Nothing else is needed to finish
the apps.

| # | Value | Where to find it | Example |
| --- | --- | --- | --- |
| 1 | **Explorer URL** (required) | `ExplorerUrl` in the deploy output | `https://d1abcd2efgh3ij.cloudfront.net` |
| 2 | **Registry key fingerprint** (required) | `service_id` in `curl -s <ExplorerUrl>/v1/service` | `key_` followed by 96 hex characters |

Optional, only if used:

| Value | When |
| --- | --- |
| Custom domain (e.g. `https://explorer.example.com`) | If you deployed with `-c domainName=...`. Send it instead of the CloudFront address. |

**Do not send** AWS credentials, access keys, account passwords or the `SigningKeyArn`. The apps never need them.

## What happens with those values

They go into one file in the app (`blue_modules/qproof/registry-config.ts`), then both apps are rebuilt. After
that, each transaction's Explorer button opens that exact transaction on the website, receipts are published
and timestamped in Bitcoin, and custody proofs reach the recipient's wallet automatically.

## Removing it later

`npx cdk destroy` in `cloud/`. The database and signing key are kept on purpose; delete them by hand in the
AWS console if you really mean to.
