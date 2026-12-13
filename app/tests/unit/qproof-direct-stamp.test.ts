import AsyncStorage from "@react-native-async-storage/async-storage";
import { Buffer } from "buffer";
import * as ots from "../../blue_modules/qproof/ots-calendar";
import {
  directAnchor,
  stampDirect,
} from "../../blue_modules/qproof/direct-stamp";
import { bitcoinAttestations } from "../../blue_modules/qproof/core";

// The app gets a Bitcoin timestamp from the public calendars with no registry.
const disk = new Map<string, string>();
beforeEach(() => {
  jest
    .mocked(AsyncStorage.getItem)
    .mockImplementation(async (k: string) => disk.get(k) ?? null);
  jest
    .mocked(AsyncStorage.setItem)
    .mockImplementation(async (k: string, v: string) => {
      disk.set(k, v);
    });
});

const CAL = "https://cal.test";
let mined: number | undefined;
const calendar: ots.Fetcher = async (url, init) => {
  if (url === CAL + "/digest" && init?.method === "POST") {
    const t = ots.newTimestamp(init.body!);
    const c = ots.addOp(
      ots.addOp(t, ots.append(Buffer.from("ca"))),
      ots.SHA256,
    );
    c.attestations.push({ kind: "pending", uri: CAL });
    return { status: 200, body: ots.serializeTimestamp(t) };
  }
  const m = url.match(/\/timestamp\/([a-f0-9]+)$/);
  if (m && mined !== undefined) {
    const t = ots.newTimestamp(Buffer.from(m[1], "hex"));
    ots
      .addOp(ots.addOp(t, ots.prepend(Buffer.from("cafe", "hex"))), ots.SHA256)
      .attestations.push({ kind: "bitcoin", height: mined });
    return { status: 200, body: ots.serializeTimestamp(t) };
  }
  return { status: 404, body: new Uint8Array() };
};

it("stamps a fingerprint at the calendars, then returns a Bitcoin-attested anchor the core can read", async () => {
  const digest = "ab".repeat(32);
  expect(await stampDirect(digest, [CAL], calendar)).toBe(true);
  expect(await directAnchor(digest, [CAL], calendar)).toBeNull(); // still pending
  mined = 900_000;
  jest.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000); // past the 10-minute throttle
  const anchor = await directAnchor(digest, [CAL], calendar);
  expect(anchor).toMatchObject({ type: "opentimestamps", digest });
  const atts = bitcoinAttestations(
    Uint8Array.from(Buffer.from(anchor!.proof, "base64")),
    Uint8Array.from(Buffer.from(digest, "hex")),
  );
  expect(atts.map((a) => a.height)).toEqual([900_000]);
});

it("refuses a malformed fingerprint and reports no calendar answer", async () => {
  expect(await stampDirect("not hex", [CAL], calendar)).toBe(false);
  expect(
    await stampDirect("cd".repeat(32), [CAL], async () => ({
      status: 500,
      body: new Uint8Array(),
    })),
  ).toBe(false);
});
