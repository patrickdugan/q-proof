import { Transaction, address } from "bitcoinjs-lib";
import * as electrum from "../../blue_modules/BlueElectrum";
import { inspectMainnetTransaction } from "../../blue_modules/qproof/explorer";
import { hexToUint8Array } from "../../blue_modules/uint8array-extras";

jest.mock("../../blue_modules/BlueElectrum", () => ({
  ensureConnected: jest.fn(async () => true),
  multiGetTransactionByTxid: jest.fn(),
  getConfirmedBlockHeight: jest.fn(async () => ({ height: 100, tip: 105 })),
}));

test("checks transaction IDs and derives the fee from verified previous outputs", async () => {
  const parent = new Transaction();
  const script = address.toOutputScript("1BoatSLRHtKNngkdXEeobR76b53LETtpyT");
  parent.addInput(new Uint8Array(32), 0xffffffff);
  parent.addOutput(script, 1400n);
  const tx = new Transaction();
  tx.addInput(hexToUint8Array(parent.getId()).reverse(), 0);
  tx.addOutput(script, 1200n);

  jest
    .mocked(electrum.multiGetTransactionByTxid)
    .mockResolvedValueOnce({ [tx.getId()]: tx.toHex() })
    .mockResolvedValueOnce({ [parent.getId()]: parent.toHex() });
  const result = await inspectMainnetTransaction(tx.getId());
  expect(result).toMatchObject({
    fee: 200,
    block: { height: 100, tip: 105 },
    outputs: [{ sats: 1200 }],
  });

  jest
    .mocked(electrum.multiGetTransactionByTxid)
    .mockResolvedValueOnce({ [tx.getId()]: parent.toHex() });
  await expect(inspectMainnetTransaction(tx.getId())).rejects.toThrow(
    "ID mismatch",
  );
});
