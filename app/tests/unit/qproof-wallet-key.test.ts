import * as Keychain from "react-native-keychain";
import { HDSegwitBech32Wallet } from "../../class/wallets/hd-segwit-bech32-wallet";
import {
  createWalletKey,
  readWalletKey,
} from "../../blue_modules/qproof/wallet-key";

test("adds an independent, persistent key to an existing wallet and coalesces duplicate creates", async () => {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generateFromEntropy(new Uint8Array(32).fill(82));
  const walletId = wallet.getID();
  const address = wallet._getExternalAddressByIndex(0);
  const secret = wallet.getSecret();
  expect(await readWalletKey(walletId)).toBeNull();

  const [first, second] = await Promise.all([
    createWalletKey(walletId),
    createWalletKey(walletId),
  ]);
  expect(second).toEqual(first);
  expect(await readWalletKey(walletId)).toEqual(first);
  expect((await createWalletKey("different-wallet")).key_id).not.toBe(
    first.key_id,
  );
  expect(wallet.getSecret()).toBe(secret);
  expect(wallet._getExternalAddressByIndex(0)).toBe(address);
  expect(Keychain.setGenericPassword).toHaveBeenCalledWith(
    "slh-dsa-sha2-128f",
    expect.stringMatching(/^[a-f0-9]{64}$/),
    {
      service: "io.qproof.wallet-key.v1." + walletId,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    },
  );
});

test("a key saved by a pre-release SLH-DSA-SHA2-128s build opens as SLH-DSA-SHA2-128f with the same seed", async () => {
  const walletId = "prerelease-128s-wallet";
  const seedHex = "11".repeat(32);
  await Keychain.setGenericPassword("slh-dsa-sha2-128s", seedHex, {
    service: "io.qproof.wallet-key.v1." + walletId,
    accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  const key = await readWalletKey(walletId);
  expect(key?.algorithm).toBe("SLH-DSA-SHA2-128f");
  const saved = await Keychain.getGenericPassword({ service: "io.qproof.wallet-key.v1." + walletId });
  expect(saved && saved.username).toBe("slh-dsa-sha2-128f");
  expect(saved && saved.password).toBe(seedHex);
  expect((await createWalletKey(walletId)).key_id).toBe(key!.key_id);
});
