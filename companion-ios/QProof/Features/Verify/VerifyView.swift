import SwiftUI
import UniformTypeIdentifiers

/// Check a receipt or custody proof someone sent: open the file, or paste it.
struct VerifyView: View {
    @Environment(AppModel.self) private var model
    @State private var importing = false
    @State private var verdict: AppModel.Verdict?
    @State private var error: String?
    @State private var working = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text("Check a receipt or custody proof someone sent you: a file, the JSON, or the QR parts (QP1/…). Q-Proof checks it with the same code as the explorer, on \(model.network.title).")
                        .foregroundStyle(QP.secondary)
                    QPGlassContainer(spacing: 12) {
                        HStack(spacing: 12) {
                            Button { importing = true } label: {
                                Label("Open file", systemImage: "doc").frame(maxWidth: .infinity, minHeight: 32)
                            }
                            .qpButtonStyle(prominent: false)
                            PasteButton(payloadType: String.self) { strings in
                                Task { await run(Data((strings.first ?? "").utf8)) }
                            }
                            .qpButtonStyle(prominent: false)
                            .buttonBorderShape(.capsule)
                        }
                        .controlSize(.large)
                    }
                    if working { HStack { Spacer(); ProgressView().tint(QP.green); Spacer() } }
                    if let error { Notice(kind: .error, text: error) }
                    if let verdict { result(verdict).transition(.scale(scale: 0.97).combined(with: .opacity)) }
                }
                .padding(20)
                .padding(.bottom, 80)
            }
            .qpScreen(glow: verdict.isGood ? 1.5 : 0.8)
            .navigationTitle("Verify")
            .fileImporter(isPresented: $importing, allowedContentTypes: [.json, .data, .item]) { result in
                guard case .success(let url) = result else { return }
                let accessing = url.startAccessingSecurityScopedResource()
                defer { if accessing { url.stopAccessingSecurityScopedResource() } }
                if let data = try? Data(contentsOf: url) { Task { await run(data) } }
            }
        }
    }

    private func run(_ data: Data) async {
        error = nil
        working = true
        defer { working = false }
        do {
            let v = try await model.verify(data)
            withAnimation(QP.spring) { verdict = v }
        } catch {
            withAnimation(QP.spring) { verdict = nil; self.error = error.localizedDescription }
        }
    }

    @ViewBuilder
    private func result(_ verdict: AppModel.Verdict) -> some View {
        switch verdict {
        case .receipt(let receipt, let view):
            GlassCard(glow: view.ok && view.anchor == "confirmed") {
                VStack(alignment: .leading, spacing: 12) {
                    Label(receiptTitle(view), systemImage: view.ok ? (view.anchor == "confirmed" ? "checkmark.shield.fill" : "checkmark.seal") : "xmark.seal.fill")
                        .font(.title3.bold()).foregroundStyle(view.ok ? QP.green : QP.danger)
                    if let reason = view.reason { Text(reason).foregroundStyle(QP.secondary) }
                    DetailRow(label: "Amount", value: receipt.claim.valueSats.sats)
                    DetailRow(label: "Coin", value: "\(receipt.claim.txid.middleShortened(8)):\(receipt.claim.vout)", mono: true)
                    DetailRow(label: "Network", value: BitcoinNetwork(rawValue: receipt.claim.network)?.title ?? receipt.claim.network)
                    DetailRow(label: "Timestamp", value: timestampText(view))
                    if view.anchor == "unchecked" {
                        Text("Q-Proof hasn't verified this timestamp yet. It may still need more blocks, or Q-Proof couldn't reach enough servers to check it. Open the receipt again in a few minutes.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }
                }
            }
        case .custody(let summary, let check, let vout, let toMe):
            let good = check.report.verdict == "standing" || check.report.verdict == "partial"
            GlassCard(glow: good) {
                VStack(alignment: .leading, spacing: 12) {
                    Label(verdictTitle(check.report.verdict), systemImage: good ? "checkmark.shield.fill" : check.report.verdict == "signed" ? "checkmark.seal" : "xmark.seal.fill")
                        .font(.title3.bold()).foregroundStyle(check.report.verdict == "invalid" ? QP.danger : QP.green)
                    Text(check.text).foregroundStyle(QP.secondary).fixedSize(horizontal: false, vertical: true)
                    DetailRow(label: "Transaction", value: summary.link.transfer.txid.middleShortened(8), mono: true)
                    DetailRow(label: "Output checked", value: "\(vout + 1)\(toMe ? ", to you" : "")")
                    if let standing = check.report.output?.standingSats { DetailRow(label: "Standing", value: standing.sats) }
                    if let claimed = check.report.output?.claimedQproofSats { DetailRow(label: "Claimed", value: claimed.sats) }
                    if toMe && good { Notice(kind: .info, text: "This proof passes protection to your key.") }
                }
            }
        }
    }

    private func receiptTitle(_ v: Engine.ReceiptView) -> String {
        guard v.ok else { return "Receipt doesn't check" }
        switch v.anchor {
        case "confirmed": return "Receipt has standing"
        case "pending": return "Signed, timestamp not in a block yet"
        case "unchecked": return "Signed, timestamp not checked"
        default: return "Signed, no timestamp"
        }
    }

    private func timestampText(_ v: Engine.ReceiptView) -> String {
        switch v.anchor {
        case "confirmed": return v.anchorHeight.map { "Block \($0.formatted(.number.grouping(.never))), checked" } ?? "Checked"
        case "pending": return "Waiting for a block"
        case "unchecked": return "Attached, not checked"
        default: return "None attached"
        }
    }

    private func verdictTitle(_ v: String) -> String {
        switch v {
        case "standing": return "Standing"
        case "partial": return "Partly standing"
        case "signed": return "Signed, not yet standing"
        default: return "Doesn't check"
        }
    }
}

private extension Optional where Wrapped == AppModel.Verdict {
    var isGood: Bool { self?.isGood ?? false }
}
