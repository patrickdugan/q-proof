import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Keychain from "react-native-keychain";
import { Buffer } from "buffer";
import { Transaction, address } from "bitcoinjs-lib";
import { HDSegwitBech32Wallet } from "../../class/wallets/hd-segwit-bech32-wallet";
import DeeplinkSchemaMatch from "../../class/deeplink-schema-match";
import * as electrum from "../../blue_modules/BlueElectrum";
import { signMainnetBinding } from "../helpers/qproof-legacy-sign";
import { sign } from "../../blue_modules/qproof/crypto";
import {
  binding,
  RECEIPT_CONTEXT,
  type MainnetClaim,
} from "../../blue_modules/qproof/mainnet-receipt";
import { createWalletKey } from "../../blue_modules/qproof/wallet-key";
import {
  approveSend,
  importCustodyBundle,
  issueCustody,
  refreshCustody,
  setOwnershipResolverForTests,
  withShadowKey,
  looksLikeCustodyBundle,
} from "../../blue_modules/qproof/custody-store";

jest.mock("../../blue_modules/BlueElectrum", () => ({
  ensureConnected: jest.fn(),
  getConfirmedBlockHeight: jest.fn(),
  multiGetTransactionByTxid: jest.fn(),
}));
jest.mock("../../blue_modules/qproof/registry-config", () => ({
  QPROOF_CLOUD_URL: "",
  QPROOF_WEB_EXPLORER_URL: "",
  QPROOF_CLOUD_KEY_ID: "",
}));

async function hdWallet(byte: number, id: string) {
  const w = new HDSegwitBech32Wallet();
  await w.generateFromEntropy(new Uint8Array(32).fill(byte));
  (w as any).getID = () => id;
  return w;
}

it("passes Q-Proof from a sender to the recipient named in the payment request (Type C, end to end)", async () => {
  const disk = new Map<string, string>();
  jest
    .mocked(AsyncStorage.getItem)
    .mockImplementation(async (k: string) => disk.get(k) ?? null);
  jest
    .mocked(AsyncStorage.setItem)
    .mockImplementation(async (k: string, v: string) => {
      disk.set(k, v);
    });
  const vault = new Map<string, any>();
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
  const alice = await hdWallet(71, "alice");
  const bob = await hdWallet(72, "bob");
  const aliceKey = await createWalletKey("alice");
  const bobKey = await createWalletKey("bob");
  const hexes = new Map<string, string>();
  jest.mocked(electrum.ensureConnected).mockResolvedValue(true);
  jest
    .mocked(electrum.multiGetTransactionByTxid)
    .mockImplementation(
      async (ids: string[]) =>
        Object.fromEntries(
          ids.filter((i) => hexes.has(i)).map((i) => [i, hexes.get(i)!]),
        ) as any,
    );

  // Alice holds a Type B receipt for an output she received.
  const aliceAddr = alice._getExternalAddressByIndex(0);
  const fund = new Transaction();
  fund.addInput(new Uint8Array(32).fill(9), 0);
  fund.addOutput(address.toOutputScript(aliceAddr), 80_000n);
  hexes.set(fund.getId(), fund.toHex());
  const claim: MainnetClaim = {
    format: "qproof-mainnet-output-v2",
    network: "mainnet",
    txid: fund.getId(),
    vout: 0,
    address: aliceAddr,
    value_sats: 80_000,
    qproof_key: aliceKey.public_key,
    issued_at: "2026-12-09T12:00:00Z",
  };
  const bitcoin_signature = signMainnetBinding(
    alice,
    aliceAddr,
    binding(claim),
  );
  const qproof_signature = await (async () => {
    const { withWalletKey } = await import(
      "../../blue_modules/qproof/wallet-key"
    );
    return withWalletKey("alice", (seed, id) =>
      sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT, id.algorithm),
    );
  })();
  await AsyncStorage.setItem(
    "qproof-mainnet-receipt-v1:alice:" + fund.getId(),
    JSON.stringify({
      receipt: { claim, bitcoin_signature, qproof_signature },
      hex: fund.toHex(),
    }),
  );

  // Bob shows a payment request carrying his shadow key; Alice scans it.
  const bobAddr = bob._getExternalAddressByIndex(0);
  const uri = withShadowKey(
    DeeplinkSchemaMatch.bip21encode(bobAddr, { amount: 0.0005 }),
    bobKey.key_id,
  );
  expect(uri).toContain("qproof=" + bobKey.key_id);
  expect(DeeplinkSchemaMatch.decodeBitcoinUri(uri).address.toLowerCase()).toBe(
    bobAddr.toLowerCase(),
  );

  // Alice pays Bob 50k with 29k change.
  const pay = new Transaction();
  pay.addInput(Buffer.from(fund.getId(), "hex").reverse(), 0);
  pay.addOutput(address.toOutputScript(bobAddr), 50_000n);
  pay.addOutput(
    address.toOutputScript(alice._getInternalAddressByIndex(0)),
    29_000n,
  );
  hexes.set(pay.getId(), pay.toHex());
  await approveSend(alice, pay.toHex());
  const bundle = await issueCustody(alice, pay.toHex());
  expect(bundle).not.toBeNull();
  // The paste detector recognizes the app's own v3 bundles, and only real bundles.
  expect(bundle!.link.transfer.format).toBe("qproof-custody-v3");
  expect(looksLikeCustodyBundle(JSON.stringify(bundle))).toBe(true);
  expect(looksLikeCustodyBundle('{"link": 1, "note": "qproof-custody-v3"}')).toBe(false);
  expect(looksLikeCustodyBundle("not json")).toBe(false);
  // An approved send that spends no committed coin issues nothing, without a missing-key error.
  const plain = new Transaction();
  plain.addInput(Buffer.alloc(32, 9), 0);
  plain.addOutput(address.toOutputScript(bobAddr), 1_000n);
  hexes.set(plain.getId(), plain.toHex());
  await approveSend(alice, plain.toHex());
  await expect(issueCustody(alice, plain.toHex())).resolves.toBeNull();
  expect(
    bundle!.link.transfer.outputs.map((o) => [
      o.qproof_sats,
      o.recipient_key_id,
    ]),
  ).toEqual([
    [50_000, bobKey.key_id],
    [29_000, aliceKey.key_id],
  ]);
  await expect(
    refreshCustody("alice", pay.getId(), false),
  ).resolves.toMatchObject({ kind: "sent", passedOn: true });

  // Bob's device gets the bundle (shared or from the registry), verifies it and sees his output as Q-Proof.
  await importCustodyBundle(JSON.stringify(bundle), pay.getId());
  // INV 23: a grant counts only for an output that pays this wallet. Without ownership, nothing is received.
  setOwnershipResolverForTests(() => () => false);
  await expect(
    refreshCustody("bob", pay.getId(), false),
  ).resolves.toMatchObject({ kind: "none" });
  const wallets: Record<string, HDSegwitBech32Wallet> = { alice, bob };
  setOwnershipResolverForTests((id) =>
    wallets[id] ? (a) => wallets[id].weOwnAddress(a) : null,
  );
  const state = await refreshCustody("bob", pay.getId(), false);
  expect(state).toMatchObject({
    kind: "received",
    depth: 1,
    grant: { vout: 0, qproof_sats: 50_000, recipient_key_id: bobKey.key_id },
  });

  // Bob passes it on: his next payment's link is built from the received grant (Type C behind Type C).
  const next = new Transaction();
  next.addInput(Buffer.from(pay.getId(), "hex").reverse(), 0);
  next.addOutput(
    address.toOutputScript("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"),
    49_000n,
  );
  hexes.set(next.getId(), next.toHex());
  await approveSend(bob, next.toHex());
  const bobBundle = await issueCustody(bob, next.toHex());
  expect(bobBundle!.link.transfer.inputs[0].value_sats).toBe(50_000);
  // Bob's payment is not yet confirmed here, so the receipts behind it (Alice's link and her Type B
  // receipt, which reveal public keys) are withheld; the signed link alone comes back.
  expect(bobBundle!.predecessors.length).toBe(0);
  await expect(refreshCustody('bob', next.getId(), false)).resolves.toMatchObject({ kind: 'sent', passedOn: false, kept: false });

  // Alice pays her own two addresses: the link keeps everything under her key, and the screen says so.
  const self = new Transaction();
  self.addInput(Buffer.from(pay.getId(), 'hex').reverse(), 1);
  self.addOutput(address.toOutputScript(alice._getExternalAddressByIndex(1)), 14_000n);
  self.addOutput(address.toOutputScript(alice._getExternalAddressByIndex(2)), 14_000n);
  hexes.set(self.getId(), self.toHex());
  await approveSend(alice, self.toHex());
  const selfBundle = await issueCustody(alice, self.toHex());
  expect(selfBundle!.link.transfer.outputs.map(o => o.recipient_key_id)).toEqual([aliceKey.key_id, aliceKey.key_id]);
  await expect(refreshCustody('alice', self.getId(), false)).resolves.toMatchObject({ kind: 'sent', passedOn: false, kept: true });

  // A tampered bundle is refused.
  const bad = JSON.parse(JSON.stringify(bundle));
  bad.link.transfer.outputs[0].recipient_key_id = aliceKey.key_id;
  await expect(
    importCustodyBundle(JSON.stringify(bad), pay.getId()),
  ).rejects.toThrow("did not verify");
});
