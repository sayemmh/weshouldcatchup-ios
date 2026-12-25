import Foundation
import Observation
import UIKit
import WSCUCore

/// Which sheet is open. Kept apart from the views so a call can close whatever is in the way.
@MainActor @Observable final class Router {
    enum Sheet: String, Identifiable {
        case friends, invite, settings
        var id: String { rawValue }
    }
    var sheet: Sheet?
}

/// Everything that lives as long as the app, built once and wired together here.
@MainActor final class Services {
    static let shared = Services(options: .current)

    let options: LaunchOptions
    let signIn: SignIn
    let store: AppStore
    let router = Router()
    let notifications: Notifications
    let contacts: ContactBook

    private init(options: LaunchOptions) {
        self.options = options
        if options.isDemo {
            var demo = DemoServer.Options()
            demo.hasName = !["intro", "name"].contains(options.demoScreen)
            demo.hasFriends = !["intro", "name", "empty"].contains(options.demoScreen)
            demo.mayaOffers = options.demoScreen == "offer"
            demo.answerAfter = options.isFast ? 6 : 20
            demo.offerGap = options.isFast ? 1 : 15
            let local = MemoryStore(demo.hasName ? ["setupDone": "yes"] : [:])
            signIn = SignIn(provider: DemoSignIn(startsSignedIn: options.demoScreen != "intro"))
            store = AppStore(server: DemoServer(options: demo), voice: DemoVoice(), status: AroundStatusDisplay(), local: local)
            contacts = ContactBook(isDemo: true)
        } else {
            let provider = FirebaseSignIn()
            signIn = SignIn(provider: provider)
            store = AppStore(
                server: HTTPServer(baseURL: Config.backendURL, token: { try await FirebaseSignIn.idToken(refresh: $0) }),
                voice: AgoraVoice(), status: AroundStatusDisplay(), local: DefaultsStore())
            contacts = ContactBook(isDemo: false)
        }
        notifications = Notifications(isDemo: options.isDemo)

        let store = store, router = router
        signIn.onChange = { isSignedIn in
            Task { @MainActor in
                if isSignedIn { await store.signedIn() } else { router.sheet = nil; store.signedOut() }
            }
        }
        AroundActions.perform = { action in
            switch action {
            case .start:
                router.sheet = nil
                await store.goAroundFromOutside()
            case .extend: await store.stayLonger()
            case .stop: await store.stopAround()
            }
        }
    }
}

extension AppStore {
    /// From the Action button, Control Center or Siri: uses the time chosen last.
    func goAroundFromOutside() async {
        for _ in 0..<50 where phase == .starting { try? await Task.sleep(for: .milliseconds(200)) }
        guard phase == .ready, around == nil else { return }
        await goAround(minutes: TimeDial(minutes: user?.lastDurationMinutes ?? 60).minutes)
    }
}

final class DefaultsStore: LocalStore {
    func string(_ key: String) -> String? { UserDefaults.standard.string(forKey: key) }
    func set(_ value: String?, for key: String) { UserDefaults.standard.set(value, forKey: key) }
}
