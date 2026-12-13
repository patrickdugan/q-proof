package app.qproof.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class StartTest {
    @Test fun waitsUntilLoaded() {
        for (stored in listOf(false, true)) assertEquals(StartScreen.Loading, startScreen(false, stored, false))
    }

    @Test fun firstRunOnlyWithoutAStoredKey() {
        assertEquals(StartScreen.Welcome, startScreen(started = true, keyStored = false, keyLoaded = false))
        assertEquals(StartScreen.Failed, startScreen(started = true, keyStored = true, keyLoaded = false))
        assertEquals(StartScreen.Main, startScreen(started = true, keyStored = true, keyLoaded = true))
    }

    @Test fun aFirstKeyIsSaved() = assertTrue(maySaveKey(false, { null }, "aa"))

    @Test fun theSameKeyIsNotWrittenAgain() = assertFalse(maySaveKey(true, { "aa" }, "aa"))

    @Test fun anotherKeyIsNeverReplaced() {
        assertThrows(AppError::class.java) { maySaveKey(true, { "aa" }, "bb") }
    }

    @Test fun aKeyThatCannotBeReadIsNeverReplaced() {
        assertThrows(AppError::class.java) { maySaveKey(true, { error("keystore") }, "bb") }
        assertThrows(AppError::class.java) { maySaveKey(true, { null }, "bb") }
    }

    private val good = "ab".repeat(32)

    @Test fun aKeyThatReadsBackIsKeptAndLoaded() {
        assertEquals(StoredKey.Works(good), storedKey(Result.success(good)))
        assertEquals(KeyRestore.UseStored, keyRestore(StoredKey.Works(good)))
    }

    @Test fun onlyDefinitiveFailuresMakeAKeyUnusable() {
        assertEquals(StoredKey.Unusable, storedKey(Result.failure(javax.crypto.AEADBadTagException())))
        assertEquals(StoredKey.Unusable, storedKey(Result.failure(KeyMissing())))
        assertEquals(StoredKey.Unusable, storedKey(Result.success("not a key")))
        assertEquals(KeyRestore.Replace, keyRestore(StoredKey.Unusable))
    }

    @Test fun aFailureThatMayPassNeverReplacesTheKey() {
        for (e in listOf(java.security.UnrecoverableKeyException(), java.security.KeyStoreException("busy"), java.security.ProviderException("hiccup"), IllegalStateException(), RuntimeException()))
            assertEquals(StoredKey.Unsure, storedKey(Result.failure(e)))
        assertEquals(KeyRestore.Refuse, keyRestore(StoredKey.Unsure))
        // A provider whose causes loop still gets an answer: unsure.
        val a = RuntimeException("a"); val b = RuntimeException("b"); a.initCause(b); b.initCause(a)
        assertEquals(StoredKey.Unsure, storedKey(Result.failure(a)))
    }

    @Test fun noStoredKeyIsSavedNormally() = assertEquals(KeyRestore.Save, keyRestore(storedKey(Result.success(null))))

    @Test fun aKeyStoredInCapitalsIsTheSameKey() =
        assertEquals(StoredKey.Works(good), storedKey(Result.success(good.uppercase())))

    @Test fun theSameKeyInCapitalsIsNotADifferentKey() = assertFalse(maySaveKey(true, { "AB".repeat(32) }, "ab".repeat(32)))
}
