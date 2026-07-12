#if DEBUG
import Foundation

/// Screenshot/demo scaffolding — DEBUG only, compiled out of release builds.
/// Activate by launching with `-screenshot <scenario>` on a simulator so we can
/// capture App Store screenshots with realistic, lived-in data instead of empty
/// states. Scenarios: welcome1, welcome3, home, around, ping.
enum Demo {
    static let active: Bool = ProcessInfo.processInfo.arguments.contains("-screenshot")

    static let scenario: String = {
        let a = ProcessInfo.processInfo.arguments
        if let i = a.firstIndex(of: "-screenshot"), i + 1 < a.count { return a[i + 1] }
        return ""
    }()

    private static func iso(_ secondsAgo: TimeInterval) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(-secondsAgo))
    }

    /// A realistic home queue: a few people to catch up with, one pending invite,
    /// and a couple already caught up (one wanting to catch up again).
    static var sampleQueue: [QueueItem] {
        [
            QueueItem(catchupId: "d1", otherUser: .init(name: "Maya Chen", userId: "u1"),
                      lastCallAt: iso(9 * 86400), callCount: 6, status: "active",
                      caughtUp: false, recatchState: .idle),
            QueueItem(catchupId: "d2", otherUser: .init(name: "Marcus Lee", userId: "u2"),
                      lastCallAt: iso(24 * 86400), callCount: 3, status: "active",
                      caughtUp: false, recatchState: .idle),
            QueueItem(catchupId: "d3", otherUser: .init(name: "Priya Patel", userId: "u3"),
                      lastCallAt: iso(61 * 86400), callCount: 2, status: "active",
                      caughtUp: false, recatchState: .idle),
            QueueItem(catchupId: "d4", otherUser: .init(name: "Sam Rivera", userId: ""),
                      lastCallAt: nil, callCount: 0, status: "pending",
                      caughtUp: false, recatchState: .idle),
            QueueItem(catchupId: "d5", otherUser: .init(name: "Dad", userId: "u5"),
                      lastCallAt: iso(2 * 86400), callCount: 12, status: "active",
                      caughtUp: true, recatchState: .idle),
            QueueItem(catchupId: "d6", otherUser: .init(name: "Jordan Blake", userId: "u6"),
                      lastCallAt: iso(5 * 86400), callCount: 4, status: "active",
                      caughtUp: true, recatchState: .incoming),
        ]
    }
}
#endif
