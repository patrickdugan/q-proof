import Foundation

/// Coins and receipts, one file per network in Application Support, encrypted by iOS while the phone is
/// locked. Receipts reveal a coin's public key, so they never leave the phone except in the user's own backup
/// (encrypted by the engine with the Q-Proof key) or when they share a spent coin's proof on purpose.
struct Store {
    private static let dir: URL = {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    private func file(_ name: String) -> URL {
        var url = Self.dir.appending(path: name)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true // the user's own encrypted backup is the one copy that leaves
        try? url.setResourceValues(values)
        return url
    }

    struct Settings: Codable, Hashable {
        var network: BitcoinNetwork = .signet
        /// A custom Esplora server per network; empty means the default for that network.
        var chainServers: [String: String] = [:]
        var publishFingerprints = false

        func server(for network: BitcoinNetwork) -> URL {
            if let s = chainServers[network.rawValue], !s.isEmpty, let url = URL(string: s) { return url }
            return network.defaultServer
        }
    }

    func loadSettings() -> Settings {
        guard let data = try? Data(contentsOf: file("settings.json")),
              let s = try? JSONDecoder().decode(Settings.self, from: data) else { return Settings() }
        return s
    }

    func save(settings: Settings) {
        guard let data = try? JSONEncoder().encode(settings) else { return }
        try? data.write(to: file("settings.json"), options: [.atomic, .completeFileProtection])
    }

    /// Nil when the file is there but can't be read: then nothing may be written over it (see AppModel.persist).
    func loadCoins(_ network: BitcoinNetwork) -> [Coin]? {
        let data: Data
        do { data = try Data(contentsOf: file("coins-\(network.rawValue).json")) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [] }
        catch { return nil }
        return try? JSONDecoder().decode([Coin].self, from: data)
    }

    /// The shadow public keys named by every receipt on this phone, on every network. A file that exists but can't be
    /// read throws, so a failed read is never taken for "no receipts".
    func receiptKeys() throws -> Set<String> {
        var keys = Set<String>()
        for network in BitcoinNetwork.allCases {
            guard let coins = loadCoins(network) else {
                throw AppError("Q-Proof couldn't read the receipts stored on this phone, so nothing was changed. Try again.")
            }
            keys.formUnion(coins.compactMap { $0.receipt?.claim.qproofKey })
        }
        return keys
    }

    /// False when the receipts couldn't be written; the old file is then left as it was.
    @discardableResult
    func save(coins: [Coin], network: BitcoinNetwork) -> Bool {
        guard let data = try? JSONEncoder().encode(coins) else { return false }
        do { try data.write(to: file("coins-\(network.rawValue).json"), options: [.atomic, .completeFileProtection]) }
        catch { return false }
        return true
    }
}
