import Observation
import UIKit
import UserNotifications
import WSCUCore

/// Whether we may notify, and asking once at the right moment. The app works either way.
@MainActor @Observable final class Notifications {
    enum Permission { case unknown, notAsked, allowed, denied }
    private(set) var permission: Permission = .unknown
    @ObservationIgnored private let isDemo: Bool

    init(isDemo: Bool) {
        self.isDemo = isDemo
        if isDemo { permission = .notAsked }
    }

    func refresh() async {
        guard !isDemo else { return }
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: permission = .notAsked
        case .denied: permission = .denied
        default: permission = .allowed
        }
    }

    func ask() async {
        guard !isDemo else { permission = .allowed; return }
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        await refresh()
    }

    func openSettings() {
        guard let url = URL(string: UIApplication.openNotificationSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    /// Buttons on notifications. Names match the backend's categories.
    nonisolated static func registerButtons() {
        func button(_ action: PushEvent.Action, _ title: String, opensApp: Bool = false) -> UNNotificationAction {
            UNNotificationAction(identifier: action.rawValue, title: title, options: opensApp ? [.foreground] : [])
        }
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(
                identifier: "OFFER", actions: [button(.talk, "Talk", opensApp: true), button(.notNow, "Not now")],
                intentIdentifiers: [], options: []),
            UNNotificationCategory(
                identifier: "CHECK_IN", actions: [button(.extend, "30 more minutes"), button(.stop, "Stop")],
                intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: "CALL", actions: [button(.talk, "Talk", opensApp: true)], intentIdentifiers: [], options: []),
        ])
    }

    nonisolated static func removeDelivered(offerId: String) async {
        let center = UNUserNotificationCenter.current()
        let old = await center.deliveredNotifications().filter { $0.request.content.userInfo["offerId"] as? String == offerId }
        center.removeDeliveredNotifications(withIdentifiers: old.map(\.request.identifier))
    }
}
