import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Keychain from "react-native-keychain";
import * as bip39 from "bip39";
import { identity } from "../../blue_modules/qproof/crypto";
import { restoreWalletKey } from "../../blue_modules/qproof/wallet-key";
import { setSealed } from "../../blue_modules/qproof/sealed-store";

// One seed gives a different key under each algorithm, so restore must pick the right one.
const disk = new Map<string, string>();
const vault = new Map<string, any>();
beforeEach(() => {
  disk.clear();
  vault.clear();
  jest
    .mocked(AsyncStorage.getItem)
    .mockImplementation(async (k: string) => disk.get(k) ?? null);
  jest
    .mocked(AsyncStorage.setItem)
    .mockImplementation(async (k: string, v: string) => {
      disk.set(k, v);
    });
  jest
    .mocked(AsyncStorage.getAllKeys)
    .mockImplementation(async () => [...disk.keys()]);
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(
      async (username: string, password: string, opts: any) => {
        vault.set(opts.service, { username, password });
        return true as any;
      },
    );
  jest
    .mocked(Keychain.getGenericPassword)
    .mockImplementation(async (opts: any) => vault.get(opts.service) ?? false);
});

const seed = new Uint8Array(32).fill(23);
const words = bip39.entropyToMnemonic(Buffer.from(seed).toString("hex"));

it("restores a new key as SLH-DSA when nothing on the device names an older key", async () => {
  const k = await restoreWalletKey("w-new", words);
  expect(k.public_key).toBe(identity(seed, "SLH-DSA-SHA2-128f").public_key);
});

it("restores an older ML-DSA-65 key when a stored receipt for the wallet names it", async () => {
  const old = identity(seed, "ML-DSA-65");
  await setSealed(
    "qproof-mainnet-receipt-v1:w-old:" + "ab".repeat(32),
    JSON.stringify({
      receipt: { claim: { qproof_key: old.public_key } },
      hex: "",
    }),
  );
  const k = await restoreWalletKey("w-old", words);
  expect(k.public_key).toBe(old.public_key);
});

it("restores the algorithm the caller names", async () => {
  const k = await restoreWalletKey("w-explicit", words, "ML-DSA-65");
  expect(k.public_key).toBe(identity(seed, "ML-DSA-65").public_key);
});
