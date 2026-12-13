/**
 * Q-Proof Cloud on AWS:
 *   CloudFront ─┬─ /            → S3 (explorer static site, private bucket via OAC)
 *               └─ /v1/*        → API Gateway HTTP API → Lambda "api"
 *   EventBridge (every 10 min)  → Lambda "worker" (records, revocations, signed heads, OpenTimestamps)
 *   DynamoDB (one table, PITR, retained)  ·  KMS ML-DSA-65 signing key (never leaves KMS)
 *   Optional WAF rate limit on CloudFront, CloudWatch alarms → SNS.
 *
 * Synthesizing this stack (`npm run synth`) creates nothing. Deploying it creates billable resources.
 */
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CfnOutput, Duration, RemovalPolicy, Stack, StackProps, Tags,
  aws_apigatewayv2 as apigw, aws_apigatewayv2_integrations as integrations, aws_certificatemanager as acm,
  aws_cloudfront as cloudfront, aws_cloudfront_origins as origins, aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cwActions, aws_dynamodb as dynamodb, aws_events as events, aws_events_targets as targets,
  aws_iam as iam, aws_kms as kms, aws_lambda as lambda, aws_logs as logs, aws_s3 as s3, aws_s3_deployment as s3deploy,
  aws_sns as sns, aws_sns_subscriptions as subs, aws_wafv2 as wafv2,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface QProofCloudProps extends StackProps {
  /** ARN of an existing ML-DSA-65 KMS key, ideally in a separate security account. Omit to create one here. */
  signingKeyArn?: string;
  /** Custom domain for the explorer + API, with an ACM certificate in us-east-1. */
  domainName?: string;
  certificateArn?: string;
  /** Email for operational alarms. */
  alarmEmail?: string;
  /** Attach a WAF web ACL with a per-IP rate limit (adds a monthly WAF charge). Default true. */
  enableWaf?: boolean;
  /** Requests per 5 minutes per IP before WAF blocks. */
  rateLimit?: number;
  /** Bitcoin network the registry serves: signet (default), testnet4 or mainnet. */
  network?: 'mainnet' | 'testnet4' | 'signet';
  /** Comma-separated Esplora base URLs for that network; at least two independent providers. Default per network. */
  chainProviders?: string;
  /** Comma-separated mainnet Esplora base URLs for checking OpenTimestamps attestations on a test network. */
  anchorProviders?: string;
  explorerDir?: string;
}

export class QProofCloudStack extends Stack {
  constructor(scope: Construct, id: string, props: QProofCloudProps = {}) {
    super(scope, id, props);
    Tags.of(this).add('project', 'q-proof');

    // ------------------------------------------------------------------ data
    const table = new dynamodb.TableV2(this, 'Registry', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
      encryption: dynamodb.TableEncryptionV2.awsManagedKey(),
      globalSecondaryIndexes: [
        { indexName: 'gsi1', partitionKey: { name: 'gsi1pk', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'gsi1sk', type: dynamodb.AttributeType.STRING } },
        { indexName: 'gsi2', partitionKey: { name: 'gsi2pk', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'gsi2sk', type: dynamodb.AttributeType.STRING } },
      ],
    });

    // ------------------------------------------------------------------ signing key
    const signingKey = props.signingKeyArn
      ? kms.Key.fromKeyArn(this, 'SigningKey', props.signingKeyArn)
      : new kms.Key(this, 'SigningKey', {
        description: 'Q-Proof registry head signing key (ML-DSA-65). Rotate by creating a new key and publishing its fingerprint.',
        keySpec: kms.KeySpec.ML_DSA_65,
        keyUsage: kms.KeyUsage.SIGN_VERIFY,
        removalPolicy: RemovalPolicy.RETAIN,
        pendingWindow: Duration.days(30),
      });

    // ------------------------------------------------------------------ functions
    const code = lambda.Code.fromAsset(path.join(here, '..', 'dist', 'lambda'));
    const environment = {
      TABLE_NAME: table.tableName,
      SIGNING_KEY_ID: signingKey.keyArn,
      // The network and its chain providers go together; handlers.ts picks the providers for the network
      // unless they are named here.
      QPROOF_NETWORK: props.network ?? 'signet',
      ...(props.chainProviders ? { CHAIN_PROVIDERS: props.chainProviders } : {}),
      ...(props.anchorProviders ? { ANCHOR_PROVIDERS: props.anchorProviders } : {}),
      MIN_CONFIRMATIONS: '6',
      NODE_OPTIONS: '--enable-source-maps',
    };
    const common = { runtime: lambda.Runtime.NODEJS_22_X, architecture: lambda.Architecture.ARM_64, code, environment,
      tracing: lambda.Tracing.DISABLED, loggingFormat: lambda.LoggingFormat.JSON };

    const apiLogs = new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.THREE_MONTHS, removalPolicy: RemovalPolicy.DESTROY });
    const apiFn = new lambda.Function(this, 'ApiFunction', { ...common, handler: 'index.api', memorySize: 512,
      timeout: Duration.seconds(15), logGroup: apiLogs, reservedConcurrentExecutions: 20,
      description: 'Q-Proof registry public API' });
    const workerLogs = new logs.LogGroup(this, 'WorkerLogs', { retention: logs.RetentionDays.THREE_MONTHS, removalPolicy: RemovalPolicy.DESTROY });
    // One worker at a time: the ledger sequence and head chain assume a single writer.
    const workerFn = new lambda.Function(this, 'WorkerFunction', { ...common, handler: 'index.worker', memorySize: 512,
      timeout: Duration.minutes(5), logGroup: workerLogs, reservedConcurrentExecutions: 1, retryAttempts: 0,
      description: 'Q-Proof fingerprint registry: ledger records, signed heads, OpenTimestamps' });

    // Least privilege: the API reads everything and writes only new receipts; it reads the public key but
    // cannot sign. Only the worker can sign.
    table.grantReadData(apiFn);
    // A fingerprint and its counter are written in one DynamoDB transaction. A
    // transaction is authorized item by item through PutItem, UpdateItem and ConditionCheckItem, so the
    // LeadingKeys condition below covers it; no blanket transaction grant is given. The API writes only
    // fingerprints (F#) and the counter (C); it cannot write ledger events, heads, batches or anything the
    // worker signs.
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:ConditionCheckItem'],
      resources: [table.tableArn], conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['F#*', 'C'] } } }));
    table.grantReadWriteData(workerFn);
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['kms:GetPublicKey'], resources: [signingKey.keyArn] }));
    // GetPublicKey carries no signing condition keys, so it gets its own grant; Sign stays conditioned.
    workerFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['kms:GetPublicKey'], resources: [signingKey.keyArn] }));
    workerFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['kms:Sign'], resources: [signingKey.keyArn],
      conditions: { StringEquals: { 'kms:SigningAlgorithm': 'ML_DSA_SHAKE_256', 'kms:MessageType': 'RAW' } } }));

    new events.Rule(this, 'WorkerSchedule', { schedule: events.Schedule.rate(Duration.minutes(10)),
      targets: [new targets.LambdaFunction(workerFn, { retryAttempts: 0 })] });

    // ------------------------------------------------------------------ API
    const httpApi = new apigw.HttpApi(this, 'Api', { apiName: 'qproof-registry', createDefaultStage: false,
      corsPreflight: { allowOrigins: props.domainName ? ['https://' + props.domainName] : ['*'],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST], allowHeaders: ['content-type'], maxAge: Duration.hours(1) } });
    const integration = new integrations.HttpLambdaIntegration('ApiIntegration', apiFn);
    for (const [method, route] of [
      ['GET', '/v1/service'], ['GET', '/v1/stats'], ['GET', '/v1/feed'], ['GET', '/v1/heads/latest'], ['GET', '/v1/heads/{height}'],
      ['GET', '/v1/fingerprints/{digest}'], ['POST', '/v1/fingerprints'],
    ] as const) {
      httpApi.addRoutes({ path: route, methods: [apigw.HttpMethod[method]], integration });
    }
    const accessLogs = new logs.LogGroup(this, 'ApiAccessLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY });
    const stage = new apigw.CfnStage(this, 'ApiStage', { apiId: httpApi.apiId, stageName: '$default', autoDeploy: true,
      defaultRouteSettings: { throttlingBurstLimit: 50, throttlingRateLimit: 25 },
      // CfnStage passes routeSettings through as raw CloudFormation JSON, so its keys are PascalCase.
      routeSettings: { 'POST /v1/fingerprints': { ThrottlingBurstLimit: 10, ThrottlingRateLimit: 2 } },
      accessLogSettings: { destinationArn: accessLogs.logGroupArn,
        // No IP addresses or request bodies in access logs.
        format: JSON.stringify({ time: '$context.requestTime', route: '$context.routeKey', status: '$context.status',
          latency: '$context.responseLatency', requestId: '$context.requestId' }) } });
    stage.node.addDependency(httpApi);
    const apiDomain = `${httpApi.apiId}.execute-api.${this.region}.${this.urlSuffix}`;

    // ------------------------------------------------------------------ explorer site
    const site = new s3.Bucket(this, 'ExplorerBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true, versioned: true, removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true,
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(30) }],
    });

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      securityHeadersBehavior: {
        contentSecurityPolicy: { override: true, contentSecurityPolicy: [
          "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
          "connect-src 'self' https://blockstream.info https://mempool.space", "font-src 'self'",
          "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
        ].join('; ') },
        strictTransportSecurity: { override: true, accessControlMaxAge: Duration.days(365), includeSubdomains: true, preload: false },
        contentTypeOptions: { override: true },
        frameOptions: { override: true, frameOption: cloudfront.HeadersFrameOption.DENY },
        referrerPolicy: { override: true, referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER },
      },
      customHeadersBehavior: { customHeaders: [
        { header: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()', override: true },
        { header: 'Cross-Origin-Opener-Policy', value: 'same-origin', override: true },
      ] },
    });

    const apiCache = new cloudfront.CachePolicy(this, 'ApiCache', {
      comment: 'Respect API Cache-Control; vary only on the query string',
      defaultTtl: Duration.seconds(0), minTtl: Duration.seconds(0), maxTtl: Duration.minutes(5),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.allowList('limit', 'before'),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(), cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      enableAcceptEncodingGzip: true, enableAcceptEncodingBrotli: true,
    });

    let webAclArn: string | undefined;
    if (props.enableWaf !== false && this.region === 'us-east-1') {
      const acl = new wafv2.CfnWebACL(this, 'WebAcl', {
        scope: 'CLOUDFRONT', defaultAction: { allow: {} },
        visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'qproof', sampledRequestsEnabled: false },
        rules: [
          { name: 'rate-limit', priority: 0, action: { block: {} },
            statement: { rateBasedStatement: { limit: props.rateLimit ?? 600, aggregateKeyType: 'IP' } },
            visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'rate', sampledRequestsEnabled: false } },
          { name: 'submit-rate-limit', priority: 1, action: { block: {} },
            statement: { rateBasedStatement: { limit: 100, aggregateKeyType: 'IP', scopeDownStatement: { byteMatchStatement: {
              fieldToMatch: { method: {} }, positionalConstraint: 'EXACTLY', searchString: 'POST',
              textTransformations: [{ priority: 0, type: 'NONE' }] } } } },
            visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'submit-rate', sampledRequestsEnabled: false } },
          { name: 'aws-common', priority: 2, overrideAction: { none: {} },
            statement: { managedRuleGroupStatement: { vendorName: 'AWS', name: 'AWSManagedRulesCommonRuleSet',
              excludedRules: [{ name: 'SizeRestrictions_BODY' }] } },
            visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'common', sampledRequestsEnabled: false } },
        ],
      });
      webAclArn = acl.attrArn;
    }

    const distribution = new cloudfront.Distribution(this, 'Explorer', {
      comment: 'Q-Proof explorer and registry API',
      defaultRootObject: 'index.html',
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      webAclId: webAclArn,
      ...(props.domainName && props.certificateArn ? {
        domainNames: [props.domainName],
        minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
        certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', props.certificateArn),
      } : {}),
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: securityHeaders,
        compress: true,
      },
      additionalBehaviors: {
        '/v1/*': {
          origin: new origins.HttpOrigin(apiDomain, { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
            originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2] }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: apiCache,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeaders,
          compress: true,
        },
      },
      // No distribution-wide 404-to-index rewrite. The explorer routes by query string (/?type=tx&q=…),
      // and API 404s must reach the app as 404s (a new fingerprint is submitted on a 404).
    });

    new s3deploy.BucketDeployment(this, 'ExplorerDeployment', {
      sources: [s3deploy.Source.asset(props.explorerDir ?? path.join(here, '..', '..', 'explorer', 'dist'))],
      destinationBucket: site, distribution, distributionPaths: ['/*'], prune: true, memoryLimit: 256,
    });

    // ------------------------------------------------------------------ alarms
    if (props.alarmEmail) {
      const topic = new sns.Topic(this, 'Alarms', { masterKey: undefined });
      topic.addSubscription(new subs.EmailSubscription(props.alarmEmail));
      const alarm = (id: string, metric: cloudwatch.IMetric, threshold: number, description: string) =>
        new cloudwatch.Alarm(this, id, { metric, threshold, evaluationPeriods: 1, alarmDescription: description,
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING }).addAlarmAction(new cwActions.SnsAction(topic));
      alarm('WorkerErrors', workerFn.metricErrors({ period: Duration.hours(1) }), 3, 'Registry worker failing repeatedly');
      alarm('ApiErrors', apiFn.metricErrors({ period: Duration.minutes(15) }), 20, 'Registry API errors');
      alarm('ApiThrottles', apiFn.metricThrottles({ period: Duration.minutes(15) }), 50, 'Registry API throttled');
    }

    new CfnOutput(this, 'ExplorerUrl', { value: 'https://' + (props.domainName ?? distribution.distributionDomainName) });
    new CfnOutput(this, 'RegistryApi', { value: 'https://' + (props.domainName ?? distribution.distributionDomainName) + '/v1' });
    new CfnOutput(this, 'SigningKeyArn', { value: signingKey.keyArn });
    new CfnOutput(this, 'TableName', { value: table.tableName });
  }
}
