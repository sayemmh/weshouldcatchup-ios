import SwiftUI

struct TermsAgreementView: View {

    var onAccepted: () -> Void

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            VStack(spacing: Space.xxl) {
                Spacer()

                SheetHeader(
                    icon: "checkmark.seal.fill",
                    title: "Before we start",
                    subtitle: "By using We Should Catch Up, you agree to our Terms of Service and Privacy Policy."
                )

                Card(padding: Space.xl) {
                    VStack(alignment: .leading, spacing: Space.md) {
                        bulletPoint("Be respectful. No harassment, threats, or abuse")
                        bulletPoint("No objectionable or inappropriate content")
                        bulletPoint("Violations result in immediate account removal")
                        bulletPoint("Report concerns: support@weshouldcatchup.app")
                    }
                }

                HStack(spacing: Space.lg) {
                    Link(destination: URL(string: "https://weshouldcatchup.app/terms")!) {
                        Text("Terms")
                            .font(Typography.footnote)
                            .foregroundColor(Palette.accent)
                    }
                    Link(destination: URL(string: "https://weshouldcatchup.app/privacy")!) {
                        Text("Privacy")
                            .font(Typography.footnote)
                            .foregroundColor(Palette.accent)
                    }
                }

                Spacer()

                PrimaryButton(title: "I Agree") {
                    onAccepted()
                }
            }
            .padding(.horizontal, Space.xxl)
            .padding(.vertical, Space.xxxl)
        }
    }

    private func bulletPoint(_ text: String) -> some View {
        HStack(alignment: .top, spacing: Space.md) {
            Text("•")
                .font(Typography.callout)
                .foregroundColor(Palette.accent)
            Text(text)
                .font(Typography.callout)
                .foregroundColor(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

#Preview {
    TermsAgreementView {
        print("Accepted")
    }
}
