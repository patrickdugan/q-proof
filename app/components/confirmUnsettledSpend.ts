import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import { unsettledInputs } from '../blue_modules/qproof/custody-store';
import loc from '../loc';
import presentAlert from './Alert';

/**
 * Warns before a transaction spends Q-Proof coins whose timestamp is not settled yet. Resolves true to go on with
 * the send (nothing to warn about, or the user chose to spend anyway) and false to stop. Nothing is sent here.
 */
export async function confirmUnsettledSpend(walletId: string, txHex: string): Promise<boolean> {
  if (!usesNativeMainnetWallet) return true;
  // If the check itself fails (the Keychain is busy, say), warn: that never blocks the send.
  const coins = await unsettledInputs(walletId, txHex).catch(() => 1);
  if (coins === 0) return true;
  return new Promise(resolve =>
    presentAlert({
      title: loc.qproof_mainnet.unsettled_title,
      message: coins === 1 ? loc.qproof_mainnet.unsettled_one : loc.qproof_mainnet.unsettled_many,
      buttons: [
        { text: loc._.cancel, style: 'cancel', onPress: () => resolve(false) },
        {
          text: loc.qproof_mainnet.unsettled_spend,
          style: 'destructive',
          onPress: () => resolve(true),
        },
      ],
    }),
  );
}
