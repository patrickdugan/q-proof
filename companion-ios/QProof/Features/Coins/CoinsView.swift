import SwiftUI

/// Home: how much is protected, then every coin with its status.
struct CoinsView: View {
    @Environment(AppModel.self) private var model
    @State private var adding = false
    @State private var signing: Coin?

    private var protectedSats: Int {
        model.coins.reduce(0) { total, coin in
            if case .protected = coin.status { return total + coin.valueSats } else { return total }
        }
    }
    private var protectedShare: Double {
        let all = model.coins.filter { $0.spentBy == nil }.reduce(0) { $0 + $1.valueSats }
        return all == 0 ? 0 : Double(protectedSats) / Double(all)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    hero
                    if model.receiptsNotSaved { Notice(kind: .error, text: AppModel.receiptsNotSaved) }
                    if model.receiptsUnavailable {
                        GlassCard {
                            VStack(alignment: .leading, spacing: 14) {
                                Notice(kind: .error, text: AppModel.receiptsNotRead)
                                QPButton("Retry", systemImage: "arrow.clockwise") { await model.retryReceipts() }
                            }
                        }
                    } else if model.coins.isEmpty { empty } else {
                        ForEach(model.coins) { coin in
                            NavigationLink(value: coin.id) { CoinRow(coin: coin) }
                                .buttonStyle(.plain)
                                .transition(.asymmetric(insertion: .move(edge: .top).combined(with: .opacity), removal: .opacity))
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 100)
                .animation(QP.spring, value: model.coins)
            }
            // Pull-to-refresh cancels its task when the gesture ends; a cancelled check withdraws Protected. Run the
            // refresh in its own task so it finishes, and let the gesture wait for it.
            .refreshable { await Task { await model.refresh() }.value }
            .qpScreen(glow: 0.7 + protectedShare * 0.6)
            .navigationTitle("Coins")
            .navigationDestination(for: String.self) { id in CoinDetailView(coinID: id) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { adding = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("Add a coin")
                        .disabled(model.receiptsUnavailable)
                }
            }
            .sheet(isPresented: $adding) {
                AddCoinSheet { coin in
                    adding = false
                    if coin.fundingHeight != nil { Task { try? await Task.sleep(for: .milliseconds(450)); signing = coin } }
                }
            }
            .sheet(item: $signing) { coin in SignFlowView(coinID: coin.id) }
        }
    }

    private var hero: some View {
        GlassCard(glow: protectedSats > 0, padding: 24) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Protected").font(.subheadline.weight(.medium)).foregroundStyle(QP.secondary)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(protectedSats.formatted(.number))
                        .font(.system(size: 44, weight: .semibold, design: .rounded))
                        .foregroundStyle(protectedSats > 0 ? QP.green : QP.text)
                        .contentTransition(.numericText())
                        .animation(QP.spring, value: protectedSats)
                    Text("sats").font(.title3).foregroundStyle(QP.secondary)
                }
                ProgressView(value: protectedShare)
                    .tint(QP.green)
                    .animation(QP.gentle, value: protectedShare)
                HStack {
                    Text("\(model.coins.count) coin\(model.coins.count == 1 ? "" : "s")")
                    NetworkBadge(network: model.network)
                    Spacer()
                    if model.isRefreshing { ProgressView().controlSize(.mini) }
                    if let tip = model.tipHeight { Text("Block \(tip.formatted(.number.grouping(.never)))").font(QP.mono(12)) }
                }
                .font(.footnote).foregroundStyle(QP.tertiary)
            }
        }
    }

    private var empty: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 14) {
                Text("Add your first coin").font(.title3.bold())
                Text("Paste a transaction ID or an address starting \(model.network.committableLabel) from your wallet. Q-Proof finds the coin, then you sign one line in that wallet.")
                    .foregroundStyle(QP.secondary)
                QPButton("Add a coin", systemImage: "plus") { adding = true }
            }
        }
    }
}

struct CoinRow: View {
    let coin: Coin

    var body: some View {
        GlassCard(glow: coin.status.isProtected, padding: 18) {
            HStack(spacing: 14) {
                ZStack {
                    Circle().fill(coin.status.isProtected ? QP.green.opacity(0.18) : QP.hairline)
                    Image(systemName: "bitcoinsign")
                        .font(.headline)
                        .foregroundStyle(coin.status.isProtected ? QP.green : QP.secondary)
                }
                .frame(width: 42, height: 42)
                VStack(alignment: .leading, spacing: 4) {
                    Text(coin.valueSats.sats).font(.headline).foregroundStyle(QP.text)
                    Text(coin.address.middleShortened(6)).font(QP.mono(13)).foregroundStyle(QP.tertiary)
                }
                .lineLimit(1)
                .fixedSize()
                Spacer()
                StatusPill(status: coin.status)
            }
        }
    }
}

extension Coin.Status {
    var isProtected: Bool { if case .protected = self { return true } else { return false } }
}

/// Which network the coins are on. Test networks are marked so nobody mistakes test coins for real ones.
struct NetworkBadge: View {
    let network: BitcoinNetwork
    var body: some View {
        Text(network.title)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(network.isTest ? QP.amber : QP.secondary)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .qpGlass(.regular.tint((network.isTest ? QP.amber : Color.white).opacity(0.12)), in: .capsule)
    }
}
