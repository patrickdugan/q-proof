# Deploying Q-Proof Cloud to AWS

This sets up the receipt registry (API, background worker and signing key) and the public explorer website in
one AWS account. It takes about 30 minutes the first time. Expect roughly $10–15 a month at pilot traffic: the
firewall (WAF) is about $8 of that, the signing key about $1, and the rest stays near the free tier.

Nothing here has been deployed yet.

## 1. What you need

- An AWS account with billing set up. Use a dedicated account for Q-Proof, not one that holds anything else.
- On the Mac that deploys:
  - [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
  - Node.js 22 or newer
- A sign-in for the CLI. IAM Identity Center (SSO) is best: `aws configure sso`, then `aws sso login`. Avoid
  long-lived access keys.

Check the sign-in works:

```sh
aws sts get-caller-identity
```

## 2. Build and test

From the package folder:

```sh
cd cloud
npm ci
npm run build          # bundles the Lambda code into dist/lambda (the tests need it)
npm test               # 25 tests, all should pass
```

The explorer website is deployed from `../explorer/dist` as it is. It is already built, so you don't need to
build it again.

## 3. Prepare the account (once)

CDK needs a small bootstrap stack in the account and region. Use **us-east-1**, because CloudFront's firewall
and certificates must live there.

```sh
npx cdk bootstrap aws://$(aws sts get-caller-identity --query Account --output text)/us-east-1
```

## 4. Look before deploying

```sh
npx cdk diff
```

This lists everything that will be created:
- a DynamoDB table
- two Lambda functions
- an HTTP API
- an ML-DSA-65 KMS key
- an EventBridge schedule
- a private S3 bucket
- a CloudFront distribution
- a WAF web ACL
- optionally, an SNS topic for alarms

## 5. Deploy

```sh
npx cdk deploy
```

Options you can add, each as `-c name=value`:

| Option | What it does |
| --- | --- |
| `alarmEmail=you@example.com` | Sends an email when errors or throttling happen. Use an address you are happy to link to the project. |
| `enableWaf=false` | Turns off the firewall. Saves about $8 a month, but rate limiting then rests only on API Gateway throttling. |
| `domainName=explorer.example.com` and `certificateArn=arn:aws:acm:us-east-1:…` | Uses your own domain. Request the certificate in ACM (us-east-1) first, then point the domain's DNS at the CloudFront address. |
| `signingKeyArn=arn:aws:kms:…` | Uses a signing key you created elsewhere (see step 8) instead of making one in this account. |
| `chainProviders=https://blockstream.info/api,https://mempool.space/api` | The two Bitcoin data sources that must agree. These are the defaults. |

When it finishes, CDK prints:
- **ExplorerUrl**: the public website, which also serves the registry API under `/v1/…`
- **RegistryApi**: the raw API Gateway address. The apps don't use it.
- **SigningKeyArn**
- **TableName**

## 6. Check it works

```sh
URL=<ExplorerUrl>
curl -s $URL/v1/service     # shows service_id (the key fingerprint) and the public key
curl -s $URL/v1/stats       # all zeros at first
open $URL                   # the explorer opens; "Q-Proof activity" is empty until receipts arrive
```

The worker runs every 10 minutes. It records receipts after 6 confirmations, signs ledger heads and sends
timestamps to OpenTimestamps.

## 7. Point the apps at it

In `app/blue_modules/qproof/registry-config.ts`:

```ts
export const QPROOF_CLOUD_URL: string = QA_CLOUD_URL || 'https://<ExplorerUrl host>';   // no trailing slash
export const QPROOF_CLOUD_KEY_ID = '<service_id from /v1/service>';                      // key_ + 96 hex
```

Run `npx jest tests/unit/qproof` in `app/`. The release-flags test checks both values. Then rebuild the Android
and iOS apps. Until this is done, the apps keep receipts on the phone and hide the registry status and the
"open web explorer" button.

## 8. Recommended hardening

- **Signing key in a separate account.** Create the ML-DSA-65 key (key spec `ML_DSA_65`, usage `SIGN_VERIFY`)
  in a security-only account. Grant the Q-Proof account's worker role `kms:Sign` and `kms:GetPublicKey`, and
  deploy with `-c signingKeyArn=…`. Then an admin of the Q-Proof account cannot sign ledger heads.
- **CloudTrail alert** on any `kms:Sign` call that does not come from the worker role.
- **Publish the key fingerprint** (`service_id`) somewhere independent of the website, so people can check it.
- **Budget alarm:** in AWS Budgets, set a monthly budget of, say, $30 with email alerts.

## 9. Updating and removing

- Update after code changes: `npm run build && npm test && npx cdk deploy`.
- Remove: `npx cdk destroy`. The DynamoDB table and the KMS key are kept on purpose, so the ledger and its
  signing key are not lost by accident. Delete them by hand in the console if you really mean to. KMS keys have
  a 7–30 day waiting period.

## Privacy of the operator

AWS knows who owns the account: billing details and the payment card. The website itself does not show this.
The CloudFront address is random, and nothing in the explorer names the operator. If you use your own domain,
turn on WHOIS privacy at the registrar, and don't reuse an email address that identifies you for `alarmEmail`.
