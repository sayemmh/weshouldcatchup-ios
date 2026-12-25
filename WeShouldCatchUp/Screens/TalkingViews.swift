import SwiftUI
import UIKit
import WSCUCore

/// A friend is around right now.
struct OfferView: View {
    @Environment(AppStore.self) private var store
    var offer: IncomingOffer
    private let phrases = Phrases()

    private var detail: String {
        let last = phrases.lastTalkLine(store.friend(for: offer.from)?.lastTalkedAt, now: store.now)
        guard let until = offer.aroundUntil else { return last + "." }
        let minutes = max(1, Int(until.timeIntervalSince(store.now) / 60))
        return "For the next \(phrases.spokenDuration(minutes: minutes)). \(last)."
    }

    var body: some View {
        Page(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 12) {
                Cup().frame(maxWidth: 318, maxHeight: 318).aspectRatio(1, contentMode: .fit).frame(maxWidth: .infinity)
                Spacer(minLength: 24)
                Text("\(offer.from.name)'s around").type(.offer).minimumScaleFactor(0.6).accessibilityAddTraits(.isHeader)
                Text(detail).type(.body).foregroundStyle(Palette.muted)
            }
            .padding(.vertical, 16)
        } actions: {
            Button("Talk to \(offer.from.name)") { Task { await store.accept(offer) } }.buttonStyle(MainButton())
            Button("Not now") { Task { await store.decline(offer) } }.buttonStyle(PlainButton())
        }
    }
}

/// Talking, or about to be.
struct CallView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    private let phrases = Phrases()

    var body: some View {
        if let call = store.call {
            Page {
                VStack(alignment: .leading, spacing: 18) {
                    Text(call.friend.name)
                        .type(.name).lineLimit(1).minimumScaleFactor(0.35)
                        .accessibilityAddTraits(.isHeader)
                    Text(line(for: call)).type(.body).foregroundStyle(Palette.muted)
                    Spacer(minLength: 24)
                    if case .talking(let since) = call.stage {
                        VoiceBars(isStill: call.isReconnecting).frame(height: 120)
                        TimelineView(.periodic(from: since, by: 1)) { time in
                            Text(phrases.clock(seconds: Int(time.date.timeIntervalSince(since)))).type(.clock).monospacedDigit()
                        }
                    }
                    Spacer(minLength: 24)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 32)
            } actions: {
                switch call.stage {
                case .microphoneOff:
                    Button("Open Settings") { URL(string: UIApplication.openSettingsURLString).map { openURL($0) } }.buttonStyle(MainButton())
                    Button("Leave") { Task { await store.hangUp() } }.buttonStyle(PlainButton())
                case .failed:
                    Button("Try again") { store.retryCall() }.buttonStyle(MainButton())
                    Button("Leave") { Task { await store.hangUp() } }.buttonStyle(PlainButton())
                default:
                    controls(call)
                }
            }
            .sensoryFeedback(.success, trigger: call.isLive)
            .onChange(of: call.isLive, initial: true) { listenForEar() }
            .onChange(of: call.isSpeakerOn) { listenForEar() }
            .onDisappear { UIDevice.current.isProximityMonitoringEnabled = false }
        }
    }

    /// Turns the screen off against your ear.
    private func listenForEar() {
        UIDevice.current.isProximityMonitoringEnabled = store.call.map { $0.isLive && !$0.isSpeakerOn } ?? false
    }

    private func line(for call: AppStore.Call) -> String {
        let name = call.friend.name
        switch call.stage {
        case .connecting: return "Connecting"
        case .waiting: return "Waiting for \(name) to pick up"
        case .talking:
            if call.isReconnecting { return "Bad signal. Holding on" }
            return phrases.lastTalkLine(store.friend(for: call.friend)?.lastTalkedAt, now: store.now)
        case .microphoneOff: return "\(name) can't hear you. Turn on the microphone for WSCU in Settings, then come back."
        case .failed: return "The call didn't connect. Check your signal and try again."
        }
    }

    private func controls(_ call: AppStore.Call) -> some View {
        HStack(alignment: .top) {
            CallButton(symbol: call.isMuted ? "mic.slash" : "mic", label: "Mute", isOn: call.isMuted) { store.toggleMute() }
            Spacer()
            CallButton(symbol: "phone.down.fill", label: "Hang up", isMain: true) { Task { await store.hangUp() } }
            Spacer()
            CallButton(symbol: "speaker.wave.2", label: "Speaker", isOn: call.isSpeakerOn) { store.toggleSpeaker() }
        }
        .padding(.horizontal, 6)
        .padding(.bottom, 12)
    }
}

private struct CallButton: View {
    var symbol: String
    var label: String
    var isOn = false
    var isMain = false
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 9) {
                Image(systemName: symbol)
                    .font(.system(size: 26, weight: .regular))
                    .accessibilityHidden(true)
                    .frame(width: 72, height: 72)
                    .foregroundStyle(isMain ? Palette.onFill : (isOn ? Palette.espresso : Palette.ink))
                    .background(isMain ? Palette.fill : (isOn ? Palette.caramel : .clear), in: .circle)
                    .overlay { if !isMain, !isOn { Circle().strokeBorder(Palette.outline, lineWidth: 1) } }
                Text(label).type(.small).foregroundStyle(Palette.muted)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// Two people's voices, drawn gently. Decoration, so it holds still when motion is reduced.
private struct VoiceBars: View {
    var isStill: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let heights: [Double] = [8, 14, 26, 44, 70, 96, 60, 38, 80, 120, 92, 54, 30, 62, 104, 76, 42, 22, 50, 84, 58, 32, 18, 10]

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: isStill || reduceMotion)) { time in
            Canvas { context, size in
                let count = Self.heights.count
                let gap = (size.width - 4) / Double(count - 1)
                let seconds = time.date.timeIntervalSinceReferenceDate
                for (index, height) in Self.heights.enumerated() {
                    let sway = isStill ? 0.15 : (reduceMotion ? 1 : 0.65 + 0.35 * sin(seconds * 2.2 + Double(index) * 0.7))
                    let tall = max(4, height / 120 * size.height * sway)
                    let bar = CGRect(x: Double(index) * gap, y: (size.height - tall) / 2, width: 4, height: tall)
                    context.fill(Path(roundedRect: bar, cornerRadius: 2), with: .color(Palette.accent))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// How it went, when you'll hear of each other again, and who's next.
struct EndedView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    var ended: AppStore.Ended
    @State private var suggestions: [KnownPerson] = []
    @State private var asked: Set<String> = []
    @State private var isReporting = false
    private let phrases = Phrases()

    private var friend: Friend? { store.friend(for: ended.friend) }

    var body: some View {
        Page {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 20) {
                    Cup(isFull: false, handle: 140).frame(maxWidth: 158, maxHeight: 158)
                    Cup(isFull: false, handle: 38).frame(maxWidth: 158, maxHeight: 158)
                }
                .aspectRatio(2.1, contentMode: .fit)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 24)

                Text(phrases.callTitle(seconds: ended.seconds, name: ended.friend.name))
                    .type(.title).accessibilityAddTraits(.isHeader)
                if let friend { rhythm(friend) }

                Text("Who's next?").type(.row).padding(.top, 28).padding(.bottom, 4)
                ForEach(suggestions.prefix(1)) { person in
                    Row {
                        TitleAndDetail(title: person.name, detail: "Already here", style: .row)
                    } end: {
                        Button(asked.contains(person.id) ? "Asked" : "Ask") {
                            Task { if await store.ask(person) { asked.insert(person.id) } }
                        }
                        .buttonStyle(RowButton())
                        .disabled(asked.contains(person.id))
                    }
                }
                Row {
                    TitleAndDetail(title: "Someone you've been meaning to call", detail: "Send them a link", style: .row)
                } end: {
                    Button("Invite") { store.closeEnded(); router.sheet = .invite }.buttonStyle(RowButton())
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.bottom, 16)
        } actions: {
            Button("Done") { store.closeEnded() }.buttonStyle(MainButton())
        }
        .overlay(alignment: .topTrailing) {
            if let friend {
                Menu {
                    Button("Report \(friend.user.name)", role: .destructive) { isReporting = true }
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 20)).frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("More")
                .padding(.trailing, 16)
                .sheet(isPresented: $isReporting) { ReportView(friend: friend) }
            }
        }
        .task {
            let contacts = Services.shared.contacts
            guard contacts.access == .allowed else { return }
            suggestions = await store.peopleAlreadyHere(names: contacts.hashedNames()) ?? []
        }
    }

    private func rhythm(_ friend: Friend) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(friend.rhythmDays == 0
                ? "You'll hear about each other any time you're both around."
                : "You'll both be back on each other's list \(when(friend.rhythmDays)).")
                .type(.body).foregroundStyle(Palette.muted)
            RhythmMenu(friend: friend) { Text("Change").underline() }
        }
    }

    private func when(_ days: Int) -> String {
        switch days {
        case 7: "in a week"
        case 14: "in 2 weeks"
        case 30: "in a month"
        case 90: "in 3 months"
        default: "in \(days) days"
        }
    }
}

struct RhythmMenu<Label: View>: View {
    @Environment(AppStore.self) private var store
    var friend: Friend
    @ViewBuilder var label: Label
    private let phrases = Phrases()

    var body: some View {
        Menu {
            ForEach(Phrases.rhythmChoices, id: \.self) { days in
                Button { Task { await store.setRhythm(friend, days: days) } } label: {
                    if days == friend.rhythmDays { SwiftUI.Label(phrases.rhythm(days: days), systemImage: "checkmark") }
                    else { Text(phrases.rhythm(days: days)) }
                }
            }
        } label: {
            label.type(.body).foregroundStyle(Palette.ink).frame(minHeight: 44).contentShape(.rect)
        }
        .accessibilityLabel("How often to catch up with \(friend.user.name)")
        .accessibilityValue(phrases.rhythm(days: friend.rhythmDays))
    }
}
