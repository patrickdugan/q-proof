/**
 * Minimal OpenTimestamps implementation: the binary proof format, calendar submit/upgrade, and the
 * aggregation tree the official client uses. Proofs written here open in the standard `ots` tools.
 *
 * Format reference: python-opentimestamps (opentimestamps/core/{op,timestamp,notary,serialize}.py).
 */
import { sha256 } from '@noble/hashes/sha256';
import { sha1 } from '@noble/hashes/sha1';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { keccak_256 } from '@noble/hashes/sha3';
import { randomBytes } from '@noble/hashes/utils';

export const HEADER_MAGIC = Uint8Array.from([
  0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61, 0x6d, 0x70, 0x73, 0x00, 0x00, 0x50, 0x72, 0x6f,
  0x6f, 0x66, 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94,
]);
const BITCOIN_TAG = Uint8Array.from([0x05, 0x88, 0x96, 0x0d, 0x73, 0xd7, 0x19, 0x01]);
const PENDING_TAG = Uint8Array.from([0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e]);
const MAX_DEPTH = 256;
const MAX_MSG = 4096;

export type Attestation =
  | { kind: 'bitcoin'; height: number }
  | { kind: 'pending'; uri: string }
  | { kind: 'unknown'; tag: Uint8Array; payload: Uint8Array };

export type Op =
  | { tag: 0xf0; arg: Uint8Array } // append
  | { tag: 0xf1; arg: Uint8Array } // prepend
  | { tag: 0x08 } // sha256
  | { tag: 0x02 } // sha1
  | { tag: 0x03 } // ripemd160
  | { tag: 0x67 } // keccak256
  | { tag: 0xf2 } // reverse
  | { tag: 0xf3 }; // hexlify

export interface Timestamp {
  msg: Uint8Array;
  attestations: Attestation[];
  ops: { op: Op; stamp: Timestamp }[];
}

export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const concat = (...parts: Uint8Array[]) => Uint8Array.from(Buffer.concat(parts.map(p => Buffer.from(p))));
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const compare = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export const append = (arg: Uint8Array): Op => ({ tag: 0xf0, arg });
export const prepend = (arg: Uint8Array): Op => ({ tag: 0xf1, arg });
export const SHA256: Op = { tag: 0x08 };

export function applyOp(op: Op, msg: Uint8Array): Uint8Array {
  let out: Uint8Array;
  switch (op.tag) {
    case 0xf0: out = concat(msg, op.arg); break;
    case 0xf1: out = concat(op.arg, msg); break;
    case 0x08: out = sha256(msg); break;
    case 0x02: out = sha1(msg); break;
    case 0x03: out = ripemd160(msg); break;
    case 0x67: out = keccak_256(msg); break;
    case 0xf2: out = Uint8Array.from(msg).reverse(); break;
    case 0xf3: out = Buffer.from(hex(msg), 'ascii'); break;
    default: throw new Error('Unknown OpenTimestamps operation');
  }
  if (out.length > MAX_MSG) throw new Error('OpenTimestamps message too long');
  return out;
}

export const newTimestamp = (msg: Uint8Array): Timestamp => ({ msg, attestations: [], ops: [] });

/** Adds `op` below `stamp` (merging with an identical existing op) and returns the child timestamp. */
export function addOp(stamp: Timestamp, op: Op): Timestamp {
  const existing = stamp.ops.find(o => opEqual(o.op, op));
  if (existing) return existing.stamp;
  const child = newTimestamp(applyOp(op, stamp.msg));
  stamp.ops.push({ op, stamp: child });
  return child;
}

const opArg = (op: Op) => ('arg' in op ? op.arg : new Uint8Array());
const opEqual = (a: Op, b: Op) => a.tag === b.tag && equal(opArg(a), opArg(b));
const opCompare = (a: Op, b: Op) => a.tag - b.tag || compare(opArg(a), opArg(b));

function attestationBytes(a: Attestation): Uint8Array {
  const w = new Writer();
  if (a.kind === 'bitcoin') { w.bytes(BITCOIN_TAG); const p = new Writer(); p.varuint(a.height); w.varbytes(p.done()); }
  else if (a.kind === 'pending') { w.bytes(PENDING_TAG); const p = new Writer(); p.varbytes(Buffer.from(a.uri, 'utf8')); w.varbytes(p.done()); }
  else { w.bytes(a.tag); w.varbytes(a.payload); }
  return w.done();
}
const attestationCompare = (a: Attestation, b: Attestation) => compare(attestationBytes(a), attestationBytes(b));

/** Merges `other` (a timestamp of the same message) into `into`. */
export function merge(into: Timestamp, other: Timestamp): void {
  if (!equal(into.msg, other.msg)) throw new Error('Cannot merge timestamps of different messages');
  for (const a of other.attestations) {
    if (!into.attestations.some(b => attestationCompare(a, b) === 0)) into.attestations.push(a);
  }
  for (const { op, stamp } of other.ops) merge(addOp(into, op), stamp);
}

class Writer {
  private parts: number[] = [];
  byte(b: number) { this.parts.push(b); }
  bytes(b: Uint8Array) { for (const x of b) this.parts.push(x); }
  varuint(n: number) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid varuint');
    do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; this.parts.push(b); } while (n > 0);
  }
  varbytes(b: Uint8Array) { this.varuint(b.length); this.bytes(b); }
  done() { return Uint8Array.from(this.parts); }
}

class Reader {
  pos = 0;
  constructor(private buf: Uint8Array) {}
  byte() { if (this.pos >= this.buf.length) throw new Error('Truncated OpenTimestamps proof'); return this.buf[this.pos++]; }
  bytes(n: number) {
    if (this.pos + n > this.buf.length) throw new Error('Truncated OpenTimestamps proof');
    const out = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return Uint8Array.from(out);
  }
  varuint() {
    let n = 0; let mul = 1;
    for (let i = 0; i < 8; i++) { const b = this.byte(); n += (b & 0x7f) * mul; if (!(b & 0x80)) return n; mul *= 128; }
    throw new Error('varuint too long');
  }
  varbytes(max: number) { const n = this.varuint(); if (n > max) throw new Error('Field too long'); return this.bytes(n); }
  end() { return this.pos === this.buf.length; }
}

function writeOp(w: Writer, op: Op) { w.byte(op.tag); if ('arg' in op) w.varbytes(op.arg); }

function writeTimestamp(w: Writer, t: Timestamp, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error('OpenTimestamps proof too deep');
  const atts = [...t.attestations].sort(attestationCompare);
  const ops = [...t.ops].sort((a, b) => opCompare(a.op, b.op));
  if (atts.length === 0 && ops.length === 0) throw new Error('Empty timestamp node');
  for (const a of atts.slice(0, -1)) { w.bytes([0xff, 0x00] as unknown as Uint8Array); w.bytes(attestationBytes(a)); }
  if (atts.length) {
    if (ops.length === 0) w.byte(0x00); else { w.byte(0xff); w.byte(0x00); }
    w.bytes(attestationBytes(atts[atts.length - 1]));
  }
  ops.forEach(({ op, stamp }, i) => {
    if (i < ops.length - 1) w.byte(0xff);
    writeOp(w, op);
    writeTimestamp(w, stamp, depth + 1);
  });
}

function readAttestation(r: Reader): Attestation {
  const tag = r.bytes(8);
  const payload = r.varbytes(8192);
  const p = new Reader(payload);
  if (equal(tag, BITCOIN_TAG)) { const height = p.varuint(); return { kind: 'bitcoin', height }; }
  if (equal(tag, PENDING_TAG)) {
    const uri = Buffer.from(p.varbytes(1000)).toString('utf8');
    if (!/^[A-Za-z0-9.\-_/:]+$/.test(uri)) throw new Error('Invalid calendar URI');
    return { kind: 'pending', uri };
  }
  return { kind: 'unknown', tag, payload };
}

function readOp(r: Reader, tag: number): Op {
  if (tag === 0xf0 || tag === 0xf1) return { tag, arg: r.varbytes(MAX_MSG) } as Op;
  if ([0x08, 0x02, 0x03, 0x67, 0xf2, 0xf3].includes(tag)) return { tag } as Op;
  throw new Error('Unknown OpenTimestamps operation 0x' + tag.toString(16));
}

function readTimestamp(r: Reader, msg: Uint8Array, depth = 0): Timestamp {
  if (depth > MAX_DEPTH) throw new Error('OpenTimestamps proof too deep');
  const t = newTimestamp(msg);
  const handle = (tag: number) => {
    if (tag === 0x00) t.attestations.push(readAttestation(r));
    else {
      const op = readOp(r, tag);
      t.ops.push({ op, stamp: readTimestamp(r, applyOp(op, msg), depth + 1) });
    }
  };
  let tag = r.byte();
  while (tag === 0xff) { handle(r.byte()); tag = r.byte(); }
  handle(tag);
  return t;
}

export function serializeTimestamp(t: Timestamp): Uint8Array { const w = new Writer(); writeTimestamp(w, t); return w.done(); }
export function deserializeTimestamp(bytes: Uint8Array, msg: Uint8Array): Timestamp {
  const r = new Reader(bytes); const t = readTimestamp(r, msg);
  if (!r.end()) throw new Error('Trailing bytes after OpenTimestamps proof');
  return t;
}

/** A detached .ots file for a SHA-256 file digest. */
export function serializeDetached(fileDigest: Uint8Array, t: Timestamp): Uint8Array {
  if (fileDigest.length !== 32 || !equal(t.msg, fileDigest)) throw new Error('Timestamp does not start at the digest');
  const w = new Writer();
  w.bytes(HEADER_MAGIC); w.varuint(1); w.byte(0x08); w.bytes(fileDigest);
  writeTimestamp(w, t);
  return w.done();
}

export function deserializeDetached(bytes: Uint8Array): { digest: Uint8Array; timestamp: Timestamp } {
  if (bytes.length > 64 * 1024) throw new Error('OpenTimestamps proof too large');
  const r = new Reader(bytes);
  if (!equal(r.bytes(HEADER_MAGIC.length), HEADER_MAGIC)) throw new Error('Not an OpenTimestamps proof');
  if (r.varuint() !== 1) throw new Error('Unsupported OpenTimestamps version');
  if (r.byte() !== 0x08) throw new Error('Only SHA-256 file digests are supported');
  const digest = r.bytes(32);
  const timestamp = readTimestamp(r, digest);
  if (!r.end()) throw new Error('Trailing bytes after OpenTimestamps proof');
  return { digest, timestamp };
}

/** Every attestation in the tree with the message it commits to. */
export function attestations(t: Timestamp, out: { msg: Uint8Array; attestation: Attestation }[] = []) {
  for (const a of t.attestations) out.push({ msg: t.msg, attestation: a });
  for (const { stamp } of t.ops) attestations(stamp, out);
  return out;
}

/** Nodes carrying a pending attestation, so they can be upgraded from their calendar. */
export function pendingNodes(t: Timestamp, out: { node: Timestamp; uri: string }[] = []) {
  for (const a of t.attestations) if (a.kind === 'pending') out.push({ node: t, uri: a.uri });
  for (const { stamp } of t.ops) pendingNodes(stamp, out);
  return out;
}

/**
 * Builds the aggregation tree for a batch of 32-byte digests, as the official client does: each leaf gets a
 * random 16-byte nonce (so a proof reveals nothing about its neighbours), then pairs are hashed with
 * append/prepend + SHA-256 up to one root. Returns the per-leaf timestamps and the shared root node.
 */
export function aggregate(digests: Uint8Array[], nonce: (i: number) => Uint8Array = () => randomBytes(16)) {
  if (digests.length === 0) throw new Error('Nothing to aggregate');
  const leaves = digests.map(d => newTimestamp(d));
  let level = leaves.map((leaf, i) => addOp(addOp(leaf, append(nonce(i))), SHA256));
  while (level.length > 1) {
    const next: Timestamp[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) { next.push(level[i]); continue; }
      const [l, r] = [level[i], level[i + 1]];
      const parentL = addOp(addOp(l, append(r.msg)), SHA256);
      const parentR = addOp(addOp(r, prepend(l.msg)), SHA256);
      // Both paths reach the same message; share one node so the root can be upgraded once.
      const shared = parentL;
      replaceChild(r, parentR, shared);
      next.push(shared);
    }
    level = next;
  }
  return { leaves, root: level[0] };
}

function replaceChild(parent: Timestamp, oldChild: Timestamp, newChild: Timestamp) {
  for (const entry of parent.ops) {
    if (entry.stamp === oldChild) { entry.stamp = newChild; return; }
    replaceChild(entry.stamp, oldChild, newChild);
  }
}

/** Ops from a leaf to the root of an aggregation tree (the leaf's unique path). */
export function pathTo(leaf: Timestamp, root: Timestamp): Op[] {
  const path: Op[] = [];
  let node = leaf;
  while (node !== root) {
    if (node.ops.length !== 1) throw new Error('Leaf is not part of an aggregation path');
    path.push(node.ops[0].op);
    node = node.ops[0].stamp;
  }
  return path;
}

/** Rebuilds a leaf's timestamp from its path and the (possibly upgraded) shared root. */
export function leafTimestamp(digest: Uint8Array, path: Op[], root: Timestamp): Timestamp {
  const leaf = newTimestamp(digest);
  let node = leaf;
  for (const op of path.slice(0, -1)) node = addOp(node, op);
  const last = path[path.length - 1];
  if (!last) { if (!equal(digest, root.msg)) throw new Error('Path does not reach the root'); return root; }
  if (!equal(applyOp(last, node.msg), root.msg)) throw new Error('Path does not reach the root');
  node.ops.push({ op: last, stamp: root });
  return leaf;
}

export const serializeOps = (ops: Op[]) => { const w = new Writer(); w.varuint(ops.length); ops.forEach(op => writeOp(w, op)); return w.done(); };
export function deserializeOps(bytes: Uint8Array): Op[] {
  const r = new Reader(bytes); const n = r.varuint(); if (n > 64) throw new Error('Path too long');
  const ops = Array.from({ length: n }, () => readOp(r, r.byte()));
  if (!r.end()) throw new Error('Trailing bytes after path');
  return ops;
}

export type Fetcher = (url: string, init?: { method?: string; body?: Uint8Array; headers?: Record<string, string> }) =>
  Promise<{ status: number; body: Uint8Array }>;

export const defaultFetcher: Fetcher = async (url, init) => {
  const res = await fetch(url, { method: init?.method ?? 'GET', body: init?.body as BodyInit | undefined, headers: init?.headers,
    signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (res.status !== 200) { try { await res.body?.cancel(); } catch { /* nothing to cancel */ } return { status: res.status, body: new Uint8Array() }; }
  return { status: res.status, body: await readCapped(res) };
};

const OTS_HEADERS = { Accept: 'application/vnd.opentimestamps.v1', 'User-Agent': 'qproof-registry' };

/** Room a proof must leave for what is added below it later, such as a batch member's Merkle path. */
export interface Room { depth: number; nodes: number }

/**
 * Whether the Q-Proof core would accept this timestamp as a proof, with `room` to spare: only
 * SHA-256, append and prepend; messages, arguments and attestation payloads of at most 4,096 bytes; at most 256
 * levels deep and 4,096 nodes, the core's own bounds (core/src/ots.ts, LIMITS).
 */
export function coreUsable(t: Timestamp, room: Room = { depth: 0, nodes: 0 }): boolean {
  let nodes = 0;
  const walk = (n: Timestamp, depth: number): boolean => {
    if (depth + room.depth > 256 || ++nodes + room.nodes > 4096 || n.msg.length > 4096) return false;
    for (const a of n.attestations) if (attestationBytes(a).length > 8 + 4096 + 3) return false;
    for (const { op, stamp } of n.ops) {
      if (op.tag !== 0x08 && op.tag !== 0xf0 && op.tag !== 0xf1) return false;
      if ('arg' in op && op.arg.length > 4096) return false;
      if (!walk(stamp, depth + 1)) return false;
    }
    return true;
  };
  return walk(t, 1);
}

/**
 * Merges `answer` into the timestamp `t` (at `at`, a node inside it) only if the detached proof of `t` then stays
 * within `maxBytes`; otherwise `t` is left exactly as it was. Returns whether it merged.
 */
function mergeWithin(t: Timestamp, at: Timestamp[], answer: Uint8Array, maxBytes: number, room: Room): boolean {
  const copy = (n: Timestamp): Timestamp => ({ msg: n.msg, attestations: [...n.attestations], ops: n.ops.map(o => ({ op: o.op, stamp: copy(o.stamp) })) });
  const before = copy(t);
  try {
    for (const node of at) merge(node, deserializeTimestamp(answer, node.msg));
    if (serializeDetached(t.msg, t).length <= maxBytes && coreUsable(t, room)) return true;
  } catch { /* a malformed or too-deep answer leaves no trace either */ }
  t.attestations = before.attestations; t.ops = before.ops;
  return false;
}

/**
 * Submits a message to each calendar and merges the answers into `node`, smallest first, keeping the proof within
 * `maxBytes`. Returns how many answers were merged.
 */
export async function stamp(node: Timestamp, calendars: string[], fetcher: Fetcher = defaultFetcher, maxBytes = MAX_PROOF_BYTES, room: Room = { depth: 0, nodes: 0 }): Promise<number> {
  const answers: Uint8Array[] = [];
  await Promise.all(calendars.map(async cal => {
    try {
      const res = await fetcher(cal.replace(/\/$/, '') + '/digest', { method: 'POST', body: node.msg, headers: OTS_HEADERS });
      if (res.status !== 200) return;
      deserializeTimestamp(res.body, node.msg); // well formed
      answers.push(res.body);
    } catch { /* calendar unavailable; others may answer */ }
  }));
  let ok = 0;
  for (const a of answers.sort((x, y) => x.length - y.length)) if (mergeWithin(node, [node], a, maxBytes, room)) ok++;
  return ok;
}

/**
 * Asks each pending attestation's calendar for its upgraded proof. Only calendars on the allow list are
 * contacted, so a proof cannot make the service fetch arbitrary URLs. Returns how many answers were merged.
 */
export async function upgrade(t: Timestamp, allowed: string[], fetcher: Fetcher = defaultFetcher, maxBytes = MAX_PROOF_BYTES, room: Room = { depth: 0, nodes: 0 }): Promise<number> {
  // A pending proof names the calendar behind the pool it was submitted to, so each allowed
  // pool also allows the calendars behind it; any other address is still refused.
  const allow = new Set(allowed.map(c => c.replace(/\/$/, '')));
  for (const c of [...allow]) for (const b of CALENDARS_BEHIND[c] ?? []) allow.add(b);
  // Each calendar and message is asked once per pass, at most MAX_UPGRADE_REQUESTS, in
  // an order shuffled each pass so no fixed order can starve a branch. Each answer goes to every node naming it,
  // and is kept only if the detached proof stays within maxBytes; an oversized answer is skipped, the others apply.
  const asks = new Map<string, { cal: string; msg: Uint8Array }>();
  for (const { node, uri } of pendingNodes(t)) {
    const cal = uri.replace(/\/$/, '');
    if (allow.has(cal)) asks.set(cal + '/' + hex(node.msg), { cal, msg: node.msg });
  }
  const order = [...asks.entries()];
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  let changed = 0;
  for (const [key, { cal, msg }] of order.slice(0, MAX_UPGRADE_REQUESTS)) {
    try {
      const res = await fetcher(cal + '/timestamp/' + hex(msg), { headers: OTS_HEADERS });
      if (res.status !== 200) continue;
      const upgraded = deserializeTimestamp(res.body, msg);
      if (!attestations(upgraded).some(a => a.attestation.kind === 'bitcoin')) continue;
      const at = [...new Set(pendingNodes(t).filter(p => p.uri.replace(/\/$/, '') + '/' + hex(p.node.msg) === key).map(p => p.node))];
      if (at.length && mergeWithin(t, at, res.body, maxBytes, room)) changed++;
    } catch { /* still pending */ }
  }
  return changed;
}

/** Upgrade requests per pass: one per calendar a proof can name (four pools and the calendars behind them). */
export const MAX_UPGRADE_REQUESTS = 8;
/** Largest reply read from a calendar, and largest proof kept: the core accepts proofs up to this. */
export const MAX_REPLY_BYTES = 64 * 1024;
export const MAX_PROOF_BYTES = 64 * 1024;

/**
 * Reads at most `max` bytes of a response body. A reply that is not 200 is not read; where the
 * platform streams bodies, reading stops and the transfer is cancelled at the first byte past the limit.
 */
export async function readCapped(res: any, max = MAX_REPLY_BYTES): Promise<Uint8Array> {
  const cancel = () => { try { Promise.resolve(res.body?.cancel?.()).catch(() => undefined); } catch { /* nothing to cancel */ } };
  if (Number(res.headers?.get?.('content-length') ?? 0) > max) { cancel(); throw new Error('Calendar response too large'); }
  const reader = res.body?.getReader?.();
  if (reader) {
    const parts: Uint8Array[] = []; let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) { try { await reader.cancel(); } catch { /* gone */ } throw new Error('Calendar response too large'); }
      parts.push(value);
    }
    const out = new Uint8Array(n); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const body = new Uint8Array(await res.arrayBuffer());
  if (body.length > max) throw new Error('Calendar response too large');
  return body;
}

/** The calendars behind each public pool: a pending proof from a pool names one of these for its upgrade. */
export const CALENDARS_BEHIND: Record<string, string[]> = {
  'https://a.pool.opentimestamps.org': ['https://alice.btc.calendar.opentimestamps.org'],
  'https://b.pool.opentimestamps.org': ['https://bob.btc.calendar.opentimestamps.org'],
  'https://a.pool.eternitywall.com': ['https://finney.calendar.eternitywall.com'],
  'https://ots.btc.catallaxy.com': ['https://btc.calendar.catallaxy.com'],
};

export const DEFAULT_CALENDARS = [
  'https://a.pool.opentimestamps.org',
  'https://b.pool.opentimestamps.org',
  'https://a.pool.eternitywall.com',
  'https://ots.btc.catallaxy.com',
];
