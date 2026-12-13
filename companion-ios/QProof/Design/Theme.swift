import SwiftUI

/// Q-Proof's look: true black, one soft green glow, liquid glass on top.
/// Green is reserved for "protected", so the strongest colour on screen always means a coin is safe.
enum QP {
    static let green = Color(red: 0.24, green: 0.96, blue: 0.56)
    static let greenDeep = Color(red: 0.05, green: 0.42, blue: 0.24)
    static let amber = Color(red: 1.0, green: 0.74, blue: 0.32)
    static let danger = Color(red: 1.0, green: 0.42, blue: 0.42)
    static let text = Color.white
    static let secondary = Color.white.opacity(0.62)
    static let tertiary = Color.white.opacity(0.38)
    static let hairline = Color.white.opacity(0.08)

    static let spring = Animation.spring(response: 0.48, dampingFraction: 0.86)
    static let gentle = Animation.easeInOut(duration: 0.6)

    static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }
}

/// The black background with the green backglow. `strength` goes up when something is protected,
/// so the screen itself brightens a little when a coin becomes safe.
struct GlowBackground: View {
    var strength: Double = 1

    var body: some View {
        ZStack {
            Color.black
            RadialGradient(colors: [QP.green.opacity(0.20 * strength), QP.greenDeep.opacity(0.10 * strength), .clear],
                           center: UnitPoint(x: 0.5, y: -0.05), startRadius: 10, endRadius: 520)
                .blur(radius: 30)
            RadialGradient(colors: [QP.greenDeep.opacity(0.10 * strength), .clear],
                           center: UnitPoint(x: 0.9, y: 1.05), startRadius: 10, endRadius: 380)
                .blur(radius: 40)
        }
        .ignoresSafeArea()
        .animation(QP.gentle, value: strength)
    }
}

extension View {
    /// Screen chrome shared by every tab: glow behind, soft fade under the bar instead of a hard edge.
    func qpScreen(glow: Double = 1) -> some View {
        self
            .qpSoftTopEdge()
            .scrollContentBackground(.hidden)
            .background(GlowBackground(strength: glow))
    }
}
