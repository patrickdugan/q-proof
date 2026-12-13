import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  getSealed,
  isSealedKey,
  migrateSealedStore,
  openValue,
  sealValue,
  setSealed,
} from "../../blue_modules/qproof/sealed-store";

describe("Q-Proof sealed store", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("stores receipts encrypted and reads them back", async () => {
    const key = "qproof-mainnet-receipt-v1:w:" + "a".repeat(64);
    const value = JSON.stringify({
      receipt: { bitcoin_signature: "H+secret" },
    });
    await setSealed(key, value);
    const stored = (await AsyncStorage.getItem(key))!;
    expect(stored.startsWith("QPS1:")).toBe(true);
    expect(stored).not.toContain("bitcoin_signature");
    expect(stored).not.toContain("H+secret");
    expect(await getSealed(key)).toBe(value);
  });

  it("seals a legacy plaintext value the first time it is read", async () => {
    const key = "signet:qproof-proof-v1:dd";
    await AsyncStorage.setItem(key, '{"type":"B"}');
    expect(await getSealed(key)).toBe('{"type":"B"}');
    expect((await AsyncStorage.getItem(key))!.startsWith("QPS1:")).toBe(true);
    expect(await getSealed(key)).toBe('{"type":"B"}');
  });

  it("binds each value to its key and fails closed on any change", async () => {
    const sealed = await sealValue("qproof-proof-v1:one", "x");
    expect(await openValue("qproof-proof-v1:one", sealed)).toBe("x");
    expect(await openValue("qproof-proof-v1:two", sealed)).toBeNull();
    const raw = Buffer.from(sealed.slice(5), "base64");
    raw[raw.length - 1] ^= 1;
    expect(
      await openValue("qproof-proof-v1:one", "QPS1:" + raw.toString("base64")),
    ).toBeNull();
  });

  it("seals exactly the values that can hold a wallet signature", () => {
    expect(isSealedKey("qproof-mainnet-receipt-v1:w:t")).toBe(true);
    expect(isSealedKey("qproof-mainnet-shared-receipt-v1:t")).toBe(true);
    expect(isSealedKey("testnet4:qproof-proof-v1:d")).toBe(true);
    expect(isSealedKey("qproof-custody-tx-v1:t")).toBe(false);
    expect(isSealedKey("qproof-receipts-for-v1:t:0")).toBe(false);
  });

  // Kept last: after migration the Keychain flag stays set for this file.
  it("migrates once, then refuses an unsealed value under a sealed key", async () => {
    const key = "qproof-proof-v1:legacy";
    await AsyncStorage.setItem(key, '{"type":"B"}');
    await migrateSealedStore();
    expect((await AsyncStorage.getItem(key))!.startsWith("QPS1:")).toBe(true);
    expect(await getSealed(key)).toBe('{"type":"B"}');
    await AsyncStorage.setItem("qproof-proof-v1:planted", '{"type":"C"}');
    expect(await getSealed("qproof-proof-v1:planted")).toBeNull();
  });
});
