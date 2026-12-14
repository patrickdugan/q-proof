# q-proof

Q-Proof lets wallets check a second signature.

Q-Proof is a wallet overlay: it adds no token, no sidechain and no fork; it works with Bitcoin's miners and full nodes as they are, alongside the wallet you already use.

**Use it today.** The Q-Proof app runs on iPhone and Android. [Install it](docs/INSTALL.md), enter the address that holds your coin, copy the short message the app makes for it, sign that message in the wallet you already use, and paste the signature back into the app. That ties your coin to its post-quantum shadow key. The app checks the commitment's signatures, the Bitcoin timestamp and its confirmation depth, the funding transaction, and its local standing policy before showing the coin as Protected.

**The video.** David Chaum gifts Q-Proof to the Bitcoin community in this video, giving the code under the MIT license and giving the Q-Proof Pledge. [Watch it](https://github.com/timechainimmortality/q-proof/releases/tag/handoff-video). The post, the reply and the words of the video are kept in [ANNOUNCEMENT.md](ANNOUNCEMENT.md).

A spend with the Bitcoin private key alone can still confirm. Q-Proof gives each committed coin a dated record, so under the convention of standing, a social convention that buyers and sellers choose to honor, wallets that check a coin's record can flag that spend, and buyers can turn down the coin. The commitment must be made before the coin's Bitcoin private key is exposed, and the earlier its timestamp, the stronger the record.

## Four parts

**1. The Q-Proof app: start here.** A small phone app holds your shadow private key, as the Q-Proof white paper calls it. Your own wallet signs one short line with its ordinary Sign Message. Your wallet signs messages in a format the app can check, and the app tells you right away if it can't.

This release works for single-key addresses starting 1, 3 or bc1q, and for the matching addresses on test networks; addresses starting 1 or bc1q alone held nearly two-thirds of all bitcoin in October 2026, by [Coinglass's count](docs/sources/coinglass-supply-by-script-type.md). Each address type is a small module of its own, and a module can be added for any other type of coin.

The Q-Proof app never gets your Bitcoin private keys and can be air-gapped from them, so the Q-Proof app cannot spend your bitcoin; spending requires the coin's Bitcoin private key, as always. Signing a commitment with the app reveals your coin's Bitcoin public key to the app. Keep that Bitcoin public key unpublished until you spend your bitcoin. The more fully the Q-Proof app has been audited, the more its proofs can be relied on.

Shadow signatures use SLH-DSA-SHA2-128f, from NIST's hash-based post-quantum signature standard (FIPS 205), whose security rests only on SHA-256. The Q-Proof app keeps your wallet's signature encrypted on your device. If your wallet makes deterministic signatures, future versions may let you keep only the signature's fingerprint. Wallets tested to sign deterministically, with their firmware or software versions, are listed in [docs/WALLETS.md](docs/WALLETS.md).

Used the split way, with your own wallet beside the Q-Proof app, Q-Proof commits coins on Bitcoin's main network today.

**2. Q-Proof integrated in a wallet: an example.** The example integrated wallet, a modified BlueWallet offered as is, shows what Q-Proof can look like built into a wallet. The video demonstrates an early build of that wallet, for illustration. Sending bitcoin in that wallet runs on test networks. Any wallet that handles real bitcoin should first pass an outside audit.

**3. Helper servers.** They timestamp commitments on the Timechain and list proof fingerprints, and they never see Bitcoin addresses, keys, coins or amounts. Anyone can run one. The app keeps its own copy of every receipt and checks it itself, so a helper server can fail to return a receipt but cannot forge one.

**4. The explorer.** A web page that checks any receipt or custody bundle in your browser, against Bitcoin's own block headers.

## Why a gift

Protecting Bitcoin matters to me. As the poster child for decentralization, Bitcoin shows the world the power and resilience of systems with no one in charge, a lesson now more crucial than ever. Sitting on Q-Proof would be unconscionable, so I am gifting it to the Bitcoin community now.

## The standing convention

The Q-Proof standing convention is a decentralized social convention that buyers and sellers choose to honor. A committed coin has standing when its proof traces back to a commitment whose Bitcoin timestamp was settled before its Bitcoin private key was exposed. Wallets that check a coin's record flag a spend without the matching shadow signature. A coin offered with no proof shows no standing, whether it was never committed or its proof was withheld; the buyer decides whether to take it. Buyers and the market decide each coin's value, and therefore its liquidity.

A coin can have more than one historical commitment, for example when an owner who lost the app commits the coin again. Receivers may choose which convention to honor for commitments with valid signatures and timestamps settled before their Q-Day.

The current [core verifier](core/CORE.md) implements a specific standing policy. It selects the earliest eligible shadow key among the receipts it checks for an output, with a tie between different keys left unresolved. A valid historical commitment therefore need not receive standing under that policy. Making another commitment to the same output does not by itself replace its earlier shadow key in the current implementation. An owner who loses the app, or the phone it ran on, can move the coin to a fresh address of their own before Q-Day and commit it there, provided they still control the Bitcoin key.

Q-Proof is maintained by standing convention: anyone may review, fix and release it, and users choose which versions to run.

Bitcoin itself rests on social consensus about which rules count as Bitcoin and what a coin is worth. The Q-Proof standing convention is a separate convention of a similar kind, outside Bitcoin's rules. Those rules stay unchanged, and every coin stays valid on chain.
