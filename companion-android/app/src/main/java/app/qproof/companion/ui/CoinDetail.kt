package app.qproof.companion.ui

import android.content.Intent
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Draw
import androidx.compose.material.icons.filled.IosShare
import androidx.compose.material.icons.filled.SubdirectoryArrowRight
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.qproof.companion.AppModel
import app.qproof.companion.Coin
import app.qproof.companion.middle
import app.qproof.companion.sats

/** Shares text through the Android share sheet (files go person to person; nothing is uploaded). */
fun shareText(context: android.content.Context, subject: String, text: String) {
    val send = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_SUBJECT, subject); putExtra(Intent.EXTRA_TEXT, text) }
    context.startActivity(Intent.createChooser(send, subject))
}

/** One coin: where it is in its life (a timeline), its facts, and the one thing to do next. */
@Composable
fun CoinDetailScreen(model: AppModel, coinID: String, contentPadding: PaddingValues, onBack: () -> Unit, onSign: () -> Unit, onPassOn: () -> Unit) {
    val coin = model.coin(coinID) ?: return
    val context = LocalContext.current
    var error by remember { mutableStateOf<String?>(null) }
    var confirmRemove by remember { mutableStateOf(false) }
    val status = coin.status

    GlowScreen(if (status is Coin.Status.Protected) 1.5f else 0.8f) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, top = contentPadding.calculateTopPadding(), bottom = contentPadding.calculateBottomPadding() + 24.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                Text(coin.valueSats.sats, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                IconButton({ confirmRemove = true }) { Icon(Icons.Filled.Delete, "Remove", tint = QP.tertiary) }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                StatusPill(status)
                Spacer(Modifier.weight(1f))
                if (status is Coin.Status.Protected) Text("since block ${status.height}", style = QP.mono(13), color = QP.green)
            }
            Timeline(coin)
            if (coin.addressExposed && coin.receipt == null) {
                Notice(NoticeKind.Warning, "A coin at this address was spent before, so its public key is already on the chain. Committing still helps, but it's safer to move the coin to a fresh ${model.network.p2wpkhPrefix} address first.")
            }
            when (status) {
                Coin.Status.Unconfirmed -> Notice(NoticeKind.Info, "Q-Proof checks each time you open the app. Pull down on Coins to check now.")
                Coin.Status.ReadyToSign -> QPButton("Sign in your wallet", icon = Icons.Filled.Draw) { onSign() }
                Coin.Status.Stamping -> Notice(NoticeKind.Warning, "Don't spend this coin until it says Protected.")
                is Coin.Status.InBlock -> if (model.network.isTest)
                    Notice(NoticeKind.Info, "The timestamp is in a block. Q-Proof checks it against the chain on the next refresh.")
                else Notice(NoticeKind.Warning, "The timestamp is in a Bitcoin block. Q-Proof marks the coin Protected once that block is six deep on Bitcoin's chain, about an hour, and checks every two minutes while open.")
                is Coin.Status.Protected -> Notice(NoticeKind.Info, "Spend it whenever you like. Q-Proof notices the spend and helps you pass the protection on.")
                Coin.Status.Spent -> {
                    QPButton("Pass on protection", icon = Icons.Filled.SubdirectoryArrowRight) { onPassOn() }
                    QPButton("Share receipt", icon = Icons.Filled.IosShare, prominent = false) {
                        try { shareText(context, "Q-Proof receipt", model.exportReceipt(coin)) } catch (e: Exception) { error = e.message }
                    }
                }
                Coin.Status.PassedOn -> {
                    // The custody proof can be shared again; it is the one first handed over.
                    QPButton("Share custody proof", icon = Icons.Filled.SubdirectoryArrowRight) { onPassOn() }
                    QPButton("Share receipt", icon = Icons.Filled.IosShare, prominent = false) {
                        try { shareText(context, "Q-Proof receipt", model.exportReceipt(coin)) } catch (e: Exception) { error = e.message }
                    }
                }
            }
            error?.let { Notice(NoticeKind.Error, it) }
            GlassCard {
                DetailRow("Amount", coin.valueSats.sats)
                HorizontalDivider(color = QP.hairline)
                DetailRow("Address", coin.address.middle(10), mono = true)
                HorizontalDivider(color = QP.hairline)
                DetailRow("Transaction", "${coin.txid.middle(8)}:${coin.vout}", mono = true)
                coin.spentBy?.let { HorizontalDivider(color = QP.hairline); DetailRow("Spent in", it.middle(8), mono = true) }
                coin.digest?.let { HorizontalDivider(color = QP.hairline); DetailRow("Fingerprint", it.middle(8), mono = true) }
            }
        }
    }
    if (confirmRemove) AlertDialog(
        onDismissRequest = { confirmRemove = false },
        title = { Text("Remove this coin?") },
        text = { Text(if (coin.receipt == null) "Nothing is lost; you can add it again." else "Its receipt is deleted from this phone. Keep a backup first.") },
        confirmButton = { TextButton({ confirmRemove = false; model.remove(coin); onBack() }) { Text("Remove", color = QP.danger) } },
        dismissButton = { TextButton({ confirmRemove = false }) { Text("Cancel") } },
        containerColor = Color(0xFF111614),
    )
}

@Composable
private fun Timeline(coin: Coin) {
    val anchored = coin.stamp?.anchoredHeight
    val steps = listOf(
        Triple("Confirmed", coin.fundingHeight?.let { "In block $it" } ?: "Waiting for the first confirmation", coin.fundingHeight != null),
        Triple("Signed", if (coin.receipt != null) "Your wallet signed; the receipt is on this phone" else "Sign one line in your wallet", coin.receipt != null),
        Triple("Stamped", coin.stamp?.proof?.let { "Sent to ${coin.stamp?.calendarsAnswered ?: 0} timestamp calendars" } ?: "The receipt's fingerprint goes to public calendars", coin.stamp?.proof != null),
        Triple("In a block", anchored?.let { "Block $it" + if (coin.anchorCheck == "confirmed") ", checked against the chain" else ", not checked yet" }
            ?: "Usually a few hours. Don't spend the coin until then.", anchored != null),
    )
    val firstOpen = steps.indexOfFirst { !it.third }.let { if (it < 0) steps.size else it }
    val pulse = rememberInfiniteTransition(label = "dot").animateFloat(1f, 1.18f, infiniteRepeatable(tween(800), RepeatMode.Reverse), label = "s")
    GlassCard(glow = coin.status is Coin.Status.Protected) {
        Column {
            steps.forEachIndexed { i, (title, detail, done) ->
                val current = i == firstOpen
                Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Column(Modifier.fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(Modifier.padding(top = 3.dp).size(14.dp).scale(if (current) pulse.value else 1f)
                            .shadow(if (done || current) 8.dp else 0.dp, CircleShape, ambientColor = QP.green, spotColor = QP.green)
                            .clip(CircleShape).background(if (done) QP.green else if (current) Color.White.copy(alpha = 0.9f) else QP.hairline),
                            contentAlignment = Alignment.Center) {
                            if (done) Icon(Icons.Filled.Check, null, tint = Color.Black, modifier = Modifier.size(9.dp))
                        }
                        if (i < steps.lastIndex) Box(Modifier.width(2.dp).weight(1f).heightIn(min = 24.dp).background(if (done) QP.green.copy(alpha = 0.6f) else QP.hairline))
                    }
                    Column(Modifier.padding(bottom = if (i < steps.lastIndex) 16.dp else 0.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(title, fontWeight = FontWeight.SemiBold, color = if (done || current) QP.text else QP.tertiary)
                        Text(detail, color = QP.secondary, fontSize = 14.sp)
                    }
                }
            }
        }
    }
}
