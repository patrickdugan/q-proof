const hash = /^[a-f0-9]{64}$/i;

/** The network this page shows: ?net=signet or ?net=testnet4, otherwise Bitcoin's main network. */
export const NETWORKS = ['mainnet', 'signet', 'testnet4'];
export const NETWORK = (() => {
  try {
    const n = new URLSearchParams(globalThis.location?.search ?? '').get('net');
    return NETWORKS.includes(n) ? n : 'mainnet';
  } catch { return 'mainnet'; }
})();
export const NETWORK_LABEL = { mainnet: 'Bitcoin mainnet', signet: 'Signet (test network)', testnet4: 'Testnet4 (test network)' };
const ESPLORA = {
  mainnet: 'https://blockstream.info/api',
  signet: 'https://mempool.space/signet/api',
  testnet4: 'https://mempool.space/testnet4/api',
};
const address = NETWORK === 'mainnet'
  ? /^(?:bc1[a-z0-9]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/
  : /^(?:tb1[a-z0-9]{11,87}|[mn2][1-9A-HJ-NP-Za-km-z]{25,34})$/;

export function parseLookup(raw) {
  const value = raw.trim();
  if (hash.test(value)) return { kind: 'hash', value: value.toLowerCase() };
  if (/^\d{1,8}$/.test(value)) return { kind: 'height', value: String(Number(value)) };
  const normalized = /^(BC1|TB1)/.test(value) && value === value.toUpperCase() ? value.toLowerCase() : value;
  if (address.test(normalized)) return { kind: 'address', value: normalized };
  throw new Error('Enter a ' + NETWORK_LABEL[NETWORK] + ' address, transaction ID, block height or block hash.');
}

export class ApiError extends Error {
  constructor(status) {
    super(status === 404 ? 'No matching record was found on ' + NETWORK_LABEL[NETWORK] + '.' :
      status === 400 ? 'That query was rejected. Check the address or identifier.' :
      'Bitcoin data is temporarily unavailable. Try again in a moment.');
    this.status = status;
  }
}

export function client(fetcher = (...args) => fetch(...args)) {
  async function get(path, signal, asText = false) {
    const response = await fetcher(ESPLORA[NETWORK] + path, { signal, referrerPolicy: 'no-referrer', credentials: 'omit' });
    if (!response.ok) throw new ApiError(response.status);
    return asText ? response.text() : response.json();
  }
  return {
    /** Raw Esplora access for the verifier, which checks everything it is given (explorer/src/verifier.ts, EXP 2). */
    esplora: (path, asText = false, signal) => get(path, signal, asText),
    blocks: signal => get('/blocks', signal),
    raw: (id, signal) => get('/tx/' + id + '/hex', signal, true),
    nextBlock: (id, index, signal) => get('/block/' + id + '/txs/' + index, signal),
    nextAddress: (id, after, signal) => get('/address/' + id + '/txs/chain/' + after, signal),
    async lookup(query, signal, hint) {
      const id = encodeURIComponent(query.value);
      if (query.kind === 'height' || (query.kind === 'hash' && hint === 'block')) {
        const blockHash = query.kind === 'height' ? (await get('/block-height/' + id, signal, true)).trim() : query.value;
        if (!hash.test(blockHash)) throw new ApiError(502);
        return loadBlock(blockHash, signal);
      }
      if (query.kind === 'address') {
        const [summary, txs] = await Promise.all([get('/address/' + id, signal), get('/address/' + id + '/txs', signal)]);
        return { kind: 'address', data: summary, txs };
      }
      let data;
      try {
        data = await get('/tx/' + id, signal);
      } catch (error) {
        if (error.status !== 404 || hint === 'tx') throw error;
        return loadBlock(query.value, signal);
      }
      if (data.txid !== query.value) throw new ApiError(502);
      const extras = await Promise.allSettled([get('/blocks/tip/height', signal, true), get('/tx/' + id + '/outspends', signal)]);
      const tip = extras[0].status === 'fulfilled' && /^\d+$/.test(extras[0].value.trim()) ? Number(extras[0].value) : null;
      const spends = extras[1].status === 'fulfilled' && Array.isArray(extras[1].value) ? extras[1].value : [];
      return { kind: 'tx', data, tip, spends };
    },
  };
  async function loadBlock(id, signal) {
    const [data, txs, status] = await Promise.all([get('/block/' + id, signal), get('/block/' + id + '/txs', signal), get('/block/' + id + '/status', signal)]);
    if (data.id !== id) throw new ApiError(502);
    return { kind: 'block', data, txs, status };
  }
}

export class RegistryError extends Error {
  constructor(status) {
    super(status === 404 ? 'No Q-Proof record was found.' : 'The Q-Proof registry is unavailable right now.');
    this.status = status;
  }
}

/**
 * The Q-Proof registry API, served from the same origin as this site (/v1). It lists fingerprints (digests) of
 * receipts and custody proofs only; receipts themselves stay with their owners.
 */
export function registryClient(fetcher = (...args) => fetch(...args), base = '') {
  async function get(path, signal) {
    const response = await fetcher(base + '/v1' + path, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new RegistryError(response.status);
    const type = response.headers.get('content-type') || '';
    if (!type.includes('application/json')) throw new RegistryError(502);
    return response.json();
  }
  return {
    stats: signal => get('/stats', signal),
    service: signal => get('/service', signal),
    feed: (signal, before, limit = 25) => get('/feed?limit=' + limit + (before ? '&before=' + encodeURIComponent(before) : ''), signal),
    receipt: (digest, signal) => get('/fingerprints/' + digest, signal),
    head: (height, signal) => get('/heads/' + Number(height), signal),
  };
}
