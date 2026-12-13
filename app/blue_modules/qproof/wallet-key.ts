import { Buffer } from "buffer";
import * as bip39 from "bip39";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Keychain from "react-native-keychain";
import { randomBytes } from "../../class/rng";
import { identity, type Identity, type KeyAlgorithm } from "./crypto";
import { storageKey } from "./network";

/**
 * The Keychain record's username names the key's algorithm. New keys are SLH-DSA-SHA2-128f (hash-based,
 * FIPS 205); keys made before the switch stay ML-DSA-65 (FIPS 204), so receipts they signed stay valid.
 */
const ALGORITHM_TAG: Record<string, KeyAlgorithm> = { "slh-dsa-sha2-128f": "SLH-DSA-SHA2-128f", "ml-dsa-65": "ML-DSA-65" };
const TAG_FOR: Record<KeyAlgorithm, string> = { "SLH-DSA-SHA2-128f": "slh-dsa-sha2-128f", "ML-DSA-65": "ml-dsa-65" };
export const NEW_KEY_ALGORITHM: KeyAlgorithm = "SLH-DSA-SHA2-128f";
/** The tag pre-release test builds used for SLH-DSA-SHA2-128s keys (never in a release). */
const PRERELEASE_TAG = "slh-dsa-sha2-128s";

const service = (walletId: string) => "io.qproof.wallet-key.v1." + walletId;
const pending = new Map<string, Promise<Identity>>();

export async function readWalletKey(
  walletId: string,
): Promise<Identity | null> {
  return readKey(walletId, (seed, algorithm) => identity(seed, algorithm));
}

export async function withWalletKey<T>(walletId: string, operation: (seed: Uint8Array, publicIdentity: Identity) => T): Promise<T> {
  const result = await readKey(walletId, (seed, algorithm) => operation(seed, identity(seed, algorithm)));
  if (result === null) throw new Error('Create a Q-Proof key for this wallet first');
  return result;
}

async function readKey<T>(walletId: string, operation: (seed: Uint8Array, algorithm: KeyAlgorithm) => T): Promise<T | null> {
  const saved = await Keychain.getGenericPassword({
    service: service(walletId),
  });
  if (!saved) return null;
  if (saved.username === PRERELEASE_TAG && /^[0-9a-f]{64}$/.test(saved.password)) {
    // Test builds briefly made SLH-DSA-SHA2-128s keys, too slow to sign on phones. Same seed and recovery
    // words, now used as SLH-DSA-SHA2-128f, so the wallet doesn't get stuck after the update.
    const seed = Buffer.from(saved.password, "hex");
    try {
      await storeSeed(walletId, seed, NEW_KEY_ALGORITHM);
    } finally {
      seed.fill(0);
    }
    return readKey(walletId, operation);
  }
  const algorithm = ALGORITHM_TAG[saved.username];
  if (!algorithm || !/^[0-9a-f]{64}$/.test(saved.password))
    throw new Error("Invalid Q-Proof key record");
  const seed = Buffer.from(saved.password, "hex");
  try {
    return operation(seed, algorithm);
  } finally {
    seed.fill(0);
  }
}

/**
 * Every Q-Proof key has its own 24 recovery words: the BIP-39 encoding of the key's 32-byte seed. They are
 * separate from the wallet's Bitcoin recovery words; losing them loses the Q-Proof key, not the bitcoin.
 */
export async function walletKeyWords(walletId: string): Promise<string[] | null> {
  return readKey(walletId, seed => bip39.entropyToMnemonic(Buffer.from(seed).toString("hex")).split(" "));
}

export function validWalletKeyWords(words: string): boolean {
  const normalized = words.trim().toLowerCase().split(/\s+/).join(" ");
  return normalized.split(" ").length === 24 && bip39.validateMnemonic(normalized);
}

/**
 * Restores a Q-Proof key from its 24 recovery words. Refuses to overwrite a different existing key.
 *
 * The words hold only the seed, and one seed gives a different key under each algorithm. New keys
 * are SLH-DSA. A key made before the switch was ML-DSA-65: restore picks it when this device holds a receipt
 * for this wallet that names the ML-DSA-65 key (restored from a backup, say), or when the caller says so.
 */
export async function restoreWalletKey(walletId: string, words: string, algorithm?: KeyAlgorithm): Promise<Identity> {
  const normalized = words.trim().toLowerCase().split(/\s+/).join(" ");
  if (!validWalletKeyWords(normalized)) throw new Error("These are not valid Q-Proof recovery words");
  const seed = Buffer.from(bip39.mnemonicToEntropy(normalized), "hex");
  try {
    const chosen = algorithm ?? ((await namedInReceipts(walletId, identity(seed, "ML-DSA-65").public_key)) ? "ML-DSA-65" : NEW_KEY_ALGORITHM);
    const restored = identity(seed, chosen);
    const existing = await readWalletKey(walletId);
    if (existing) {
      if (existing.key_id !== restored.key_id) throw new Error("This wallet already has a different Q-Proof key");
      return existing;
    }
    await storeSeed(walletId, seed, chosen);
    await markProtectedSince(walletId);
    return restored;
  } finally {
    seed.fill(0);
  }
}

/** Whether any receipt stored for this wallet names the given shadow public key. */
async function namedInReceipts(walletId: string, publicKey: string): Promise<boolean> {
  try {
    const { getSealed } = await import("./sealed-store");
    const prefix = storageKey("qproof-mainnet-receipt-v1:" + walletId + ":");
    for (const k of (await AsyncStorage.getAllKeys()).filter(x => x.startsWith(prefix))) {
      const raw = await getSealed(k);
      if (raw && raw.includes(publicKey)) return true;
    }
  } catch {
    /* no evidence */
  }
  return false;
}

async function storeSeed(walletId: string, seed: Uint8Array, algorithm: KeyAlgorithm) {
  const stored = await Keychain.setGenericPassword(
    TAG_FOR[algorithm],
    Buffer.from(seed.buffer, seed.byteOffset, seed.byteLength).toString("hex"),
    { service: service(walletId), accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
  );
  if (!stored) throw new Error("Q-Proof key could not be saved in the device Keychain");
}

const sinceKey = (walletId: string) => "qproof-protected-since-v1:" + walletId;
/** From this moment new incoming outputs get a receipt automatically. */
export async function markProtectedSince(walletId: string) {
  if (!(await AsyncStorage.getItem(sinceKey(walletId)))) await AsyncStorage.setItem(sinceKey(walletId), String(Date.now()));
}
/** Unix ms when the wallet was Q-proofed on this device, or null if it never was. */
export async function protectedSince(walletId: string): Promise<number | null> {
  const value = Number(await AsyncStorage.getItem(sinceKey(walletId)));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function createWalletKey(walletId: string): Promise<Identity> {
  const inFlight = pending.get(walletId);
  if (inFlight) return inFlight;
  const creation = (async () => {
    const existing = await readWalletKey(walletId);
    if (existing) return existing;
    const seed = await randomBytes(32);
    try {
      const publicIdentity = identity(seed, NEW_KEY_ALGORITHM);
      await storeSeed(walletId, seed, NEW_KEY_ALGORITHM);
      await markProtectedSince(walletId);
      return publicIdentity;
    } finally {
      seed.fill(0);
    }
  })();
  pending.set(walletId, creation);
  const clear = () => pending.delete(walletId);
  creation.then(clear, clear);
  return creation;
}
