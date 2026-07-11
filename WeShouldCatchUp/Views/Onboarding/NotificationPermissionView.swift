import SwiftUI
import UserNotifications

struct NotificationPermissionView: View {

    var onPermissionGranted: () -> Void

    @State private var permissionDenied: Bool = false

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            VStack(spacing: Space.xxxl) {
                Spacer()

                SheetHeader(
                    icon: "bell.badge.fill",
                    title: "Turn on notifications",
                    subtitle: "Get notified when a friend is free to catch up. You can change this anytime in Settings."
                )

                Spacer()

                VStack(spacing: Space.md) {
                    PrimaryButton(title: "Enable Notifications") {
                        requestNotificationPermission()
                    }

                    TextButton(title: "Not now") {
                        onPermissionGranted()
                    }
                    .padding(.vertical, Space.sm)
                }
            }
            .padding(.horizontal, Space.xxl)
            .padding(.vertical, Space.xxxl)
        }
    }

    private func requestNotificationPermission() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            DispatchQueue.main.async {
                if granted {
                    UIApplication.shared.registerForRemoteNotifications()
                }
                onPermissionGranted()
            }
        }
    }
}

#Preview {
    NotificationPermissionView {
        print("Continuing")
    }
}
