import SwiftUI

/// First run: what Q-Proof does, then a new key (with its 24 words) or a restored one.
struct OnboardingView: View {
    @Environment(AppModel.self) private var model
    @State private var page = 0
    @State private var draft: (seedHex: String, words: [String])?
    @State private var restoring = false
    @State private var error: String?

    private let pages: [(symbol: String, title: String, body: String)] = [
        ("checkmark.shield", "Protect your bitcoin from quantum computers",
         "Q-Proof records, in Bitcoin itself, that a coin was yours before any quantum computer could fake it."),
        ("wallet.bifold", "Works with the wallet you already use",
         "Sparrow, Electrum, Coldcard, BlueWallet, Trezor and more. You sign one short line there; that's all."),
        ("lock.shield", "Never sees your Bitcoin keys",
         "Q-Proof has its own quantum-safe key. Your bitcoin stays where it is, in your wallet."),
    ]

    var body: some View {
        NavigationStack {
            VStack(spacing: 28) {
                TabView(selection: $page) {
                    ForEach(pages.indices, id: \.self) { i in
                        VStack(spacing: 24) {
                            Spacer()
                            Image(systemName: pages[i].symbol)
                                .font(.system(size: 64, weight: .light))
                                .foregroundStyle(QP.green)
                                .shadow(color: QP.green.opacity(0.6), radius: 24)
                                .symbolEffect(.bounce, value: page == i)
                            Text(pages[i].title)
                                .font(.title.bold()).multilineTextAlignment(.center)
                            Text(pages[i].body)
                                .font(.body).foregroundStyle(QP.secondary).multilineTextAlignment(.center)
                            Spacer()
                        }
                        .padding(.horizontal, 32)
                        .tag(i)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))

                StepDots(count: pages.count, current: page)

                VStack(spacing: 12) {
                    if let error { Notice(kind: .error, text: error) }
                    QPButton("Create Q-Proof key", systemImage: "sparkles") {
                        do { draft = try await model.draftKey() } catch { self.error = error.localizedDescription }
                    }
                    QPButton("Restore from key words", prominent: false) { restoring = true }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 12)
            }
            .qpScreen(glow: 0.8 + Double(page) * 0.2)
            .navigationDestination(isPresented: Binding(get: { draft != nil }, set: { if !$0 { draft = nil } })) {
                if let draft { KeyWordsView(seedHex: draft.seedHex, words: draft.words) }
            }
            .navigationDestination(isPresented: $restoring) { RestoreKeyView() }
        }
    }
}

/// A key is stored on this phone but it couldn't be loaded. Retry first; once a Retry has failed, restoring from the
/// key words too. Never a new key.
struct StartFailedView: View {
    @Environment(AppModel.self) private var model
    @State private var restoring = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 20) {
                Text("Q-Proof couldn't start").font(.title.bold())
                Text("Your Q-Proof key is saved on this phone, but it couldn't be loaded. Nothing was deleted.")
                    .foregroundStyle(QP.secondary)
                if let error = model.startError { Notice(kind: .error, text: error) }
                QPButton("Retry", systemImage: "arrow.clockwise") { await model.retryStart() }
                if model.retryFailed {
                    QPButton("Restore from key words", prominent: false) { restoring = true }
                }
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .qpScreen(glow: 0.8)
            .navigationDestination(isPresented: $restoring) { RestoreAfterFailedStartView() }
        }
    }
}

struct RestoreAfterFailedStartView: View {
    @Environment(AppModel.self) private var model
    @State private var words = ""
    @State private var error: String?

    /// Approved text.
    private let warning = "Use this only if Retry keeps failing. Q-Proof replaces the saved key only if it can't be used, and only once your 24 words are accepted."

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Heading(title: "Restore your key", subtitle: "Type your 24 Q-Proof key words, separated by spaces.")
                Notice(kind: .warning, text: warning)
                TextEditor(text: $words)
                    .font(QP.mono(16))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 180)
                    .padding(12)
                    .qpGlass(.regular, in: .rect(cornerRadius: 22))
                if let error { Notice(kind: .error, text: error) }
                QPButton("Restore") {
                    do { try await model.restoreAfterFailedStart(words: words) }
                    catch { withAnimation { self.error = error.localizedDescription } }
                }
            }
            .padding(24)
        }
        .qpScreen()
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The 24 words, then a check of three of them. The key is saved only after the check passes.
struct KeyWordsView: View {
    @Environment(AppModel.self) private var model
    let seedHex: String
    let words: [String]
    @State private var checking = false
    @State private var picks: [Int] = []
    @State private var answers: [String] = ["", "", ""]
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if !checking {
                    Heading(title: "Your key words",
                            subtitle: "Write these 24 words down and keep them safe. They restore your Q-Proof key and open your backups.")
                    Notice(kind: .warning, text: "Never enter your wallet's recovery words in this app. Lose them and your bitcoin may be gone for good; lose the shadow key's words used in this app and you cannot pass its protection on. This app exports encrypted copies of your proofs. Keep your backups safe.")
                    GlassCard(glow: true) {
                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading, spacing: 12) {
                            ForEach(words.indices, id: \.self) { i in
                                HStack(spacing: 8) {
                                    Text("\(i + 1)").font(QP.mono(12)).foregroundStyle(QP.tertiary).frame(width: 22, alignment: .trailing)
                                    Text(words[i]).font(QP.mono(16, weight: .medium))
                                }
                            }
                        }
                    }
                    QPButton("I wrote them down") {
                        // The companion picks the positions (1 to 24) from fresh randomness.
                        let asked = (try? await model.wordsToCheck()) ?? Array(Array(1...24).shuffled().prefix(3))
                        picks = asked.map { $0 - 1 }.filter { words.indices.contains($0) }.sorted()
                        withAnimation(QP.spring) { checking = true }
                    }
                } else {
                    Heading(title: "Check three words", subtitle: "Type them from your paper, not from memory.")
                    ForEach(Array(picks.enumerated()), id: \.offset) { n, index in
                        TextField("Word \(index + 1)", text: $answers[n])
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(QP.mono(18))
                            .padding(16)
                            .qpGlass(.regular, in: .rect(cornerRadius: 18))
                    }
                    if let error { Notice(kind: .error, text: error) }
                    QPButton("Save my key", systemImage: "key.horizontal.fill") {
                        let right = picks.enumerated().allSatisfy { n, index in
                            answers[n].trimmingCharacters(in: .whitespaces).lowercased() == words[index]
                        }
                        guard right else { withAnimation { error = "One of those words doesn't match. Look again at your paper." }; return }
                        do { try await model.adoptKey(seedHex: seedHex) } catch { self.error = error.localizedDescription }
                    }
                }
            }
            .padding(24)
        }
        .qpScreen()
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct RestoreKeyView: View {
    @Environment(AppModel.self) private var model
    @State private var words = ""
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Heading(title: "Restore your key", subtitle: "Type your 24 Q-Proof key words, separated by spaces.")
                TextEditor(text: $words)
                    .font(QP.mono(16))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 180)
                    .padding(12)
                    .qpGlass(.regular, in: .rect(cornerRadius: 22))
                if let error { Notice(kind: .error, text: error) }
                QPButton("Restore") {
                    do { try await model.restoreKey(words: words) } catch { withAnimation { self.error = error.localizedDescription } }
                }
                Text("Then open your backup file from Key → Backup to bring your receipts back.")
                    .font(.footnote).foregroundStyle(QP.secondary)
            }
            .padding(24)
        }
        .qpScreen()
        .navigationBarTitleDisplayMode(.inline)
    }
}
