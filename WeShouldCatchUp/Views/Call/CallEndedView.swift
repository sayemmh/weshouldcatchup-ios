import SwiftUI

// MARK: - CallEndedView

struct CallEndedView: View {

    /// The name of the person the user caught up with.
    let otherPersonName: String

    /// Duration of the call in seconds.
    let durationSeconds: Int

    /// Called when the user taps "Nice." or after auto-dismiss.
    var onDismiss: () -> Void

    @State private var appeared = false

    /// Set when the user takes an explicit action (e.g. the invite nudge) so a
    /// pending auto-dismiss doesn't fire a second dismissal behind it.
    @State private var autoDismissCancelled = false

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            VStack(spacing: 28) {
                Spacer()

                // MARK: - Check Icon
                ZStack {
                    Circle()
                        .fill(Palette.accent.opacity(0.10))
                        .frame(width: 88, height: 88)
                    Image(systemName: "checkmark")
                        .font(.system(size: 40, weight: .medium))
                        .foregroundColor(Palette.accent)
                }
                .scaleEffect(appeared ? 1 : 0.6)
                .opacity(appeared ? 1 : 0)

                // MARK: - Summary Text
                VStack(spacing: 8) {
                    Text("You caught up with \(otherPersonName)")
                        .font(Typography.titleSmall)
                        .foregroundColor(Palette.ink)
                        .multilineTextAlignment(.center)

                    Text("for \(formattedDuration)")
                        .font(Typography.bodyLarge)
                        .foregroundColor(Palette.inkSecondary)
                }
                .opacity(appeared ? 1 : 0)

                Spacer()

                // MARK: - Who else? nudge (quiet — the celebration stays the hero)
                VStack(spacing: Space.md) {
                    Text("Who else have you been meaning to catch up with?")
                        .font(Typography.footnote)
                        .foregroundColor(Palette.inkSecondary)
                        .multilineTextAlignment(.center)

                    SecondaryButton(title: "Invite someone", systemImage: "plus") {
                        autoDismissCancelled = true
                        onDismiss()
                        NotificationCenter.default.post(name: .showInvitePrompt, object: nil)
                    }
                }
                .opacity(appeared ? 1 : 0)
                .padding(.bottom, Space.lg)

                PrimaryButton(title: "Nice.") { onDismiss() }
                    .padding(.bottom, 32)
            }
            .padding(.horizontal, Space.xxl)
        }
        .onAppear {
            Haptics.success()
            withAnimation(Motion.spring) { appeared = true }
        }
        .task {
            // Auto-dismiss after 5 seconds unless the user already acted.
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard !Task.isCancelled, !autoDismissCancelled else { return }
            onDismiss()
        }
    }

    // MARK: - Duration Formatting

    /// Formats the duration in a friendly, human-readable way.
    private var formattedDuration: String {
        let minutes = durationSeconds / 60
        let seconds = durationSeconds % 60

        if minutes == 0 {
            return "\(seconds) sec"
        } else if seconds == 0 {
            return "\(minutes) minute\(minutes == 1 ? "" : "s")"
        } else {
            return "\(minutes) min \(seconds) sec"
        }
    }
}

// MARK: - Preview

#Preview("Short call") {
    CallEndedView(
        otherPersonName: "Jordan",
        durationSeconds: 45,
        onDismiss: { print("Dismissed") }
    )
}

#Preview("Long call") {
    CallEndedView(
        otherPersonName: "Alex",
        durationSeconds: 725,
        onDismiss: { print("Dismissed") }
    )
}
