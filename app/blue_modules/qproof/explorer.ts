import { Transaction, address } from "bitcoinjs-lib";
import { btcNetwork } from "./network";
import * as electrum from "../BlueElectrum";
import { uint8ArrayToHex } from "../uint8array-extras";

export async function inspectMainnetTransaction(txid: string) {
  if (!/^[a-f0-9]{64}$/.test(txid))
    throw new Error("Invalid Bitcoin transaction ID");
  if (!(await electrum.ensureConnected()))
    throw new Error("Bitcoin connection unavailable");
  const raw = await electrum.multiGetTransactionByTxid([txid], false);
  if (!raw[txid]) throw new Error("Bitcoin transaction unavailable");
  const transaction = Transaction.fromHex(raw[txid]);
  if (transaction.getId() !== txid)
    throw new Error("Bitcoin transaction ID mismatch");

  const inputs = transaction.ins.map((input) => ({
    txid: uint8ArrayToHex(input.hash.slice().reverse()),
    index: input.index,
  }));
  const outputs = transaction.outs.map(({ script, value }) => {
    try {
      return {
        sats: Number(value),
        address: address.fromOutputScript(script, btcNetwork()),
      };
    } catch {
      return { sats: Number(value), script: uint8ArrayToHex(script) };
    }
  });
  const coinbase = transaction.isCoinbase();
  const parents = [...new Set(inputs.map((input) => input.txid))];
  const [block, previous] = await Promise.all([
    electrum.getConfirmedBlockHeight(txid).catch(() => null),
    coinbase || parents.length > 40
      ? null
      : electrum
          .multiGetTransactionByTxid(parents, false, 10)
          .catch(() => null),
  ]);
  let fee: number | null = null;
  if (previous) {
    const verified = new Map<string, Transaction>();
    for (const id of parents) {
      if (!previous[id]) continue;
      try {
        const parent = Transaction.fromHex(previous[id]);
        if (parent.getId() === id) verified.set(id, parent);
      } catch {
        // The spend is still inspectable when a previous output is unavailable.
      }
    }
    const values = inputs.map(
      (input) => verified.get(input.txid)?.outs[input.index]?.value,
    );
    if (values.every((value) => value !== undefined)) {
      const expected =
        values.reduce<number>((sum, value) => sum + Number(value), 0) -
        outputs.reduce((sum, output) => sum + output.sats, 0);
      if (Number.isSafeInteger(expected) && expected >= 0) fee = expected;
    }
  }

  return {
    txid,
    block,
    fee,
    inputs: coinbase ? [] : inputs,
    outputs,
    coinbase,
    size: transaction.virtualSize(),
  };
}

export type MainnetTransactionDetails = Awaited<
  ReturnType<typeof inspectMainnetTransaction>
>;
