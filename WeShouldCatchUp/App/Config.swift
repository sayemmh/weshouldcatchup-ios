import Foundation

enum Config {
    static let backendURL = URL(string: "https://weshouldcatchup-api-395053466295.us-east1.run.app")!
    /// Must match the backend's AGORA_APP_ID or voice passes are refused. An identifier, not a secret.
    static let agoraAppID = "ea5bfbc0e9184dbea8d5b48b37babfe2"

    static let terms = URL(string: "https://weshouldcatchup.app/terms")!
    static let privacy = URL(string: "https://weshouldcatchup.app/privacy")!
    static let support = URL(string: "https://weshouldcatchup.app/support")!
}

/// How the app was launched. Demo mode needs no account, network or Firebase, and exists only in
/// debug builds, for the simulator and UI tests:
/// `-demo [-demoScreen intro|name|home|empty|offer] [-demoFast]`
struct LaunchOptions {
    var isDemo = false
    var demoScreen = "home"
    var isFast = false

    static let current = LaunchOptions()

    init(arguments: [String] = ProcessInfo.processInfo.arguments) {
        #if DEBUG
        let hasFirebase = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil
        isDemo = arguments.contains("-demo") || !hasFirebase
        isFast = arguments.contains("-demoFast")
        if let index = arguments.firstIndex(of: "-demoScreen"), arguments.indices.contains(index + 1) {
            demoScreen = arguments[index + 1]
        }
        #endif
    }
}
