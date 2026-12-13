import Foundation

/// Gets a receipt's fingerprint timestamped in Bitcoin with the public OpenTimestamps calendars, straight from
/// the phone. The calendars see 32 bytes (the fingerprint hashed with a random nonce) and nothing else: no
/// receipt, address or key. This is what gives a coin standing; today's apps only got it through the registry.
struct Timestamper {
    static let calendars = [
        "https://a.pool.opentimestamps.org",
        "https://b.pool.opentimestamps.org",
        "https://a.pool.eternitywall.com",
        "https://ots.btc.catallaxy.com",
    ]
    /// A pending proof names the calendar behind the pool, so upgrades may also ask these.
    static let upgradeCalendars = calendars + [
        "https://alice.btc.calendar.opentimestamps.org",
        "https://bob.btc.calendar.opentimestamps.org",
        "https://finney.calendar.eternitywall.com",
        "https://btc.calendar.catallaxy.com",
    ]

    /// Calendar answers are read through a session that follows no redirects, so an allowed
    /// calendar can't send the phone elsewhere, and reading stops past 64 KiB rather than after it.
    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
    /// A whole request, body included, has 30 seconds, so a calendar can't hold the phone with a slow trickle.
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 30
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()
    static let maxReply = 65_536
    static let maxUpgradeRequests = 8
    /// Largest proof kept: 64 KiB once decoded, the most the core accepts.
    static let maxProofBytes = 65_536
    static func fits(_ proof: String) -> Bool { (Data(base64Encoded: proof)?.count ?? Int.max) <= maxProofBytes }

    /// The body of a 200 answer of at most `maxReply` bytes, else nil; anything abandoned is cancelled.
    private static func fetch(_ request: URLRequest) async -> Data? {
        guard let result = try? await session.bytes(for: request) else { return nil }
        let (bytes, response) = result
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              response.expectedContentLength <= Int64(maxReply) else { bytes.task.cancel(); return nil }
        var data = Data()
        do {
            for try await byte in bytes {
                if data.count == maxReply { bytes.task.cancel(); return nil }
                data.append(byte)
            }
        } catch { bytes.task.cancel(); return nil }
        return data
    }

    private static func request(_ url: URL, body: Data? = nil) -> URLRequest {
        var r = URLRequest(url: url)
        r.timeoutInterval = 15
        r.setValue("application/vnd.opentimestamps.v1", forHTTPHeaderField: "Accept")
        r.setValue("qproof-ios", forHTTPHeaderField: "User-Agent")
        if let body { r.httpMethod = "POST"; r.httpBody = body }
        return r
    }

    /// Submits the fingerprint to every calendar. Succeeds if at least one answers.
    func start(digest: String) async throws -> StampState {
        let nonce = Keychain.randomHex(16)
        let submit = try await Engine.shared.otsBegin(digestHex: digest, nonceHex: nonce)
        let body = Data(hexString: submit)
        let replies: [Data] = await withTaskGroup(of: Data?.self) { group in
            for calendar in Self.calendars {
                group.addTask {
                    guard let url = URL(string: calendar + "/digest") else { return nil }
                    return await Self.fetch(Self.request(url, body: body))
                }
            }
            var out: [Data] = []
            for await reply in group { if let reply { out.append(reply) } }
            return out
        }
        var proof: String?
        for reply in replies.sorted(by: { $0.count < $1.count }) { // smallest first
            if let merged = try? await Engine.shared.otsAddReply(proof: proof, digestHex: digest, nonceHex: nonce, replyHex: reply.hex),
               Self.fits(merged) {
                proof = merged
            }
        }
        guard proof != nil else { throw URLError(.cannotConnectToHost) }
        return StampState(nonceHex: nonce, proof: proof, calendarsAnswered: replies.count, heights: [], lastChecked: Date())
    }

    /// Asks each pending calendar whether the fingerprint is in a block yet. Only known calendars are
    /// contacted, so a proof can't make the phone fetch arbitrary URLs.
    func upgrade(_ state: StampState) async -> StampState {
        guard var proof = state.proof, let pending = try? await Engine.shared.otsPending(proof: proof) else { return state }
        // Each calendar and message once per pass, at most maxUpgradeRequests, in an order
        // shuffled each pass so no fixed order can starve a branch; a proof grown past what the core accepts is not kept.
        var seen = Set<String>()
        let asks = pending.filter { Self.upgradeCalendars.contains($0.uri.trimmingSuffix("/")) }
            .filter { seen.insert($0.uri.trimmingSuffix("/") + "/timestamp/" + $0.msgHex).inserted }
            .shuffled().prefix(Self.maxUpgradeRequests)
        for item in asks {
            guard let url = URL(string: item.uri.trimmingSuffix("/") + "/timestamp/" + item.msgHex),
                  let answer = await Self.fetch(Self.request(url)) else { continue }
            if let up = try? await Engine.shared.otsUpgrade(proof: proof, msgHex: item.msgHex, replyHex: answer.hex), up.changed,
               Self.fits(up.proof) {
                proof = up.proof
            }
        }
        var next = state
        next.proof = proof
        next.heights = (try? await Engine.shared.otsHeights(proof: proof)) ?? state.heights
        next.lastChecked = Date()
        return next
    }
}

extension Data {
    init(hexString: String) {
        var bytes = [UInt8]()
        bytes.reserveCapacity(hexString.count / 2)
        var index = hexString.startIndex
        while index < hexString.endIndex, let next = hexString.index(index, offsetBy: 2, limitedBy: hexString.endIndex) {
            if let b = UInt8(hexString[index..<next], radix: 16) { bytes.append(b) }
            index = next
        }
        self.init(bytes)
    }
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

extension String {
    func trimmingSuffix(_ suffix: String) -> String { hasSuffix(suffix) ? String(dropLast(suffix.count)) : self }
}
