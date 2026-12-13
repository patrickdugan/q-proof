import SwiftUI

/// Paste a transaction ID, `txid:vout`, a bc1q address or a `bitcoin:` link; pick the coin.
/// Coins that can't be committed are still listed, with the reason, so nothing silently disappears.
struct AddCoinSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let onAdded: (Coin) -> Void

    @State private var input = ""
    @State private var found: [AppModel.Candidate] = []
    @State private var error: String?
    @State private var looking = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Heading(title: "Add a coin", subtitle: "From any wallet. Paste the transaction ID or the address it was received on.")

                    HStack(spacing: 10) {
                        TextField("Transaction ID or address", text: $input, axis: .vertical)
                            .font(QP.mono(15))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .lineLimit(1...3)
                            .onSubmit { Task { await look() } }
                        PasteButton(payloadType: String.self) { strings in
                            input = strings.first ?? ""
                            Task { await look() }
                        }
                        .labelStyle(.iconOnly)
                        .buttonBorderShape(.circle)
                    }
                    .padding(16)
                    .qpGlass(.regular, in: .rect(cornerRadius: 22))

                    if let error { Notice(kind: .error, text: error) }

                    if looking {
                        HStack { Spacer(); ProgressView().tint(QP.green); Spacer() }.padding(.top, 20)
                    }

                    ForEach(found) { candidate in candidateRow(candidate) }

                    if found.isEmpty && !looking {
                        QPButton("Find coin", systemImage: "magnifyingglass") { await look() }
                            .disabled(input.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                .padding(24)
                .animation(QP.spring, value: found)
                .animation(QP.spring, value: error)
            }
            .qpScreen(glow: 0.6)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } } }
        }
        .presentationDragIndicator(.visible)
    }

    private func look() async {
        error = nil
        found = []
        looking = true
        defer { looking = false }
        do { found = try await model.lookUp(input) } catch { self.error = error.localizedDescription }
    }

    @ViewBuilder
    private func candidateRow(_ c: AppModel.Candidate) -> some View {
        let reason: String? = !c.output.canCommit ? Self.typeReason(c.output.kind)
            : c.alreadyAdded ? "Already in your coins." : nil
        GlassCard(padding: 18) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(c.output.valueSats.sats).font(.headline)
                    Spacer()
                    Text(c.confirmedHeight.map { "Block \($0.formatted(.number.grouping(.never)))" } ?? "Unconfirmed")
                        .font(QP.mono(12)).foregroundStyle(c.confirmedHeight == nil ? QP.amber : QP.tertiary)
                }
                Text(c.output.address ?? "No address").font(QP.mono(13)).foregroundStyle(QP.secondary)
                    .lineLimit(1).truncationMode(.middle)
                if let reason {
                    Notice(kind: .info, text: reason)
                } else {
                    QPButton(c.confirmedHeight == nil ? "Add and wait for confirmation" : "Add and sign",
                             systemImage: "plus", prominent: c.confirmedHeight != nil) {
                        if let coin = await model.add(c) { onAdded(coin) }
                    }
                }
            }
        }
        .opacity(reason == nil ? 1 : 0.6)
    }

    static func typeReason(_ kind: String) -> String {
        switch kind {
        case "p2tr": return "Taproot coins can't be committed yet."
        case "p2wsh": return "Multisig and script coins can't be committed yet."
        default: return "This output can't be committed."
        }
    }
}
