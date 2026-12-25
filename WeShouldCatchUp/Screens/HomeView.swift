import SwiftUI
import WSCUCore

/// One question: how long are you around?
struct HomeView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(Notifications.self) private var notifications
    @State private var dial = TimeDial()
    @State private var hasSetDial = false
    private let phrases = Phrases()

    private var hasFriends: Bool { !store.friendsList.friends.isEmpty }

    var body: some View {
        Page {
            VStack(spacing: 0) {
                TopLine().frame(minHeight: 64)
                Spacer(minLength: 12)
                TimelineView(.everyMinute) { time in
                    TimeDialView(dial: $dial, detail: "until \(phrases.time(time.date + Double(dial.minutes * 60)))")
                }
                .frame(maxWidth: 340)
                Spacer(minLength: 12)
            }
            .padding(.top, 8)
        } actions: {
            if hasFriends || !store.hasLoadedFriends {
                Button("I'm around") { Task { await store.goAround(minutes: dial.minutes) } }
                    .buttonStyle(MainButton(isWorking: store.isChangingAround))
                    .disabled(store.isChangingAround || !store.hasLoadedFriends)
                    .accessibilityHint("Lets a few friends know you've got time to talk")
            } else {
                Button("Invite your first friend") { router.sheet = .invite }.buttonStyle(MainButton())
            }
            BottomLinks().padding(.top, 20)
        }
        .onAppear(perform: setDial)
        .onChange(of: store.user?.lastDurationMinutes) { setDial() }
        .sensoryFeedback(.success, trigger: store.around != nil)
    }

    private func setDial() {
        guard !hasSetDial, let last = store.user?.lastDurationMinutes else { return }
        hasSetDial = true
        dial = TimeDial(minutes: last)
    }
}

/// The most useful single fact: who's around, who's asking, or nothing at all.
private struct TopLine: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(Notifications.self) private var notifications

    private var aroundNow: [Friend] { store.friendsList.friends.filter(\.isAround) }

    var body: some View {
        if let friend = aroundNow.first {
            let others = aroundNow.count - 1
            line(others == 0 ? "\(friend.user.name) is around" : "\(friend.user.name) and \(others) more are around", dot: true) {
                if others == 0 {
                    Button("Talk") { Task { await store.talk(to: friend) } }.accessibilityLabel("Talk to \(friend.user.name)")
                } else {
                    Button("See who") { router.sheet = .friends }
                }
            }
        } else if let request = store.friendsList.requests.first {
            line("\(request.user.name) wants to catch up", dot: true) { Button("Answer") { router.sheet = .friends } }
        } else if store.hasLoadedFriends, store.friendsList.friends.isEmpty {
            Text("We should catch up.").type(.title).frame(maxWidth: .infinity, alignment: .leading)
        } else if notifications.permission == .denied {
            line("Notifications are off", dot: false) { Button("Turn on") { notifications.openSettings() } }
        }
    }

    private func line<Action: View>(_ text: String, dot: Bool, @ViewBuilder action: () -> Action) -> some View {
        HStack(spacing: 12) {
            if dot { Circle().fill(Palette.accent).frame(width: 12, height: 12).accessibilityHidden(true) }
            Text(text).type(.row).frame(maxWidth: .infinity, alignment: .leading)
            action().buttonStyle(PlainButton()).underline()
        }
    }
}

private struct BottomLinks: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    private var friendsLabel: String {
        let count = store.friendsList.friends.count
        return count == 0 ? "Friends" : (count == 1 ? "1 friend" : "\(count) friends")
    }

    var body: some View {
        VStack(spacing: 6) {
            Rectangle().fill(Palette.line).frame(height: 1)
            ViewThatFits(in: .horizontal) {
                HStack { friends; Spacer(); invite; Spacer(); settings }
                VStack(alignment: .leading) { friends; invite; settings }.frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(PlainButton())
        }
    }

    private var friends: some View { Button(friendsLabel) { router.sheet = .friends }.accessibilityIdentifier("friends") }
    private var invite: some View { Button("Invite") { router.sheet = .invite } }
    private var settings: some View { Button("Settings") { router.sheet = .settings } }
}
