# QProof dependency maintenance

Source: https://github.com/BlueWallet/SilentPayments at the commit pinned in the original BlueWallet v8.0.2 lockfile (59a037). Source files are unchanged. This local copy retains the upstream package metadata, author, tests and README. The only package change updates bip32 5.0.0 to 5.0.1, bitcoinjs-lib 7.0.0 to 7.0.1, and ecpair 3.0.0 to 3.0.1 so their validation dependencies can receive security fixes. No Bitcoin signing algorithm is changed. QProof regtest does not offer silent payments as a send mode.
