#if DEBUG
import SwiftUI

/// Debug-only demo mode for screenshots and design review: launch with `-demo YES -screen <name>`.
/// It fills the app with made-up coins in every state and never touches the Keychain or the saved file.
/// Screens: welcome, words, coins, detail, stamping, sign, add, verify, key.
enum Demo {
    static var isOn: Bool { UserDefaults.standard.bool(forKey: "demo") }
    static var screen: String { UserDefaults.standard.string(forKey: "screen") ?? "coins" }

    /// A well-known test key's P2WPKH output, on signet (the generator point): nobody's real coin.
    static let txHex = "020000000107070707070707070707070707070707070707070707070707070707070707070100000000ffffffff0190d0030000000000160014751e76e8199196d454941c45d1b3a323f1433bd600000000"
    static let txid = "e2751c27a91b53ad329758f7884d5d2494ef3736eb90995fa93e094b6b271941"
    static let address = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"
    static let seedHex = String(repeating: "07", count: 32)

    static func coins(publicKey: String) -> [Coin] {
        func fakeID(_ n: Int) -> String { String(repeating: String(format: "%x", n), count: 64) }
        let claim = Claim(format: "qproof-output-v4", network: "signet", txid: txid, vout: 0, address: address,
                          valueSats: 250_000, qproofKey: publicKey, issuedAt: "2026-12-10T18:00:00Z")
        let receipt = Receipt(claim: claim, bitcoinSignature: "demo", qproofSignature: "demo", anchor: nil)
        func coin(_ id: String, _ value: Int, _ addr: String, funding: Int?, receipt: Receipt?, heights: [Int]?, spent: String? = nil, shared: Bool = false) -> Coin {
            Coin(txid: id, vout: 0, address: addr, valueSats: value, txHex: txHex, fundingHeight: funding, addressExposed: false,
                 receipt: receipt, digest: receipt == nil ? nil : fakeID(13),
                 stamp: heights.map { StampState(nonceHex: fakeID(1), proof: "demo", calendarsAnswered: 4, heights: $0, lastChecked: Date()) },
                 spentBy: spent, custodyShared: shared, addedAt: Date(),
                 anchorCheck: heights?.isEmpty == false ? "confirmed" : nil)
        }
        return [
            coin(fakeID(10), 1_250_000, "tb1qar0srrr7xfkvy5l643lydnw9re59gtzzy00gkn", funding: 333_910, receipt: receipt, heights: [334_012]),
            coin(fakeID(11), 420_000, "tb1q9vza2e8x573nczrlzms0wvx3gsqjx7vaxwd45v", funding: 334_330, receipt: receipt, heights: []),
            coin(txid, 250_000, address, funding: 334_380, receipt: nil, heights: nil),
            coin(fakeID(12), 80_000, "tb1qm34lsc65zpw79lxes69zkqmk6ee3ewf0cc9r2y", funding: nil, receipt: nil, heights: nil),
            coin(fakeID(14), 600_000, "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", funding: 331_400, receipt: receipt, heights: [331_455], spent: fakeID(15)),
        ]
    }
}

/// Picks the screen named on the command line, with the demo model behind it.
struct DemoRoot: View {
    @Environment(AppModel.self) private var model
    @State private var words: [String] = []

    var body: some View {
        switch Demo.screen {
        case "welcome":
            OnboardingView()
        case "words":
            NavigationStack { KeyWordsView(seedHex: Demo.seedHex, words: words) }
                .task { words = (try? await Engine.shared.seedWords(seedHex: Demo.seedHex)) ?? [] }
        case "detail":
            NavigationStack { CoinDetailView(coinID: model.coins[0].id) }
        case "stamping":
            NavigationStack { CoinDetailView(coinID: model.coins[1].id) }
        case "sign":
            SignFlowView(coinID: model.coins[2].id)
        case "add":
            AddCoinSheet { _ in }
        case "verify":
            MainTabs(selection: 1)
        case "key":
            MainTabs(selection: 2)
        default:
            MainTabs(selection: 0)
        }
    }
}
#endif
