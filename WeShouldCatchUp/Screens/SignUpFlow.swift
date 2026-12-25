import Accessibility
import SwiftUI
import WSCUCore

/// What it is, how it works, then a phone number.
struct SignUpFlow: View {
    private enum Step: Hashable { case intro, how, phone }
    @State private var step = Step.intro
    @Environment(SignIn.self) private var signIn

    var body: some View {
        ZStack {
            switch step {
            case .intro: IntroView { step = .how }
            case .how: HowItWorksView { step = .phone }
            case .phone: if signIn.sentTo == nil { PhoneView() } else { CodeView() }
            }
        }
        .animation(.smooth(duration: 0.35), value: step)
        .animation(.smooth(duration: 0.35), value: signIn.sentTo)
    }
}

private struct IntroView: View {
    var next: () -> Void

    var body: some View {
        Page(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 16) {
                GeometryReader { space in
                    let width = space.size.width
                    Cup(handle: 140).frame(width: width * 0.78, height: width * 0.78).position(x: width * 0.26, y: width * 0.4)
                    Cup(isFull: false, handle: -35).frame(width: width * 0.68, height: width * 0.68).position(x: width * 0.8, y: width * 0.88)
                }
                .aspectRatio(0.82, contentMode: .fit)
                Spacer(minLength: 0)
                Text("We should catch up. How about now?").type(.hero).accessibilityAddTraits(.isHeader)
                Text("Say how long you're around. A few friends hear about it, and the first to tap is talking to you.")
                    .type(.body).foregroundStyle(Palette.muted)
            }
            .padding(.bottom, 8)
        } actions: {
            Button("Get started", action: next).buttonStyle(MainButton())
        }
    }
}

/// The whole idea in four beats, playing by themselves. With motion reduced, four sentences.
private struct HowItWorksView: View {
    var next: () -> Void
    @State private var beat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    private static let beats = [
        "Say how long you're around.",
        "Friends hear about it one at a time.",
        "The first to tap is talking to you.",
        "Then you're back on each other's list in a month.",
    ]
    private static let names = ["Maya", "Jonah", "Priya"]
    private var isStill: Bool { reduceMotion || voiceOver }

    var body: some View {
        Page {
            if isStill {
                VStack(alignment: .leading, spacing: 20) {
                    Cup().frame(width: 200, height: 200).frame(maxWidth: .infinity)
                    ForEach(Self.beats, id: \.self) { Text($0).type(.person) }
                }
                .padding(.top, 32)
            } else {
                VStack(alignment: .leading, spacing: 28) {
                    scene.frame(height: 440).accessibilityHidden(true)
                    Text(Self.beats[beat]).type(.title)
                        .id(beat)
                        .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: 12)), removal: .opacity))
                        .frame(maxWidth: .infinity, minHeight: 132, alignment: .topLeading)
                }
                .padding(.top, 24)
                .task {
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(beat == 1 ? 3.4 : 2.6))
                        guard !Task.isCancelled else { return }
                        withAnimation(.smooth(duration: 0.7)) { beat = (beat + 1) % Self.beats.count }
                    }
                }
            }
        } actions: {
            Button("Set it up", action: next).buttonStyle(MainButton())
        }
    }

    private var scene: some View {
        ZStack {
            DialMarks(fraction: beat == 0 ? 0.5 : 0.42).frame(width: 300, height: 300).opacity(beat < 2 ? 1 : 0)
                .offset(y: beat == 1 ? -80 : 0).scaleEffect(beat == 1 ? 0.75 : 1)
            Cup(isFull: beat != 3, handle: beat < 2 ? 38 : 140, hasSaucer: beat >= 2)
                .frame(width: beat < 2 ? 230 : 200, height: beat < 2 ? 230 : 200)
                .scaleEffect(beat == 1 ? 0.75 : 1)
                .offset(x: beat < 2 ? 0 : -72, y: beat == 0 ? 0 : (beat == 1 ? -80 : -60))
            Cup(isFull: beat != 3, handle: 38)
                .frame(width: 200, height: 200)
                .offset(x: beat < 2 ? 260 : 72, y: 60)
                .opacity(beat < 2 ? 0 : 1)
            VStack(spacing: 12) {
                ForEach(Array(Self.names.enumerated()), id: \.offset) { index, name in
                    HStack(spacing: 10) {
                        Circle().fill(Palette.accent).frame(width: 12, height: 12)
                        Text(name).type(.person)
                    }
                    .opacity(beat == 1 ? 1 : 0)
                    .animation(.smooth(duration: 0.5).delay(beat == 1 ? 0.5 + Double(index) * 0.7 : 0), value: beat)
                }
            }
            .offset(y: 150)
        }
        .frame(maxWidth: .infinity)
    }
}

private struct PhoneView: View {
    @Environment(SignIn.self) private var signIn
    @State private var region = Locale.current.region?.identifier ?? "US"
    @State private var digits = ""
    @FocusState private var isTyping: Bool

    private var e164: String? { PhoneNumbers.normalize(digits, region: region) }
    private var shown: Binding<String> {
        Binding(
            get: { PhoneNumbers.display(digits, region: region) },
            set: { text in
                let typed = text.filter { $0.isNumber || $0 == "+" }
                // Deleting a bracket or dash should delete the digit before it.
                if text.count < PhoneNumbers.display(digits, region: region).count, typed == digits { digits = String(digits.dropLast()) }
                else { digits = String(typed.prefix(16)) }
            })
    }

    var body: some View {
        Page {
            VStack(alignment: .leading, spacing: 12) {
                Text("What's your number?").type(.title).accessibilityAddTraits(.isHeader)
                Text("It's how friends who already have it can find you. We'll text you a code.")
                    .type(.body).foregroundStyle(Palette.muted)
                Text("Phone number").type(.small).foregroundStyle(Palette.muted).padding(.top, 28)
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    countryMenu
                    TextField("", text: shown, prompt: Text("Your number").foregroundStyle(Palette.muted))
                        .keyboardType(.phonePad)
                        .textContentType(.telephoneNumber)
                        .focused($isTyping)
                        .accessibilityLabel("Phone number")
                        .accessibilityIdentifier("phone")
                }
                .font(.custom("InterTight-Regular", size: 28, relativeTo: .title))
                Rectangle().fill(Palette.ink).frame(height: 2)
                Problem()
            }
            .padding(.top, 48)
        } actions: {
            Text("By continuing you agree to the [Terms](https://weshouldcatchup.app/terms) and [Privacy Policy](https://weshouldcatchup.app/privacy). Be kind: abuse gets people removed.")
                .type(.small).foregroundStyle(Palette.muted).tint(Palette.ink).multilineTextAlignment(.center)
            Button("Text me a code") { if let e164 { Task { await signIn.sendCode(to: e164) } } }
                .buttonStyle(MainButton(isWorking: signIn.isWorking))
                .disabled(e164 == nil || signIn.isWorking)
        }
        .onAppear { isTyping = true }
        .onChange(of: digits) { signIn.problem = nil }
    }

    private var countryMenu: some View {
        Menu {
            Picker("Country", selection: $region) {
                ForEach(countries, id: \.region) { Text("\($0.name) +\($0.code)").tag($0.region) }
            }
        } label: {
            Text("+\(PhoneNumbers.callingCode(for: region) ?? "1")").foregroundStyle(Palette.muted).frame(minHeight: 44)
        }
        .accessibilityLabel("Country code")
    }

    private var countries: [(region: String, name: String, code: String)] {
        PhoneNumbers.regions.compactMap { region in
            guard let code = PhoneNumbers.callingCode(for: region) else { return nil }
            return (region, Locale.current.localizedString(forRegionCode: region) ?? region, code)
        }
        .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
    }
}

private struct CodeView: View {
    @Environment(SignIn.self) private var signIn
    @State private var code = ""
    @State private var canResend = false
    @State private var sends = 0
    @FocusState private var isTyping: Bool

    var body: some View {
        Page {
            VStack(alignment: .leading, spacing: 12) {
                Text("Type the code").type(.title).accessibilityAddTraits(.isHeader)
                Text("We texted it to \(signIn.sentTo ?? "your phone").").type(.body).foregroundStyle(Palette.muted)
                TextField("", text: $code, prompt: Text("6 digits").foregroundStyle(Palette.muted))
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .focused($isTyping)
                    .font(.custom("InterTight-Medium", size: 40, relativeTo: .largeTitle))
                    .monospacedDigit()
                    .accessibilityLabel("Code")
                    .accessibilityIdentifier("code")
                    .padding(.top, 28)
                Rectangle().fill(Palette.ink).frame(height: 2)
                Problem()
                HStack {
                    Button("Change number") { signIn.changeNumber() }
                    Spacer()
                    Button("Send again") {
                        code = ""
                        sends += 1
                        Task { if let number = signIn.sentTo { await signIn.sendCode(to: number) } }
                    }
                    .disabled(!canResend).opacity(canResend ? 1 : 0.4)
                }
                .buttonStyle(PlainButton())
            }
            .padding(.top, 48)
        } actions: {
            Button("Continue", action: submit)
                .buttonStyle(MainButton(isWorking: signIn.isWorking))
                .disabled(code.count != 6 || signIn.isWorking)
        }
        .onAppear { isTyping = true }
        .onChange(of: code) { _, text in
            let digits = String(text.filter(\.isNumber).prefix(6))
            if digits != text { code = digits; return }
            signIn.problem = nil
            if digits.count == 6 { submit() }
        }
        .task(id: sends) {
            canResend = false
            try? await Task.sleep(for: .seconds(20))
            canResend = !Task.isCancelled
        }
    }

    private func submit() { Task { await signIn.confirm(code: code) } }
}

private struct Problem: View {
    @Environment(SignIn.self) private var signIn

    var body: some View {
        if let problem = signIn.problem {
            Label(problem, systemImage: "exclamationmark.circle")
                .type(.small).foregroundStyle(Palette.danger)
                .onAppear { AccessibilityNotification.Announcement(problem).post() }
        }
    }
}

struct NameView: View {
    @Environment(AppStore.self) private var store
    @State private var name = ""
    @State private var isSaving = false
    @FocusState private var isTyping: Bool

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Page {
            VStack(alignment: .leading, spacing: 12) {
                Text("What do friends call you?").type(.title).accessibilityAddTraits(.isHeader)
                Text("They'll see it when you're around.").type(.body).foregroundStyle(Palette.muted)
                TextField("", text: $name, prompt: Text("Your name").foregroundStyle(Palette.muted))
                    .textContentType(.givenName)
                    .textInputAutocapitalization(.words)
                    .submitLabel(.done)
                    .focused($isTyping)
                    .font(.custom("InterTight-Medium", size: 40, relativeTo: .largeTitle))
                    .accessibilityIdentifier("name")
                    .padding(.top, 28)
                    .onSubmit(save)
                Rectangle().fill(Palette.ink).frame(height: 2)
            }
            .padding(.top, 48)
        } actions: {
            Button("Continue", action: save).buttonStyle(MainButton(isWorking: isSaving)).disabled(trimmed.isEmpty || isSaving)
        }
        .onAppear { isTyping = true }
        .onChange(of: name) { if name.count > 40 { name = String(name.prefix(40)) } }
    }

    private func save() {
        guard !trimmed.isEmpty, !isSaving else { return }
        Task {
            isSaving = true
            _ = await store.saveName(trimmed)
            isSaving = false
        }
    }
}

/// After the name: one friend to start with, then notifications. Both can wait.
struct SetupFlow: View {
    private enum Step { case friend, notifications }
    @Environment(AppStore.self) private var store
    @Environment(Notifications.self) private var notifications
    @State private var step = Step.friend
    @State private var waiting: [WaitingInvite] = []

    var body: some View {
        ZStack {
            switch step {
            case .friend: firstFriend
            case .notifications: askForNotifications
            }
        }
        .animation(.smooth(duration: 0.35), value: step)
        .task { waiting = await store.waitingInvites() }
    }

    private var firstFriend: some View {
        Page {
            VStack(alignment: .leading, spacing: 12) {
                Text("Who have you been meaning to call?").type(.title).accessibilityAddTraits(.isHeader)
                Text("Start with one person. They only join your list if they say yes.")
                    .type(.body).foregroundStyle(Palette.muted).padding(.bottom, 12)
                ForEach(waiting) { invite in
                    Row {
                        TitleAndDetail(title: invite.inviter.name, detail: "Already asked to catch up with you", hasDot: true)
                    } end: {
                        Button("Accept") {
                            Task {
                                await store.openInvite(token: invite.token)
                                waiting.removeAll { $0.id == invite.id }
                            }
                        }
                        .buttonStyle(RowButton(isMain: true))
                    }
                }
                InviteChoices()
            }
            .padding(.top, 40)
        } actions: {
            Button(store.friendsList.friends.isEmpty && store.friendsList.invites.isEmpty ? "Later" : "Continue") {
                Task {
                    await notifications.refresh()
                    if notifications.permission == .notAsked { step = .notifications } else { store.finishSetup() }
                }
            }
            .buttonStyle(MainButton())
        }
    }

    private var askForNotifications: some View {
        Page(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 12) {
                Cup().frame(maxWidth: 300, maxHeight: 300).aspectRatio(1, contentMode: .fit).frame(maxWidth: .infinity)
                Spacer(minLength: 24)
                Text("Hear when a friend's around").type(.title).accessibilityAddTraits(.isHeader)
                Text("Four a day at most, and none while a Focus is on. You can change that, or set hours when you never want any.")
                    .type(.body).foregroundStyle(Palette.muted)
            }
            .padding(.vertical, 16)
        } actions: {
            Button("Allow notifications") {
                Task {
                    await notifications.ask()
                    store.finishSetup()
                }
            }
            .buttonStyle(MainButton())
            Button("Not now") { store.finishSetup() }.buttonStyle(PlainButton())
        }
    }
}
