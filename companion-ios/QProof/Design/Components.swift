import CoreImage.CIFilterBuiltins
import SwiftUI

/// A liquid glass panel. Every grouped piece of content sits on one.
struct GlassCard<Content: View>: View {
    var glow = false
    var padding: CGFloat = 20
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .qpGlass(glow ? .regular.tint(QP.green.opacity(0.14)) : .regular, in: .rect(cornerRadius: 28))
            .shadow(color: glow ? QP.green.opacity(0.22) : .clear, radius: 32, y: 8)
    }
}

/// A coin's status, the same everywhere it appears.
struct StatusPill: View {
    let status: Coin.Status

    private var tint: Color {
        switch status {
        case .protected: return QP.green
        case .stamping: return QP.green.opacity(0.7)
        case .inBlock: return QP.green.opacity(0.85)
        case .spent: return QP.amber
        case .readyToSign: return .white
        case .waitingForConfirmation, .passedOn: return QP.tertiary
        }
    }

    private var symbol: String {
        switch status {
        case .waitingForConfirmation: return "hourglass"
        case .readyToSign: return "signature"
        case .stamping: return "clock.badge.checkmark"
        case .inBlock: return "cube.fill"
        case .protected: return "checkmark.shield.fill"
        case .spent: return "arrow.up.right"
        case .passedOn: return "arrow.turn.up.right"
        }
    }

    var body: some View {
        Label(status.title, systemImage: symbol)
            .font(.caption.weight(.semibold))
            .lineLimit(1).minimumScaleFactor(0.7)
            .foregroundStyle(tint)
            .padding(.horizontal, 10).padding(.vertical, 6)
            .qpGlass(.regular.tint(tint.opacity(status == .readyToSign ? 0.06 : 0.16)), in: .capsule)
            .symbolEffect(.pulse, options: .repeating, isActive: status == .stamping)
            .contentTransition(.symbolEffect(.replace))
            .animation(QP.spring, value: status)
    }
}

/// Numbered steps for a sheet flow: done steps fill green, the current one glows.
struct StepDots: View {
    let count: Int
    let current: Int

    var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<count, id: \.self) { i in
                Capsule()
                    .fill(i < current ? QP.green : i == current ? Color.white : QP.hairline)
                    .frame(width: i == current ? 28 : 8, height: 8)
                    .shadow(color: i == current ? QP.green.opacity(0.6) : .clear, radius: 8)
            }
        }
        .animation(QP.spring, value: current)
    }
}

/// A big title with a quiet line under it, the opening of every sheet step.
struct Heading: View {
    let title: String
    var subtitle: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.largeTitle.bold()).foregroundStyle(QP.text)
            if let subtitle { Text(subtitle).font(.body).foregroundStyle(QP.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A label and a value on one row, for details.
struct DetailRow: View {
    let label: String
    let value: String
    var mono = false

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(QP.secondary)
            Spacer(minLength: 16)
            Text(value)
                .font(mono ? QP.mono(14) : .body)
                .foregroundStyle(QP.text)
                .multilineTextAlignment(.trailing)
                .textSelection(.enabled)
        }
    }
}

/// A plain-language problem, in the colour that says so.
struct Notice: View {
    enum Kind { case info, warning, error }
    let kind: Kind
    let text: String

    var body: some View {
        Label(text, systemImage: kind == .info ? "info.circle" : "exclamationmark.triangle")
            .font(.subheadline)
            .foregroundStyle(kind == .error ? QP.danger : kind == .warning ? QP.amber : QP.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .transition(.move(edge: .top).combined(with: .opacity))
    }
}

/// A QR code drawn crisply at any size.
struct QRCode: View {
    let text: String

    var body: some View {
        if let image = Self.image(for: text) {
            Image(uiImage: image)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
                .padding(14)
                .background(.white, in: .rect(cornerRadius: 20))
        }
    }

    static func image(for text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage,
              let cg = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// A full-width action. `prominent` is the one main action on a screen: green glass.
/// Async actions show a spinner and can't be tapped twice.
struct QPButton: View {
    let title: String
    var systemImage: String?
    var prominent = true
    let action: () async -> Void
    @State private var busy = false

    init(_ title: String, systemImage: String? = nil, prominent: Bool = true, action: @escaping () async -> Void) {
        self.title = title
        self.systemImage = systemImage
        self.prominent = prominent
        self.action = action
    }

    var body: some View {
        let button = Button {
            guard !busy else { return }
            busy = true
            Task { await action(); busy = false }
        } label: {
            HStack(spacing: 8) {
                if busy { ProgressView().tint(prominent ? .black : .white) }
                else if let systemImage { Image(systemName: systemImage) }
                Text(title)
            }
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 32)
        }
        .controlSize(.large)
        .disabled(busy)
        if prominent {
            button.qpButtonStyle(prominent: true).tint(QP.green.opacity(0.85)).foregroundStyle(.black)
        } else {
            button.qpButtonStyle(prominent: false)
        }
    }
}
