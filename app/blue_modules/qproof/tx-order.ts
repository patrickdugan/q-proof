/**
 * Newest transaction first. Unconfirmed transactions (no block time yet, or zero confirmations) always come before
 * confirmed ones; ties go to the one with fewer confirmations. Timestamps may arrive as strings from storage.
 */
type Ordered = { timestamp?: number | string | null; confirmations?: number | null; received?: string | number | null };

const time = (t: Ordered) => {
  const ts = Number(t.timestamp);
  if (Number.isFinite(ts) && ts > 0) return ts;
  const received = typeof t.received === 'string' ? Date.parse(t.received) / 1000 : Number(t.received);
  return Number.isFinite(received) && received > 0 ? received : Number.MAX_SAFE_INTEGER;
};

export function newestFirst(a: Ordered, b: Ordered): number {
  const pendingA = !a.confirmations ? 1 : 0;
  const pendingB = !b.confirmations ? 1 : 0;
  if (pendingA !== pendingB) return pendingB - pendingA;
  const byTime = time(b) - time(a);
  if (byTime) return byTime;
  return (a.confirmations ?? 0) - (b.confirmations ?? 0);
}
