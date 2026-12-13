import AsyncStorage from '@react-native-async-storage/async-storage';
import { isMainnet, loadNetwork, networkLoaded } from './network';

/**
 * Mainnet sending lock.
 *
 * The app ships with sending on Bitcoin's main network locked. Committing coins on mainnet is not affected:
 * it never broadcasts a transaction and the Q-Proof code never holds the Bitcoin key (mainnet-proof.ts).
 * Every mainnet broadcast goes through BlueElectrum.broadcast or broadcastV2, and both call
 * assertMainnetSendingUnlocked first, so while locked no mainnet transaction can leave the app.
 *
 * Unlocking takes the acknowledgment below, typed in full in Settings. Paste is refused: the field takes
 * one character at a time (typedOnly). It is a deliberate step, not a security boundary.
 */
/**
 * The example wallet runs on test networks until it passes an outside audit.
 * Until this is true, the acknowledgment cannot unlock mainnet sending, and Settings shows only the locked passage.
 * The mainnet code paths stay in place; setting this to true after the audit restores the typed unlock.
 */
export const OUTSIDE_AUDIT_PASSED = false;
let auditPassed: boolean = OUTSIDE_AUDIT_PASSED;
/** Whether the typed unlock is available (OUTSIDE_AUDIT_PASSED; tests may override). */
export const mainnetUnlockAvailable = () => auditPassed;
/** Tests only: exercise the unlock path as it will work after the outside audit. */
// The lock is a constant in a release build. Only the test runner can change it.
export function setOutsideAuditForTests(passed: boolean): void {
  if (typeof process === 'undefined' || !process.env?.JEST_WORKER_ID) throw new Error('The mainnet sending lock cannot be changed in this build');
  auditPassed = passed;
  cached = null;
}

export const UNLOCK_SENTENCE =
  "I understand this software has not been audited, and I am risking my real bitcoin by using it on Bitcoin's main network.";

/** The approved lock passage, word for word, shown wherever sending is refused. */
export const LOCKED_TEXT =
  'The Q-Proof app cannot send bitcoin. In the example integrated wallet, a modified BlueWallet offered as is, sending bitcoin runs on test networks ' +
  'until the wallet passes an outside audit.';

const KEY = 'qproof-mainnet-sending-unlocked-v1';
let cached: boolean | null = null;
const listeners = new Set<(unlocked: boolean) => void>();

/**
 * Spaces collapsed and trimmed; letters and punctuation must match exactly, except that the keyboard's curly
 * apostrophe (iOS Smart Punctuation, Gboard) counts as the straight one.
 */
export const matchesSentence = (typed: string) => typed.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/\s+/g, ' ').trim() === UNLOCK_SENTENCE;

/**
 * Accept a change only if it inserts at most one character at one place (typing, also over a selection) or
 * only removes text. Anything that brings in two or more new characters at once is refused, including a paste
 * over selected text, which keeps the length the same.
 */
export function typedOnly(previous: string, next: string): string {
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let endPrev = previous.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && previous[endPrev - 1] === next[endNext - 1]) { endPrev--; endNext--; }
  return endNext - start > 1 ? previous : next;
}

export async function isMainnetSendingUnlocked(): Promise<boolean> {
  if (cached !== null) return cached;
  try {
    cached = auditPassed && (await AsyncStorage.getItem(KEY)) === UNLOCK_SENTENCE;
  } catch {
    cached = false;
  }
  return cached;
}

export async function unlockMainnetSending(typed: string): Promise<boolean> {
  if (!auditPassed || !matchesSentence(typed)) return false;
  await AsyncStorage.setItem(KEY, UNLOCK_SENTENCE);
  cached = true;
  for (const l of listeners) l(true);
  return true;
}

export async function lockMainnetSending(): Promise<void> {
  await AsyncStorage.removeItem(KEY);
  cached = false;
  for (const l of listeners) l(false);
}

export function subscribeToMainnetLock(listener: (unlocked: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Throws LOCKED_TEXT unless the acknowledgment has been typed. Called before every mainnet broadcast. */
export async function assertMainnetSendingUnlocked(): Promise<void> {
  // The lock guards real bitcoin only: on signet and testnet4 sending is always on (network.ts). The network is
  // read first, so a send before the saved choice loads is judged on the real network.
  await loadNetwork();
  if (!isMainnet()) return;
  if (!(await isMainnetSendingUnlocked())) throw new Error(LOCKED_TEXT);
}

/**
 * Every outflow, not only broadcasts: wallets call this before they sign a mainnet
 * transaction or co-sign a PSBT, so while locked no signed mainnet transaction is made at all, and none can
 * leave by export, file, QR code or another app. Synchronous, so it reads the cached state, which the app
 * loads at start (start-and-decrypt.ts); before that has loaded it refuses (fails closed).
 */
export function assertMainnetSigningAllowed(): void {
  if (!networkLoaded()) throw new Error(LOCKED_TEXT); // network not yet known: fail closed
  if (!isMainnet()) return;
  if (cached !== true) throw new Error(LOCKED_TEXT);
}

/**
 * Lightning and Ark: their accounts and backends carry real value whatever network the app's
 * on-chain session uses, so they need the acknowledgment on every network.
 */
export async function assertRealValueUnlocked(): Promise<void> {
  if (!(await isMainnetSendingUnlocked())) throw new Error(LOCKED_TEXT);
}

/** Tests only: set the cached lock state without typing the acknowledgment. */
export function setMainnetLockForTests(unlocked: boolean): void {
  cached = unlocked;
}
