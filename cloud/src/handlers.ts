/**
 * Lambda entry points: `api` behind API Gateway (HTTP API v2) and `worker` on an EventBridge schedule.
 * The registry accepts fingerprints only; logs never contain request bodies.
 */
import { isNetwork, type Network } from '../../core/src/index';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { esplora } from './lib/esplora';
import { DEFAULT_CONFIG, HttpError, Registry } from './lib/registry';
import { kmsSigner } from './lib/signer';
import { DynamoStore } from './lib/store';

const MAX_BODY = 256; // {"digest": 64 hex} is 77 bytes
let registry: Registry | undefined;

export function buildRegistry(env = process.env): Registry {
  const table = env.TABLE_NAME; const key = env.SIGNING_KEY_ID;
  if (!table || !key) throw new Error('TABLE_NAME and SIGNING_KEY_ID are required');
  // A test network is the default; mainnet must be named explicitly. Signet is the
  // default test network because two independent public Esplora providers serve it; testnet4 has one
  // public provider today, so it needs a second (for example a self-run Esplora) in CHAIN_PROVIDERS.
  const network = (env.QPROOF_NETWORK ?? 'signet') as Network;
  if (!isNetwork(network)) throw new Error('QPROOF_NETWORK must be mainnet, testnet4 or signet');
  const defaults: Record<Network, string> = {
    mainnet: 'https://blockstream.info/api,https://mempool.space/api',
    testnet4: 'https://mempool.space/testnet4/api',
    signet: 'https://mempool.space/signet/api,https://blockstream.info/signet/api',
  };
  const providers = (env.CHAIN_PROVIDERS ?? defaults[network]).split(',').map(s => s.trim()).filter(Boolean);
  if (providers.length < 2) throw new Error('At least two chain providers are required');
  // Public OpenTimestamps calendars attest on Bitcoin mainnet only, so a test-network registry checks its
  // timestamps against mainnet providers.
  const anchorProviders = network === 'mainnet' ? null
    : (env.ANCHOR_PROVIDERS ?? defaults.mainnet).split(',').map(s => s.trim()).filter(Boolean);
  if (anchorProviders && anchorProviders.length < 2) throw new Error('At least two mainnet anchor providers are required');
  return new Registry(new DynamoStore(table), providers.map(p => esplora(p, fetch, network)), kmsSigner(key), {
    ...DEFAULT_CONFIG,
    network,
    minConfirmations: Number(env.MIN_CONFIRMATIONS ?? 6),
    calendars: env.OTS_CALENDARS ? env.OTS_CALENDARS.split(',').map(s => s.trim()) : DEFAULT_CONFIG.calendars,
  }, undefined, anchorProviders?.map(p => esplora(p, fetch, 'mainnet')));
}

const log = (msg: string, extra: object = {}) => console.log(JSON.stringify({ msg, ...extra }));

function reply(status: number, body: unknown, cacheSeconds = 0): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode: status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cacheSeconds ? `public, max-age=${cacheSeconds}` : 'no-store',
      'x-content-type-options': 'nosniff',
    },
    body: JSON.stringify(body),
  };
}

export async function route(r: Registry, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const method = event.requestContext.http.method;
  const path = event.rawPath.replace(/\/+$/, '') || '/';
  try {
    if (method === 'GET' && path === '/v1/service') return reply(200, await r.service(), 300);
    if (method === 'GET' && path === '/v1/stats') return reply(200, await r.stats(), 30);
    if (method === 'GET' && path === '/v1/feed') {
      const q = event.queryStringParameters ?? {};
      const before = q.before && /^[0-9TZ:\-]{20}#[a-f0-9]{64}$/.test(q.before) ? q.before : undefined;
      return reply(200, await r.feed(Number(q.limit ?? 50), before), 15);
    }
    if (method === 'GET' && path === '/v1/heads/latest') return reply(200, await r.head(), 30);
    let m = path.match(/^\/v1\/heads\/(\d{1,9})$/);
    if (method === 'GET' && m) return reply(200, await r.head(Number(m[1])), 60);
    m = path.match(/^\/v1\/fingerprints\/([a-f0-9]{64})$/);
    if (method === 'GET' && m) return reply(200, await r.status(m[1]), 0);
    if (method === 'POST' && path === '/v1/fingerprints') {
      const raw = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body) : '';
      if (raw.length > MAX_BODY) throw new HttpError(413, 'Send only {"digest": "<64 hex>"}');
      let body: unknown;
      try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
      const result = await r.submit(body);
      log('fingerprint submitted', { created: result.created });
      return reply(result.created ? 201 : 200, result);
    }
    return reply(404, { error: 'Not found' });
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.message });
    log('request failed', { path, error: String((e as Error).message) });
    return reply(500, { error: 'Internal error' });
  }
}

export async function api(event: APIGatewayProxyEventV2) {
  registry ??= buildRegistry();
  return route(registry, event);
}

export async function worker() {
  registry ??= buildRegistry();
  const report = await registry.cycle(log);
  log('cycle complete', report);
  return report;
}
