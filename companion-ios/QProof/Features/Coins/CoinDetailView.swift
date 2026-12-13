import SwiftUI

/// One coin: where it is in its life (a timeline), its facts, and the one thing to do next.
struct CoinDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let coinID: String
    @State private var signing = false
    @State private var passingOn = false
    @State private var exported: URL?
    @State private var error: String?
    @State private var confirmRemove = false

    var body: some View {
        if let coin = model.coin(coinID) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    header(coin)
                    timeline(coin)
                    if coin.addressExposed && coin.receipt == nil {
                        Notice(kind: .warning, text: "A coin at this address was spent before, so its public key is already on the chain. Committing still helps, but it's safer to move the coin to a fresh \(model.network.p2wpkhPrefix) address first.")
                    }
                    action(coin)
                    if let error { Notice(kind: .error, text: error) }
                    facts(coin)
                }
                .padding(20)
                .padding(.bottom, 80)
                .animation(QP.spring, value: coin)
            }
            .qpScreen(glow: coin.status.isProtected ? 1.5 : 0.8)
            .navigationTitle(coin.valueSats.sats)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Remove from Q-Proof", systemImage: "trash", role: .destructive) { confirmRemove = true }
                    } label: { Image(systemName: "ellipsis") }
                }
            }
            .confirmationDialog("Remove this coin?", isPresented: $confirmRemove, titleVisibility: .visible) {
                Button("Remove", role: .destructive) { model.remove(coin); dismiss() }
            } message: {
                Text(coin.receipt == nil ? "Nothing is lost; you can add it again." : "Its receipt is deleted from this phone. Keep a backup first.")
            }
            .sheet(isPresented: $signing) { SignFlowView(coinID: coinID) }
            .sheet(isPresented: $passingOn) { PassOnSheet(coinID: coinID) }
            // Pull-to-refresh cancels its task when the gesture ends; a cancelled check withdraws Protected. Run the
            // refresh in its own task so it finishes, and let the gesture wait for it.
            .refreshable { await Task { await model.refresh() }.value }
        }
    }

    private func header(_ coin: Coin) -> some View {
        HStack {
            StatusPill(status: coin.status)
            Spacer()
            if case .protected(let height) = coin.status {
                Text("since block \(height.formatted(.number.grouping(.never)))").font(QP.mono(13)).foregroundStyle(QP.green)
            }
        }
    }

    private struct Step: Identifiable { let id: Int; let title: String; let detail: String; let done: Bool; let current: Bool }

    private func steps(_ coin: Coin) -> [Step] {
        let signed = coin.receipt != nil
        let stamped = coin.stamp?.proof != nil
        let anchored = coin.stamp?.anchoredHeight != nil
        let confirmed = coin.fundingHeight != nil
        let raw: [(String, String, Bool)] = [
            ("Confirmed", confirmed ? "In block \(coin.fundingHeight!.formatted(.number.grouping(.never)))" : "Waiting for the first confirmation", confirmed),
            ("Signed", signed ? "Your wallet signed; the receipt is on this phone" : "Sign one line in your wallet", signed),
            ("Stamped", stamped ? "Sent to \(coin.stamp!.calendarsAnswered) timestamp calendars" : "The receipt's fingerprint goes to public calendars", stamped),
            ("In a block", anchored ? "Block \(coin.stamp!.anchoredHeight!.formatted(.number.grouping(.never)))\(coin.anchorCheck == "confirmed" ? ", checked against the chain" : ", not checked yet")" : "Usually a few hours. Don't spend the coin until then.", anchored),
        ]
        let firstOpen = raw.firstIndex { !$0.2 } ?? raw.count
        return raw.enumerated().map { i, r in Step(id: i, title: r.0, detail: r.1, done: r.2, current: i == firstOpen) }
    }

    private func timeline(_ coin: Coin) -> some View {
        GlassCard(glow: coin.status.isProtected) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(steps(coin)) { step in
                    HStack(alignment: .top, spacing: 14) {
                        VStack(spacing: 0) {
                            ZStack {
                                Circle().fill(step.done ? QP.green : step.current ? Color.white.opacity(0.9) : QP.hairline)
                                    .frame(width: 14, height: 14)
                                    .shadow(color: step.done || step.current ? QP.green.opacity(0.7) : .clear, radius: 8)
                                if step.done { Image(systemName: "checkmark").font(.system(size: 8, weight: .black)).foregroundStyle(.black) }
                            }
                            .phaseAnimator([false, true]) { dot, phase in
                                dot.scaleEffect(step.current && phase ? 1.15 : 1)
                            }
                            if step.id < 3 {
                                Rectangle().fill(step.done ? QP.green.opacity(0.6) : QP.hairline).frame(width: 2).frame(minHeight: 24, maxHeight: .infinity)
                            }
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(step.title).font(.headline).foregroundStyle(step.done || step.current ? QP.text : QP.tertiary)
                            Text(step.detail).font(.subheadline).foregroundStyle(QP.secondary)
                        }
                        .padding(.top, -3)
                        .padding(.bottom, step.id < 3 ? 16 : 0)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder
    private func action(_ coin: Coin) -> some View {
        switch coin.status {
        case .waitingForConfirmation:
            Notice(kind: .info, text: "Q-Proof checks each time you open the app. Pull down to check now.")
        case .readyToSign:
            QPButton("Sign in your wallet", systemImage: "signature") { signing = true }
        case .stamping:
            Notice(kind: .warning, text: "Don't spend this coin until it says Protected.")
        case .inBlock:
            if model.network.isTest {
                Notice(kind: .info, text: "The timestamp is in a block. Q-Proof checks it against the chain next time it refreshes; pull down to check now.")
            } else {
                Notice(kind: .warning, text: "The timestamp is in a Bitcoin block. Q-Proof marks the coin Protected once that block is six deep on Bitcoin's chain, about an hour, and checks every two minutes while open.")
            }
        case .protected:
            Notice(kind: .info, text: "Spend it whenever you like. Q-Proof notices the spend and helps you pass the protection on.")
        case .spent:
            QPButton("Pass on protection", systemImage: "arrow.turn.up.right") { passingOn = true }
            exportButton(coin)
        case .passedOn:
            // The custody proof can be shared again; it is the one first handed over.
            QPButton("Share custody proof", systemImage: "arrow.turn.up.right") { passingOn = true }
            exportButton(coin)
        }
    }

    @ViewBuilder
    private func exportButton(_ coin: Coin) -> some View {
        if let exported {
            ShareLink(item: exported) { Label("Share receipt", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 32) }
                .qpButtonStyle(prominent: false).controlSize(.large)
        } else {
            QPButton("Prepare receipt to share", systemImage: "doc.badge.arrow.up", prominent: false) {
                do { exported = try await model.exportReceipt(coin) } catch { self.error = error.localizedDescription }
            }
        }
    }

    private func facts(_ coin: Coin) -> some View {
        GlassCard {
            VStack(spacing: 12) {
                DetailRow(label: "Amount", value: coin.valueSats.sats)
                Divider().overlay(QP.hairline)
                DetailRow(label: "Address", value: coin.address.middleShortened(10), mono: true)
                Divider().overlay(QP.hairline)
                DetailRow(label: "Transaction", value: "\(coin.txid.middleShortened(8)):\(coin.vout)", mono: true)
                if let spent = coin.spentBy {
                    Divider().overlay(QP.hairline)
                    DetailRow(label: "Spent in", value: spent.middleShortened(8), mono: true)
                }
                if let digest = coin.digest {
                    Divider().overlay(QP.hairline)
                    DetailRow(label: "Fingerprint", value: digest.middleShortened(8), mono: true)
                }
            }
        }
    }
}
