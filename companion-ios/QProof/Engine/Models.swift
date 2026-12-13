import Foundation

/// Which Bitcoin the app works on. Signet is the default while Q-Proof is tested: its coins are free, so a
/// mistake costs nothing. Each network keeps its own coins and chain server.
enum BitcoinNetwork: String, Codable, CaseIterable, Identifiable {
    case signet, testnet4, mainnet
    var id: String { rawValue }

    var title: String {
        switch self {
        case .signet: return "Signet"
        case .testnet4: return "Testnet4"
        case .mainnet: return "Main network"
        }
    }

    /// The bech32 prefix of a native SegWit single-key (P2WPKH) address.
    var p2wpkhPrefix: String { self == .mainnet ? "bc1q" : "tb1q" }
    /// Prefixes of the single-key address types that can be committed: native SegWit, legacy, and P2SH (which
    /// can only be committed if it wraps one key; the engine refuses the signature otherwise).
    var committablePrefixes: [String] { self == .mainnet ? ["bc1q", "1", "3"] : ["tb1q", "m", "n", "2"] }
    /// The same, for people: "1, 3 or bc1q".
    var committableLabel: String { self == .mainnet ? "1, 3 or bc1q" : "m, n, 2 or tb1q" }
    var hrp: String { self == .mainnet ? "bc1" : "tb1" }
    var isTest: Bool { self != .mainnet }

    var defaultServer: URL {
        switch self {
        case .signet: return URL(string: "https://mempool.space/signet/api")!
        case .testnet4: return URL(string: "https://mempool.space/testnet4/api")!
        case .mainnet: return URL(string: "https://mempool.space/api")!
        }
    }
}

/// A v4 claim, exactly as the core signs it. Field names follow the wire format.
struct Claim: Codable, Hashable {
    let format: String
    let network: String
    let txid: String
    let vout: Int
    let address: String
    let valueSats: Int
    let qproofKey: String
    let issuedAt: String?
    /// v5 claims carry a salt (absent in older ones). It is signed, so it must survive decoding and encoding.
    var salt: String? = nil

    enum CodingKeys: String, CodingKey {
        case format, network, txid, vout, address, salt
        case valueSats = "value_sats", qproofKey = "qproof_key", issuedAt = "issued_at"
    }
}

/// The OpenTimestamps proof attached to a receipt. Outside both signatures; checked, never trusted.
struct Anchor: Codable, Hashable {
    let type: String
    let digest: String
    let proof: String
    let bitcoinBlockHeight: Int?
    enum CodingKeys: String, CodingKey { case type, digest, proof, bitcoinBlockHeight = "bitcoin_block_height" }
}

struct Receipt: Codable, Hashable {
    let claim: Claim
    let bitcoinSignature: String
    let qproofSignature: String
    let anchor: Anchor?
    enum CodingKeys: String, CodingKey {
        case claim, anchor, bitcoinSignature = "bitcoin_signature", qproofSignature = "qproof_signature"
    }
}

/// Where a coin's timestamp stands. The nonce is kept so later calendar replies merge into the same proof.
struct StampState: Codable, Hashable {
    var nonceHex: String
    var proof: String?
    var calendarsAnswered: Int
    var heights: [Int]
    var lastChecked: Date?
    var anchoredHeight: Int? { heights.min() }
}

/// One output the user is protecting, from any wallet.
struct Coin: Codable, Hashable, Identifiable {
    let txid: String
    let vout: Int
    let address: String
    let valueSats: Int
    var txHex: String
    var fundingHeight: Int?
    var addressExposed: Bool
    var receipt: Receipt?
    var digest: String?
    var stamp: StampState?
    var spentBy: String?
    var custodyShared: Bool
    /// The bundle as first handed over for the spend, reused on every later hand-over, so a retry never
    /// signs a second, conflicting link for the same coins.
    var custodyBundle: String? = nil
    var addedAt: Date
    /// The last check of the receipt against the chain: none, pending, confirmed (the timestamp is in a block
    /// whose header was checked) or unchecked (main network: headers aren't validated in the app yet).
    var anchorCheck: String?
    var checkedHeight: Int?

    var id: String { "\(txid):\(vout)" }

    enum Status: Equatable {
        case waitingForConfirmation
        case readyToSign
        case stamping
        case inBlock(height: Int)
        case protected(height: Int)
        case spent
        case passedOn

        var title: String {
            switch self {
            case .waitingForConfirmation: return "Unconfirmed"
            case .readyToSign: return "Ready to sign"
            case .stamping: return "Stamping"
            case .inBlock: return "In a block"
            case .protected: return "Protected"
            case .spent: return "Spent · pass on"
            case .passedOn: return "Passed on"
            }
        }
    }

    /// The order of these checks is the order of the coin's life.
    var status: Status {
        if spentBy != nil { return custodyShared ? .passedOn : .spent }
        guard receipt != nil else { return fundingHeight == nil ? .waitingForConfirmation : .readyToSign }
        // Protected only once the core has checked the timestamp against the chain, never on the calendar's word.
        if anchorCheck == "confirmed", let height = checkedHeight ?? stamp?.anchoredHeight { return .protected(height: height) }
        if let height = stamp?.anchoredHeight { return .inBlock(height: height) }
        return .stamping
    }
}

/// Any JSON value, for proofs the app passes through without reading every field.
enum JSONValue: Codable, Hashable {
    case string(String), number(Double), bool(Bool), null
    case array([JSONValue]), object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n):
            // Q-Proof only uses integers; keep them integers on the wire so canonical JSON matches.
            if n == n.rounded(), abs(n) < 9_007_199_254_740_992 { try c.encode(Int64(n)) } else { try c.encode(n) }
        case .bool(let b): try c.encode(b)
        case .null: try c.encodeNil()
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    subscript(key: String) -> JSONValue? { if case .object(let o) = self { return o[key] } else { return nil } }
}

extension Int {
    /// 50000 → "50,000 sats"
    var sats: String { "\(formatted(.number)) sats" }
}

extension String {
    /// bc1qxy2…0wlh: enough to recognise, short enough for one line.
    func middleShortened(_ keep: Int = 8) -> String {
        count <= keep * 2 + 1 ? self : "\(prefix(keep))…\(suffix(keep))"
    }
}
