import SwiftUI
import UIKit

struct InviteView: View {

    @Environment(\.dismiss) private var dismiss

    @State private var friendName: String = ""
    @State private var isCreatingLink: Bool = false
    @State private var pendingCatchupId: String?
    @State private var inviteLink: String?
    @State private var errorMessage: String?
    @State private var showShareSheet: Bool = false
    @State private var wasShared: Bool = false
    @FocusState private var nameFieldFocused: Bool

    private let api = APIService.shared

    var body: some View {
        NavigationStack {
            ZStack {
                Palette.canvas
                    .ignoresSafeArea()

                VStack(spacing: Space.xxxl) {
                    Spacer()

                    SheetHeader(
                        icon: "paperplane",
                        title: "Who do you keep meaning to call?",
                        subtitle: "They'll get a personal invite — when you're both around, we connect you."
                    )

                    TextField("", text: $friendName, prompt: Text("Their first name").foregroundColor(Palette.inkTertiary))
                        .focused($nameFieldFocused)
                        .appTextField(focused: nameFieldFocused)
                        .textInputAutocapitalization(.words)
                        .autocorrectionDisabled(true)

                    inviteButton
                    errorSection

                    Spacer()
                }
                .padding(.horizontal, Space.xxl)
            }
            .navigationTitle("Invite")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    TextButton(title: "Close") {
                        cleanupAndDismiss()
                    }
                }
            }
            .sheet(isPresented: $showShareSheet, onDismiss: {
                // If share sheet closed without the invite being accepted elsewhere,
                // the catchup stays pending — that's fine, invite was shown to the user.
                // But if they never actually shared it, we should clean up.
                // We can't reliably detect if they shared, so we keep it.
                // The real cleanup happens if user taps Close without sharing.
            }) {
                if let link = inviteLink {
                    ActivityViewController(
                        activityItems: [shareMessage(link: link)],
                        onComplete: { completed in
                            if completed {
                                wasShared = true
                            } else if let id = pendingCatchupId, !wasShared {
                                Task {
                                    try? await api.removeCatchup(catchupId: id)
                                    pendingCatchupId = nil
                                }
                            }
                        }
                    )
                }
            }
        }
    }

    private var inviteButton: some View {
        PrimaryButton(
            title: isCreatingLink ? "Creating link…" : "Share Invite Link",
            systemImage: "paperplane.fill",
            isLoading: isCreatingLink,
            isEnabled: !friendName.trimmingCharacters(in: .whitespaces).isEmpty
        ) {
            Task { await createAndShare() }
        }
    }

    @ViewBuilder
    private var errorSection: some View {
        if let errorMessage = errorMessage {
            Banner(style: .error, text: errorMessage)
        }
    }

    @MainActor
    private func createAndShare() async {
        isCreatingLink = true
        errorMessage = nil
        do {
            let response = try await api.createCatchup(invitedName: friendName.trimmingCharacters(in: .whitespaces))
            pendingCatchupId = response.catchupId
            inviteLink = response.inviteLink
            showShareSheet = true
        } catch {
            errorMessage = error.localizedDescription
        }
        isCreatingLink = false
    }

    private func cleanupAndDismiss() {
        if let id = pendingCatchupId, !wasShared {
            Task {
                try? await api.removeCatchup(catchupId: id)
            }
        }
        dismiss()
    }

    private func shareMessage(link: String) -> String {
        let name = friendName.trimmingCharacters(in: .whitespaces)
        return "\(name) — I keep saying we should catch up, so I actually did something about it. When we're both free, this connects us for a real call: \(link)"
    }
}

struct ActivityViewController: UIViewControllerRepresentable {

    let activityItems: [Any]
    var onComplete: ((Bool) -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator(onComplete: onComplete)
    }

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let vc = UIActivityViewController(
            activityItems: activityItems,
            applicationActivities: nil
        )
        vc.completionWithItemsHandler = { _, completed, _, _ in
            context.coordinator.onComplete?(completed)
        }
        return vc
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}

    class Coordinator {
        let onComplete: ((Bool) -> Void)?
        init(onComplete: ((Bool) -> Void)?) {
            self.onComplete = onComplete
        }
    }
}

#Preview {
    InviteView()
}
