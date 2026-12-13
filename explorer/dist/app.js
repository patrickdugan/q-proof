import { client, NETWORK, NETWORK_LABEL, NETWORKS, parseLookup, registryClient } from './api.js';

const api = client();
const registry = registryClient();

/** One validated header chain per page load, shared by every check (explorer/src/verifier.ts, EXP 2). */
let headerSource = null;
async function verifierWithHeaders(onProgress) {
  const verifier = await import('./receipt-verifier.js');
  verifier.useNetwork(NETWORK);
  // Audit round 4: Q-Day is the viewer's own setting (footer), never taken from a link someone else sent.
  verifier.useQDay(savedQDay());
  headerSource ??= verifier.headerSourceFor((path, asText) => api.esplora(path, asText), (done, total) => headerProgress?.(done, total));
  headerProgress = onProgress;
  return { verifier, headers: headerSource };
}
let headerProgress = null;
const QDAY_KEY = 'qproof-qday-' + NETWORK;
function savedQDay() {
  try { return localStorage.getItem(QDAY_KEY); } catch { return null; }
}
const qdayInput = document.querySelector('#qday');
if (qdayInput) {
  qdayInput.value = savedQDay() ?? '';
  qdayInput.addEventListener('change', () => {
    const v = qdayInput.value.trim();
    const ok = v === '' || /^[0-9]{1,8}$/.test(v);
    qdayInput.setAttribute('aria-invalid', String(!ok));
    if (!ok) return;
    try { v ? localStorage.setItem(QDAY_KEY, v) : localStorage.removeItem(QDAY_KEY); } catch { /* this page only */ }
  });
}
const results = document.querySelector('#results');

// The header's network badge names this page's network; clicking it moves to the next one (?net=).
const networkBadge = document.querySelector('.network');
if (networkBadge) {
  networkBadge.lastChild.textContent = NETWORK_LABEL[NETWORK];
  networkBadge.title = 'Switch network';
  networkBadge.style.cursor = 'pointer';
  networkBadge.addEventListener('click', () => {
    const next = NETWORKS[(NETWORKS.indexOf(NETWORK) + 1) % NETWORKS.length];
    const url = new URL(location.href);
    if (next === 'mainnet') url.searchParams.delete('net'); else url.searchParams.set('net', next);
    url.searchParams.delete('q');
    location.href = url.toString();
  });
}
const search = document.querySelector('#lookup');
const queryInput = document.querySelector('#query');
const theme = document.querySelector('#theme');
const title = document.querySelector('#heading');
const subtitle = document.querySelector('#subtitle');
const refresh = document.querySelector('#refresh');
const menu = document.querySelector('#menu');
const sidebar = document.querySelector('#navigation');
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
let active;

function node(tag, content = '', className = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (typeof content === 'string') element.textContent = content;
  else element.append(...content);
  return element;
}

// Links keep this page's network (?net=), so a signet page links to signet pages.
function withNet(params) {
  const net = new URLSearchParams(location.search).get('net');
  if (net) params.set('net', net);
  return '/?' + params;
}

function route(value, kind) {
  const params = new URLSearchParams({ q: value });
  if (kind) params.set('type', kind);
  return withNet(params);
}

function link(value, label = value, kind) {
  const element = node('a', label, 'mono');
  element.href = route(value, kind);
  return element;
}

function panel(...children) {
  return node('section', children, 'panel');
}

function info(pairs) {
  return node('dl', pairs.map(([label, value]) => node('div', [
    node('dt', label), node('dd', typeof value === 'string' ? value : [value]),
  ])), 'meta');
}

function rowList(rows) {
  return node('ul', rows.map(row => node('li', row)), 'list');
}

function copyButton() {
  const button = node('button', 'Copy link', 'secondary');
  button.type = 'button';
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      button.textContent = 'Copied';
      setTimeout(() => { button.textContent = 'Copy link'; }, 1800);
    } catch {
      button.textContent = 'Copy from the address bar';
    }
  });
  return button;
}

function verifyReceiptPanel(tx, signal) {
  const field = node('input');
  field.type = 'file';
  field.accept = '.json,application/json';
  field.id = 'proof-receipt';
  const entry = node('textarea');
  entry.id = 'proof-text';
  entry.maxLength = 100000; // audit round 7: an SLH-DSA-SHA2-128f receipt is about 24 KB
  entry.rows = 3;
  const state = node('p', '', 'shade');
  state.setAttribute('role', 'status');
  const action = node('button', 'Verify receipt', 'secondary');
  action.type = 'button';
  action.addEventListener('click', async () => {
    action.disabled = true;
    state.textContent = 'Checking receipt…';
    try {
      const file = field.files[0];
      if (file && file.size > 100000) throw new Error('Choose a Q-Proof receipt smaller than 100 KB.');
      const source = file ? await file.text() : entry.value;
      let receipt;
      try { receipt = JSON.parse(source); } catch { throw new Error('Choose a Q-Proof JSON receipt or paste its contents.'); }
      if (receipt?.claim?.txid !== tx.txid) throw new Error('This receipt belongs to a different Bitcoin transaction.');
      const hex = (await api.raw(tx.txid, signal)).trim();
      const { verifier, headers } = await verifierWithHeaders((done, total) => {
        state.textContent = 'Checking Bitcoin block headers… ' + done + ' of ' + total;
      });
      const result = await verifier.verifyReceipt(receipt, hex, headers);
      state.classList.toggle('bad', !result.ok);
      if (!result.ok) { state.textContent = 'This receipt failed verification: ' + (result.reason || 'unknown reason') + '.'; return; }
      const a = result.anchor;
      const when = a.state === 'confirmed' ? ' Timestamped in Bitcoin block ' + integer(a.height) + ', checked against block headers in this browser.'
        : a.state === 'shallow' ? ' Timestamped in Bitcoin block ' + integer(a.height) + '; it counts once that block has 6 confirmations.'
        : a.state === 'unchecked' ? ' Its timestamp names a block this browser could not check' + (a.height ? ' (' + integer(a.height) + ')' : '') + '.'
        : a.state === 'failed' ? ' Its timestamp failed: ' + (a.reason || 'unknown reason') + '.'
        : ' It carries no Bitcoin timestamp yet.';
      state.textContent = 'Verified Q-Proof receipt for output ' + result.vout + ': the output’s Bitcoin key and its Q-Proof key both signed it.' + when;
      form.querySelector('.ledger-check')?.remove(); // round 4: each receipt gets its own lookup, never the last one's
      form.append(ledgerCheck(result.digest, signal));
    } catch (error) {
      if (!signal.aborted) state.textContent = error.message || 'This receipt could not be verified.';
    } finally { action.disabled = false; }
  });
  const fileLabel = node('label', 'Choose JSON file');
  fileLabel.htmlFor = field.id;
  const textLabel = node('label', 'Or paste receipt JSON');
  textLabel.htmlFor = entry.id;
  const form = node('div', [fileLabel, field, textLabel, entry, action, state], 'proof-form');
  return panel(node('h3', 'Verify a Q-Proof receipt'), node('p', 'Check the receipt’s Bitcoin output, both signatures and its Bitcoin timestamp. The receipt stays in this browser; only its fingerprint is looked up, and only if you ask.', 'muted'),
    form);
}

const btc = sats => Number.isSafeInteger(sats) ? (sats / 100_000_000).toFixed(8).replace(/\.?0+$/, '') + ' BTC' : 'Unavailable';
const integer = n => Number.isSafeInteger(n) ? number.format(n) : 'Unavailable';
const time = timestamp => timestamp ? date.format(timestamp * 1000) : 'Unavailable';
const total = tx => tx.vout.reduce((sum, output) => sum + output.value, 0);

function transactionRows(txs) {
  return txs.map(tx => [link(tx.txid, tx.txid, 'tx'), node('span', btc(total(tx)), 'amount')]);
}

function pagedList(txs, load, pageSize, signal, hasMore = true) {
  const list = rowList(transactionRows(txs));
  const message = node('p', '', 'shade');
  message.setAttribute('role', 'status');
  const more = node('button', 'Load more', 'secondary');
  more.type = 'button';
  more.hidden = !hasMore;
  more.addEventListener('click', async () => {
    more.disabled = true;
    message.textContent = '';
    try {
      const next = await load(signal);
      list.append(...rowList(transactionRows(next)).children);
      if (next.length < pageSize) {
        more.hidden = true;
        if (!next.length) message.textContent = 'You’ve reached the end of the list.';
      }
    } catch (error) {
      if (!signal.aborted) message.textContent = error.message || 'Could not load more transactions.';
    } finally {
      more.disabled = false;
    }
  });
  return [list, message, more];
}

function transaction(result, signal) {
  const { data: tx, tip, spends } = result;
  const status = tx.status;
  const confirmed = status.confirmed && Number.isSafeInteger(tip) && tip >= status.block_height
    ? tip - status.block_height + 1 : null;
  const label = status.confirmed
    ? (confirmed === null ? 'Confirmed' : confirmed + (confirmed === 1 ? ' confirmation' : ' confirmations'))
    : 'Pending confirmation';
  const heading = node('div', [node('h2', 'Transaction'), copyButton()], 'heading-row');
  const statusElement = node('p', label, 'badge' + (status.confirmed ? '' : ' pending'));
  const details = [['Total outputs', btc(total(tx))], ['Network fee', tx.vin.some(input => input.is_coinbase) ? 'Block reward' : integer(tx.fee) + ' sats'],
    ['Virtual size', integer(Math.ceil(tx.weight / 4)) + ' vB']];
  if (status.confirmed) {
    details.push(['Block', link(String(status.block_height), integer(status.block_height))], ['Confirmed at', time(status.block_time)]);
  }
  const inputs = tx.vin.map(input => {
    if (input.is_coinbase) return [node('span', 'Block reward')];
    const label = input.prevout?.scriptpubkey_address
      ? link(input.prevout.scriptpubkey_address)
      : node('span', 'Previous output', 'muted');
    return [node('div', [label, node('p', [link(input.txid, input.txid.slice(0, 12) + '…:' + input.vout, 'tx')], 'shade')]),
      node('span', btc(input.prevout?.value), 'amount')];
  });
  const outputs = tx.vout.map((output, index) => {
    const spend = spends[index];
    const to = output.scriptpubkey_address ? link(output.scriptpubkey_address) : node('span', output.scriptpubkey_type || 'Output script', 'mono');
    const statusLine = spend?.spent
      ? node('p', [link(spend.txid, 'Spent · View spending transaction', 'tx')], 'shade')
      : node('p', spend?.spent === false ? 'Unspent' : 'Spend status unavailable', 'shade');
    return [node('div', [to, statusLine]), node('span', btc(output.value), 'amount')];
  });
  return [panel(heading, node('span', tx.txid, 'mono hash'), statusElement, info(details)),
    node('div', [panel(node('h3', 'Inputs (' + inputs.length + ')'), rowList(inputs)),
      panel(node('h3', 'Outputs (' + outputs.length + ')'), rowList(outputs))], 'two'),
    verifyReceiptPanel(tx, signal), verifyCustodyPanel(tx, signal)];
}

function address(result, signal) {
  const { data, txs } = result;
  const chain = data.chain_stats;
  const pending = data.mempool_stats;
  const initial = txs.filter(tx => tx.status.confirmed);
  let after = initial.at(-1)?.txid;
  return [panel(node('div', [node('h2', 'Address'), copyButton()], 'heading-row'), node('span', data.address, 'mono hash'),
    info([['Confirmed balance', btc(chain.funded_txo_sum - chain.spent_txo_sum)],
      ['Pending change', btc(pending.funded_txo_sum - pending.spent_txo_sum)],
      ['Confirmed transactions', integer(chain.tx_count)]])),
  panel(node('h3', 'Transactions'), ...(txs.length ? pagedList(txs, async signal => {
    if (!after) return [];
    const next = await api.nextAddress(data.address, after, signal);
    after = next.at(-1)?.txid;
    return next;
  }, 25, signal, initial.length >= 25) : [node('p', 'No transactions found.', 'muted')]))];
}

function block(result, signal) {
  const { data, txs, status } = result;
  let index = 25;
  return [panel(node('div', [node('h2', 'Block ' + integer(data.height)), copyButton()], 'heading-row'),
    node('span', data.id, 'mono hash'),
    node('p', status.in_best_chain ? 'In best chain' : 'Outside the best chain', status.in_best_chain ? 'badge' : 'badge pending'),
    info([['Timestamp', time(data.timestamp)], ['Transactions', integer(data.tx_count)], ['Size', integer(data.size) + ' bytes'],
      ['Previous block', data.previousblockhash ? link(data.previousblockhash, 'View block ' + integer(data.height - 1), 'block') : 'Genesis block']])),
  panel(node('h3', 'Transactions'), ...pagedList(txs, async signal => {
    if (index >= data.tx_count) return [];
    const next = await api.nextBlock(data.id, index, signal);
    index += 25;
    return next;
  }, 25, signal, data.tx_count > 25))];
}


// ---------------------------------------------------------------- Q-Proof registry

function statusBadge(record) {
  if (record.status === 'revoked') return node('p', 'Revoked', 'badge revoked');
  if (record.status === 'pending') return node('p', 'Waiting', 'badge pending');
  // The registry's own word, not checked in this browser (round 4): say so.
  return node('p', record.anchor_height ? 'Anchored (per registry)' : 'Recorded', 'badge');
}

// The registry holds fingerprints only: it cannot tell which transaction or coin a fingerprint belongs to.
function activityRows(items, signal) {
  return items.map(item => registryRecord(item, signal));
}

function activityStats(stats) {
  const list = info([
    ['Fingerprints received', integer(stats.fingerprints)],
    ['Recorded in the ledger', integer(stats.recorded)],
    ['Signed ledger heads', integer(stats.head_height)],
  ]);
  list.classList.add('stats');
  return list;
}

function activityPanel(stats, feed, compact, signal) {
  const heading = node('div', [node('h2', 'Q-Proof activity')], 'heading-row');
  if (compact) {
    const all = node('a', 'View all', 'secondary-link');
    all.href = withNet(new URLSearchParams({ view: 'activity' }));
    heading.append(all);
  }
  const intro = node('p', 'Fingerprints of Q-Proof receipts and custody proofs that wallets chose to publish. Each is recorded in a signed ledger and timestamped in Bitcoin. The receipts themselves stay with their owners, so a fingerprint does not show which coin it is for.', 'muted');
  if (!feed.items.length) return panel(heading, intro, activityStats(stats), node('p', 'No fingerprints have been published yet.', 'muted'));
  if (compact) return panel(heading, intro, activityStats(stats), rowList(activityRows(feed.items.slice(0, 6), signal)));
  let next = feed.next;
  const list = rowList(activityRows(feed.items, signal));
  const message = node('p', '', 'shade');
  message.setAttribute('role', 'status');
  const more = node('button', 'Load more', 'secondary');
  more.type = 'button';
  more.hidden = !next;
  more.addEventListener('click', async () => {
    more.disabled = true;
    try {
      const page = await registry.feed(signal, next);
      list.append(...rowList(activityRows(page.items, signal)).children);
      next = page.next;
      more.hidden = !next;
    } catch (error) {
      if (!signal.aborted) message.textContent = error.message;
    } finally { more.disabled = false; }
  });
  return panel(heading, intro, activityStats(stats), list, message, more);
}

async function activitySection(signal, compact) {
  try {
    const [stats, feed] = await Promise.all([registry.stats(signal), registry.feed(signal, undefined, compact ? 6 : 25)]);
    return activityPanel(stats, feed, compact, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return panel(node('h2', 'Q-Proof activity'), node('p', error.message || 'The Q-Proof registry is unavailable right now.', 'muted'));
  }
}

function otsDownload(anchor, label) {
  const bytes = Uint8Array.from(atob(anchor.proof), c => c.charCodeAt(0));
  const a = node('a', label, 'secondary-link');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  a.download = 'qproof-' + anchor.digest.slice(0, 16) + '.ots';
  return a;
}

/** Fetches a record's ledger proof and checks it in this browser: signed head + Merkle inclusion. */
async function checkLedger(digest, signal) {
  const [status, service, verifier] = await Promise.all([registry.receipt(digest, signal), registry.service(signal), import('./receipt-verifier.js')]);
  if (status.digest !== digest) throw new Error('The registry answered for a different fingerprint.');
  if (service.service_id !== verifier.keyId(service.public_key)) throw new Error('The registry key does not match its fingerprint.');
  if (!status.ledger) return { status, text: status.status === 'pending' ? 'Not recorded yet: the registry records new fingerprints every few minutes.' : 'Recorded; the next signed ledger head will include it.' };
  const head = await registry.head(status.ledger.head_height, signal);
  const signed = verifier.verifyHead(head.head, head.signature, service.public_key);
  const included = verifier.verifyInclusion(status.ledger.event, status.ledger.index, status.ledger.path, head.head);
  if (service.network !== undefined && service.network !== NETWORK) return { status, text: 'This registry serves another network.', failed: true };
  if (!signed || !included || status.ledger.event.digest !== digest || status.ledger.event.kind !== 'record')
    return { status, text: 'The ledger proof failed verification.', failed: true };
  const where = 'record #' + integer(status.ledger.event.sequence) + ' is in ledger head ' + integer(head.head.height) +
    ', signed with ML-DSA-65 by registry key ' + service.service_id.slice(0, 16) + '…';
  // Round 4: without a pinned key the signature only shows the registry signed its own ledger, not who it is.
  return { status, text: verifier.registryPinned() ? 'Verified: ' + where : 'The ledger proof checks (' + where + '), but this key is not pinned in the explorer, so the registry\u2019s identity is unverified.' };
}

/** Looks up a receipt's fingerprint in the registry and checks the ledger proof in this browser. */
function ledgerCheck(digest, signal) {
  const state = node('p', '', 'shade');
  state.setAttribute('role', 'status');
  const check = node('button', 'Look up its fingerprint in the registry', 'secondary');
  check.type = 'button';
  check.addEventListener('click', async () => {
    check.disabled = true;
    state.textContent = 'Checking the signed ledger…';
    try {
      const { text, failed } = await checkLedger(digest, signal);
      state.textContent = text;
      state.classList.toggle('bad', !!failed);
    } catch (error) {
      if (!signal.aborted) state.textContent = error.status === 404 ? 'The registry has no record of this fingerprint. That is fine: records are optional.' : (error.message || 'The ledger proof could not be checked.');
    } finally { check.disabled = false; }
  });
  return node('div', [check, state], 'ledger-check');
}

function registryRecord(record, signal) {
  const state = node('p', '', 'shade');
  state.setAttribute('role', 'status');
  const check = node('button', 'Check ledger proof', 'secondary');
  check.type = 'button';
  const actions = node('div', [check], 'record-actions');
  check.addEventListener('click', async () => {
    check.disabled = true;
    state.textContent = 'Checking the signed ledger…';
    try {
      const { status, text, failed } = await checkLedger(record.digest, signal);
      state.textContent = text;
      state.classList.toggle('bad', !!failed);
      if (status.anchor && !actions.querySelector('a')) {
        actions.append(otsDownload(status.anchor, status.anchor.bitcoin_block_height
          ? 'Download Bitcoin timestamp (block ' + integer(status.anchor.bitcoin_block_height) + ')' : 'Download pending timestamp (.ots)'));
      }
    } catch (error) {
      if (!signal.aborted) state.textContent = error.message || 'The ledger proof could not be checked.';
    } finally { check.disabled = false; }
  });
  return [node('div', [node('p', 'Received ' + (record.submitted_at ? date.format(new Date(record.submitted_at)) : 'at an unknown time')), node('span', record.digest, 'mono hash small'), actions, state]),
    statusBadge(record)];
}

function verifyCustodyPanel(tx, signal) {
  const entry = node('textarea');
  entry.id = 'custody-text';
  entry.maxLength = 2_000_000;
  entry.rows = 3;
  const state = node('div', '', 'shade');
  state.setAttribute('role', 'status');
  const action = node('button', 'Verify chain of custody', 'secondary');
  action.type = 'button';
  action.addEventListener('click', async () => {
    action.disabled = true;
    state.classList.remove('bad');
    state.textContent = 'Checking every link back to the original receipts…';
    try {
      let bundle;
      try { bundle = JSON.parse(entry.value); } catch { throw new Error('Paste the custody proof the sender shared (JSON).'); }
      const { verifier, headers } = await verifierWithHeaders((done, total) => {
        state.textContent = 'Checking Bitcoin block headers… ' + done + ' of ' + total;
      });
      const results = await verifier.verifyBundle(bundle, tx.txid, (path, asText) => api.esplora(path, asText, signal), headers);
      const word = { standing: 'has standing', partial: 'has standing for part of its value', signed: 'is signed but has no standing yet', invalid: 'did not verify' };
      state.replaceChildren(...results.map(({ vout, report }) => node('p',
        (vout >= 0 ? 'Output ' + vout + ': ' : '') + 'the chain of custody ' + word[report.verdict] +
        (report.reason ? ' (' + report.reason + ')' : '') +
        (report.verdict === 'standing' || report.verdict === 'partial' ? ', ' + report.depth + ' transfer' + (report.depth === 1 ? '' : 's') + ' back to ' +
          report.roots.length + ' receipt' + (report.roots.length === 1 ? '' : 's') + (report.as_of_height ? ', good from block ' + integer(report.as_of_height) : '') : '') + '.')));
      state.classList.toggle('bad', results.some(r => r.report.verdict === 'invalid'));
    } catch (error) {
      if (!signal.aborted) { state.textContent = error.message || 'The chain of custody could not be checked.'; state.classList.add('bad'); }
    } finally { action.disabled = false; }
  });
  const label = node('label', 'Paste the custody proof the sender shared');
  label.htmlFor = entry.id;
  return panel(node('h3', 'Verify a chain of custody'), node('p', 'Check that this payment carried its Q-Proof: every link, signature and amount back to the original receipts, against Bitcoin. Nothing is sent anywhere but transaction lookups.', 'muted'),
    node('div', [label, entry, action, state], 'proof-form'));
}


function homepage(blocks, expanded) {
  const latest = blocks[0];
  const rows = blocks.map(item => [
    node('div', [link(item.id, 'Block ' + integer(item.height), 'block'), node('p', time(item.timestamp), 'shade')]),
    node('span', integer(item.tx_count) + ' transactions', 'amount'),
  ]);
  const list = panel(node('h2', expanded ? 'Recent blocks' : 'Latest blocks'), rowList(rows));
  return latest && !expanded
    ? [panel(node('div', [node('p', 'Current block', 'eyebrow'), node('p', [link(latest.id, '#' + integer(latest.height), 'block')], 'big')], 'hero'),
      info([['Transactions', integer(latest.tx_count)], ['Mined', time(latest.timestamp)],
        ['Size', Number.isSafeInteger(latest.size) ? (latest.size / 1e6).toFixed(2) + ' MB' : 'Unavailable']])), list]
    : [list];
}

function about(service) {
  return [panel(node('h2', 'What is Q-Proof Explorer?'),
    node('p', 'Explore ' + NETWORK_LABEL[NETWORK] + ' blocks, transactions, and addresses, and every transaction published through Q-Proof.'),
    node('h3', 'The Q-Proof registry'),
    node('p', 'If its owner turns publishing on, a Q-Proof wallet sends the registry only a fingerprint (a SHA-256 digest) of each receipt and custody proof. The registry records each fingerprint in an append-only ledger and timestamps it in Bitcoin with OpenTimestamps, which shows the receipt existed by then. It never sees the receipt, its public key or its coin. Each ledger head is signed with an ML-DSA-65 key held in AWS KMS. When Q-Proof bitcoin is spent, the sender shares the custody proof with the recipient directly.'),
    ...(service ? [node('p', [node('span', 'Registry key fingerprint: '), node('span', service.service_id, 'mono hash small')])] : []),
    node('p', 'Confirmations come from public Bitcoin data providers, not from a node this site runs. A receipt rests on its Bitcoin signature: it does not protect coins against a quantum attacker by itself; its value is showing which receipt existed first.', 'muted'),
    node('h3', 'Verify an ownership receipt'),
    node('p', 'Open its Bitcoin transaction and import the receipt JSON. The browser checks the matching output and both signatures. Bitcoin spending follows Bitcoin consensus.'))];
}

function closeMenu() {
  sidebar.classList.remove('open');
  menu.setAttribute('aria-expanded', 'false');
}

async function load(focusResult = false) {
  active?.abort();
  const controller = new AbortController();
  active = controller;
  const { signal } = controller;
  const params = new URLSearchParams(location.search);
  const input = params.get('q')?.trim() || '';
  const view = params.get('view');
  // A search result is not one of the sidebar pages, so nothing is highlighted for it.
  const page = view === 'about' ? 'about' : input ? '' : view === 'blocks' ? 'blocks' : view === 'activity' ? 'activity' : 'home';
  title.textContent = view === 'about' ? 'About' : input ? 'Lookup results' : view === 'blocks' ? 'Blocks' : view === 'activity' ? 'Q-Proof activity' : 'Q-Proof Explorer';
  subtitle.textContent = view === 'about' ? 'Bitcoin data and Q-Proof receipts.' : input ? 'Search results from ' + NETWORK_LABEL[NETWORK] + '.' :
    view === 'activity' ? 'Every fingerprint published to the Q-Proof registry.' : 'Q-Proof receipts and recent activity on ' + NETWORK_LABEL[NETWORK] + '.';
  sidebar.querySelectorAll('[data-page]').forEach(item => {
    if (item.dataset.page === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  refresh.hidden = view === 'about';
  queryInput.value = input;
  results.setAttribute('aria-busy', 'true');
  const message = node('p', input ? 'Looking up Bitcoin data…' : view === 'blocks' ? 'Loading Bitcoin blocks…' : view === 'about' ? 'Loading…' : 'Loading Q-Proof activity…', 'loading');
  message.setAttribute('role', 'status');
  results.replaceChildren(message);
  const timeout = setTimeout(() => controller.abort('timeout'), 12000);
  try {
    let sections;
    if (view === 'about') sections = about(await registry.service(signal).catch(() => null));
    else if (view === 'activity') sections = [await activitySection(signal, false)];
    else if (!input && view === 'blocks') sections = homepage(await api.blocks(signal), true);
    else if (!input) {
      // A slow or failing block provider must not hide Q-Proof activity, and the other way round.
      const [activity, blocks] = await Promise.all([activitySection(signal, true), api.blocks(signal).catch(error => {
        if (signal.aborted) throw error;
        return null;
      })]);
      sections = [activity, ...(blocks ? homepage(blocks, false)
        : [panel(node('h2', 'Latest blocks'), node('p', 'Bitcoin block data is unavailable right now. Try again.', 'muted'))])];
    } else {
      const result = await api.lookup(parseLookup(input), signal, params.get('type'));
      if (result.kind === 'tx') sections = transaction(result, signal);
      if (result.kind === 'block') sections = block(result, signal);
      if (result.kind === 'address') sections = address(result, signal);
    }
    if (active !== controller) return;
    const container = node('div', sections, 'result');
    results.replaceChildren(container);
    if (focusResult) {
      const resultTitle = container.querySelector('h2');
      resultTitle.tabIndex = -1;
      resultTitle.focus({ preventScroll: true });
    }
  } catch (error) {
    if (active !== controller) return;
    const problem = node('p', signal.reason === 'timeout' ? 'The Bitcoin data request timed out. Try again.' :
      error instanceof TypeError ? 'The Bitcoin data provider could not be reached. Try again.' : error.message, 'muted');
    problem.setAttribute('role', 'alert');
    results.replaceChildren(panel(node('h2', input ? 'Lookup unavailable' : 'Blocks unavailable'), problem));
  } finally {
    clearTimeout(timeout);
    if (active === controller) results.setAttribute('aria-busy', 'false');
  }
}

function navigate(url) {
  closeMenu();
  history.pushState(null, '', url);
  load(true);
  window.scrollTo({ top: 0 });
}

search.addEventListener('submit', event => {
  event.preventDefault();
  if (queryInput.value.trim()) navigate(route(queryInput.value.trim()));
});
document.addEventListener('click', event => {
  const anchor = event.target.closest('a');
  if (!anchor || anchor.origin !== location.origin || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(anchor.href);
});
window.addEventListener('popstate', () => load());

function applyTheme(mode) {
  document.documentElement.dataset.theme = mode;
  const label = mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  theme.setAttribute('aria-label', label);
  theme.title = label;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? '#070a08' : '#f4f7f2');
}
let preference;
try { preference = localStorage.getItem('qproof-theme'); } catch { preference = null; }
// Dark is the default, like the app. A saved choice wins.
applyTheme(preference === 'light' ? 'light' : 'dark');
theme.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem('qproof-theme', next); } catch { /* The selected mode still works for this page. */ }
});
refresh.addEventListener('click', () => load());
menu.addEventListener('click', () => {
  menu.setAttribute('aria-expanded', String(sidebar.classList.toggle('open')));
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && sidebar.classList.contains('open')) {
    closeMenu();
    menu.focus();
  }
});
load();
