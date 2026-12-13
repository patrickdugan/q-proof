/**
 * Q-Proof Cloud (receipt registry + public explorer). Empty until the qproof-cloud stack is deployed: then set it
 * to the stack's ExplorerUrl output (https, no trailing slash). While empty, receipts stay on the device only.
 */
import { QA_CLOUD_URL } from './qa-flags';
import { activeNetwork, type Network } from './network';

/**
 * One registry per network (each deployment checks anchors on its own network and says which in /v1/service).
 * Empty until deployed. The signet server is live; the QA build's address, when set, replaces it.
 */
const CLOUD_URLS: Record<Network, string> = {
  signet: QA_CLOUD_URL || 'https://d2kafktoh202el.cloudfront.net',
  testnet4: '',
  mainnet: '',
};
export const qproofCloudUrl = (): string => CLOUD_URLS[activeNetwork()];
/** @deprecated read qproofCloudUrl() so the URL follows the network choice. */
export const QPROOF_CLOUD_URL: string = QA_CLOUD_URL || '';

// The public Q-Proof explorer website (https, no trailing slash). Set EXPLORER_URL when its address is known; it
// defaults to the registry address, since the AWS stack serves both from one CloudFront address. When set, a
// transaction's Explorer button opens that exact transaction there in the browser (`/?type=tx&q=<txid>`).
const EXPLORER_URL = '';
export const qproofWebExplorerUrl = (): string => (EXPLORER_URL || qproofCloudUrl()).replace(/\/+$/, '');
export const QPROOF_WEB_EXPLORER_URL: string = (EXPLORER_URL || QPROOF_CLOUD_URL).replace(/\/+$/, '');

/** The website shows Bitcoin's main network unless the link names another one (explorer/dist/api.js, NETWORK). */
export const qproofExplorerTxUrl = (txid: string) =>
  qproofWebExplorerUrl() + '/?type=tx&q=' + encodeURIComponent(txid) + (activeNetwork() === 'mainnet' ? '' : '&net=' + activeNetwork());

/**
 * The registry's ML-DSA-65 key fingerprint (`service_id` from /v1/service, "key_" + 96 hex), published with the
 * deployment. When set, the app accepts only that key. When empty, the first key seen is pinned on the device.
 */
export const QPROOF_CLOUD_KEY_ID: string = QA_CLOUD_URL
  ? ''
  : 'key_02d611830f7ff75ea249be5a32a8b132b52c5292de4f6c78e47e5565a3189804c4df886366ba101b7cf7f37ac49b98cc';
