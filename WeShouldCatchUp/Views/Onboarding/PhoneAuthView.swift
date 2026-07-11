import SwiftUI

// MARK: - PhoneAuthView

struct PhoneAuthView: View {

    @ObservedObject var viewModel: AuthViewModel

    private enum Field {
        case phone, code
    }

    @FocusState private var focusedField: Field?

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            ScrollView {
                VStack(spacing: Space.xxxl) {
                    SheetHeader(
                        icon: "phone.fill",
                        title: "Let's get you set up",
                        subtitle: "We'll send you a code to verify your number."
                    )
                    if viewModel.isCodeSent {
                        verificationSection
                    } else {
                        phoneInputSection
                    }
                    errorSection
                }
                .padding(.horizontal, Space.xxl)
                .padding(.top, 60)
            }
        }
    }

    // MARK: - Phone Input

    private var phoneInputSection: some View {
        VStack(spacing: Space.xl) {
            TextField("", text: $viewModel.phoneNumber, prompt: Text("Phone number").foregroundColor(Palette.inkTertiary))
                .keyboardType(.phonePad)
                .font(Typography.bodyLarge)
                .focused($focusedField, equals: .phone)
                .appTextField(focused: focusedField == .phone)

            PrimaryButton(
                title: "Send Code",
                isLoading: viewModel.isLoading
            ) {
                Task { await viewModel.sendVerificationCode() }
            }
        }
    }

    // MARK: - Verification Code Input

    private var verificationSection: some View {
        VStack(spacing: Space.xl) {
            Text("Enter the 6-digit code we sent to \(viewModel.phoneNumber)")
                .font(Typography.body)
                .foregroundColor(Palette.inkSecondary)
                .multilineTextAlignment(.center)

            TextField("", text: $viewModel.verificationCode, prompt: Text("000000").foregroundColor(Palette.inkTertiary))
                .keyboardType(.numberPad)
                .multilineTextAlignment(.center)
                .font(Typography.bodyLarge.monospacedDigit())
                .focused($focusedField, equals: .code)
                .appTextField(focused: focusedField == .code)
                .onChange(of: viewModel.verificationCode) { newValue in
                    if newValue.count > 6 {
                        viewModel.verificationCode = String(newValue.prefix(6))
                    }
                }

            PrimaryButton(
                title: "Verify",
                isLoading: viewModel.isLoading
            ) {
                Task { await viewModel.verifyCode() }
            }

            TextButton(title: "Use a different number") {
                viewModel.isCodeSent = false
                viewModel.verificationCode = ""
                viewModel.errorMessage = nil
            }
        }
    }

    // MARK: - Error Section

    @ViewBuilder
    private var errorSection: some View {
        if let errorMessage = viewModel.errorMessage {
            Banner(style: .error, text: errorMessage)
        }
    }
}

// MARK: - Preview

#Preview {
    PhoneAuthView(viewModel: AuthViewModel())
}
