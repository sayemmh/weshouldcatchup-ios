import ActivityKit
import AppIntents
import Foundation
import WSCUCore

/// The Lock Screen status while you're around.
struct AroundAttributes: ActivityAttributes {
    typealias ContentState = AroundStatus
    var startedAt: Date
}

/// What the status buttons do. The app fills this in at launch; intents marked as Live Activity
/// intents run inside the app, so the widget's copy is never called.
enum AroundActions {
    enum Action: Sendable { case start, extend, stop }
    @MainActor static var perform: ((Action) async -> Void)?
}

struct StayLongerIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stay around 30 minutes longer"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        await AroundActions.perform?(.extend)
        return .result()
    }
}

struct StopAroundIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop being around"
    static let description = IntentDescription("Friends stop hearing that you're around.")

    func perform() async throws -> some IntentResult {
        await AroundActions.perform?(.stop)
        return .result()
    }
}

/// For Control Center, the Lock Screen button, the Action button and Siri. Opens the app, so
/// it's always clear that friends are about to hear.
struct GoAroundIntent: AppIntent {
    static let title: LocalizedStringResource = "I'm around"
    static let description = IntentDescription("Lets a few friends know you've got time to talk.")
    static let openAppWhenRun = true

    func perform() async throws -> some IntentResult {
        await AroundActions.perform?(.start)
        return .result()
    }
}
