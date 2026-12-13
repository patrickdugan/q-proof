# Q-Proof companion app: logic

This folder holds the logic for the small phone app that does only the Q-Proof part. It holds the shadow key and nothing else. The user's own wallet keeps the Bitcoin keys and signs one short line with its ordinary Sign Message.

`src/companion.ts` has no user interface and no Bitcoin keys. Every check in it is done by the Q-Proof core (`../core`), and it adds no cryptography of its own. Tests: `npm test` (6 tests, run on signet and on the main network).

| Screen | Functions |
|---|---|
| A. Shadow key | `newShadowSeed`, `seedToWords`, `wordsToSeed`, `wordsToCheck`, `shadowIdentity` |
| B. Commit a coin | `coinFromFunding`, `startCommitment` (gives the 139-character line), `finishCommitment` (takes the wallet's signature back), `PUBLIC_KEY_NOTE` |
| C. A committed coin moves | `signSpend` (takes the signed transaction, signs the custody link and keeps it on the device), then `releaseBundle` (hands the payee the bundle once the payment is confirmed) |
| D. Check | `checkReceipt`, `checkBundle` (pass it the core's `policyAsOf(network, headers, qday)`: the cutoff is the declared Q-Day or the validated tip), `verdictText`; a payee also gives `checkBundle` its own output scripts, so a grant counts only for an output it controls |
| Moving data by QR code | `toQrParts`, `fromQrParts` (multi-part QR codes for bundles; the commitment line fits in one) |

The recovery words use the same encoding as the wallet app's Q-Proof recovery words, so either app restores the same key.

## Wiring it into the phone app

- **Seed.** Store it in the iOS Keychain or Android Keystore, behind the device lock. Show the 24 words once, then ask back the three positions from `wordsToCheck`.
- **Receipts and bundles.** Store them as JSON in app storage, kept separate per network.
- **Backup.** Use the same encrypted export as the wallet app (`app/blue_modules/qproof/backup.ts`: XChaCha20-Poly1305, key from the shadow seed).
- **Chain data.**
  - Fetch the funding and spend transactions by txid from an Esplora server, or scan them from the wallet in offline mode.
  - Build headers as `core-chain.ts` does: validated from the pinned checkpoint on the main network, trusted on test networks.
  - Put one "Use network" switch in front of every network call.
- **Network choice.** Signet (default), testnet4, or the main network, as in the wallet app (`app/blue_modules/qproof/network.ts`).
- **The app needs no mainnet lock.** It never builds or sends a Bitcoin transaction.
