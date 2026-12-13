import LocalAuthentication
import SwiftUI

/// The Q-Proof key: the code people send protection to, the backup, and the few settings there are.
struct KeyView: View {
    @Environment(AppModel.self) private var model
    @State private var words: [String]?
    @State private var backup: URL?
    @State private var restoring = false
    @State private var message: String?
    @State private var error: String?

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let id = model.identity {
                        GlassCard(glow: true) {
                            VStack(spacing: 14) {
                                Text("Your key code").font(.headline).frame(maxWidth: .infinity, alignment: .leading)
                                QRCode(text: id.keyId).frame(maxWidth: 220)
                                Text(id.keyId.middleShortened(12)).font(QP.mono(13)).foregroundStyle(QP.secondary).textSelection(.enabled)
                                Text("Someone passing protection on to you needs this code. It's safe to share.")
                                    .font(.footnote).foregroundStyle(QP.tertiary).multilineTextAlignment(.center)
                                ShareLink(item: id.keyId) {
                                    Label("Share key code", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 30)
                                }
                                .qpButtonStyle(prominent: false).controlSize(.large)
                            }
                        }
                    }

                    section("Backup") {
                        Text("Receipts live only on this phone. A backup file holds this network's coins, encrypted with your key, so your 24 key words open it on a new phone.")
                            .font(.subheadline).foregroundStyle(QP.secondary)
                        if let backup {
                            ShareLink(item: backup) {
                                Label("Save backup file", systemImage: "externaldrive.badge.checkmark").frame(maxWidth: .infinity, minHeight: 30)
                            }
                            .qpButtonStyle(prominent: true).tint(QP.green.opacity(0.85)).controlSize(.large)
                        } else {
                            QPButton("Make backup", systemImage: "externaldrive") {
                                do { backup = try await model.backupFile() } catch { self.error = error.localizedDescription }
                            }
                        }
                        QPButton("Open a backup", systemImage: "tray.and.arrow.down", prominent: false) { restoring = true }
                    }

                    section("Key words") {
                        if let words {
                            Text(words.enumerated().map { "\($0.offset + 1). \($0.element)" }.joined(separator: "   "))
                                .font(QP.mono(14)).foregroundStyle(QP.text)
                            QPButton("Hide", prominent: false) { withAnimation { self.words = nil } }
                        } else {
                            QPButton("Show key words", systemImage: "faceid", prominent: false) { await reveal() }
                        }
                    }

                    section("Network") {
                        Picker("Network", selection: Binding(get: { model.network }, set: { n in Task { await model.switchNetwork(n); backup = nil } })) {
                            ForEach(BitcoinNetwork.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        Text(model.network.isTest
                             ? "Test coins are free, so a mistake costs nothing. Each network keeps its own coins."
                             : "Real bitcoin. The app checks main-network timestamps against block headers it verifies itself.")
                            .font(.footnote).foregroundStyle(model.network.isTest ? QP.tertiary : QP.amber)
                    }

                    section("Chain server") {
                        TextField(model.network.defaultServer.absoluteString, text: $model.chainServerText)
                            .font(QP.mono(14)).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        Text("Where Q-Proof reads transactions. A public server learns which addresses you look up; use your own for privacy.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }

                    section("Registry") {
                        Toggle("Publish fingerprints", isOn: $model.settings.publishFingerprints).disabled(true)
                        Text("Sends only a 32-byte fingerprint of each receipt to the Q-Proof registry, as a second witness. Off until the registry is live.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }

                    if let message { Notice(kind: .info, text: message) }
                    if let error { Notice(kind: .error, text: error) }
                }
                .padding(20)
                .padding(.bottom, 80)
                .animation(QP.spring, value: words)
            }
            .qpScreen()
            .navigationTitle("Key")
            .fileImporter(isPresented: $restoring, allowedContentTypes: [.data, .item]) { result in
                guard case .success(let url) = result else { return }
                Task {
                    do {
                        let n = try await model.restoreBackup(url)
                        message = n == 0 ? "Nothing new in that backup." : "Restored \(n) coin\(n == 1 ? "" : "s")."
                    } catch {
                        self.error = error.localizedDescription
                    }
                }
            }
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 12) {
                Text(title).font(.headline)
                content()
            }
        }
    }

    private func reveal() async {
        let context = LAContext()
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Show your Q-Proof key words") else { return }
            words = try await model.keyWords()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
