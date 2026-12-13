package app.qproof.companion.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp

/** Q-Proof's look: true black, one soft green glow, frosted glass on top. Green always means a coin is safe. */
object QP {
    val green = Color(0xFF3DF58F)
    val greenDeep = Color(0xFF0D6B3D)
    val amber = Color(0xFFFFBD52)
    val danger = Color(0xFFFF6B6B)
    val text = Color.White
    val secondary = Color.White.copy(alpha = 0.62f)
    val tertiary = Color.White.copy(alpha = 0.38f)
    val hairline = Color.White.copy(alpha = 0.08f)
    val glass = Color.White.copy(alpha = 0.06f)
    val glassEdge = Color.White.copy(alpha = 0.12f)

    fun mono(size: Int, weight: FontWeight = FontWeight.Normal) = TextStyle(fontFamily = FontFamily.Monospace, fontSize = size.sp, fontWeight = weight)
}

@Composable
fun QProofTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = QP.green, onPrimary = Color.Black, background = Color.Black, surface = Color.Black,
            onBackground = QP.text, onSurface = QP.text, surfaceVariant = QP.glass, onSurfaceVariant = QP.secondary,
            error = QP.danger,
        ),
    ) {
        // Text outside a Surface would otherwise default to black on the black background.
        CompositionLocalProvider(LocalContentColor provides QP.text, content = content)
    }
}

/** The black background with the green backglow; it brightens a little when something is protected. */
@Composable
fun GlowScreen(strength: Float = 1f, content: @Composable BoxScope.() -> Unit) {
    val s by animateFloatAsState(strength, tween(600), label = "glow")
    Box(
        Modifier.fillMaxSize().background(Color.Black).drawBehind {
            drawRect(Brush.radialGradient(
                listOf(QP.green.copy(alpha = 0.20f * s), QP.greenDeep.copy(alpha = 0.10f * s), Color.Transparent),
                center = Offset(size.width * 0.5f, -size.height * 0.04f), radius = size.width * 1.25f))
            drawRect(Brush.radialGradient(
                listOf(QP.greenDeep.copy(alpha = 0.12f * s), Color.Transparent),
                center = Offset(size.width * 0.9f, size.height * 1.04f), radius = size.width * 0.95f))
        },
        content = content,
    )
}
