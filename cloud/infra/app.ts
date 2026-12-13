import { App } from 'aws-cdk-lib';
import { QProofCloudStack } from './stack';

const app = new App();
const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;
// WAF for CloudFront and the CloudFront certificate must live in us-east-1, so that is the default region.
new QProofCloudStack(app, ctx('stackName') ?? 'QProofCloud', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: ctx('region') ?? 'us-east-1' },
  signingKeyArn: ctx('signingKeyArn'),
  domainName: ctx('domainName'),
  certificateArn: ctx('certificateArn'),
  alarmEmail: ctx('alarmEmail'),
  enableWaf: ctx('enableWaf') !== 'false',
  network: ctx('network') as 'mainnet' | 'testnet4' | 'signet' | undefined,
  chainProviders: ctx('chainProviders'),
  anchorProviders: ctx('anchorProviders'),
});
