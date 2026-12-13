package app.qproof.companion

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Demo mode for screenshots and design review: start with
 * `adb shell am start -n app.qproof.companion/.MainActivity --ez demo true --es screen coins`
 * (or welcome, words, detail, stamping, sign, add, verify, key). Made-up signet coins; nothing saved or fetched.
 */
object Demo {
    val SEED = "07".repeat(32)
    /** A well-known test key's P2WPKH output (the generator point), on signet: nobody's real coin. */
    const val TX_HEX = "020000000107070707070707070707070707070707070707070707070707070707070707070100000000ffffffff0190d0030000000000160014751e76e8199196d454941c45d1b3a323f1433bd600000000"
    const val TXID = "e2751c27a91b53ad329758f7884d5d2494ef3736eb90995fa93e094b6b271941"
    const val ADDRESS = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"

    fun coins(publicKey: String): List<Coin> {
        fun fake(n: Int) = "%x".format(n).repeat(64)
        val receipt = buildJsonObject {
            put("claim", buildJsonObject {
                put("format", "qproof-output-v4"); put("network", "signet"); put("txid", TXID); put("vout", 0)
                put("address", ADDRESS); put("value_sats", 250_000); put("qproof_key", publicKey)
            })
            put("bitcoin_signature", JsonPrimitive("demo")); put("qproof_signature", JsonPrimitive("demo"))
        }
        fun coin(id: String, value: Long, addr: String, funding: Int?, signed: Boolean, heights: List<Int>?, spent: String? = null) =
            Coin(id, 0, addr, value, TX_HEX, funding, false, if (signed) receipt else null, if (signed) fake(13) else null,
                heights?.let { StampState(fake(1), "demo", 4, it, System.currentTimeMillis()) }, spent, false,
                anchorCheck = if (heights.isNullOrEmpty()) null else "confirmed")
        return listOf(
            coin(fake(10), 1_250_000, "tb1qar0srrr7xfkvy5l643lydnw9re59gtzzy00gkn", 333_910, true, listOf(334_012)),
            coin(fake(11), 420_000, "tb1q9vza2e8x573nczrlzms0wvx3gsqjx7vaxwd45v", 334_330, true, emptyList()),
            coin(TXID, 250_000, ADDRESS, 334_380, false, null),
            coin(fake(12), 80_000, "tb1qm34lsc65zpw79lxes69zkqmk6ee3ewf0cc9r2y", null, false, null),
            coin(fake(14), 600_000, "tb1qar0srrr7xfkvy5l643lydnw9re59gtzzy00gkn", 331_400, true, listOf(331_455), spent = fake(15)),
        )
    }
}
