import SwiftUI

@main
struct WSCUApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(Services.shared.store)
                .environment(Services.shared.signIn)
                .environment(Services.shared.router)
                .environment(Services.shared.notifications)
        }
    }
}
