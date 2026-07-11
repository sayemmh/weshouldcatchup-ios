import SwiftUI

// MARK: - AcceptInviteView

struct AcceptInviteView: View {

    /// The catch-up ID from the deep link.
    let catchupId: String

    /// The name of the person who sent the invite.
    let inviterName: String

    /// Called when the invite is accepted and the user should navigate to the main screen.
    var onAccepted: () -> Void

    /// Called when the user declines the invite.
    var onDeclined: () -> Void

    // MARK: - State

    @State private var isAccepting: Bool = false
    @State private var showSuccess: Bool = false
    @State private var successAppeared: Bool = false
    @State private var errorMessage: String?
    @State private var resolvedInviterName: String?

    private let api = APIService.shared

    /// The best name we have for the inviter: server-resolved, else what the caller passed.
    private var displayInviterName: String {
        resolvedInviterName ?? inviterName
    }

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            if showSuccess {
                successContent
            } else {
                inviteContent
            }
        }
        .task {
            if let info = try? await api.fetchInviteInfo(catchupId: catchupId) {
                resolvedInviterName = info.inviterName
            }
        }
    }

    // MARK: - Invite Content

    private var inviteContent: some View {
        VStack(spacing: Space.xxxl) {
            Spacer()

            // MARK: - Header
            SheetHeader(
                icon: "person.crop.circle.badge.plus",
                title: "\(displayInviterName) wants to catch up with you",
                subtitle: "whenever you're both free"
            )

            Spacer()

            // MARK: - Error
            if let errorMessage = errorMessage {
                Banner(style: .error, text: errorMessage)
            }

            // MARK: - Action Buttons
            VStack(spacing: Space.md) {
                PrimaryButton(title: isAccepting ? "Joining…" : "I'm down", isLoading: isAccepting) {
                    Task { await acceptInvite() }
                }
                TextButton(title: "Nah") { onDeclined() }
            }
            .padding(.bottom, Space.xxxl)
        }
        .padding(.horizontal, Space.xxl)
    }

    // MARK: - Success Content

    private var successContent: some View {
        VStack(spacing: Space.xxl) {
            Spacer()

            ZStack {
                Circle().fill(Palette.accent.opacity(0.10)).frame(width: 88, height: 88)
                Image(systemName: "checkmark")
                    .font(.system(size: 40, weight: .medium))
                    .foregroundColor(Palette.accent)
            }
            .scaleEffect(successAppeared ? 1 : 0.6)
            .opacity(successAppeared ? 1 : 0)

            Text("You're in each other's queues")
                .font(Typography.titleSmall)
                .foregroundColor(Palette.ink)
                .multilineTextAlignment(.center)

            Text("Next time you're both around, your phones will find each other.")
                .font(Typography.body)
                .foregroundColor(Palette.inkSecondary)
                .multilineTextAlignment(.center)

            Spacer()
        }
        .padding(.horizontal, Space.xxl)
        .onAppear {
            Haptics.success()
            withAnimation(Motion.spring) { successAppeared = true }
        }
        .task {
            // Navigate to main after a brief delay.
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            onAccepted()
        }
    }

    // MARK: - Actions

    @MainActor
    private func acceptInvite() async {
        isAccepting = true
        errorMessage = nil
        do {
            _ = try await api.acceptCatchup(catchupId: catchupId)
            withAnimation {
                showSuccess = true
            }
        } catch {
            errorMessage = error.localizedDescription
        }
        isAccepting = false
    }
}

// MARK: - Preview

#Preview {
    AcceptInviteView(
        catchupId: "preview-catchup-1",
        inviterName: "Jordan",
        onAccepted: { print("Accepted and navigating") },
        onDeclined: { print("Declined") }
    )
}
