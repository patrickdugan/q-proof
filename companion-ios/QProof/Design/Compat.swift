import SwiftUI

// The app runs on iOS 18 and later. On iOS 26 it uses liquid glass; on iOS 18 a frosted stand-in with the same
// layout. Builds with Xcode 26 (Swift 6.2+), and with Xcode 16 (iOS 18 SDK), where only the stand-ins exist.

/// The glass a shape gets: `.regular`, `.regular.tint(color)`.
struct QPGlass {
    var tintColor: Color?
    static var regular: QPGlass { QPGlass() }
    func tint(_ color: Color?) -> QPGlass { QPGlass(tintColor: color) }
}

extension View {
    /// Liquid glass on iOS 26; frosted material plus a hairline edge before that.
    @ViewBuilder
    func qpGlass<S: Shape>(_ glass: QPGlass = .regular, in shape: S) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26, *) {
            glassEffect(glass.tintColor.map { Glass.regular.tint($0) } ?? .regular, in: shape)
        } else {
            qpFrosted(glass, in: shape)
        }
        #else
        qpFrosted(glass, in: shape)
        #endif
    }

    func qpFrosted<S: Shape>(_ glass: QPGlass, in shape: S) -> some View {
        background {
            ZStack {
                shape.fill(.ultraThinMaterial)
                if let tint = glass.tintColor { shape.fill(tint) }
                shape.stroke(Color.white.opacity(0.12), lineWidth: 0.5)
            }
        }
    }

    /// The glass button style on iOS 26; a frosted capsule before that.
    @ViewBuilder
    func qpButtonStyle(prominent: Bool) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26, *) {
            if prominent { buttonStyle(.glassProminent) } else { buttonStyle(.glass) }
        } else {
            buttonStyle(GlassButtonStyleCompat(prominent: prominent))
        }
        #else
        buttonStyle(GlassButtonStyleCompat(prominent: prominent))
        #endif
    }

    /// Soft scroll edges on iOS 26; nothing before that.
    @ViewBuilder
    func qpSoftTopEdge() -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26, *) { scrollEdgeEffectStyle(.soft, for: .top) } else { self }
        #else
        self
        #endif
    }

    /// The tab bar shrinks while scrolling down on iOS 26; nothing before that.
    @ViewBuilder
    func qpMinimizeTabBarOnScroll() -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26, *) { tabBarMinimizeBehavior(.onScrollDown) } else { self }
        #else
        self
        #endif
    }
}

/// On iOS 26 glass shapes inside blend together; before that it just lays out its content.
struct QPGlassContainer<Content: View>: View {
    var spacing: CGFloat? = nil
    @ViewBuilder var content: Content
    init(spacing: CGFloat? = nil, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }
    var body: some View {
        #if compiler(>=6.2)
        if #available(iOS 26, *) { GlassEffectContainer(spacing: spacing) { content } } else { content }
        #else
        content
        #endif
    }
}

struct GlassButtonStyleCompat: ButtonStyle {
    var prominent: Bool
    @Environment(\.controlSize) private var controlSize

    func makeBody(configuration: Configuration) -> some View {
        let large = controlSize == .large || controlSize == .extraLarge
        configuration.label
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .padding(.horizontal, 8)
            .padding(.vertical, large ? 14 : 8)
            .background {
                if prominent {
                    Capsule().fill(.tint)
                } else {
                    Capsule().fill(.ultraThinMaterial)
                    Capsule().strokeBorder(.white.opacity(0.14), lineWidth: 0.5)
                }
            }
            .foregroundStyle(prominent ? AnyShapeStyle(.black) : AnyShapeStyle(.white))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}
