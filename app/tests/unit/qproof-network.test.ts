import AsyncStorage from "@react-native-async-storage/async-storage";
import { createHash } from "crypto";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";
import { HDSegwitBech32Wallet } from "../../class/wallets/hd-segwit-bech32-wallet";
import {
  backupKey,
  backupKeyId,
  exportBackup,
  restoreBackup,
} from "../../blue_modules/qproof/backup";
import { getSealed } from "../../blue_modules/qproof/sealed-store";
import {
  assertMainnetSendingUnlocked,
  setMainnetLockForTests,
} from "../../blue_modules/qproof/mainnet-lock";
import {
  btcNetwork,
  networkLabel,
  setNetworkForTests,
  storageKey,
  withCoinType,
} from "../../blue_modules/qproof/network";
import { identity } from "../../blue_modules/qproof/crypto";
import * as custodyStore from "../../blue_modules/qproof/custody-store";

afterEach(() => setNetworkForTests("mainnet"));

describe("network choice", () => {
  it("names the session's network, and no screen has a fixed network name", () => {
    for (const n of ["signet", "testnet4", "mainnet"] as const) {
      setNetworkForTests(n);
      expect(networkLabel()).toBe(`Bitcoin ${n}`);
    }
    for (const file of [
      "components/TransactionsNavigationHeader.tsx",
      "screen/transactions/QProofExplorer.tsx",
      "screen/wallets/QProofMainPage.tsx",
    ])
      expect(readFileSync(join(__dirname, "../..", file), "utf8")).not.toContain("Bitcoin mainnet");
  });

  it("keeps main-network storage keys unchanged and prefixes test networks", () => {
    setNetworkForTests("mainnet");
    expect(storageKey("data")).toBe("data");
    setNetworkForTests("signet");
    expect(storageKey("data")).toBe("signet:data");
    setNetworkForTests("testnet4");
    expect(storageKey("qproof-proof-v1:ab")).toBe(
      "testnet4:qproof-proof-v1:ab",
    );
  });

  it("uses coin type 1 and tb1 addresses on test networks", async () => {
    setNetworkForTests("signet");
    expect(withCoinType("m/84'/0'/0'")).toBe("m/84'/1'/0'");
    expect(btcNetwork().bech32).toBe("tb");
    const w = new HDSegwitBech32Wallet();
    await w.generateFromEntropy(new Uint8Array(32).fill(7));
    expect(w.getDerivationPath()).toBe("m/84'/1'/0'");
    expect(w._getExternalAddressByIndex(0)).toMatch(/^tb1q/);
    expect(w.isAddressValid(w._getExternalAddressByIndex(0))).toBe(true);
    expect(w.isAddressValid("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq")).toBe(
      false,
    );
  });

  it("keeps bc1 addresses and coin type 0 on the main network", async () => {
    setNetworkForTests("mainnet");
    const w = new HDSegwitBech32Wallet();
    await w.generateFromEntropy(new Uint8Array(32).fill(7));
    expect(w.getDerivationPath()).toBe("m/84'/0'/0'");
    expect(w._getExternalAddressByIndex(0)).toMatch(/^bc1q/);
  });

  it("applies the sending lock on the main network only", async () => {
    setNetworkForTests("signet");
    await expect(assertMainnetSendingUnlocked()).resolves.toBeUndefined();
    setNetworkForTests("mainnet");
    setMainnetLockForTests(false);
    await expect(assertMainnetSendingUnlocked()).rejects.toThrow(
      /outside audit/,
    );
    setMainnetLockForTests(true);
  });
});

describe("Q-Proof backup", () => {
  const seed = new Uint8Array(32).fill(9);
  const keyId = identity(seed).key_id;

  it("carries one wallet's evidence, never another wallet's records or any authority", async () => {
    setNetworkForTests("signet");
    await AsyncStorage.clear();
    await AsyncStorage.setItem("signet:qproof-mainnet-receipt-v1:walletA:tx1", '{"hex":"00","receipts":[]}');
    await AsyncStorage.setItem("signet:qproof-mainnet-receipt-v1:walletB:tx2", '{"hex":"00","receipts":[]}');
    await AsyncStorage.setItem("signet:qproof-approval-v1:walletA:tx1", '{"recipients":[]}');
    await AsyncStorage.setItem("signet:qproof-qday-cutoff-v1", "5");
    await AsyncStorage.setItem("signet:qproof-custody-tx-v1:bb", '["d1"]');
    const text = await exportBackup(backupKey(seed, keyId), keyId, "2026-12-12T00:00:00Z", "walletA");
    await AsyncStorage.clear();
    // An index entry pointing at no record of this wallet's stays out too.
    expect(await restoreBackup(text, backupKey(seed, keyId), keyId, "walletNew")).toBe(1);
    const keys = (await AsyncStorage.getAllKeys()).slice().sort();
    expect(keys.some(k => k.includes("qproof-mainnet-receipt-v1:walletNew:tx1"))).toBe(true);
    expect(keys.some(k => k.includes("walletB") || k.includes("approval") || k.includes("qday"))).toBe(false);
  });

  it("keeps a link from this device's other wallet, and the records behind it, only once that payment is in a block", async () => {
    setNetworkForTests("signet");
    const other = identity(new Uint8Array(32).fill(4));
    const receipt = { type: "B", receipt: { claim: { txid: "aa".repeat(32), vout: 0, qproof_key: other.public_key } } };
    const link = { type: "C", link: { transfer: { txid: "cc".repeat(32), sender_key: other.public_key, inputs: [{ proof: "dB" }], outputs: [{ recipient_key_id: keyId }] } } };
    const store = async () => {
      await AsyncStorage.clear();
      await AsyncStorage.setItem("signet:qproof-proof-v1:dB", JSON.stringify(receipt));
      await AsyncStorage.setItem("signet:qproof-proof-v1:dC", JSON.stringify(link));
    };
    const spy = jest.spyOn(custodyStore, "spendConfirmed");
    try {
      spy.mockResolvedValue(false);
      await store();
      let text = await exportBackup(backupKey(seed, keyId), keyId, "2026-12-12T00:00:00Z", "walletA", [other.key_id]);
      await AsyncStorage.clear();
      expect(await restoreBackup(text, backupKey(seed, keyId), keyId, "walletA", [other.key_id])).toBe(0);
      spy.mockResolvedValue(true);
      await store();
      text = await exportBackup(backupKey(seed, keyId), keyId, "2026-12-12T00:00:00Z", "walletA", [other.key_id]);
      await AsyncStorage.clear();
      expect(await restoreBackup(text, backupKey(seed, keyId), keyId, "walletA", [other.key_id])).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it("round-trips this network's records, encrypted, and leaves out the lock and other networks", async () => {
    setNetworkForTests("signet");
    await AsyncStorage.clear();
    await AsyncStorage.setItem("signet:qproof-proof-v1:aa", '{"type":"B"}');
    await AsyncStorage.setItem("signet:qproof-custody-tx-v1:bb", '["d1"]');
    await AsyncStorage.setItem("qproof-proof-v1:mainnet-only", "x");
    await AsyncStorage.setItem(
      "signet:qproof-mainnet-sending-unlocked-v1",
      "typed",
    );
    const text = await exportBackup(backupKey(seed, keyId), keyId);
    expect(text.startsWith("QPROOF-BACKUP-1:")).toBe(true);
    expect(text).not.toContain("qproof-proof-v1"); // encrypted
    expect(backupKeyId(text)).toEqual({ key_id: keyId, network: "signet" });

    await AsyncStorage.clear();
    await AsyncStorage.setItem("signet:qproof-custody-tx-v1:bb", '["d2"]');
    expect(await restoreBackup(text, backupKey(seed, keyId), keyId)).toBe(2);
    expect(
      (await AsyncStorage.getItem("signet:qproof-proof-v1:aa"))!.startsWith(
        "QPS1:",
      ),
    ).toBe(true); // sealed again on restore
    expect(await getSealed("signet:qproof-proof-v1:aa")).toBe('{"type":"B"}');
    expect(
      JSON.parse(
        (await AsyncStorage.getItem("signet:qproof-custody-tx-v1:bb"))!,
      ).sort(),
    ).toEqual(["d1", "d2"]);
    expect(
      await AsyncStorage.getItem("qproof-proof-v1:mainnet-only"),
    ).toBeNull();
    expect(
      await AsyncStorage.getItem("signet:qproof-mainnet-sending-unlocked-v1"),
    ).toBeNull();
  });

  it("backs up more than 64 entries", async () => {
    setNetworkForTests("signet");
    await AsyncStorage.clear();
    for (let i = 0; i < 200; i++)
      await AsyncStorage.setItem(
        "signet:qproof-custody-tx-v1:" + i,
        '["d' + i + '"]',
      );
    const text = await exportBackup(backupKey(seed, keyId), keyId);
    await AsyncStorage.clear();
    expect(await restoreBackup(text, backupKey(seed, keyId), keyId)).toBe(200);
  });

  it("refuses a wrong key, a changed file and another network", async () => {
    setNetworkForTests("signet");
    await AsyncStorage.clear();
    await AsyncStorage.setItem("signet:qproof-proof-v1:aa", "v");
    const text = await exportBackup(backupKey(seed, keyId), keyId);
    await expect(
      restoreBackup(text, backupKey(new Uint8Array(32).fill(8), keyId), keyId),
    ).rejects.toThrow(/could not be opened/);
    const env = JSON.parse(text.slice("QPROOF-BACKUP-1:".length));
    const flipped = Buffer.from(env.ciphertext, "base64");
    flipped[0] ^= 1;
    const changed =
      "QPROOF-BACKUP-1:" +
      JSON.stringify({ ...env, ciphertext: flipped.toString("base64") });
    await expect(
      restoreBackup(changed, backupKey(seed, keyId), keyId),
    ).rejects.toThrow(/could not be opened/);
    setNetworkForTests("testnet4");
    await expect(
      restoreBackup(text, backupKey(seed, keyId), keyId),
    ).rejects.toThrow(/switch to that network/);
  });
});

describe("vendored core", () => {
  it("is byte-identical to ../core/src (run scripts/sync-qproof-core.mjs after changing the core)", () => {
    const vendored = join(__dirname, "../../blue_modules/qproof/core");
    const manifest = JSON.parse(
      readFileSync(join(vendored, "MANIFEST.json"), "utf8"),
    );
    const sha = (p: string) =>
      createHash("sha256").update(readFileSync(p)).digest("hex");
    for (const [f, h] of Object.entries(manifest))
      expect([f, sha(join(vendored, f))]).toEqual([f, h]);
    const upstream = join(__dirname, "../../../core/src");
    if (existsSync(upstream)) {
      const files = readdirSync(upstream)
        .filter((f) => f.endsWith(".ts"))
        .sort();
      expect(Object.keys(manifest).sort()).toEqual(files);
      for (const f of files)
        expect([f, sha(join(upstream, f))]).toEqual([f, manifest[f]]);
    }
  });
});
