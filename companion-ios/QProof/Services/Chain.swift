import Foundation

/// Reads Bitcoin data from an Esplora server (mempool.space for the chosen network by default, changeable in
/// Key → Chain server).
///
/// The server only answers questions. Receipts are checked by the engine against the transaction bytes, whose
/// txid it recomputes, so a server can't make a wrong coin look right. On signet and testnet4 the engine takes
/// the block headers' Merkle roots fetched here as given (that is the companion's test-network policy), and check
/// timestamps against the main network's roots, where the public calendars attest. On the main network it
/// refuses fetched roots and uses only headers it validates from a pinned checkpoint (mainnetHeaders).
///
/// Privacy: asking a public server about an address tells it you're interested in that address. People who
/// care can point the app at their own Esplora.
struct Chain {
    var base: URL
    var network: BitcoinNetwork

    struct TxStatus: Decodable { let confirmed: Bool; let blockHeight: Int?
        enum CodingKeys: String, CodingKey { case confirmed, blockHeight = "block_height" } }
    struct Outspend: Decodable { let spent: Bool; let txid: String? }
    struct AddressTx: Decodable {
        struct Prevout: Decodable { let scriptpubkeyAddress: String?
            enum CodingKeys: String, CodingKey { case scriptpubkeyAddress = "scriptpubkey_address" } }
        struct Vin: Decodable { let prevout: Prevout? }
        struct Vout: Decodable { let scriptpubkeyAddress: String?; let value: Int
            enum CodingKeys: String, CodingKey { case scriptpubkeyAddress = "scriptpubkey_address", value } }
        let txid: String
        let vin: [Vin]
        let vout: [Vout]
        let status: TxStatus
    }

    enum Failure: LocalizedError {
        case http(Int), notFound
        var errorDescription: String? {
            switch self {
            case .notFound: return "Bitcoin doesn't know this transaction or address yet."
            case .http(let code): return "The chain server answered \(code). Try again, or change the server in Key."
            }
        }
    }

    private func get(_ path: String) async throws -> Data {
        var request = URLRequest(url: base.appending(path: path))
        request.timeoutInterval = 15
        let (data, response) = try await URLSession.shared.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 404 || code == 400 { throw Failure.notFound }
        guard code == 200 else { throw Failure.http(code) }
        return data
    }

    func txHex(_ txid: String) async throws -> String {
        String(decoding: try await get("tx/\(txid)/hex"), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func status(_ txid: String) async throws -> TxStatus {
        try JSONDecoder().decode(TxStatus.self, from: try await get("tx/\(txid)/status"))
    }

    func outspend(_ txid: String, vout: Int) async throws -> Outspend {
        try JSONDecoder().decode(Outspend.self, from: try await get("tx/\(txid)/outspend/\(vout)"))
    }

    func addressTxs(_ address: String) async throws -> [AddressTx] {
        try JSONDecoder().decode([AddressTx].self, from: try await get("address/\(address)/txs"))
    }

    struct Utxo: Decodable { let txid: String; let vout: Int; let value: Int; let status: TxStatus }

    /// The address's unspent outputs in one request (much faster than walking its history).
    func utxos(_ address: String) async throws -> [Utxo] {
        try JSONDecoder().decode([Utxo].self, from: try await get("address/\(address)/utxo"))
    }

    func tipHeight() async throws -> Int {
        Int(String(decoding: try await get("blocks/tip/height"), as: UTF8.self)) ?? 0
    }

    struct MerkleProof: Decodable { let blockHeight: Int; let merkle: [String]; let pos: Int
        enum CodingKeys: String, CodingKey { case blockHeight = "block_height", merkle, pos } }

    func merkleProof(_ txid: String) async throws -> MerkleProof {
        try JSONDecoder().decode(MerkleProof.self, from: try await get("tx/\(txid)/merkle-proof"))
    }

    /// The block's Merkle root in internal byte order: bytes 36..<68 of the 80-byte header.
    func merkleRoot(height: Int) async throws -> String {
        let hash = String(decoding: try await get("block-height/\(height)"), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        let header = String(decoding: try await get("block/\(hash)/header"), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard header.count == 160 else { throw Failure.http(0) }
        return String(header.dropFirst(72).prefix(64))
    }

    struct Block: Codable, Sendable {
        let height: Int; let version: Int; let timestamp: Int; let bits: Int; let nonce: Int
        let previousblockhash: String; let merkle_root: String
    }
    private struct Checkpoint: Decodable { let height: Int }
    private struct Validated: Decodable { let tip: Int }
    private static let headerCacheKey = "qproof-mainnet-headers-v1"

    /// Main network: every block header above the engine's pinned checkpoint, ten blocks per request, kept on the
    /// device (headers are public) so later checks fetch only new ones. The engine validates each one (link,
    /// difficulty, proof of work); a server can withhold headers but can't make a timestamp look settled.
    /// A JSON value of either kind, for engine calls that mix arrays and numbers.
    struct AnyEncodable: Encodable {
        private let write: (Encoder) throws -> Void
        init<T: Encodable>(_ v: T) { write = v.encode }
        func encode(to encoder: Encoder) throws { try write(encoder) }
    }
    private struct Selected: Decodable { let headers: [String]; let tip: Int; let switched: Bool }
    /// At most this many new headers per sync (about five weeks), and a tip no further than this
    /// above the checkpoint, so a lying server can't make the phone do unbounded work. A phone that falls behind
    /// catches up over later checks; until then a timestamp shows as not yet deep enough, never as settled.
    private static let maxNewHeaders = 5_000
    private static let maxAboveCheckpoint = 400_000

    /// Fetches the headers at heights first through last from Esplora's block JSON, ten per request, as hex.
    private func fetchHeaders(from first: Int, upTo last: Int, engine: Engine) async throws -> [String] {
        var out: [String] = []
        var next = first
        while next <= last {
            let top = Swift.min(next + 9, last)
            let blocks = try JSONDecoder().decode([Block].self, from: try await get("blocks/\(top)"))
                .filter { $0.height >= next && $0.height <= top }.sorted { $0.height < $1.height }
            guard let firstBlock = blocks.first, firstBlock.height == next else { throw Failure.http(0) }
            out += try await engine.call("headersFromBlocks", ["blocks": blocks], as: [String].self)
            next += blocks.count
        }
        return out
    }

    /// One header sync at a time on this phone, so two refreshes can't install chains out of order.
    /// Within one refresh pass, every coin is checked against that pass's one header sync, and
    /// its outcome (failure included) is reused for that pass only. The pass is carried by the refresh task itself,
    /// so a Verify or a hand-on that runs meanwhile always syncs afresh. No clock is involved.
    final class RefreshPass: @unchecked Sendable { fileprivate var result: Result<[String], Error>? }
    @TaskLocal static var pass: RefreshPass?
    private actor SyncGate {
        private var running: Task<[String], Error>?
        func run(pass: RefreshPass?, _ body: @escaping @Sendable () async throws -> [String]) async throws -> [String] {
            if let done = pass?.result { return try done.get() }
            // One sync at a time; a caller never adopts a sync someone else began, it waits for it
            // and then syncs for itself.
            while let running { _ = await running.result }
            let task = Task { try await body() }
            running = task
            defer { running = nil }
            let result = await task.result
            pass?.result = result
            return try result.get()
        }
    }
    private static let gate = SyncGate()
    /// A second, independent Esplora: one server alone can withhold the heaviest chain.
    private static let mainnetServers = [BitcoinNetwork.mainnet.defaultServer, URL(string: "https://blockstream.info/api")!]

    /// The chain a server offers: the held headers up to a point it still agrees with, then the server's own.
    /// Tries a day back, then two weeks, then from the checkpoint, so a deep reorg is followed too.
    private func offer(held: [String], base: Int, engine: Engine) async throws -> (headers: [String], tip: (height: Int, hash: String)?) {
        let serverTip = try await tipHeight()
        guard serverTip > base, serverTip - base <= Self.maxAboveCheckpoint else { return ([], nil) }
        for back in [144, 2016, Int.max] {
            let keep = back == Int.max ? 0 : Swift.max(0, held.count - back)
            let target = Swift.min(serverTip, base + held.count + Self.maxNewHeaders)
            let offered = Array(held.prefix(keep)) + (try await fetchHeaders(from: base + keep + 1, upTo: target, engine: engine))
            if (try? await engine.call("validateHeaders", ["headers": offered], as: Validated.self)) != nil {
                // Complete only if this server itself delivered headers up to the tip it reported, and its block hash
                // at that tip is the hash of the validated chain there.
                guard offered.count > keep, base + offered.count == serverTip else { return (offered, nil) }
                struct H: Decodable { let hash: String? }
                let mine = try? await engine.call("hashAt", ["headers": AnyEncodable(offered), "height": AnyEncodable(serverTip)], as: H.self)
                let theirs = String(decoding: try await get("block-height/\(serverTip)"), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                return (offered, mine?.hash != nil && mine?.hash == theirs ? (serverTip, theirs) : nil)
            }
        }
        return ([], nil)
    }

    /// Main network: block headers above the engine's pinned checkpoint, kept on the device (headers are public).
    /// Each sync asks two independent servers, and the engine keeps whichever chain (held or offered) carries the
    /// most proof of work: a server can withhold blocks but can't move the phone onto a
    /// lighter branch, a reorg to a heavier one is followed back as far as the checkpoint, and syncs never overlap. A phone
    /// more than 5,000 blocks behind catches up over several syncs, and reports a failed check until it does. The engine
    /// validates every header (link, difficulty, proof of work).
    func mainnetHeaders() async throws -> [String] {
        let base0 = network == .mainnet ? base : BitcoinNetwork.mainnet.defaultServer
        return try await Self.gate.run(pass: Self.pass) {
            let engine = Engine.shared
            let base = try await engine.call("mainnetCheckpoint", [String: String](), as: Checkpoint.self).height
            let key = Self.headerCacheKey + "-\(base)"
            for attempt in 0..<2 {
                var held = UserDefaults.standard.stringArray(forKey: key) ?? []
                if (try? await engine.call("validateHeaders", ["headers": held], as: Validated.self)) == nil { held = [] }
                // The user's chosen server first, then the two public ones.
                var servers: [URL] = []
                for u in [base0] + Self.mainnetServers where !servers.contains(u) { servers.append(u) }
                // The sync succeeds only if at least one server delivered its whole chain to the tip it
                // reported, and the chain kept reaches at least that far. Otherwise the check fails, and Protected is
                // withdrawn, rather than resting on blocks a server merely repeated.
                var tips: [(height: Int, hash: String)] = []
                for server in servers {
                    guard let offer = try? await Chain(base: server, network: .mainnet).offer(held: held, base: base, engine: engine),
                          !offer.headers.isEmpty else { continue }
                    if let t = offer.tip { tips.append(t) }  // at most one per server: servers are listed once each
                    held = try await engine.call("selectHeaders", ["held": held, "offered": offer.headers], as: Selected.self).headers
                }
                // The head of the chain kept must be the verified tip of at least two independent servers
                // (same height, same block hash), and every tip a server verified must lie on that chain. One server alone,
                // however consistent, can be serving an abandoned branch; a lower or disagreeing tip leaves the suffix
                // above it unconfirmed. Only such a sync replaces what the phone has stored.
                struct H: Decodable { let hash: String? }
                let head = base + held.count
                var atHead = 0
                var agree = !tips.isEmpty
                for t in tips {
                    let mine = try? await engine.call("hashAt", ["headers": AnyEncodable(held), "height": AnyEncodable(t.height)], as: H.self)
                    guard let m = mine?.hash, m == t.hash else { agree = false; continue }
                    if t.height == head { atHead += 1 }
                }
                if agree, atHead >= 2 {
                    UserDefaults.standard.set(held, forKey: key)
                    return held
                }
                // Just after a new block, one server can have it before the others. The same rule is applied again
                // once, after a short wait, before the check is reported as failed.
                if attempt == 0 { try await Task.sleep(for: .seconds(15)) }
            }
            throw Failure.http(0)
        }
    }

    /// Everything a check needs, fetched up front because the engine does no networking: each transaction
    /// (with its Merkle branch once mined), and the roots of their blocks and of the timestamp heights.
    func chainData(txids: [String], heights: [Int], knownHex: [String: String] = [:]) async throws -> Engine.ChainData {
        let tip = try await tipHeight()
        var txs: [String: Engine.ChainData.Tx] = [:]
        var wanted = Set(network == .mainnet ? heights.filter { $0 <= tip } : [])
        for txid in Set(txids) {
            let hex: String
            if let known = knownHex[txid] { hex = known } else { hex = try await txHex(txid) }
            var inclusion: Engine.ChainData.Inclusion?
            if try await status(txid).confirmed {
                let p = try await merkleProof(txid)
                inclusion = .init(height: p.blockHeight, pos: p.pos, branch: p.merkle)
                wanted.insert(p.blockHeight)
            }
            txs[txid] = .init(hex: hex, inclusion: inclusion)
        }
        var roots: [String: String] = [:]
        for h in wanted { roots[String(h)] = try await merkleRoot(height: h) }
        // Public OpenTimestamps calendars attest on Bitcoin's main chain, so on a test network the timestamp
        // heights are main-network heights: their roots and tip come from the main network's server.
        var anchor: Engine.ChainData.Anchor?
        if network != .mainnet, !heights.isEmpty {
            let main = Chain(base: BitcoinNetwork.mainnet.defaultServer, network: .mainnet)
            let mainTip = try await main.tipHeight()
            var mainRoots: [String: String] = [:]
            for h in Set(heights) where h <= mainTip { mainRoots[String(h)] = try await main.merkleRoot(height: h) }
            anchor = .init(tip: mainTip, roots: mainRoots)
        }
        let headers = network == .mainnet ? try await mainnetHeaders() : nil
        let history = network == .mainnet ? try await historyRuns(heights: Set(txs.values.compactMap { $0.inclusion?.height })) : nil
        return Engine.ChainData(network: network.rawValue, tip: tip, roots: roots, txs: txs, anchor: anchor, headers: headers, history: history)
    }

    private struct HistoryRange: Decodable { struct R: Decodable { let start: Int; let count: Int }; let range: R? }
    /// Main network: for each block before the engine's checkpoint, the headers from it up to the next pinned block,
    /// which the engine checks against its pinned hashes (issue #2). Blocks at or above the checkpoint need none.
    private func historyRuns(heights: Set<Int>) async throws -> [Engine.ChainData.HistoryRun]? {
        let engine = Engine.shared
        var runs: [Engine.ChainData.HistoryRun] = []
        for h in heights.sorted() {
            guard let r = try await engine.call("historyRange", ["height": h], as: HistoryRange.self).range else { continue }
            let got = try await fetchHeaders(from: r.start, upTo: r.start + r.count - 1, engine: engine)
            runs.append(.init(start: r.start, headers: got))
        }
        return runs.isEmpty ? nil : runs
    }

    /// True if any coin at this address was ever spent: its public key is then already public, and a
    /// commitment made now protects less.
    func addressExposed(_ address: String) async throws -> Bool {
        try await addressTxs(address).contains { tx in tx.vin.contains { $0.prevout?.scriptpubkeyAddress == address } }
    }
}
