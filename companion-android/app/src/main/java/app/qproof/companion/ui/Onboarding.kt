package app.qproof.companion.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.background
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.qproof.companion.AppModel

@Composable
fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = QP.green.copy(alpha = 0.6f), unfocusedBorderColor = QP.glassEdge,
    focusedContainerColor = QP.glass, unfocusedContainerColor = QP.glass, cursorColor = QP.green,
    focusedTextColor = QP.text, unfocusedTextColor = QP.text,
)

/** First run: what Q-Proof does, then a new key (with its 24 words) or a restored one. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun OnboardingScreen(model: AppModel, demoWords: Boolean = false) {
    var draft by remember { mutableStateOf<Pair<String, List<String>>?>(null) }
    var restoring by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val pages = listOf(
        Triple(Icons.Filled.Shield, "Protect your bitcoin from quantum computers",
            "Q-Proof records, in Bitcoin itself, that a coin was yours before any quantum computer could fake it."),
        Triple(Icons.Filled.AccountBalanceWallet, "Works with the wallet you already use",
            "Sparrow, Electrum, Coldcard, BlueWallet, Trezor and more. You sign one short line there; that's all."),
        Triple(Icons.Filled.Lock, "Never sees your Bitcoin keys",
            "Q-Proof has its own quantum-safe key. Your bitcoin stays where it is, in your wallet."),
    )
    val pager = rememberPagerState { pages.size }

    if (demoWords && draft == null) {
        androidx.compose.runtime.LaunchedEffect(Unit) { draft = app.qproof.companion.Demo.SEED to model.engine.seedWords(app.qproof.companion.Demo.SEED) }
    }

    AnimatedContent(targetState = when { draft != null -> 1; restoring -> 2; else -> 0 }, label = "onboarding") { step ->
        when (step) {
            1 -> KeyWordsScreen(model, draft!!.first, draft!!.second)
            2 -> RestoreScreen(model) { restoring = false }
            else -> GlowScreen(0.8f + pager.currentPage * 0.2f) {
                Column(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                    HorizontalPager(pager, Modifier.weight(1f)) { i ->
                        Column(Modifier.fillMaxSize().padding(horizontal = 8.dp), verticalArrangement = Arrangement.Center,
                            horizontalAlignment = Alignment.CenterHorizontally) {
                            Icon(pages[i].first, null, tint = QP.green, modifier = Modifier.size(72.dp).shadow(0.dp))
                            Spacer(Modifier.height(24.dp))
                            Text(pages[i].second, fontSize = 28.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center, lineHeight = 32.sp)
                            Spacer(Modifier.height(12.dp))
                            Text(pages[i].third, color = QP.secondary, textAlign = TextAlign.Center, fontSize = 16.sp)
                        }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                        repeat(pages.size) { i ->
                            Spacer(Modifier.padding(horizontal = 4.dp).size(if (i == pager.currentPage) 22.dp else 8.dp, 8.dp)
                                .clip(CircleShape).background(if (i == pager.currentPage) QP.green else QP.hairline))
                        }
                    }
                    error?.let { Notice(NoticeKind.Error, it) }
                    QPButton("Create Q-Proof key", icon = Icons.Filled.AutoAwesome) {
                        try { draft = model.draftKey() } catch (e: Exception) { error = e.message }
                    }
                    QPButton("Restore from key words", prominent = false) { restoring = true }
                }
            }
        }
    }
}

/**
 * A key is stored on this phone but it couldn't be loaded. Retry first; once a Retry has failed, restoring from the key
 * words too. Never a new key.
 */
@Composable
fun StartFailedScreen(model: AppModel) {
    var restoring by rememberSaveable { mutableStateOf(false) }
    if (restoring) { RestoreAfterFailedStartScreen(model) { restoring = false }; return }
    GlowScreen {
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp), verticalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterVertically)) {
            Heading("Q-Proof couldn't start", "Your Q-Proof key is saved on this phone, but it couldn't be loaded. Nothing was deleted.")
            model.startError?.let { Notice(NoticeKind.Error, it) }
            QPButton("Retry", icon = Icons.Filled.Refresh) { model.retryStart() }
            if (model.retryFailed) QPButton("Restore from key words", prominent = false) { restoring = true }
        }
    }
}

@Composable
private fun RestoreAfterFailedStartScreen(model: AppModel, onBack: () -> Unit) {
    var words by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    GlowScreen {
        Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp)) {
            Heading("Restore your key", "Type your 24 Q-Proof key words, separated by spaces.")
            Notice(NoticeKind.Warning, RESTORE_AFTER_FAILED_START)
            OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth().height(180.dp), textStyle = QP.mono(16),
                shape = RoundedCornerShape(22.dp), colors = fieldColors())
            error?.let { Notice(NoticeKind.Error, it) }
            QPButton("Restore", icon = Icons.Filled.Key, enabled = words.trim().split(Regex("\\s+")).size == 24) {
                try { model.restoreAfterFailedStart(words.trim().lowercase()) }
                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { error = e.message }
            }
            QPButton("Back", prominent = false) { onBack() }
        }
    }
}

/** Approved text. */
private const val RESTORE_AFTER_FAILED_START =
    "Use this only if Retry keeps failing. Q-Proof replaces the saved key only if it can't be used, and only once your 24 words are accepted."

/** The 24 words, then a check of three of them (positions chosen by the companion). Saved only after the check. */
@Composable
fun KeyWordsScreen(model: AppModel, seedHex: String, words: List<String>) {
    var checking by remember { mutableStateOf(false) }
    var picks by remember { mutableStateOf(listOf<Int>()) }
    val answers = remember { mutableStateListOf("", "", "") }
    var error by remember { mutableStateOf<String?>(null) }

    GlowScreen {
        Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp)) {
            if (!checking) {
                Heading("Your key words", "Write these 24 words down and keep them safe. They restore your Q-Proof key and open your backups.")
                Notice(NoticeKind.Warning, "Never enter your wallet's recovery words in this app. Lose them and your bitcoin may be gone for good; lose the shadow key's words used in this app and you cannot pass its protection on. This app exports encrypted copies of your proofs. Keep your backups safe.")
                GlassCard(glow = true) {
                    words.chunked(2).forEachIndexed { row, pair ->
                        Row(Modifier.fillMaxWidth()) {
                            pair.forEachIndexed { col, w ->
                                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                                    Text("${row * 2 + col + 1}", style = QP.mono(12), color = QP.tertiary, modifier = Modifier.width(26.dp))
                                    Text(w, style = QP.mono(16, FontWeight.Medium))
                                }
                            }
                        }
                    }
                }
                QPButton("I wrote them down") {
                    val asked = runCatching { model.wordsToCheck() }.getOrElse { (1..24).shuffled().take(3).sorted() }
                    picks = asked.map { it - 1 }.filter { it in words.indices }
                    checking = true
                }
            } else {
                Heading("Check three words", "Type them from your paper, not from memory.")
                picks.forEachIndexed { n, index ->
                    OutlinedTextField(answers[n], { answers[n] = it }, Modifier.fillMaxWidth(), label = { Text("Word ${index + 1}") },
                        singleLine = true, textStyle = QP.mono(18), shape = RoundedCornerShape(18.dp), colors = fieldColors())
                }
                error?.let { Notice(NoticeKind.Error, it) }
                QPButton("Save my key", icon = Icons.Filled.Key) {
                    val right = picks.withIndex().all { (n, i) -> answers[n].trim().lowercase() == words[i] }
                    if (!right) { error = "One of those words doesn't match. Look again at your paper."; return@QPButton }
                    try { model.adoptKey(seedHex) } catch (e: Exception) { error = e.message }
                }
            }
        }
    }
}

@Composable
fun RestoreScreen(model: AppModel, onBack: () -> Unit) {
    var words by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    GlowScreen {
        Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp)) {
            Heading("Restore your key", "Type your 24 Q-Proof key words, separated by spaces.")
            OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth().height(180.dp), textStyle = QP.mono(16),
                shape = RoundedCornerShape(22.dp), colors = fieldColors())
            error?.let { Notice(NoticeKind.Error, it) }
            QPButton("Restore", icon = Icons.Filled.Key, enabled = words.trim().split(Regex("\\s+")).size == 24) {
                try { model.restoreKey(words.trim().lowercase()) } catch (e: Exception) { error = e.message }
            }
            QPButton("Back", prominent = false) { onBack() }
        }
    }
}
