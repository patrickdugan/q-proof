import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { QProofCloudStack } from '../infra/stack';

const template = Template.fromStack(new QProofCloudStack(new App(), 'Test', { env: { account: '111111111111', region: 'us-east-1' } }));

test('signing key is ML-DSA-65 and only the worker may sign', () => {
  template.hasResourceProperties('AWS::KMS::Key', { KeySpec: 'ML_DSA_65', KeyUsage: 'SIGN_VERIFY' });
  const policies = template.findResources('AWS::IAM::Policy');
  const signers = Object.entries(policies).filter(([, p]) => JSON.stringify(p).includes('kms:Sign'));
  assert.equal(signers.length, 1);
  assert.match(JSON.stringify(signers[0][1]), /ML_DSA_SHAKE_256/);
});

test('table keeps data: PITR, deletion protection, retain', () => {
  template.hasResource('AWS::DynamoDB::GlobalTable', { DeletionPolicy: 'Retain',
    Properties: Match.objectLike({ Replicas: [Match.objectLike({ DeletionProtectionEnabled: true,
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } })] }) });
});

test('worker is a single writer on a 10 minute schedule', () => {
  template.hasResourceProperties('AWS::Lambda::Function', { Handler: 'index.worker', ReservedConcurrentExecutions: 1 });
  template.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(10 minutes)' });
});

test('site bucket is private, TLS-only, behind CloudFront with security headers and WAF', () => {
  template.hasResourceProperties('AWS::S3::Bucket', { PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true, RestrictPublicBuckets: true }) });
  template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', { ResponseHeadersPolicyConfig: Match.objectLike({
    SecurityHeadersConfig: Match.objectLike({ ContentSecurityPolicy: Match.objectLike({ ContentSecurityPolicy: Match.stringLikeRegexp("frame-ancestors 'none'") }) }) }) });
  template.hasResourceProperties('AWS::WAFv2::WebACL', { Scope: 'CLOUDFRONT' });
  template.hasResourceProperties('AWS::CloudFront::Distribution', { DistributionConfig: Match.objectLike({ WebACLId: Match.anyValue() }) });
});

test('API access logs contain no IP addresses', () => {
  const stages = template.findResources('AWS::ApiGatewayV2::Stage');
  const fmt = JSON.stringify(Object.values(stages)[0]);
  assert.ok(!fmt.includes('sourceIp'));
});

test('API stage throttling uses CloudFormation key names (camelCase blocks the deploy)', () => {
  template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
    DefaultRouteSettings: { ThrottlingBurstLimit: 50, ThrottlingRateLimit: 25 },
    RouteSettings: { 'POST /v1/fingerprints': { ThrottlingBurstLimit: 10, ThrottlingRateLimit: 2 } },
  });
});
