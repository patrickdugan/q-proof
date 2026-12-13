/**
 * Local Q-Proof Cloud for QA: the registry API (in memory) plus the explorer site on one origin, the way
 * CloudFront serves them. Nothing here talks to AWS.
 *
 *   npx tsx scripts/dev-server.ts --demo     synthetic chain + calendars, seeded with sample receipts
 *   npx tsx scripts/dev-server.ts            real Esplora + OpenTimestamps calendars (mainnet receipts only)
 *
 * Options: --port 8787, --explorer ../explorer/dist
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { route } from '../src/handlers';
import { esplora } from '../src/lib/esplora';
import { DEFAULT_CONFIG, Registry } from '../src/lib/registry';
import { localSigner } from '../src/lib/signer';
import { MemoryStore } from '../src/lib/store';
import { combine, FakeCalendar, FakeChain, makeReceipt } from '../test/helpers';
import { receiptDigest } from '../src/vendor/qproof/mainnet-receipt';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const demo = process.argv.includes('--demo');
const port = Number(arg('port', '8787'));
const site = resolve(arg('explorer', join(import.meta.dirname, '..', '..', 'explorer', 'dist')));

const store = new MemoryStore();
const signer = localSigner(new Uint8Array(32).fill(42));
let registry: Registry;

if (demo) {
  const a = new FakeChain(); const b = new FakeChain();
  const cals = [new FakeCalendar('https://cal-a.demo'), new FakeCalendar('https://cal-b.demo')];
  registry = new Registry(store, [a, b], signer, { ...DEFAULT_CONFIG, calendars: cals.map(c => c.url) }, combine(...cals.map(c => c.fetcher)));
  // Wallets send only fingerprints. Seven are recorded, sealed and anchored; the last is still pending.
  const values = [2_500_000, 84_000, 15_000_000, 410_000, 1_250_000, 63_500, 7_800_000, 220_000];
  const digests: string[] = [];
  for (const [i, v] of values.entries()) {
    const { receipt } = makeReceipt(20 + i, 60 + i, v, new Date(Date.now() - (values.length - i) * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'));
    digests.push(receiptDigest(receipt));
  }
  for (const digest of digests.slice(0, 7)) await registry.submit({ digest });
  await registry.recordPending();
  await registry.seal();
  await registry.stampNew();
  cals[0].mined = 899_950;
  await registry.upgradeBatches();
  const merkle = [...cals[0].merkleFor.values()][0];
  for (const c of [a, b]) c.blocks.set(899_950, { hash: '5'.repeat(64), merkle });
  await registry.upgradeBatches();
  await registry.submit({ digest: digests[7] });
  console.log('Demo data: 8 fingerprints, 7 recorded and anchored, 1 pending. Sample digest:', digests[0]);
} else {
  registry = new Registry(store, [esplora('https://blockstream.info/api'), esplora('https://mempool.space/api')], signer);
  setInterval(() => void registry.cycle(m => console.log(m)), 60_000);
}

const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/v1/')) {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 64 * 1024) break; chunks.push(c); }
    const out = await route(registry, { rawPath: url.pathname, body: Buffer.concat(chunks).toString('utf8'), isBase64Encoded: false,
      queryStringParameters: Object.fromEntries(url.searchParams), requestContext: { http: { method: req.method } } } as any);
    res.writeHead(out.statusCode ?? 200, { ...(out.headers as Record<string, string>), 'access-control-allow-origin': '*' });
    res.end(out.body);
    return;
  }
  let file = normalize(join(site, decodeURIComponent(url.pathname)));
  if (!file.startsWith(site)) { res.writeHead(403).end(); return; }
  try { if ((await stat(file)).isDirectory()) file = join(file, 'index.html'); } catch { file = join(site, 'index.html'); }
  try {
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(file));
  } catch { res.writeHead(404).end(); }
}).listen(port, '127.0.0.1', () => console.log(`Q-Proof Cloud (local${demo ? ', demo data' : ''}) at http://127.0.0.1:${port}`));
