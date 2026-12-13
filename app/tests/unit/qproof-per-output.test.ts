import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Keychain from "react-native-keychain";
import { Transaction, address } from "bitcoinjs-lib";
import { HDSegwitBech32Wallet } from "../../class/wallets/hd-segwit-bech32-wallet";
import * as electrum from "../../blue_modules/BlueElectrum";
import {
  createWalletKey,
  withWalletKey,
} from "../../blue_modules/qproof/wallet-key";
import { deriveSalt } from "../../blue_modules/qproof/core";
import {
  cachedMainnetProof,
  prepareExternalCommitment,
  proveMainnetOutput,
  readMainnetProof,
  readMainnetProofs,
} from "../../blue_modules/qproof/mainnet-proof";
import { setSealed } from "../../blue_modules/qproof/sealed-store";
import { identity, sign } from "../../blue_modules/qproof/crypto";
import {
  binding,
  receiptDigest,
  receiptStamp,
  RECEIPT_CONTEXT,
  type MainnetClaim,
} from "../../blue_modules/qproof/mainnet-receipt";
import { signMainnetBinding } from "../helpers/qproof-legacy-sign";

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

// Receipts are kept per output, so two outputs of one transaction both keep theirs.
jest.setTimeout(120_000);

const disk = new Map<string, string>();
const vault = new Map<string, any>();
beforeEach(() => {
  jest
    .mocked(AsyncStorage.getItem)
    .mockImplementation(async (k: string) => disk.get(k) ?? null);
  jest
    .mocked(AsyncStorage.setItem)
    .mockImplementation(async (k: string, v: string) => {
      disk.set(k, v);
    });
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

async function setup(byte: number, id: string) {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generateFromEntropy(new Uint8Array(32).fill(byte));
  (wallet as any).getID = () => id;
  await createWalletKey(id);
  const tx = new Transaction();
  tx.addInput(new Uint8Array(32).fill(byte), 0);
  tx.addOutput(
    address.toOutputScript(wallet._getExternalAddressByIndex(0)),
    50_000n,
  );
  tx.addOutput(
    address.toOutputScript(wallet._getInternalAddressByIndex(0)),
    30_000n,
  );
  const txid = tx.getId();
  jest.mocked(electrum.ensureConnected).mockResolvedValue(true);
  jest
    .mocked(electrum.getConfirmedBlockHeight)
    .mockResolvedValue({ height: 100, tip: 110 } as any);
  jest
    .mocked(electrum.multiGetTransactionByTxid)
    .mockResolvedValue({ [txid]: tx.toHex() } as any);
  return { wallet, tx, txid };
}

it("commits every output this wallet controls in one transaction, and keeps each receipt", async () => {
  const { wallet, txid } = await setup(91, "w-per-output");
  const first = await proveMainnetOutput(wallet as any, txid);
  expect(first.claim.vout).toBe(0);
  const all = await readMainnetProofs("w-per-output", txid);
  expect(all.map((r) => [r.claim.vout, r.claim.value_sats])).toEqual([
    [0, 50_000],
    [1, 30_000],
  ]);
  expect(
    (await readMainnetProof("w-per-output", txid, [], 1))?.claim.value_sats,
  ).toBe(30_000);
  expect(cachedMainnetProof("w-per-output", txid, 1)?.claim.vout).toBe(1);
  // New receipts are v5, each with its own fresh salt and a two-hash fingerprint.
  expect(all.map((r) => r.claim.format)).toEqual([
    "qproof-output-v5",
    "qproof-output-v5",
  ]);
  const salts = all.map((r) => (r.claim as any).salt);
  salts.forEach((s) => expect(s).toMatch(/^[a-f0-9]{64}$/));
  expect(salts[0]).not.toBe(salts[1]);
  // Each salt is KMAC256 of the wallet's shadow seed and the output, so the 24 words regenerate it.
  expect(salts[0]).toBe(
    await withWalletKey("w-per-output", (seed) =>
      deriveSalt(seed, "receipt", txid + ":0"),
    ),
  );
  expect(binding(all[0].claim)).toMatch(/^Q-Proof v5 [a-f0-9]{128}$/);
  expect(receiptDigest(all[0])).toMatch(/^[a-f0-9]{128}$/);
  expect(receiptStamp(all[0])).toMatch(/^[a-f0-9]{64}$/);
  // Proving again makes nothing new and loses nothing.
  await proveMainnetOutput(wallet as any, txid);
  expect((await readMainnetProofs("w-per-output", txid)).length).toBe(2);
});

it("reads a record stored before per-output storage, and adds the missing output beside it", async () => {
  const { wallet, txid, tx } = await setup(92, "w-legacy");
  // A receipt for output 0 in the old one-receipt shape, written before anything reads this transaction.
  const seed = new Uint8Array(32).fill(41);
  const addr0 = wallet._getExternalAddressByIndex(0);
  const claim: MainnetClaim = {
    format: "qproof-mainnet-output-v1",
    network: "mainnet",
    txid,
    vout: 0,
    address: addr0,
    value_sats: 50_000,
    qproof_key: identity(seed).public_key,
  };
  const bitcoin_signature = signMainnetBinding(wallet, addr0, binding(claim));
  const r0 = {
    claim,
    bitcoin_signature,
    qproof_signature: sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT),
  };
  await setSealed(
    "qproof-mainnet-receipt-v1:w-legacy:" + txid,
    JSON.stringify({ receipt: r0, hex: tx.toHex() }),
  );
  expect(
    (await readMainnetProofs("w-legacy", txid)).map((r) => r.claim.vout),
  ).toEqual([0]);
  // The external flow offers the output that has no receipt yet.
  expect(
    (
      await prepareExternalCommitment("w-legacy", txid, (a) =>
        wallet.weOwnAddress(a),
      )
    ).claim.vout,
  ).toBe(1);
  await proveMainnetOutput(wallet as any, txid);
  const both = await readMainnetProofs("w-legacy", txid);
  expect(both.map((r) => r.claim.vout)).toEqual([0, 1]);
  expect(both[0]).toEqual(r0);
});
