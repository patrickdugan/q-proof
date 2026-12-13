import { randomBytes } from '../../class/rng';
import { base64url, canonical, Document, hash, identity, Identity, sign, Trust, validTrust, verify, verifyReceipt } from './crypto';
import {
  bindingMessage,
  Coin,
  coinScript,
  coinFromOutput,
  demoAddresses,
  preparePayment,
  signBinding,
  TestPayment,
  WalletSigner,
} from './bitcoin';

export interface Connection {
  url: string;
  token: string;
  trust: Trust;
  profile?: 'cloud' | 'local';
  expires_at?: number;
}
export interface Pairing {
  url: string;
  token: string;
  service_id: string;
}
export interface Snapshot {
  receipts: Document[];
  funded: Coin[];
  checkpoint: { height: number; hash: string };
  pending?: { path: string; body: Document; id: string; helper: boolean };
  payment?: TestPayment & {
    stage: 'prepared' | 'broadcast' | 'complete';
    recipient_wallet_id?: string;
  };
}
export const emptySnapshot = (): Snapshot => ({
  receipts: [],
  funded: [],
  checkpoint: { height: 0, hash: '0'.repeat(96) },
});
export function validURL(raw: string): string {
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname))
    throw new Error('Use the server origin only');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]', '10.0.2.2'].includes(url.hostname)))
    throw new Error('Remote pairing requires HTTPS');
  return url.origin;
}

export class ServiceRejection extends Error {
  constructor(message: string, readonly operationId?: string) { super(message); }
}

type WireResponse = { document: Document; status: number; requestHash: string };
export class QProofClient {
  readonly identity: Identity;
  recipient = '';
  recipientWallet = '';
  outputs: Document[] = [];
  transactions: Document[] = [];
  connected = false;
  constructor(
    readonly connection: Connection,
    private readonly seed: Uint8Array,
    readonly state: Snapshot,
    private readonly persist: (state: Snapshot) => Promise<void>,
  ) {
    this.identity = identity(seed);
  }

  get registered(): boolean {
    return this.state.receipts.some(r => r.event.kind === 'wallets' && r.event.wallet_id === this.identity.wallet_id);
  }

  async raw(path: string, envelope?: Document, renew = true): Promise<WireResponse> {
    if (!/^\/(?:v1|demo)\/[a-zA-Z0-9_/:?=&.-]+$/.test(path) && path !== '/healthz') throw new Error('Unsupported service path');
    const requested = envelope ? path : path + (path.includes('?') ? '&' : '?') + 'challenge=' + base64url(await randomBytes(24));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(this.connection.url + requested, {
        method: envelope ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + this.connection.token,
          ...(envelope ? { 'Content-Type': 'application/json' } : {}),
        },
        body: envelope ? canonical(envelope) : undefined,
        redirect: 'error',
        signal: controller.signal,
      });
      const text = await response.text();
      if (response.status === 401 && renew && this.connection.expires_at) {
        const replacement = await connectAutomatically(this.connection.url, this.connection.trust.service_id);
        Object.assign(this.connection, replacement);
        await this.persist(this.state);
        return this.raw(path, envelope, false);
      }
      if (text.length > 4000000) throw new Error('Backend response exceeds the limit');
      return {
        document: JSON.parse(text),
        status: response.status,
        requestHash: hash(envelope || { method: 'GET', path: requested }),
      };
    } catch (error) {
      this.connected = false;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  validate(response: WireResponse): Document {
    const { payload, signature } = response.document;
    const now = Math.floor(Date.now() / 1000);
    if (
      !payload ||
      payload.version !== 1 ||
      payload.audience !== this.connection.trust.service_id ||
      payload.status !== response.status ||
      payload.request_hash !== response.requestHash ||
      !verify(payload, signature, this.connection.trust.public_key, 'QPROOF/RESPONSE/v1')
    )
      throw new Error('Backend response failed post-quantum verification');
    if (!Number.isInteger(payload.issued_at) || payload.issued_at > now + 15 || payload.issued_at < now - 120)
      throw new Error('Backend response is stale');
    if (response.status !== 200) {
      const error = payload.data?.error;
      throw new ServiceRejection(error?.message || 'Backend request failed', error?.operation?.outcome === 'rejected' ? error.operation.id : undefined);
    }
    return payload.data;
  }

  async get(path: string): Promise<Document> {
    return this.validate(await this.raw(path));
  }

  async envelope(path: string, body: Document, id: string): Promise<Document> {
    const now = Math.floor(Date.now() / 1000);
    const request = {
      version: 1,
      audience: this.connection.trust.service_id,
      wallet_id: this.identity.wallet_id,
      key_id: this.identity.key_id,
      epoch: 0,
      method: 'POST',
      path,
      issued_at: now,
      expires_at: now + 90,
      nonce: base64url(await randomBytes(24)),
      idempotency_key: id,
      body,
    };
    return {
      request,
      signature: sign(this.seed, request, 'QPROOF/REQUEST/v1'),
    };
  }

  async retain(receipt: Document): Promise<void> {
    if (!verifyReceipt(receipt, this.connection.trust.public_key)) throw new Error('Invalid inclusion receipt');
    const height = receipt.block.header.height;
    const same = await this.get('/v1/blocks/' + height);
    if (same.hash !== receipt.block.hash) throw new Error('Receipt conflicts with the backend history');
    let checkpoint = { ...this.state.checkpoint };
    if (checkpoint.height) {
      const prior = await this.get('/v1/blocks/' + checkpoint.height);
      if (prior.hash !== checkpoint.hash) throw new Error('Backend history conflicts with the retained checkpoint');
    }
    let checked = 0;
    while (checkpoint.height < height) {
      const page = await this.get('/v1/blocks?after=' + checkpoint.height);
      if (!Array.isArray(page.blocks) || !page.blocks.length) throw new Error('Backend history is incomplete');
      for (const block of page.blocks) {
        const h = block.header;
        if (h.height > height) break;
        if (
          ++checked > 10000 ||
          h.height !== checkpoint.height + 1 ||
          h.previous_hash !== checkpoint.hash ||
          h.service_id !== this.connection.trust.service_id ||
          h.signing_key_id !== this.connection.trust.service_id ||
          block.hash !== hash(h) ||
          !verify(h, block.signature, this.connection.trust.public_key, 'QPROOF/BLOCK/v1')
        )
          throw new Error('Block history verification failed');
        checkpoint = { height: h.height, hash: block.hash };
      }
    }
    if (!this.state.receipts.some(r => r.event.sequence === receipt.event.sequence)) {
      if (this.state.receipts.length >= 100) throw new Error('Export these demo receipts before starting a new test wallet');
      this.state.receipts.push(receipt);
    }
    this.state.checkpoint = checkpoint;
  }

  async operate(path: string, body: Document, helper = false): Promise<Document> {
    if (this.state.pending) throw new Error('Refresh to resolve the previous operation first');
    this.state.pending = {
      path,
      body,
      helper,
      id: base64url(await randomBytes(24)),
    };
    await this.persist(this.state);
    return this.resolvePending();
  }

  async resolvePending(): Promise<Document> {
    const p = this.state.pending;
    if (!p) return {};
    let data: Document;
    try {
      data = this.validate(await this.raw(p.path, await this.envelope(p.path, p.body, p.id)));
    } catch (error) {
      // Only a verified, request-bound definitive rejection may release this
      // journal. Network failures and uncertain side effects remain pending.
      if (error instanceof ServiceRejection && error.operationId === p.id) {
        delete this.state.pending;
        await this.persist(this.state);
      }
      throw error;
    }
    let result = data;
    if (!p.helper) {
      if (!Number.isSafeInteger(data.event_sequence)) throw new Error('Missing operation receipt sequence');
      let included = false;
      for (let i = 0; i < 60; i++) {
        const receipt = await this.get('/v1/events/' + data.event_sequence);
        if (receipt.format) {
          await this.retain(receipt);
          included = true;
          result = receipt;
          break;
        }
        await new Promise<void>(resolve => setTimeout(resolve, 400));
      }
      if (!included) throw new Error('Proof inclusion is still pending. Refresh to check again');
      if (this.state.payment && p.body.txid === this.state.payment.txid) {
        if (p.path === '/v1/bitcoin/broadcast') this.state.payment.stage = 'broadcast';
        if (p.path === '/v1/transfers') this.state.payment.stage = 'complete';
      }
    } else if (p.path === '/demo/device-fund') {
      const { txid, vout, address, value_sats } = data.output;
      const o: Coin = { txid, vout, address, value_sats };
      if (address !== p.body.address || value_sats !== (p.body.amount_sats ?? 10000000) || vout !== 0 || !/^[a-f0-9]{64}$/.test(txid))
        throw new Error('Faucet output differs from the requested test address');
      if (!this.state.funded.some(c => c.txid === o.txid && c.vout === o.vout)) this.state.funded.push(o);
    }
    delete this.state.pending;
    await this.persist(this.state);
    return result;
  }

  async register(): Promise<void> {
    if (!this.registered)
      await this.operate('/v1/wallets', {
        public_key: this.identity.public_key,
      });
    await this.refresh();
  }

  async fund(wallet: WalletSigner, amountSats?: number): Promise<void> {
    if (amountSats !== undefined && (!Number.isSafeInteger(amountSats) || amountSats < 1000 || amountSats > 1000000000))
      throw new Error('Invalid regtest funding amount');
    await this.operate(
      '/demo/device-fund',
      { address: demoAddresses(wallet).address, ...(amountSats === undefined ? {} : { amount_sats: amountSats }) },
      true,
    );
    await this.refresh();
  }

  async prove(wallet: WalletSigner): Promise<void> {
    for (const coin of this.state.funded) {
      if (this.outputs.some(o => o.id === `${coin.txid}:${coin.vout}`)) continue;
      const observation = (await this.get(`/v1/bitcoin/outputs/${coin.txid}:${coin.vout}`)).observation;
      if (!observation) continue;
      const message = bindingMessage(this.connection.trust.service_id, this.identity.wallet_id, this.identity.key_id, coin);
      await this.operate('/v1/claims', {
        txid: coin.txid,
        vout: coin.vout,
        address: coin.address,
        value_sats: coin.value_sats,
        bitcoin_signature: signBinding(wallet, coin, message),
      });
    }
    await this.refresh();
  }

  async prepare(wallet: WalletSigner, destination = this.recipient, amount = 1000000, recipientWalletId?: string): Promise<TestPayment> {
    if (this.state.payment && this.state.payment.stage !== 'complete') throw new Error('Finish or cancel the current test payment');
    await this.refresh();
    const coins: Coin[] = [];
    for (const output of this.outputs.filter(o => o.state === 'unspent')) {
      const coin = coinFromOutput(output);
      const observed = (await this.get(`/v1/bitcoin/outputs/${coin.txid}:${coin.vout}`)).observation;
      if (!observed) continue;
      if (
        observed.script_pubkey !== coinScript(coin) ||
        observed.bitcoin_network !== 'regtest' ||
        observed.value_sats !== coin.value_sats ||
        observed.confirmations < 6
      )
        throw new Error('Bitcoin observation changed');
      coins.push(coin);
    }
    if (recipientWalletId) {
      const recipient = await this.get('/v1/wallets/' + recipientWalletId);
      if (!recipient.active_height || recipient.id === this.identity.wallet_id) throw new Error('Choose another registered wallet');
    }
    const payment = preparePayment(wallet, coins, destination, amount);
    this.state.payment = {
      ...payment,
      stage: 'prepared',
      ...(recipientWalletId ? { recipient_wallet_id: recipientWalletId } : {}),
    };
    await this.persist(this.state);
    return payment;
  }

  async cancelPayment(): Promise<void> {
    if (this.state.pending || this.state.payment?.stage !== 'prepared')
      throw new Error('Only an unsubmitted test payment can be cancelled');
    delete this.state.payment;
    await this.persist(this.state);
  }

  async broadcast(): Promise<void> {
    const p = this.state.payment;
    if (!p || p.stage !== 'prepared' || p.network !== 'regtest') throw new Error('Review a test payment first');
    await this.operate('/v1/bitcoin/broadcast', {
      txid: p.txid,
      transaction_hex: p.transaction_hex,
    });
    await this.refresh();
  }

  async confirm(wallet: WalletSigner, receiver?: { client: QProofClient; wallet: WalletSigner }): Promise<void> {
    const p = this.state.payment;
    if (!p || p.stage !== 'broadcast') throw new Error('Broadcast the reviewed test payment first');
    await this.operate('/demo/mine', {}, true);
    let recipient: Document;
    if (p.recipient_wallet_id) {
      if (
        !receiver ||
        receiver.client.connection.trust.service_id !== this.connection.trust.service_id ||
        receiver.client.identity.wallet_id !== p.recipient_wallet_id ||
        demoAddresses(receiver.wallet).address !== p.recipient
      )
        throw new Error('The receiving wallet must authorize its own ownership proof');
      const coin: Coin = {
        txid: p.txid,
        vout: 0,
        address: p.recipient,
        value_sats: p.amount_sats,
      };
      const message = bindingMessage(
        this.connection.trust.service_id,
        receiver.client.identity.wallet_id,
        receiver.client.identity.key_id,
        coin,
      );
      recipient = {
        vout: 0,
        wallet_id: receiver.client.identity.wallet_id,
        address: p.recipient,
        value_sats: p.amount_sats,
        bitcoin_signature: signBinding(receiver.wallet, coin, message),
      };
    } else {
      recipient = await this.operate('/demo/device-recipient-binding', { txid: p.txid }, true);
    }
    if (
      recipient.wallet_id !== (p.recipient_wallet_id || this.recipientWallet) ||
      recipient.address !== p.recipient ||
      recipient.value_sats !== p.amount_sats ||
      recipient.vout !== 0
    )
      throw new Error('Recipient proof differs from the reviewed payment');
    const message = bindingMessage(this.connection.trust.service_id, this.identity.wallet_id, this.identity.key_id, p.change);
    const change = {
      vout: 1,
      wallet_id: this.identity.wallet_id,
      address: p.change.address,
      value_sats: p.change.value_sats,
      bitcoin_signature: signBinding(wallet, p.change, message),
    };
    const receipt = await this.operate('/v1/transfers', {
      txid: p.txid,
      outputs: [recipient, change],
    });
    if (receiver && p.recipient_wallet_id) await receiver.client.acceptReceipt(receipt);
    await this.refresh();
  }

  async acceptReceipt(receipt: Document): Promise<void> {
    if (!receipt.event?.result?.outputs?.some((o: Document) => o.wallet_id === this.identity.wallet_id))
      throw new Error('Receipt has no output belonging to this identity');
    await this.retain(receipt);
    await this.persist(this.state);
    await this.refresh();
  }

  async refresh(): Promise<void> {
    this.connected = false;
    await this.get('/healthz');
    for (const r of this.state.receipts)
      if (!verifyReceipt(r, this.connection.trust.public_key)) throw new Error('Saved receipt verification failed');
    if (this.state.pending) await this.resolvePending();
    const bootstrap = await this.get('/demo/bootstrap');
    if (bootstrap.network !== 'regtest' || bootstrap.real_funds !== false || !bootstrap.capabilities?.includes('device-p2wpkh-signing'))
      throw new Error('Wrong demo network or backend');
    this.recipient = bootstrap.recipient_address;
    this.recipientWallet = bootstrap.recipient_wallet_id;
    this.outputs = [];
    if (this.registered) {
      let after = '';
      for (let n = 0; n < 10; n++) {
        const page = await this.get(`/v1/wallets/${this.identity.wallet_id}/outputs?after=${after}`);
        this.outputs.push(...page.outputs);
        if (page.outputs.length < 100) break;
        if (page.next_after === after || n === 9) throw new Error('Output pagination limit reached');
        after = page.next_after;
      }
    }
    this.transactions = (await this.get('/v1/bitcoin/recent')).transactions;
    this.connected = true;
  }

  dispose(): void {
    this.seed.fill(0);
  }
}

// The service ID comes from the private pairing document, not from an untrusted bootstrap response.
export async function inspectPairing(pairing: Pairing): Promise<Connection> {
  const url = validURL(pairing.url);
  if (!/^[a-zA-Z0-9_-]{43}$/.test(pairing.token) || !/^key_[a-f0-9]{96}$/.test(pairing.service_id))
    throw new Error('Invalid pairing document');
  const client = new QProofClient({ url, token: pairing.token, trust: {} as Trust }, new Uint8Array(32), emptySnapshot(), async () => {});
  const response = await client.raw('/demo/bootstrap');
  const trust = response.document.payload?.data?.trust as Trust;
  if (!validTrust(trust) || trust.service_id !== pairing.service_id)
    throw new Error('Server fingerprint does not match the pairing document');
  client.connection.trust = trust;
  const data = client.validate(response);
  if (data.network !== 'regtest' || data.real_funds !== false || data.bitcoin_evidence_kind !== 'bitcoin-core')
    throw new Error('This integration requires the private Bitcoin Core test network');
  if (!data.capabilities?.includes('device-p2wpkh-signing')) throw new Error('Update the backend to enable device signing');
  return { url, token: pairing.token, trust };
}

// Cloud sessions are issued by the test service. Its public identity pin ships
// with the app; the owner's shared pairing token does not.
export async function connectAutomatically(urlValue: string, expectedServiceId?: string): Promise<Connection> {
  const url = validURL(urlValue);
  const probe = new QProofClient({ url, token: '', trust: {} as Trust }, new Uint8Array(32), emptySnapshot(), async () => {});
  try {
    const response = await probe.raw('/demo/connect');
    if (response.status !== 200)
      throw new Error(response.status === 429 ? 'Too many connection requests. Please wait a minute and try again.' : 'Automatic connection is unavailable. Try again later or import your local connection file.');
    const trust = response.document.payload?.data?.trust as Trust;
    if (!validTrust(trust) || (expectedServiceId && trust.service_id !== expectedServiceId))
      throw new Error('Server identity does not match the configured connection');
    probe.connection.trust = trust;
    const data = probe.validate(response);
    if (data.network !== 'regtest' || data.real_funds !== false || data.bitcoin_evidence_kind !== 'bitcoin-core' ||
        !data.capabilities?.includes('device-p2wpkh-signing') || !/^[a-zA-Z0-9_-]{43}$/.test(data.token) ||
        !Number.isSafeInteger(data.expires_at) || data.expires_at <= Math.floor(Date.now() / 1000))
      throw new Error('The server did not provide a valid private-test connection');
    return { url, token: data.token, trust, expires_at: data.expires_at };
  } finally { probe.dispose(); }
}

export async function checkConnection(connection: Connection): Promise<void> {
  const probe = new QProofClient(connection, new Uint8Array(32), emptySnapshot(), async () => {});
  try {
    const health = await probe.get('/healthz');
    if (health.ok !== true || health.network !== 'regtest' || health.mode !== 'bitcoin-core')
      throw new Error('The private Bitcoin test service is not ready');
  } finally { probe.dispose(); }
}
