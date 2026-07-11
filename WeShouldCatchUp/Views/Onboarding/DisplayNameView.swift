import SwiftUI

// MARK: - DisplayNameViewModel

/// ViewModel for the display name onboarding step.
final class DisplayNameViewModel: ObservableObject {

    @Published var displayName: String = ""
    @Published var isSaving: Bool = false
    @Published var errorMessage: String?

    var canSubmit: Bool {
        let trimmed = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && !isSaving
    }

    /// Saves the display name via API and calls the completion handler on success.
    @MainActor
    func save(completion: @escaping () -> Void) async {
        guard canSubmit else { return }
        isSaving = true
        errorMessage = nil

        do {
            try await APIService.shared.updateDisplayName(displayName.trimmingCharacters(in: .whitespacesAndNewlines))
            completion()
        } catch {
            errorMessage = error.localizedDescription
        }

        isSaving = false
    }
}

// MARK: - DisplayNameView

struct DisplayNameView: View {

    @StateObject private var viewModel = DisplayNameViewModel()

    /// Called when the user completes the display name step.
    var onComplete: () -> Void

    @FocusState private var nameFieldFocused: Bool

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            VStack(spacing: Space.xxxl) {
                Spacer()

                // MARK: - Headline
                SheetHeader(
                    icon: "person.crop.circle.fill",
                    title: "What should we call you?",
                    subtitle: "Just your first name is fine"
                )

                // MARK: - Name Input
                nameInputSection

                // MARK: - Error
                errorSection

                Spacer()
                Spacer()

                // MARK: - Submit Button
                submitButton
            }
            .padding(.horizontal, Space.xxl)
            .padding(.vertical, Space.xxxl)
        }
    }

    // MARK: - Name Input

    private var nameInputSection: some View {
        TextField("", text: $viewModel.displayName, prompt: Text("Your first name").foregroundColor(Palette.inkTertiary))
            .font(Typography.titleSmall)
            .multilineTextAlignment(.center)
            .textInputAutocapitalization(.words)
            .autocorrectionDisabled(true)
            .focused($nameFieldFocused)
            .appTextField(focused: nameFieldFocused)
    }

    // MARK: - Error

    @ViewBuilder
    private var errorSection: some View {
        if let errorMessage = viewModel.errorMessage {
            Banner(style: .error, text: errorMessage)
        }
    }

    // MARK: - Submit Button

    private var submitButton: some View {
        PrimaryButton(
            title: "Let's go",
            isLoading: viewModel.isSaving,
            isEnabled: viewModel.canSubmit
        ) {
            Task {
                await viewModel.save {
                    onComplete()
                }
            }
        }
    }
}

// MARK: - Preview

#Preview {
    DisplayNameView {
        print("Onboarding complete")
    }
}
