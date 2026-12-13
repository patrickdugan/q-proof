package app.qproof.companion.ui

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CurrencyBitcoin
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.qproof.companion.AppModel
import app.qproof.companion.Coin
import app.qproof.companion.RECEIPTS_NOT_READ
import app.qproof.companion.RECEIPTS_NOT_SAVED
import app.qproof.companion.middle
import app.qproof.companion.sats
import kotlinx.coroutines.launch
import java.text.NumberFormat

/** Home: how much is protected, then every coin with its status. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CoinsScreen(model: AppModel, contentPadding: PaddingValues, onOpen: (String) -> Unit, onAdd: () -> Unit) {
    val scope = rememberCoroutineScope()
    val protected = model.coins.sumOf { if (it.status is Coin.Status.Protected) it.valueSats else 0L }
    val all = model.coins.filter { it.spentBy == null }.sumOf { it.valueSats }
    val share by animateFloatAsState(if (all == 0L) 0f else protected.toFloat() / all, label = "share")

    PullToRefreshBox(isRefreshing = model.refreshing, onRefresh = { scope.launch { model.refresh() } }) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(20.dp, contentPadding.calculateTopPadding() + 12.dp, 20.dp, contentPadding.calculateBottomPadding() + 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Coins", fontSize = 34.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.weight(1f))
                    Box(Modifier.size(44.dp).clip(CircleShape).background(QP.glass).clickable { onAdd() }, contentAlignment = Alignment.Center) {
                        Icon(Icons.Filled.Add, "Add a coin", tint = QP.text)
                    }
                }
            }
            item {
                GlassCard(glow = protected > 0, padding = 22) {
                    Text("Protected", color = QP.secondary, fontSize = 14.sp)
                    Row(verticalAlignment = Alignment.Bottom) {
                        Text(NumberFormat.getIntegerInstance().format(protected), fontSize = 44.sp, fontWeight = FontWeight.SemiBold,
                            color = if (protected > 0) QP.green else QP.text)
                        Spacer(Modifier.width(6.dp))
                        Text("sats", color = QP.secondary, fontSize = 20.sp, modifier = Modifier.padding(bottom = 8.dp))
                    }
                    LinearProgressIndicator({ share }, Modifier.fillMaxWidth().clip(CircleShape), color = QP.green, trackColor = QP.hairline)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("${model.coins.size} coin${if (model.coins.size == 1) "" else "s"}", color = QP.tertiary, fontSize = 13.sp)
                        NetworkBadge(model.network.title, model.network.isTest)
                        Spacer(Modifier.weight(1f))
                        model.tipHeight?.let { Text("Block $it", style = QP.mono(12), color = QP.tertiary) }
                    }
                }
            }
            if (model.receiptsNotSaved) item { Notice(NoticeKind.Error, RECEIPTS_NOT_SAVED) }
            if (model.receiptsUnavailable) item {
                GlassCard {
                    Notice(NoticeKind.Error, RECEIPTS_NOT_READ)
                    QPButton("Retry", icon = Icons.Filled.Refresh) { model.retryReceipts() }
                }
            } else if (model.coins.isEmpty()) item {
                GlassCard {
                    Text("Add your first coin", fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    Text("Paste a transaction ID or an address starting ${model.network.committableLabel} from your wallet. Q-Proof finds the coin, then you sign one line in that wallet.", color = QP.secondary)
                    QPButton("Add a coin", icon = Icons.Filled.Add) { onAdd() }
                }
            }
            items(model.coins, key = { it.id }) { coin -> CoinRow(coin, Modifier.animateItem()) { onOpen(coin.id) } }
        }
    }
}

@Composable
fun CoinRow(coin: Coin, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val safe = coin.status is Coin.Status.Protected
    GlassCard(modifier.clickable { onClick() }, glow = safe, padding = 18) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.size(42.dp).clip(CircleShape).background(if (safe) QP.green.copy(alpha = 0.18f) else QP.hairline), contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.CurrencyBitcoin, null, tint = if (safe) QP.green else QP.secondary)
            }
            Column(Modifier.weight(1f)) {
                Text(coin.valueSats.sats, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, maxLines = 1)
                Text(coin.address.middle(6), style = QP.mono(13), color = QP.tertiary, maxLines = 1)
            }
            StatusPill(coin.status)
        }
    }
}

/** Paste a transaction ID, txid:vout, an address or a bitcoin: link; pick the coin. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddCoinSheet(model: AppModel, onDismiss: () -> Unit, onAdded: (Coin) -> Unit) {
    var input by remember { mutableStateOf("") }
    var found by remember { mutableStateOf<List<AppModel.Candidate>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val clipboard = LocalClipboardManager.current
    ModalBottomSheet(onDismiss, containerColor = Color(0xFF0B0F0D)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Heading("Add a coin", "From any wallet. Paste the transaction ID or the address it was received on.")
            OutlinedTextField(input, { input = it }, Modifier.fillMaxWidth(), placeholder = { Text("Transaction ID or address") },
                textStyle = QP.mono(14), shape = RoundedCornerShape(18.dp), colors = fieldColors(),
                trailingIcon = { Text("Paste", color = QP.green, modifier = Modifier.clickable { input = clipboard.getText()?.text?.trim() ?: "" }.padding(12.dp)) })
            QPButton("Find coin", icon = Icons.Filled.Search, enabled = input.isNotBlank()) {
                error = null
                try { found = model.lookUp(input) } catch (e: Exception) { found = null; error = e.message }
            }
            error?.let { Notice(NoticeKind.Error, it) }
            found?.forEach { c ->
                val reason = when {
                    c.alreadyAdded -> "Already in Q-Proof."
                    !c.output.canCommit -> typeReason(c.output.kind)
                    else -> null
                }
                GlassCard(Modifier.alpha(if (reason == null) 1f else 0.6f), padding = 16) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(c.output.valueSats.sats, fontWeight = FontWeight.SemiBold)
                            Text(c.output.address?.middle(8) ?: "No address", style = QP.mono(12), color = QP.tertiary)
                        }
                        Text(if (c.confirmedHeight != null) "Confirmed" else "Unconfirmed", color = QP.tertiary, fontSize = 12.sp)
                    }
                    if (reason != null) Text(reason, color = QP.secondary, fontSize = 13.sp)
                    else QPButton("Add this coin", icon = Icons.Filled.Add) { model.add(c)?.let(onAdded) }
                }
            }
        }
    }
}

fun typeReason(kind: String) = when (kind) {
    "p2tr" -> "Taproot coins can't be committed yet."
    "p2wsh" -> "Multisig and script coins can't be committed yet."
    else -> "This output can't be committed."
}
