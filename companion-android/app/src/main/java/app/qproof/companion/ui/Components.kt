package app.qproof.companion.ui

import android.graphics.Bitmap
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.draw.drawBehind
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowOutward
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.HourglassTop
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.ViewInAr
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.Draw
import androidx.compose.material.icons.filled.SubdirectoryArrowRight
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.qproof.companion.Coin
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.launch

/** A frosted glass panel. `glow` lifts it with a green halo, used only for protected things. */
@Composable
fun GlassCard(modifier: Modifier = Modifier, glow: Boolean = false, padding: Int = 20, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(26.dp)
    Column(
        modifier
            .fillMaxWidth()
            // A drawn glow: an elevation shadow under a see-through card shows as a dark block inside it.
            .drawBehind {
                if (glow) for (i in 1..4) {
                    val g = (i * 6).dp.toPx()
                    drawRoundRect(QP.green.copy(alpha = 0.035f), Offset(-g, -g), Size(size.width + 2 * g, size.height + 2 * g), CornerRadius(26.dp.toPx() + g))
                }
            }
            .clip(shape)
            .background(if (glow) QP.green.copy(alpha = 0.06f) else QP.glass)
            .border(BorderStroke(1.dp, if (glow) QP.green.copy(alpha = 0.28f) else QP.glassEdge), shape)
            .padding(padding.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        content = content,
    )
}

/** The app's button: green and filled for the one next step, glass for the rest. Shows a spinner while it works. */
@Composable
fun QPButton(text: String, modifier: Modifier = Modifier, icon: ImageVector? = null, prominent: Boolean = true, enabled: Boolean = true, action: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    val content: @Composable () -> Unit = {
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = if (prominent) Color.Black else QP.green)
        else {
            if (icon != null) { Icon(icon, null, Modifier.size(18.dp)); Spacer(Modifier.width(8.dp)) }
            Text(text, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, maxLines = 1, softWrap = false)
        }
    }
    val onClick: () -> Unit = { if (!busy) scope.launch { busy = true; try { action() } finally { busy = false } } }
    val m = modifier.fillMaxWidth().height(54.dp)
    if (prominent) {
        Button(onClick, m, enabled = enabled, shape = CircleShape, contentPadding = PaddingValues(horizontal = 12.dp),
            colors = ButtonDefaults.buttonColors(containerColor = QP.green.copy(alpha = 0.9f), contentColor = Color.Black,
                disabledContainerColor = QP.hairline, disabledContentColor = QP.tertiary)) { content() }
    } else {
        OutlinedButton(onClick, m, enabled = enabled, shape = CircleShape, contentPadding = PaddingValues(horizontal = 12.dp), border = BorderStroke(1.dp, QP.glassEdge),
            colors = ButtonDefaults.outlinedButtonColors(containerColor = QP.glass, contentColor = QP.text)) { content() }
    }
}

@Composable
fun Heading(title: String, subtitle: String? = null) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, fontSize = 30.sp, fontWeight = FontWeight.Bold, color = QP.text, lineHeight = 34.sp)
        if (subtitle != null) Text(subtitle, color = QP.secondary, fontSize = 16.sp)
    }
}

@Composable
fun DetailRow(label: String, value: String, mono: Boolean = false) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = QP.secondary, fontSize = 15.sp)
        Spacer(Modifier.weight(1f))
        Text(value, color = QP.text, style = if (mono) QP.mono(14) else androidx.compose.ui.text.TextStyle(fontSize = 15.sp),
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

enum class NoticeKind { Info, Warning, Error }

@Composable
fun Notice(kind: NoticeKind, text: String) {
    val (tint, icon) = when (kind) {
        NoticeKind.Info -> QP.secondary to Icons.Filled.Info
        NoticeKind.Warning -> QP.amber to Icons.Filled.Warning
        NoticeKind.Error -> QP.danger to Icons.Filled.Error
    }
    val shape = RoundedCornerShape(18.dp)
    Row(
        Modifier.fillMaxWidth().clip(shape).background(tint.copy(alpha = 0.08f)).border(1.dp, tint.copy(alpha = 0.2f), shape).padding(14.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(icon, null, tint = tint, modifier = Modifier.size(18.dp))
        Text(text, color = if (kind == NoticeKind.Info) QP.secondary else tint, fontSize = 14.sp)
    }
}

/** A coin's status, the same everywhere it appears. "Stamping" pulses while the calendars work. */
@Composable
fun StatusPill(status: Coin.Status) {
    val (tint, icon) = when (status) {
        is Coin.Status.Protected -> QP.green to Icons.Filled.Shield
        is Coin.Status.InBlock -> QP.green.copy(alpha = 0.85f) to Icons.Filled.ViewInAr
        Coin.Status.Stamping -> QP.green.copy(alpha = 0.7f) to Icons.Filled.Schedule
        Coin.Status.Spent -> QP.amber to Icons.Filled.ArrowOutward
        Coin.Status.ReadyToSign -> Color.White to Icons.Filled.Draw
        Coin.Status.Unconfirmed -> QP.tertiary to Icons.Filled.HourglassTop
        Coin.Status.PassedOn -> QP.tertiary to Icons.Filled.SubdirectoryArrowRight
    }
    val pulse = rememberInfiniteTransition(label = "pulse").animateFloat(1f, 0.45f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "a")
    val color by animateColorAsState(tint, label = "tint")
    Row(
        Modifier.clip(CircleShape).background(color.copy(alpha = 0.14f)).border(1.dp, color.copy(alpha = 0.22f), CircleShape)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(icon, null, tint = color, modifier = Modifier.size(14.dp).alpha(if (status == Coin.Status.Stamping) pulse.value else 1f))
        Text(status.title, color = color, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
fun NetworkBadge(title: String, isTest: Boolean) {
    val tint = if (isTest) QP.amber else QP.secondary
    Text(title, color = tint, fontSize = 11.sp, fontWeight = FontWeight.SemiBold,
        modifier = Modifier.clip(CircleShape).background(tint.copy(alpha = 0.12f)).padding(horizontal = 8.dp, vertical = 3.dp))
}

/** A QR code, drawn black on white so every scanner reads it. */
@Composable
fun QRCode(text: String, modifier: Modifier = Modifier) {
    val bitmap = remember(text) {
        val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 512, 512, mapOf(EncodeHintType.MARGIN to 1))
        Bitmap.createBitmap(matrix.width, matrix.height, Bitmap.Config.ARGB_8888).apply {
            for (x in 0 until matrix.width) for (y in 0 until matrix.height) setPixel(x, y, if (matrix[x, y]) 0xFF000000.toInt() else 0xFFFFFFFF.toInt())
        }.asImageBitmap()
    }
    Box(modifier.widthIn(max = 260.dp).clip(RoundedCornerShape(20.dp)).background(Color.White).padding(10.dp)) {
        Image(bitmap, "QR code", Modifier.fillMaxWidth())
    }
}

@Composable
fun Centered(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(vertical = 24.dp), contentAlignment = Alignment.Center) { content() }
}

@Composable
fun Spinner() = Centered { CircularProgressIndicator(color = QP.green, modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp) }

@Composable
fun Reveal(visible: Boolean, content: @Composable () -> Unit) = AnimatedVisibility(visible) { content() }
