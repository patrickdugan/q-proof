import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';
import { Buffer } from 'buffer';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';

/**
 * Encryption at rest for stored receipts and proofs.
 *
 * A receipt holds the wallet's Sign Message signature, and that signature reveals the public key of the coin's
 * address. So every stored value that can hold one (the bare-key prefixes in SEALED_PREFIXES) is encrypted
 * by the app itself, on top of the phone's own storage encryption.
 *
 * Key: a random 32-byte store secret, kept in the device Keychain (iOS) or Keystore-backed storage (Android),
 * readable only while the device is unlocked and never copied to another device or into a backup. The
 * encryption key is HKDF-SHA256 of that secret, domain-separated. Each value: XChaCha20-Poly1305, a random
 * 24-byte nonce, and the full storage key as associated data, so a sealed value cannot be moved to another key.
 *
 * Stored form: MAGIC + base64(nonce || ciphertext). A value without MAGIC is from before sealing; it is read
 * as is and sealed on the spot.
 *
 * INVARIANTS
 *  S1  A value under a sealed prefix is written only through setSealed.
 *  S2  The store secret never leaves the Keychain except into this module's memory.
 *  S3  openValue fails closed: a value that does not decrypt is treated as missing, never as plaintext.
 *  S4  Backups carry opened values (backup.ts encrypts the whole file with the shadow-key-derived key) and
 *      restore seals them again with this device's secret, so a backup opens on any device.
 */

export const SEALED_PREFIXES = ['qproof-mainnet-receipt-v1:', 'qproof-mainnet-shared-receipt-v1:', 'qproof-proof-v1:', 'qproof-receipt-evidence-v1:'];
const MAGIC = 'QPS1:';
const SERVICE = 'qproof-store-key-v1';
const DOMAIN = 'QPROOF/STORE/v1';

let cachedKey: Uint8Array | null = null;
let pending: Promise<Uint8Array> | null = null;

/** True if the bare key (no network prefix) names a value that is kept sealed. */
export function isSealedKey(fullOrBareKey: string): boolean {
  const bare = fullOrBareKey.replace(/^(signet|testnet4):/, '');
  return SEALED_PREFIXES.some(p => bare.startsWith(p));
}

async function storeKey(): Promise<Uint8Array> {
  if (cachedKey) return cachedKey;
  if (pending) return pending;
  pending = (async () => {
    const saved = await Keychain.getGenericPassword({ service: SERVICE });
    let secret: Uint8Array;
    if (saved && saved.password) {
      secret = Buffer.from(saved.password, 'base64');
    } else {
      secret = globalThis.crypto.getRandomValues(new Uint8Array(32));
      const ok = await Keychain.setGenericPassword('qproof-store', Buffer.from(secret).toString('base64'), {
        service: SERVICE,
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      if (!ok) throw new Error('The Q-Proof store key could not be saved in the device Keychain');
    }
    if (secret.length !== 32) throw new Error('The Q-Proof store key is damaged');
    cachedKey = hkdf(sha256, secret, Buffer.from(DOMAIN, 'utf8'), undefined, 32);
    secret.fill(0);
    return cachedKey;
  })();
  try {
    return await pending;
  } finally {
    pending = null;
  }
}

/** Encrypts `value` for storage under `fullKey`. */
export async function sealValue(fullKey: string, value: string): Promise<string> {
  const key = await storeKey();
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(24));
  const ct = xchacha20poly1305(key, nonce, Buffer.from(fullKey, 'utf8')).encrypt(Buffer.from(value, 'utf8'));
  return MAGIC + Buffer.concat([Buffer.from(nonce), Buffer.from(ct)]).toString('base64');
}

/**
 * One explicit migration. Until it has run, a value without MAGIC is legacy plaintext and is
 * read (and sealed). migrateSealedStore seals every legacy value, then records completion in the Keychain;
 * from then on an unsealed value under a sealed prefix is refused (S3), so an unmarked substitute is never
 * accepted.
 */
const MIGRATED_SERVICE = 'qproof-store-migrated-v1';
let migrated: boolean | null = null;
async function isMigrated(): Promise<boolean> {
  if (migrated !== null) return migrated;
  try {
    migrated = !!(await Keychain.getGenericPassword({ service: MIGRATED_SERVICE }));
  } catch {
    migrated = false;
  }
  return migrated;
}
export async function migrateSealedStore(): Promise<void> {
  if (await isMigrated()) return;
  for (const k of await AsyncStorage.getAllKeys()) {
    if (!isSealedKey(k)) continue;
    const stored = await AsyncStorage.getItem(k);
    if (stored !== null && !stored.startsWith(MAGIC)) await setSealed(k, stored);
  }
  const ok = await Keychain.setGenericPassword('qproof-store', 'migrated', {
    service: MIGRATED_SERVICE,
    accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  if (ok) migrated = true;
}

/** The plaintext of a stored value, or null if it does not open (S3). Legacy plaintext is read only before migration. */
export async function openValue(fullKey: string, stored: string): Promise<string | null> {
  if (!stored.startsWith(MAGIC)) return (await isMigrated()) ? null : stored;
  try {
    const raw = Buffer.from(stored.slice(MAGIC.length), 'base64');
    if (raw.length < 24 + 16) return null;
    const key = await storeKey();
    const pt = xchacha20poly1305(key, raw.subarray(0, 24), Buffer.from(fullKey, 'utf8')).decrypt(raw.subarray(24));
    return Buffer.from(pt).toString('utf8');
  } catch {
    return null;
  }
}

/** Writes `value` sealed under `fullKey` (S1). */
export async function setSealed(fullKey: string, value: string): Promise<void> {
  await AsyncStorage.setItem(fullKey, await sealValue(fullKey, value));
}

/** Reads and opens the value under `fullKey`; an unsealed legacy value is sealed in place. */
export async function getSealed(fullKey: string): Promise<string | null> {
  const stored = await AsyncStorage.getItem(fullKey);
  if (stored === null) return null;
  const value = await openValue(fullKey, stored);
  if (value !== null && !stored.startsWith(MAGIC)) await setSealed(fullKey, value);
  return value;
}

/** For tests only. */
export function resetSealedStoreForTests() {
  cachedKey = null;
  pending = null;
  migrated = null;
}
