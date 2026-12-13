package app.qproof.companion

import android.content.Context
import androidx.javascriptengine.JavaScriptIsolate
import androidx.javascriptengine.JavaScriptSandbox
import kotlinx.coroutines.guava.await
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

class EngineError(message: String) : Exception(message)

private const val ENGINE_TIMEOUT_MS = 60_000L

/**
 * The Q-Proof companion and core, running in Android's isolated JavaScript sandbox.
 *
 * The app never reimplements Q-Proof in Kotlin: it calls `qproof-engine.js`, the same bundle the iPhone app runs
 * (built from companion/src and core/src by companion-ios/engine/build.mjs). Every call is one JSON argument in and one
 * JSON value out. The engine does no networking and reads no clock or randomness; Kotlin passes all three in.
 */
class Engine(private val context: Context) {
    private val lock = Mutex()
    private var sandbox: JavaScriptSandbox? = null
    private var isolate: JavaScriptIsolate? = null
    private var promises = false

    val json = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true }

    private class Box<T>(val v: T)

    /**
     * Every wait on the sandbox has a limit, so a stuck WebView can't hold the engine lock for ever. On timeout the
     * sandbox is closed and the next call starts a fresh one. The caller's own cancellation still passes through.
     */
    private suspend fun <T> timed(block: suspend () -> T): T {
        val answer = withTimeoutOrNull(ENGINE_TIMEOUT_MS) { Box(block()) }
            ?: run { close(); throw EngineError("The Q-Proof engine didn't answer in time. Try again.") }
        return answer.v
    }

    /**
     * Connects to the sandbox. Giving up on a slow attempt cancels it, and androidx.javascriptengine 1.1.1 then keeps
     * counting it as connected: every later attempt fails with "Binding to already bound service" until the app
     * restarts. So the mark is cleared here, after the library has dropped the attempt, and the next call can connect.
     */
    private suspend fun connect(): JavaScriptSandbox {
        val attempt = JavaScriptSandbox.createConnectedInstanceAsync(context.applicationContext)
        try {
            return timed { attempt.await() }
        } catch (e: Throwable) {
            if (attempt.isCancelled) runCatching {
                val ready = JavaScriptSandbox::class.java.getDeclaredField("sIsReadyToConnect").apply { isAccessible = true }
                (ready.get(null) as AtomicBoolean).set(true)
            } else if (attempt.isDone) runCatching { attempt.get().close() } // it connected just as we gave up
            throw e
        }
    }

    private suspend fun start(): JavaScriptIsolate {
        isolate?.let { return it }
        if (!JavaScriptSandbox.isSupported()) {
            throw EngineError("This phone can't run the Q-Proof engine. Update Android System WebView from the Play Store.")
        }
        val sb = connect()
        sandbox = sb // so a timeout below closes it (and its isolate) rather than leaving it open
        val iso = sb.createIsolate()
        promises = sb.isFeatureSupported(JavaScriptSandbox.JS_FEATURE_PROMISE_RETURN)
        val source = context.assets.open("qproof-engine.js").bufferedReader().use { it.readText() }
        timed { iso.evaluateJavaScriptAsync("$source\n;'loaded'").await() }
        val version = timed { iso.evaluateJavaScriptAsync("String(QProofEngine.version)").await() }
        if (!version.startsWith("engine")) { close(); throw EngineError("The Q-Proof engine didn't start") }
        isolate = iso
        return iso
    }

    private fun lit(s: String) = JsonPrimitive(s).toString()

    private fun unwrap(out: String?): JsonElement {
        val env = out?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() }
            ?: throw EngineError("No answer from the engine")
        if (env["ok"]?.jsonPrimitive?.booleanOrNull == true) return env["value"] ?: JsonNull
        throw EngineError(env["error"]?.jsonPrimitive?.contentOrNull ?: "The engine refused this")
    }

    /** A synchronous engine function. */
    suspend fun call(name: String, args: JsonObject): JsonElement = lock.withLock {
        val iso = start()
        unwrap(timed { iso.evaluateJavaScriptAsync("QProofEngine.call(${lit(name)}, ${lit(args.toString())})").await() })
    }

    /**
     * The core's checks, which are async in JavaScript but wait only on data passed in. Where the sandbox can
     * return promises the result comes back in one step; otherwise the next evaluation picks it up, because the
     * job queue is drained between evaluations.
     */
    suspend fun callAsync(name: String, args: JsonObject): JsonElement = lock.withLock {
        val iso = start()
        val id = lit(UUID.randomUUID().toString())
        val start = "QProofEngine.callAsync($id, ${lit(name)}, ${lit(args.toString())})"
        if (promises) {
            val script = """(async () => { $start;
                for (let i = 0; i < 200000; i++) { const r = QProofEngine.takeResult($id); if (r !== null) return r; await null; }
                return JSON.stringify({ ok: false, error: 'The check did not finish' }); })()"""
            unwrap(timed { iso.evaluateJavaScriptAsync(script).await() })
        } else {
            timed { iso.evaluateJavaScriptAsync("$start; ''").await() }
            var out: String? = null
            for (i in 0 until 5) {
                out = timed { iso.evaluateJavaScriptAsync("String(QProofEngine.takeResult($id))").await() }
                if (out != "null") break
            }
            unwrap(out)
        }
    }

    fun close() {
        val iso = isolate
        val sb = sandbox
        isolate = null; sandbox = null
        runCatching { iso?.close() }
        runCatching { sb?.close() }
    }

    /** Closes whatever is left of a failed start, so the next call begins with a new sandbox. */
    suspend fun reset() = lock.withLock { close() }

    // ---- Typed calls -------------------------------------------------------------------------------------------

    private fun JsonElement.str() = jsonPrimitive.content
    private inline fun <reified T> JsonElement.decode(): T = json.decodeFromJsonElement(this)

    suspend fun seedWords(seedHex: String): List<String> = call("seedWords", buildJsonObject { put("seedHex", seedHex) }).decode()
    suspend fun wordsToSeed(words: String): String = call("wordsToSeed", buildJsonObject { put("words", words) }).str()
    suspend fun wordsToCheck(randomHex: String): List<Int> = call("wordsToCheck", buildJsonObject { put("randomHex", randomHex) }).decode()
    suspend fun identity(seedHex: String): Identity = call("identity", buildJsonObject { put("seedHex", seedHex) }).decode()

    suspend fun inspectTx(txHex: String, network: BitcoinNetwork): TxInfo =
        call("inspectTx", buildJsonObject { put("txHex", txHex); put("network", network.name) }).decode()

    suspend fun prepare(txHex: String, vout: Int, network: BitcoinNetwork, seedHex: String, issuedAt: String): Prepared =
        Prepared(call("prepare", buildJsonObject {
            put("txHex", txHex); put("vout", vout); put("network", network.name); put("seedHex", seedHex); put("issuedAt", issuedAt)
        }).jsonObject)

    suspend fun finish(prepared: Prepared, signature: String, seedHex: String): Finished {
        val v = call("finish", buildJsonObject { put("prepared", prepared.raw); put("signature", signature); put("seedHex", seedHex) }).jsonObject
        return Finished(v["receipt"]!!.jsonObject, v["digest"]!!.str())
    }

    /** `known`: every other receipt this phone holds for the same output; a rival among them counts. */
    suspend fun checkReceipt(receipt: JsonObject, txHex: String, chain: ChainData, known: List<JsonObject>): ReceiptView =
        callAsync("checkReceipt", buildJsonObject {
            put("receipt", receipt); put("txHex", txHex); put("chain", json.encodeToJsonElement(chain))
            put("known", kotlinx.serialization.json.JsonArray(known))
        }).decode()

    suspend fun anchorHeights(receipts: List<JsonObject>): List<Int> =
        call("anchorHeights", buildJsonObject { put("receipts", kotlinx.serialization.json.JsonArray(receipts)) }).decode()

    suspend fun bundleTxids(bundle: JsonObject): List<String> = call("bundleTxids", buildJsonObject { put("bundle", bundle) }).decode()

    /** Txid and owned come from this app's own coin list, never from the bundle. */
    suspend fun checkBundle(bundle: JsonObject, vout: Int, chain: ChainData, recipientKeyId: String?, txid: String? = null, owned: List<String>? = null): BundleCheck =
        callAsync("checkBundle", buildJsonObject {
            put("bundle", bundle); put("vout", vout); put("chain", json.encodeToJsonElement(chain))
            if (recipientKeyId != null) put("recipientKeyId", recipientKeyId)
            if (txid != null) put("txid", txid)
            if (owned != null) put("owned", kotlinx.serialization.json.JsonArray(owned.map { JsonPrimitive(it) }))
        }).decode()

    /** Signs the custody link for a spend. `held` coins carry their (anchored) receipts. */
    suspend fun signSpend(spendHex: String, seedHex: String, network: BitcoinNetwork, held: List<Coin>, recipients: Map<Int, String>, issuedAt: String): Signed {
        val heldJson = kotlinx.serialization.json.JsonArray(held.mapNotNull { c ->
            c.receipt?.let { r ->
                buildJsonObject {
                    put("txid", c.txid); put("vout", c.vout); put("value_sats", c.valueSats); put("qproof_sats", c.valueSats)
                    put("proof", buildJsonObject { put("type", "B"); put("receipt", r) })
                }
            }
        })
        val v = call("signSpend", buildJsonObject {
            put("spendHex", spendHex); put("seedHex", seedHex); put("network", network.name); put("issuedAt", issuedAt)
            put("held", heldJson)
            put("recipients", buildJsonObject { recipients.forEach { (k, id) -> put(k.toString(), id) } })
        }).jsonObject
        return Signed(v["signed"]!!.jsonObject, v["digest"]!!.str())
    }

    /** The bundle for the payee, only once the spend is in a block on these headers. */
    /** A bundle released before, for the same spend, released again only once that spend is in a block. */
    /** `known` is every other receipt this phone holds for the coins passed on; a rival stops it. */
    suspend fun releaseStored(bundle: JsonObject, txid: String, chain: ChainData, seedHex: String, known: List<JsonObject>): JsonObject =
        callAsync("releaseStored", buildJsonObject {
            put("bundle", bundle); put("txid", txid); put("chain", json.encodeToJsonElement(chain)); put("seedHex", seedHex)
            put("known", kotlinx.serialization.json.JsonArray(known))
        }).jsonObject["bundle"]!!.jsonObject

    /** The first handover goes through the same checks and rebuilding as a resend. */
    suspend fun releaseBundle(signed: Signed, chain: ChainData, seedHex: String, known: List<JsonObject>): JsonObject =
        callAsync("releaseBundle", buildJsonObject {
            put("signed", signed.signed); put("chain", json.encodeToJsonElement(chain)); put("seedHex", seedHex)
            put("known", kotlinx.serialization.json.JsonArray(known))
        }).jsonObject["bundle"]!!.jsonObject

    /** The main-chain heights a bundle's timestamps name, so their headers are fetched before release. */
    suspend fun bundleAnchorHeights(bundle: JsonElement): List<Int> =
        call("bundleAnchorHeights", buildJsonObject { put("bundle", bundle) }).decode()

    /** True only when spendTxid spends the coin and is in a block on the chain data's headers. */
    suspend fun spendProven(txid: String, vout: Int, spendTxid: String, chain: ChainData): Boolean =
        callAsync("spendProven", buildJsonObject {
            put("txid", txid); put("vout", vout); put("spendTxid", spendTxid); put("chain", json.encodeToJsonElement(chain))
        }).jsonPrimitive.booleanOrNull == true

    suspend fun toQrParts(text: String, maxData: Int = 800): List<String> =
        call("toQrParts", buildJsonObject { put("text", text); put("maxData", maxData) }).decode()

    suspend fun fromQrParts(parts: List<String>): String {
        val v = call("fromQrParts", buildJsonObject { put("parts", kotlinx.serialization.json.JsonArray(parts.map { JsonPrimitive(it) })) })
        if (v is JsonNull) throw EngineError("Some QR parts are missing. Paste all of them.")
        return v.str()
    }

    suspend fun otsBegin(digestHex: String, nonceHex: String): String =
        call("otsBegin", buildJsonObject { put("digestHex", digestHex); put("nonceHex", nonceHex) }).jsonObject["submitHex"]!!.str()

    suspend fun otsAddReply(proof: String?, digestHex: String, nonceHex: String, replyHex: String): String =
        call("otsAddReply", buildJsonObject {
            if (proof != null) put("proof", proof) else put("proof", JsonNull)
            put("digestHex", digestHex); put("nonceHex", nonceHex); put("replyHex", replyHex)
        }).str()

    suspend fun otsPending(proof: String): List<Pending> = call("otsPending", buildJsonObject { put("proof", proof) }).decode()

    suspend fun otsUpgrade(proof: String, msgHex: String, replyHex: String): Upgrade =
        call("otsUpgrade", buildJsonObject { put("proof", proof); put("msgHex", msgHex); put("replyHex", replyHex) }).decode()

    suspend fun otsHeights(proof: String): List<Int> = call("otsHeights", buildJsonObject { put("proof", proof) }).decode()

    suspend fun attachAnchor(receipt: JsonObject, proof: String, height: Int?): JsonObject =
        call("attachAnchor", buildJsonObject { put("receipt", receipt); put("proof", proof); if (height != null) put("height", height) }).jsonObject

    suspend fun backupSeal(seedHex: String, network: BitcoinNetwork, items: Map<String, String>, nonceHex: String): String =
        call("backupSeal", buildJsonObject {
            put("seedHex", seedHex); put("network", network.name); put("createdAt", issuedNow()); put("nonceHex", nonceHex)
            put("items", buildJsonObject { items.forEach { (k, v) -> put(k, v) } })
        }).str()

    suspend fun backupOpen(text: String, seedHex: String, network: BitcoinNetwork): Map<String, String> =
        call("backupOpen", buildJsonObject { put("text", text); put("seedHex", seedHex); put("network", network.name) }).decode()
}

/** The signer's own clock (display only; never decides anything). */
fun issuedNow(): String = java.time.Instant.now().truncatedTo(java.time.temporal.ChronoUnit.SECONDS).toString()
