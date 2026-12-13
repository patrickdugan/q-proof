# QProof native BlueWallet demonstration

This fork is based on BlueWallet **v8.0.2**, from
https://github.com/BlueWallet/BlueWallet/releases/tag/v8.0.2.
BlueWallet's MIT license and attribution are retained. This is a separate QProof
prototype, not an official BlueWallet release.

## What is integrated

- A native QProof screen in a BIP84 wallet's details, using existing wallet keys.
- Local BIP-322 P2WPKH ownership proofs and locally constructed/signed Bitcoin
  transactions. Bitcoin WIFs, seeds and recovery phrases never go to QProof.
- A separate ML-DSA-65 identity, authenticated API requests, signed response
  verification, receipt verification and a retained history checkpoint.
- Device-only Keychain storage of the QProof seed, pairing token, trust pin,
  operation journal, receipts and Bitcoin payment state.
- A private Bitcoin Core faucet, real regtest broadcasting, six confirmations,
  recipient/change provenance, native explorer and public proof export.
- An in-app **Demo guide** with ten presenter steps, available from QProof and
  Settings → Tools. A separate presenter walkthrough is included in the package.
- Native navigation, existing theme tokens and system Light/Dark appearance.

The regtest address uses the same witness script as the native wallet's first
receive/change address, encoded for the private test network. The normal wallet
network, Electrum connection, recovery phrase and mainnet balance are unchanged.
The QProof test balance is shown separately. Use a disposable demo wallet.

The primary QProof home supports two disposable native Bitcoin wallets, a 24-word recovery flow, independent ML-DSA identities, initial 2.5 tBTC funding and a locally signed transfer between them. Open transaction details to reach the native explorer; there is no bottom Explorer tab. The shared iOS and Android screen uses the approved dark glass card, oval green backglow and outlined shield/check brand.

The tested receiving-signature workflow uses two wallets on the same device. A cross-phone receiving approval workflow, user-facing ML-DSA identity recovery, mainnet QProof integration and an independent security review remain unfinished. Test balance is separate from normal BlueWallet mainnet balance.

## Android build and install

The supplied APK is a standalone release-mode build of this BlueWallet fork, version 1.5.0-test, package `io.qproof.bluewallet`, arm64-v8a, Android 7 or later. It bundles JavaScript and needs no Metro server. It is signed with a development certificate and is for private testing. Build, signature, installation and cold startup were verified on an Android 15 arm64 emulator; a full manual Android interface and secure-storage lifecycle pass remains required.

To rebuild, install Node 24, JDK 17 and Android SDK 36, run `npm ci`, and provide your own Android signing configuration. The app Gradle file references `android/.qproof-signing/debug.keystore`; that private local key is deliberately excluded. For a local test certificate use `keytool -genkeypair -keystore android/.qproof-signing/debug.keystore -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 3650 -storepass android -keypass android -dname "CN=Android Debug,O=Android,C=US"` after creating the parent directory. From `android`, run `./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a`. Use a protected release signing setup before distribution.

### Android Bitcoin mainnet pilot

Build the standalone mainnet client with `./gradlew :app:assembleRelease -PqproofMainnet=true -PreactNativeArchitectures=arm64-v8a` from `android/`. The launcher is **Q-Proof Mainnet**, package `io.qproof.bluewallet.mainnet`, build 155. This client uses the native BlueWallet Bitcoin flows and separate storage. Validated TLS Electrum peers provide mainnet wallet history. The regtest app keeps its original package and Q-Proof proof workflow.

The private APK uses the test certificate and supports ARM64 Android. Payment push notifications are disabled in this build because it has no configured Firebase project. Use the Q-Proof demo verification report for the validated flows and the remaining physical-device and funded-transfer checks.

## iOS builds

Use Node >=22.11 and the committed npm lockfile. The tested Mac uses Xcode 16.4.
The repository Gemfile specifies Ruby 3.4.10; use that for the normal Bundler
workflow. Install dependencies and apply the committed compatibility patches:

```sh
npm ci
cd ios
bundle exec pod install
```

Open `ios/BlueWallet.xcworkspace`, select **QProofDemo**, choose your Apple team,
and run on an iPhone. The standalone QProofDemo target has no push notifications,
widgets or QuickLook extensions, so it can be signed by a personal development
team. `BlueWallet` remains as the full upstream-style target for a paid team.
The standalone iOS mainnet target uses `io.qproof.bluewallet.mainnet`. Its native
BlueWallet flows use separate app storage and do not require Q-Proof cloud pairing.
The regtest technology demo remains a separate release.

The QProofDemo target shares BlueWallet's sources and React Native libraries. Its
Swift module remains `BlueWallet` for existing native bridge imports. To refresh
its source references after an upstream update, run
`ruby scripts/configure-qproof-ios.rb`, then `pod install` again. Do not regenerate
targets during an active build. Release builds bundle JavaScript and run without
Metro. Simulator builds need normal Xcode ad-hoc signing for Keychain access;
do not disable signing for the final simulator QA build.

The camera patch guards iOS 26-only deferred-start API calls when compiling with
an older SDK. It preserves the existing camera path; see `patches/README.md`.

## Pair and rehearse

Fresh installs connect to QProof Cloud automatically using the public URL and pinned service identity in `blue_modules/qproof/default-server.ts`. No shared owner token is bundled. The server issues a scoped seven-day tester session and the client renews it when needed. In Settings, choose **Local**, enter a URL and confirm its identity. Loopback HTTP is allowed for Simulator and Android emulator host 10.0.2.2; physical phones require valid reachable HTTPS. Local servers that disable automatic enrollment can use **Import local pairing file**. Choose **Cloud** to return. Wallet identities, receipts, journals and balances are stored separately for each server. Existing legacy vaults migrate only to the same service identity. Automatic clipboard monitoring and
upstream crash-report uploads are disabled by default in this fork.

Exported receipts are public evidence; the QProof Keychain seed and bearer token
are excluded. **The Bitcoin recovery phrase does not back up the QProof
identity.** A user-facing identity backup/recovery workflow and an independent
production security audit remain future work. Demo app signing by a personal
Apple team expires after Apple's development-signing validity window; rebuild
and reinstall as needed.

## Validation

```sh
npx tsc --noEmit
npx jest --runInBand tests/unit/qproof.test.ts
```

The enclosing project's `ios/qa/bluewallet-integration.mjs` bundles the actual
TypeScript integration with React Native's Buffer implementation and runs it
against isolated Bitcoin Core. This checks independent OpenSSL interoperability,
BIP-322 verification, faucet recovery after an interrupted response, local
Bitcoin transaction acceptance/broadcast, confirmations, recipient/change
provenance, receipt tampering and saved-state reopening. Native simulator and
physical-device results are recorded separately; build success is not UI QA.

## Update 1.5.0

The Cloud / Local selector replaces the previous Update connection control. Selecting another service opens its own vault rather than replacing the original trust pin. The current cloud IP is ephemeral: after a change, update the compiled default address for fresh installs and retain the service pin. A stable domain or reserved IP is recommended for longer use.

Definitive helper rejections release the client operation journal only after signature, request binding and operation ID verification. Uncertain funding retains a durable signed Bitcoin transaction; server restart retries the same transaction. The old over-limit faucet journal is recognized safely. Legacy ambiguous operations without transaction intent continue to fail closed for owner investigation.

The dependency lock includes compatible security updates, image-size 2.0.4 with a Metro byte-input compatibility patch, and a source-visible copy of the pinned Silent Payments module with patch-level wallet dependency updates. See RELEASE NOTES.md in the enclosing package for advisory scope and remaining limitations.
