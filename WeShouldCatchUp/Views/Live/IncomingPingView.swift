import SwiftUI

// MARK: - IncomingPingView

struct IncomingPingView: View {

    /// The name of the person who is free to catch up.
    let callerName: String

    /// The catchup ID for accepting the ping.
    let catchupId: String

    /// The call ID for accepting the ping.
    let callId: String

    /// Called when the user taps "Join".
    var onAccept: () -> Void

    /// Called when the user taps "Not now" or the countdown expires.
    var onDecline: () -> Void

    // MARK: - State

    /// Matches the server's rotation window (PING_WAIT_MS) so the countdown
    /// reflects how long the caller actually waits before moving on.
    private static let pingWindowSeconds = 20

    @State private var secondsRemaining: Int = IncomingPingView.pingWindowSeconds
    @State private var timerActive: Bool = true

    /// Countdown progress from 1.0 (full) to 0.0 (expired).
    private var countdownProgress: Double {
        Double(secondsRemaining) / Double(IncomingPingView.pingWindowSeconds)
    }

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            VStack(spacing: 32) {
                Spacer()

                // MARK: - Caller Info
                callerSection

                // MARK: - Countdown Ring
                countdownRing

                Spacer()

                // MARK: - Action Buttons
                actionButtons
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 32)
        }
        .onAppear {
            // A friend being around is good news.
            Haptics.success()
        }
        .task {
            await startCountdown()
        }
    }

    // MARK: - Caller Section

    private var callerSection: some View {
        VStack(spacing: 16) {
            AvatarView(name: callerName, size: 80)

            VStack(spacing: 4) {
                Text(callerName)
                    .font(Typography.display)
                    .foregroundColor(Palette.ink)

                Text("is free to catch up")
                    .font(Typography.body)
                    .foregroundColor(Palette.inkSecondary)
            }
            .multilineTextAlignment(.center)
        }
    }

    // MARK: - Countdown Ring

    private var countdownRing: some View {
        ZStack {
            // Background ring
            Circle()
                .stroke(Palette.hairline, lineWidth: 4)
                .frame(width: 72, height: 72)

            // Progress ring
            Circle()
                .trim(from: 0, to: countdownProgress)
                .stroke(
                    countdownProgress > 0.3 ? Palette.accent : Palette.destructive,
                    style: StrokeStyle(lineWidth: 4, lineCap: .round)
                )
                .frame(width: 72, height: 72)
                .rotationEffect(.degrees(-90))
                .animation(.linear(duration: 1), value: secondsRemaining)

            // Timer text — system font kept: Typography has no monospaced-digit
            // numeric token, and the countdown must not jitter as digits change.
            Text("\(secondsRemaining)s")
                .font(.title2.monospacedDigit())
                .fontWeight(.medium)
                .foregroundColor(countdownProgress > 0.3 ? Palette.ink : Palette.destructive)
        }
    }

    // MARK: - Action Buttons

    private var actionButtons: some View {
        VStack(spacing: 14) {
            PrimaryButton(title: "Join") {
                timerActive = false
                onAccept()
            }

            // Guilt-free decline — lowest possible emphasis.
            TextButton(title: "Not now") {
                timerActive = false
                onDecline()
            }
            .padding(.vertical, 10)
        }
        .padding(.bottom, 16)
    }

    // MARK: - Countdown Timer

    private func startCountdown() async {
        while timerActive && secondsRemaining > 0 {
            try? await Task.sleep(nanoseconds: 1_000_000_000) // 1 second
            if timerActive {
                secondsRemaining -= 1
            }
        }

        // If countdown reaches zero, auto-decline.
        if secondsRemaining <= 0 && timerActive {
            timerActive = false
            onDecline()
        }
    }
}

// MARK: - Preview

#Preview {
    IncomingPingView(
        callerName: "Jordan",
        catchupId: "preview-catchup-1",
        callId: "preview-call-1",
        onAccept: { print("Accepted") },
        onDecline: { print("Declined") }
    )
}
