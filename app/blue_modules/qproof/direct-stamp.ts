import AsyncStorage from "@react-native-async-storage/async-storage";
import { Buffer } from "buffer";
import * as ots from "./ots-calendar";
import { storageKey } from "./network";

/**
 * Direct timestamps: the app stamps a receipt's fingerprint at the public
 * OpenTimestamps calendars itself and upgrades the proof once Bitcoin confirms it. It works with or without a
 * Q-Proof registry, so a commitment always has a path to a Bitcoin timestamp.
 *
 * Only the 32-byte fingerprint leaves the device, exactly as with the registry, and only while publishing is
 * on (Settings). The proof that comes back is checked by the core against this device's own block
 * headers before anything relies on it (registry.ts, verifiedAnchor).
 */
const KEY = (digest: string) => storageKey("qproof-ots-v1:" + digest);
const HEX64 = /^[a-f0-9]{64}$/;
const UPGRADE_MS = 10 * 60_000;
const lastUpgrade = new Map<string, number>(); // asks the calendars at most every 10 minutes per fingerprint

/**
 * Whether a request may still go out. registry.ts sets it, so turning publishing off stops every
 * calendar request not yet sent, checked right before each one.
 */
let mayRequest: () => Promise<boolean> = async () => false; // closed until registry.ts installs the switch
export function setRequestGuard(guard: () => Promise<boolean>): void { mayRequest = guard; }

const fetcher: ots.Fetcher = async (url, init) => {
  if (!(await mayRequest())) throw new Error("Publishing is off");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, {
      method: init?.method ?? "GET",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: init?.body as any,
      headers: init?.headers,
      signal: controller.signal,
      redirect: "error", // an allowed calendar may not send the phone elsewhere
    });
    // Where the platform cannot refuse a redirect before following it, refuse its answer.
    if (res.redirected || (res.url && res.url.replace(/\/$/, "") !== url.replace(/\/$/, ""))) throw new Error("Calendar redirected");
    if (res.status !== 200) { controller.abort(); return { status: res.status, body: new Uint8Array() }; }
    return { status: res.status, body: await ots.readCapped(res) };
  } finally {
    clearTimeout(timer);
  }
};

/** Submits the fingerprint to the calendars once; returns whether a pending proof is held. */
export async function stampDirect(
  digest: string,
  calendars = ots.DEFAULT_CALENDARS,
  f: ots.Fetcher = fetcher,
): Promise<boolean> {
  if (!HEX64.test(digest)) return false;
  if (await AsyncStorage.getItem(KEY(digest))) return true;
  const node = ots.newTimestamp(Uint8Array.from(Buffer.from(digest, "hex")));
  if ((await ots.stamp(node, calendars, f)) < 1) return false;
  // A first proof larger than the core accepts is not kept.
  if (ots.serializeDetached(node.msg, node).length > ots.MAX_PROOF_BYTES) return false;
  await AsyncStorage.setItem(
    KEY(digest),
    Buffer.from(ots.serializeTimestamp(node)).toString("base64"),
  );
  return true;
}

/**
 * Upgrades a held proof and returns it as a receipt anchor once it carries a Bitcoin attestation, else null.
 * The anchor is in the format the core checks: a detached OpenTimestamps proof, base64.
 */
export async function directAnchor(
  digest: string,
  calendars = ots.DEFAULT_CALENDARS,
  f: ots.Fetcher = fetcher,
): Promise<{ type: "opentimestamps"; digest: string; proof: string } | null> {
  if (!HEX64.test(digest)) return null;
  const raw = await AsyncStorage.getItem(KEY(digest));
  if (!raw) return null;
  const msg = Uint8Array.from(Buffer.from(digest, "hex"));
  const t = ots.deserializeTimestamp(
    Uint8Array.from(Buffer.from(raw, "base64")),
    msg,
  );
  const due = Date.now() - (lastUpgrade.get(digest) ?? 0) >= UPGRADE_MS;
  if (due) lastUpgrade.set(digest, Date.now());
  let held = t;
  if (due && (await ots.upgrade(t, calendars, f)) > 0) {
    // A proof that grew past what the core accepts is not kept; the earlier one stands.
    if (ots.serializeDetached(msg, t).length <= ots.MAX_PROOF_BYTES)
      await AsyncStorage.setItem(KEY(digest), Buffer.from(ots.serializeTimestamp(t)).toString("base64"));
    else held = ots.deserializeTimestamp(Uint8Array.from(Buffer.from(raw, "base64")), msg);
  }
  if (!ots.attestations(held).some((a) => a.attestation.kind === "bitcoin"))
    return null;
  return {
    type: "opentimestamps",
    digest,
    proof: Buffer.from(ots.serializeDetached(msg, held)).toString("base64"),
  };
}
