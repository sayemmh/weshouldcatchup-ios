import SwiftUI

/// The icon + Fraunces headline + Inter subtitle stack that opens nearly every
/// onboarding/invite screen. One component so icon sizing and rhythm never drift.
struct SheetHeader: View {
    let icon: String
    let title: String
    var subtitle: String? = nil

    var body: some View {
        VStack(spacing: Space.md) {
            Image(systemName: icon)
                .font(.system(size: 44, weight: .light))
                .foregroundColor(Palette.accent)
                .padding(.bottom, Space.xs)

            Text(title)
                .font(Typography.display)
                .foregroundColor(Palette.ink)
                .multilineTextAlignment(.center)

            if let subtitle {
                Text(subtitle)
                    .font(Typography.body)
                    .foregroundColor(Palette.inkSecondary)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Constants.Layout.horizontalPadding)
    }
}

#Preview {
    SheetHeader(
        icon: "dot.radiowaves.left.and.right",
        title: "What's your name?",
        subtitle: "So friends know who's calling."
    )
    .padding(.vertical, 40)
    .background(Palette.canvas)
}
