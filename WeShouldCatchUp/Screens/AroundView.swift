import SwiftUI
import WSCUCore

/// You're around: time running down, and who has just heard.
struct AroundView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    private let phrases = Phrases()

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { time in
            if let around = store.around {
                Page {
                    VStack(spacing: 24) {
                        HStack {
                            Text("You're around").type(.row).accessibilityAddTraits(.isHeader)
                            Spacer()
                            Button("Friends") { router.sheet = .friends }.buttonStyle(PlainButton())
                        }
                        cup(around, now: time.date)
                        if around.isAsking(at: time.date) {
                            question(around, now: time.date)
                        } else {
                            who(around, now: time.date)
                        }
                    }
                    .padding(.top, 8)
                } actions: {
                    buttons(isAsking: around.isAsking(at: time.date))
                }
            }
        }
    }

    private func cup(_ around: Around, now: Date) -> some View {
        let left = max(0, around.endsAt.timeIntervalSince(now))
        let minutes = Int((left / 60).rounded(.up))
        let isAsking = around.isAsking(at: now)
        return ZStack {
            DialMarks(fraction: TimeDial.fraction(secondsLeft: left))
            Cup(isFull: !isAsking, handle: 128, hasSaucer: false).padding(36)
            if !isAsking {
                VStack(spacing: 2) {
                    Text("\(minutes)")
                        .font(.custom("InterTight-Medium", fixedSize: 54)).tracking(-2)
                        .contentTransition(.numericText(value: Double(minutes)))
                    Text(minutes == 1 ? "minute left" : "minutes left")
                        .font(.custom("InterTight-Regular", size: 16)).foregroundStyle(Palette.onCoffee)
                }
                .foregroundStyle(.white)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge) // The cup doesn't grow, so words in it can't much.
            }
        }
        .frame(width: 296, height: 296)
        .accessibilityElement()
        .accessibilityLabel(isAsking ? "Time's up" : "You're around. \(phrases.spokenDuration(minutes: minutes)) left")
        .accessibilityAddTraits(.updatesFrequently)
    }

    private func question(_ around: Around, now: Date) -> some View {
        let seconds = max(0, Int(around.latestEnd.timeIntervalSince(now)))
        return VStack(spacing: 10) {
            Text("Still around?").type(.title).accessibilityAddTraits(.isHeader)
            Text("If you don't answer, it turns itself off in \(seconds) \(seconds == 1 ? "second" : "seconds").")
                .type(.body).foregroundStyle(Palette.muted).monospacedDigit()
        }
        .multilineTextAlignment(.center)
    }

    private func who(_ around: Around, now: Date) -> some View {
        let open = around.openOffers.filter { $0.closesAt > now }
        return VStack(alignment: .leading, spacing: 22) {
            ForEach(open) { offer in
                VStack(spacing: 11) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(offer.user.name).type(.person)
                        Spacer()
                        Text("\(max(0, Int(now.timeIntervalSince(offer.sentAt)))) sec").type(.small).foregroundStyle(Palette.muted).monospacedDigit()
                    }
                    GeometryReader { space in
                        ZStack(alignment: .leading) {
                            Rectangle().fill(Palette.line)
                            Rectangle().fill(Palette.accent).frame(width: space.size.width * offer.progress(at: now))
                        }
                    }
                    .frame(height: 2)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(offer.user.name) has just heard")
                .transition(.opacity)
            }
            Text(open.isEmpty
                ? "Nobody new to tell right now. Friends can still see you're around, so put your phone away and we'll let you know."
                : "They know you're around. You can put your phone away.")
                .type(.body)
                .foregroundStyle(Palette.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.smooth, value: open.map(\.id))
    }

    private func buttons(isAsking: Bool) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) { stop(isMain: !isAsking); longer(isMain: isAsking) }
            VStack(spacing: 10) { stop(isMain: !isAsking); longer(isMain: isAsking) }
        }
        .disabled(store.isChangingAround)
    }

    @ViewBuilder private func stop(isMain: Bool) -> some View {
        let button = Button("Stop") { Task { await store.stopAround() } }
        if isMain { button.buttonStyle(MainButton()) } else { button.buttonStyle(OutlineButton()) }
    }

    @ViewBuilder private func longer(isMain: Bool) -> some View {
        let button = Button("Add 30 min") { Task { await store.stayLonger() } }.accessibilityLabel("Stay around 30 minutes longer")
        if isMain { button.buttonStyle(MainButton()) } else { button.buttonStyle(OutlineButton()) }
    }
}
