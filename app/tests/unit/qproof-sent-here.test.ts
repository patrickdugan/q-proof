import AsyncStorage from "@react-native-async-storage/async-storage";
import { Transaction, address } from "bitcoinjs-lib";
import * as electrum from "../../blue_modules/BlueElectrum";
import {
  approveSend,
  ensureCustody,
  rememberRecipientKey,
  sentHere,
} from "../../blue_modules/qproof/custody-store";
import * as walletKey from "../../blue_modules/qproof/wallet-key";

jest.mock("../../blue_modules/BlueElectrum", () => ({
  ensureConnected: jest.fn(async () => true),
  multiGetTransactionByTxid: jest.fn(async () => ({})),
}));

const payee = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const tx = new Transaction();
tx.addInput(Buffer.alloc(32, 1), 0);
tx.addOutput(address.toOutputScript(payee), 10_000n);
const txid = tx.getId();
const wallet = { getID: () => "w1", weOwnAddress: () => false } as any;

// Custody is signed only for a send approved in this app,
// to the recipients fixed at approval.
test("ensureCustody signs only for sends approved in this app", async () => {
  const read = jest
    .spyOn(walletKey, "readWalletKey")
    .mockResolvedValue({
      public_key: "k",
      key_id: "key_x",
      wallet_id: "w",
    } as any);
  expect(await sentHere("w1", txid)).toBe(false);
  await ensureCustody(wallet, txid);
  expect(electrum.multiGetTransactionByTxid).not.toHaveBeenCalled();
  read.mockClear();
  await approveSend(wallet, tx.toHex());
  expect(await sentHere("w1", txid)).toBe(true);
  expect(await sentHere("another-wallet", txid)).toBe(false);
  await ensureCustody(wallet, txid);
  expect(read).toHaveBeenCalled();
});

test("an approval keeps the recipients the user reviewed, whatever the address book says later", async () => {
  jest
    .spyOn(walletKey, "readWalletKey")
    .mockResolvedValue({
      public_key: "k",
      key_id: "key_x",
      wallet_id: "w",
    } as any);
  const t2 = new Transaction();
  t2.addInput(Buffer.alloc(32, 2), 0);
  t2.addOutput(address.toOutputScript(payee), 20_000n);
  const reviewed = "key_" + "aa".repeat(48);
  rememberRecipientKey(payee, reviewed);
  await approveSend(wallet, t2.toHex());
  rememberRecipientKey(payee, "key_" + "bb".repeat(48));
  await approveSend(wallet, t2.toHex()); // a second call never rewrites it
  const keys = await AsyncStorage.getAllKeys();
  const k = keys.find((x) =>
    x.includes("qproof-approval-v1:w1:" + t2.getId()),
  )!;
  expect(JSON.parse((await AsyncStorage.getItem(k))!).recipients).toEqual([
    reviewed,
  ]);
});
