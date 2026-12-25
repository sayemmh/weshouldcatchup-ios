import SwiftUI
import WSCUCore

/// Shows one thing at a time. What matters most right now wins: a call, then its ending, then
/// an offer, then everything else.
struct RootView: View {
    @Environment(AppStore.self) private var store
    @Environment(SignIn.self) private var signIn
    @Environment(Router.self) private var router
    @Environment(Notifications.self) private var notifications
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private enum Screen: Hashable {
        case starting, intro, unreachable, name, setup, home, around, offer(String), call, ended(String)
    }

    private var screen: Screen {
        if store.call != nil { return .call }
        switch store.phase {
        case .starting: return .starting
        case .signedOut: return .intro
        case .unreachable: return .unreachable
        case .needsName: return .name
        case .ready: break
        }
        if let ended = store.ended { return .ended(ended.id) }
        if let offer = store.offer { return .offer(offer.id) }
        if !store.isSetupDone { return .setup }
        return store.around == nil ? .home : .around
    }

    var body: some View {
        @Bindable var router = router
        ZStack {
            Palette.page.ignoresSafeArea()
            current
                .id(screen)
                .transition(.opacity)
            NoticeBar()
        }
        .animation(reduceMotion ? nil : .smooth(duration: 0.35), value: screen)
        .tint(Palette.ink)
        .preferredColorScheme(screen == .around || screen == .call ? .dark : nil)
        .sheet(item: $router.sheet) { sheet in
            Group {
                switch sheet {
                case .friends: FriendsView()
                case .invite: InviteView()
                case .settings: SettingsView()
                }
            }
            .overlay { NoticeBar() }
            .presentationBackground(Palette.page)
            .tint(Palette.ink)
        }
        .sheet(item: pendingInvite) { invite in
            AcceptInviteView(invite: invite)
                .presentationDetents([.medium, .large])
                .presentationBackground(Palette.page)
        }
        .onChange(of: screen) { _, next in
            // Nothing should cover a friend.
            switch next {
            case .call, .offer, .ended: router.sheet = nil
            default: break
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await notifications.refresh()
            await store.keepFresh()
        }
        .onOpenURL(perform: open)
        // The name itself, not Apple's constant: some builds made with Xcode 26 couldn't find that on iOS 18.
        .onContinueUserActivity("NSUserActivityTypeBrowsingWeb") { activity in
            if let url = activity.webpageURL { open(url) }
        }
    }

    @ViewBuilder private var current: some View {
        switch screen {
        case .starting: StartingView()
        case .intro: SignUpFlow()
        case .unreachable: UnreachableView()
        case .name: NameView()
        case .setup: SetupFlow()
        case .home: HomeView()
        case .around: AroundView().environment(\.colorScheme, .dark)
        case .offer: if let offer = store.offer { OfferView(offer: offer) }
        case .call: CallView().environment(\.colorScheme, .dark)
        case .ended: if let ended = store.ended { EndedView(ended: ended) }
        }
    }

    /// Held back while something more important is on screen.
    private var pendingInvite: Binding<AppStore.PendingInvite?> {
        let canShow = store.call == nil && store.offer == nil && router.sheet == nil
        return Binding(
            get: { canShow ? store.pendingInvite : nil },
            // Swiping it away means not now. Being pushed aside by a call doesn't.
            set: { if $0 == nil, canShow, store.pendingInvite != nil { Task { await store.answerInvite(yes: false) } } })
    }

    private func open(_ url: URL) {
        if SignIn.handles(url) { return }
        if let token = InviteURL.token(from: url) { Task { await store.openInvite(token: token) } }
    }
}

private struct StartingView: View {
    var body: some View {
        Cup().frame(width: 180, height: 180).accessibilityElement().accessibilityLabel("Starting")
    }
}

private struct UnreachableView: View {
    @Environment(AppStore.self) private var store
    @State private var isTrying = false

    var body: some View {
        Page(alignment: .center) {
            VStack(spacing: 16) {
                Cup(isFull: false).frame(width: 200, height: 200)
                Text("Can't connect").type(.title)
                Text("Check your internet connection and try again.").type(.body).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.center)
        } actions: {
            Button("Try again") {
                Task {
                    isTrying = true
                    await store.load()
                    isTrying = false
                }
            }
            .buttonStyle(MainButton(isWorking: isTrying))
            .disabled(isTrying)
        }
    }
}
