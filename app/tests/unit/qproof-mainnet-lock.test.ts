import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  LOCKED_TEXT,
  UNLOCK_SENTENCE,
  assertMainnetSendingUnlocked,
  assertRealValueUnlocked,
  assertMainnetSigningAllowed,
  isMainnetSendingUnlocked,
  lockMainnetSending,
  matchesSentence,
  setOutsideAuditForTests,
  typedOnly,
  unlockMainnetSending,
} from "../../blue_modules/qproof/mainnet-lock";

const typeIn = (text: string, start = "") =>
  [...text].reduce((value, ch) => typedOnly(value, value + ch), start);

describe("mainnet sending lock", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    setOutsideAuditForTests(true); // the unlock path as it will work after the outside audit
    await lockMainnetSending();
  });
  afterAll(() => setOutsideAuditForTests(false));

  it("cannot be unlocked before the outside audit passes", async () => {
    setOutsideAuditForTests(false);
    expect(await unlockMainnetSending(UNLOCK_SENTENCE)).toBe(false);
    await AsyncStorage.setItem("qproof-mainnet-sending-unlocked-v1", UNLOCK_SENTENCE); // a stale unlock from an older build
    setOutsideAuditForTests(false);
    expect(await isMainnetSendingUnlocked()).toBe(false);
    await expect(assertMainnetSendingUnlocked()).rejects.toThrow(LOCKED_TEXT);
    expect(() => assertMainnetSigningAllowed()).toThrow(LOCKED_TEXT);
    await expect(assertRealValueUnlocked()).rejects.toThrow(LOCKED_TEXT);
  });

  it("takes the sentence typed one key at a time", () => {
    expect(typeIn(UNLOCK_SENTENCE)).toBe(UNLOCK_SENTENCE);
    expect(matchesSentence(typeIn(UNLOCK_SENTENCE))).toBe(true);
  });

  it("refuses a paste into an empty field", () => {
    expect(typedOnly("", UNLOCK_SENTENCE)).toBe("");
  });

  it("refuses a paste over selected text of the same length", () => {
    const junk = "x".repeat(UNLOCK_SENTENCE.length);
    expect(typedOnly(junk, UNLOCK_SENTENCE)).toBe(junk);
  });

  it("refuses a paste in the middle of typed text", () => {
    expect(typedOnly("I understand", "I under-this-is-pasted-stand")).toBe(
      "I understand",
    );
  });

  it("allows typing over a selection, deleting, and fixing a typo in the middle", () => {
    expect(typedOnly("I undrestand", "I und")).toBe("I und");
    expect(
      typedOnly("I unxerstand", "I underderstand".replace("derder", "der")),
    ).toBe("I understand");
    expect(typedOnly("I understand this", "I understand ")).toBe(
      "I understand ",
    );
  });

  it("counts the keyboard's curly apostrophe as the straight one", () => {
    expect(matchesSentence(UNLOCK_SENTENCE.replace("'", "’"))).toBe(true);
    expect(matchesSentence(UNLOCK_SENTENCE.replace("audited", "audit"))).toBe(
      false,
    );
  });

  it("refuses sending while locked, unlocks with the sentence, and locks again", async () => {
    await expect(assertMainnetSendingUnlocked()).rejects.toThrow(LOCKED_TEXT);
    expect(await unlockMainnetSending("wrong")).toBe(false);
    expect(await unlockMainnetSending(UNLOCK_SENTENCE)).toBe(true);
    await expect(assertMainnetSendingUnlocked()).resolves.toBeUndefined();
    await lockMainnetSending();
    expect(await isMainnetSendingUnlocked()).toBe(false);
    await expect(assertMainnetSendingUnlocked()).rejects.toThrow(LOCKED_TEXT);
  });

  it("refuses to sign any mainnet transaction while locked", async () => {
    expect(() => assertMainnetSigningAllowed()).toThrow(LOCKED_TEXT);
    expect(await unlockMainnetSending(UNLOCK_SENTENCE)).toBe(true);
    expect(() => assertMainnetSigningAllowed()).not.toThrow();
    await lockMainnetSending();
    expect(() => assertMainnetSigningAllowed()).toThrow(LOCKED_TEXT);
  });

  it("a wallet will not sign or co-sign on mainnet while locked", async () => {
    const {
      HDSegwitBech32Wallet,
    } = require("../../class/wallets/hd-segwit-bech32-wallet");
    const w = new HDSegwitBech32Wallet();
    await w.generateFromEntropy(new Uint8Array(32).fill(3));
    const utxo = {
      txid: "aa".repeat(32),
      vout: 0,
      value: 50_000,
      address: w._getExternalAddressByIndex(0),
      wif: false,
    };
    expect(() =>
      w.createTransaction(
        [utxo],
        [{ address: w._getExternalAddressByIndex(1), value: 10_000 }],
        1,
        w._getInternalAddressByIndex(0),
      ),
    ).toThrow(LOCKED_TEXT);
    expect(() => w.cosignPsbt({} as any)).toThrow(LOCKED_TEXT);
  });

  it("Lightning and Ark need the acknowledgment on every network setting", async () => {
    const net = require("../../blue_modules/qproof/network");
    net.setNetworkForTests("signet");
    try {
      await expect(assertRealValueUnlocked()).rejects.toThrow(LOCKED_TEXT);
      await expect(assertMainnetSendingUnlocked()).resolves.toBeUndefined(); // on-chain signet stays open
      await unlockMainnetSending(UNLOCK_SENTENCE);
      await expect(assertRealValueUnlocked()).resolves.toBeUndefined();
    } finally {
      net.setNetworkForTests("mainnet");
    }
  });

  it("refuses to sign before the network setting has loaded", () => {
    jest.isolateModules(() => {
      const lock = require("../../blue_modules/qproof/mainnet-lock");
      lock.setMainnetLockForTests(true);
      expect(() => lock.assertMainnetSigningAllowed()).toThrow(
        lock.LOCKED_TEXT,
      );
    });
  });

  it("shows the approved lock passage", () => {
    expect(LOCKED_TEXT).toContain("The Q-Proof app cannot send bitcoin.");
  });

  it("does not say sending falls back to testnet", async () => {
    await expect(assertMainnetSendingUnlocked()).rejects.not.toThrow(/testnet/);
  });
});
