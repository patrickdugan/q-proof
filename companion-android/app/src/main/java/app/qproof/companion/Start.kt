package app.qproof.companion

/** What the app shows first. Whether this phone has a key is read from its storage, never from the engine. */
enum class StartScreen { Loading, Welcome, Failed, Main }

/**
 * The first-run page, which offers to create a key, is only for a phone with no key stored. A stored key that could
 * not be loaded (the engine didn't start, say) shows the error with Retry instead.
 */
fun startScreen(started: Boolean, keyStored: Boolean, keyLoaded: Boolean): StartScreen = when {
    !started -> StartScreen.Loading
    keyLoaded -> StartScreen.Main
    keyStored -> StartScreen.Failed
    else -> StartScreen.Welcome
}

/**
 * A stored key is never replaced. True when `next` may be written, false when it is the key already stored, and an
 * error when another key, or one that can't be read right now, is there.
 */
fun maySaveKey(stored: Boolean, read: () -> String?, next: String): Boolean {
    if (!stored) return true
    if (runCatching(read).getOrNull()?.lowercase() == next.lowercase()) return false
    throw AppError("This phone already has a Q-Proof key, so this one was not saved.")
}

/** The stored key's Keystore key is gone: the sealed key can't be opened again. */
class KeyMissing : java.security.GeneralSecurityException("The Keystore key for the saved Q-Proof key is missing.")

/** How the stored key reads back. */
sealed interface StoredKey {
    data object None : StoredKey
    data class Works(val seed: String) : StoredKey
    /** Definitively unusable: it can never be read again, or what reads back isn't a key. */
    data object Unusable : StoredKey
    /** It couldn't be read just now, for a reason that may pass. */
    data object Unsure : StoredKey
}

private val SEED = Regex("^[0-9a-fA-F]{64}$")
private val DEFINITIVE = setOf(
    "javax.crypto.AEADBadTagException",
    "android.security.keystore.KeyPermanentlyInvalidatedException",
)

/**
 * Only a definitive answer counts as unusable: the sealed key fails its authentication tag, its Keystore key is gone
 * or permanently invalidated (a bare UnrecoverableKeyException can be a passing provider error, so it is unsure), or what reads back is not a 64-hex key. Anything else (a Keystore hiccup, a timeout)
 * may pass, and a key that may still be fine is never replaced.
 */
fun storedKey(read: Result<String?>): StoredKey = read.fold(
    onSuccess = { s -> when { s == null -> StoredKey.None; SEED.matches(s) -> StoredKey.Works(s.lowercase()); else -> StoredKey.Unusable } },
    onFailure = { e ->
        if (e is kotlin.coroutines.cancellation.CancellationException) throw e
        if (e is KeyMissing || generateSequence(e) { it.cause }.take(16).any { it.javaClass.name in DEFINITIVE }) StoredKey.Unusable
        else StoredKey.Unsure
    },
)

/** What restoring from key words does, given how the stored key reads back. */
enum class KeyRestore { Save, UseStored, Replace, Refuse }

fun keyRestore(stored: StoredKey): KeyRestore = when (stored) {
    StoredKey.None -> KeyRestore.Save
    is StoredKey.Works -> KeyRestore.UseStored   // this phone's own key works: keep it and load it
    StoredKey.Unusable -> KeyRestore.Replace
    StoredKey.Unsure -> KeyRestore.Refuse         // may pass: try again, never replace
}
