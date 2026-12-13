import test from 'node:test';
import assert from 'node:assert/strict';
import { client, parseLookup } from '../dist/api.js';

const txid = 'a'.repeat(64);

test('validates lookup formats and normalizes uppercase SegWit addresses and hashes', () => {
  assert.deepEqual(parseLookup(' 000007 '), { kind: 'height', value: '7' });
  assert.deepEqual(parseLookup(txid.toUpperCase()), { kind: 'hash', value: txid });
  assert.equal(parseLookup('BC1QDH3UKK72DJ75T9F9THM7RMG5AVMUMHZYR9Q2P7').kind, 'address');
  assert.throws(() => parseLookup('https://example.com'));
  assert.throws(() => parseLookup('../api'));
});

test('handles a transaction deep link, checks its ID, and tolerates optional API failures', async () => {
  const calls = [];
  const api = client(async url => {
    calls.push(url);
    if (url.endsWith('/outspends')) return new Response('', { status: 503 });
    if (url.endsWith('/height')) return new Response('100');
    return Response.json({ txid });
  });
  const result = await api.lookup(parseLookup(txid), undefined, 'tx');
  assert.equal(result.kind, 'tx');
  assert.equal(result.tip, 100);
  assert.deepEqual(result.spends, []);
  assert.equal(calls.length, 3);
});

test('a bare block hash is resolved after a transaction miss', async () => {
  const api = client(async url => {
    if (url.includes('/tx/')) return new Response('', { status: 404 });
    if (url.endsWith('/txs')) return Response.json([]);
    if (url.endsWith('/status')) return Response.json({ in_best_chain: true });
    return Response.json({ id: txid, height: 7 });
  });
  const result = await api.lookup(parseLookup(txid));
  assert.equal(result.kind, 'block');
  assert.equal(result.data.height, 7);
  assert.equal(result.status.in_best_chain, true);
});

test('registry client builds same-origin paths and rejects non-JSON answers', async () => {
  const { registryClient } = await import('../dist/api.js');
  const calls = [];
  const api = registryClient(async url => {
    calls.push(url);
    if (url.includes('/stats')) return new Response('<html>', { headers: { 'content-type': 'text/html' } });
    return Response.json({ items: [] });
  });
  await api.feed(undefined, '2026-12-09T10:00:00Z#' + 'a'.repeat(64), 10);
  await api.receipt('b'.repeat(64));
  assert.deepEqual(calls, ['/v1/feed?limit=10&before=2026-12-09T10%3A00%3A00Z%23' + 'a'.repeat(64), '/v1/fingerprints/' + 'b'.repeat(64)]);
  assert.equal(api.tx, undefined, 'no transaction lookup: a fingerprint cannot be tied to a transaction');
  await assert.rejects(api.stats(), /unavailable/);
});
