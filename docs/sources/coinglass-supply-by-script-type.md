# Source: bitcoin supply by output script type

The README's figure, that addresses starting 1 or bc1q held nearly two-thirds of all bitcoin in October 2026, comes from CoinGlass's chart "Supply by Output Script Type":
https://www.coinglass.com/pro/onchain/bitcoin-supply-by-output-script-type

The chart's own notes give the October figures: on 17 October 2026, outputs of the 1-address type (P2PKH) held about 4.55 million BTC and outputs of the bc1q single-key type (P2WPKH) about 8.29 million BTC, together about 12.8 million of roughly 20.1 million BTC, or about 64 percent.

The page was captured on 12 December 2026, with data as of 11 December 2026 (below). By then P2PKH held 21.11 percent and P2WPKH 45.45 percent, together 66.6 percent.

![CoinGlass, Supply by Output Script Type, data as of 2026-12-11](coinglass-supply-by-script-type-2026-12-11.png)

Notes on what the figure counts: it counts coins by locking-script type. A P2WPKH output is always single-key; a P2PKH output is single-key by construction. Addresses starting 3 (P2SH) are counted separately, and the share of them that are single-key (P2SH-wrapped P2WPKH) is not broken out on this chart.
