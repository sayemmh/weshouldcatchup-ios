import ActivityKit
import Foundation
import WSCUCore

/// Keeps the Lock Screen status matching the store. The backend also updates it by push, so it
/// stays right while the app is closed.
@MainActor final class AroundStatusDisplay: StatusDisplay {
    private var activity: Activity<AroundAttributes>?
    private var tokenTask: Task<Void, Never>?
    private var shown: AroundStatus?
    private var hasAdopted = false

    func show(_ status: AroundStatus?) {
        adoptExisting()
        guard let status else {
            shown = nil
            tokenTask?.cancel()
            tokenTask = nil
            activity = nil
            let running = Activity<AroundAttributes>.activities
            Task { for activity in running { await activity.end(nil, dismissalPolicy: .immediate) } }
            return
        }
        guard status != shown else { return }
        shown = status
        let content = ActivityContent(state: status, staleDate: status.phase == .talking ? nil : status.endDate)
        if let activity, activity.activityState == .active || activity.activityState == .stale {
            Task { await activity.update(content) }
        } else {
            start(content)
        }
    }

    /// After a relaunch the status may still be up from before.
    private func adoptExisting() {
        guard !hasAdopted else { return }
        hasAdopted = true
        guard let existing = Activity<AroundAttributes>.activities.first else { return }
        activity = existing
        watchToken(of: existing)
    }

    private func start(_ content: ActivityContent<AroundStatus>) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let attributes = AroundAttributes(startedAt: .now)
        // Only works while the app is open. If it can't start now, being around still works.
        guard let started = (try? Activity.request(attributes: attributes, content: content, pushType: .token))
            ?? (try? Activity.request(attributes: attributes, content: content, pushType: nil)) else { return }
        activity = started
        watchToken(of: started)
    }

    private func watchToken(of activity: Activity<AroundAttributes>) {
        tokenTask?.cancel()
        tokenTask = Task {
            for await token in activity.pushTokenUpdates {
                let hex = token.map { String(format: "%02x", $0) }.joined()
                await Services.shared.store.gotActivityToken(hex)
            }
        }
    }
}
