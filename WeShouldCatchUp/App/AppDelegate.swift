import FirebaseAuth
import FirebaseCore
import FirebaseMessaging
import UIKit
import UserNotifications
import WSCUCore

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate, MessagingDelegate {

    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let isDemo = LaunchOptions.current.isDemo
        if !isDemo {
            FirebaseApp.configure()
            Messaging.messaging().delegate = self
        }
        UNUserNotificationCenter.current().delegate = self
        Notifications.registerButtons()
        Services.shared.signIn.start()
        // Silent updates and phone sign-in need this even when notifications are off.
        if !isDemo { application.registerForRemoteNotifications() }
        return true
    }

    // MARK: Device tokens

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        guard !LaunchOptions.current.isDemo else { return }
        Auth.auth().setAPNSToken(token, type: .unknown)
        Messaging.messaging().apnsToken = token
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        print("No push token: \(error.localizedDescription)")
    }

    func messaging(_ messaging: Messaging, didReceiveRegistrationToken token: String?) {
        guard let token else { return }
        Task { @MainActor in await Services.shared.store.gotDeviceToken(token) }
    }

    // MARK: Silent updates

    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        if !LaunchOptions.current.isDemo, Auth.auth().canHandleNotification(userInfo) { return .noData }
        guard let event = PushEvent(userInfo: userInfo) else { return .noData }
        if case .offerClosed(let offerId) = event { await Notifications.removeDelivered(offerId: offerId) }
        await Services.shared.store.handle(event)
        return .newData
    }

    // MARK: Notifications

    /// While the app is open the screen itself changes, so only news about friends needs a banner.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        guard let event = PushEvent(userInfo: notification.request.content.userInfo) else { return [.banner, .sound] }
        await Services.shared.store.handle(event)
        return event == .friendsChanged ? [.banner] : []
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let event = PushEvent(userInfo: response.notification.request.content.userInfo) else { return }
        await Services.shared.open(event, action: PushEvent.Action(rawValue: response.actionIdentifier))
    }
}

extension Services {
    /// Someone tapped a notification or one of its buttons.
    func open(_ event: PushEvent, action: PushEvent.Action?) async {
        switch (event, action) {
        case (.offer(let offerId, _), .notNow):
            await store.decline(offerId: offerId)
        case (.offer(let offerId, let friend), _):
            router.sheet = nil
            await store.accept(offerId: offerId, friend: friend)
        case (.checkIn, .extend):
            await store.stayLonger()
        case (.checkIn, .stop):
            await store.stopAround()
        case (.friendsChanged, _):
            router.sheet = .friends
            await store.handle(event)
        default:
            await store.handle(event)
        }
    }
}

extension PushEvent {
    init?(userInfo: [AnyHashable: Any]) {
        var payload: [String: String] = [:]
        for case let (key as String, value as String) in userInfo { payload[key] = value }
        self.init(payload: payload)
    }
}
