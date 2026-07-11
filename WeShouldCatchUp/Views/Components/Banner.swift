import SwiftUI

/// Inline status banner — the one way to show errors, confirmations, and info
/// lines. Replaces the scattered `.foregroundColor(.red)` error texts.
struct Banner: View {
    enum Style {
        case info, success, error

        var icon: String {
            switch self {
            case .info: return "info.circle"
            case .success: return "checkmark.circle"
            case .error: return "exclamationmark.circle"
            }
        }

        var color: Color {
            switch self {
            case .info: return Palette.inkSecondary
            case .success: return Palette.success
            case .error: return Palette.destructive
            }
        }
    }

    let style: Style
    let text: String

    var body: some View {
        HStack(spacing: Space.sm) {
            Image(systemName: style.icon)
                .font(.system(size: 14, weight: .medium))
            Text(text)
                .font(Typography.footnote)
                .multilineTextAlignment(.leading)
        }
        .foregroundColor(style.color)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.lg)
        .padding(.vertical, Space.md)
        .background(style.color.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: Radius.sm, style: .continuous))
    }
}

#Preview {
    VStack(spacing: Space.md) {
        Banner(style: .error, text: "That code didn't match. Try again.")
        Banner(style: .success, text: "You're in each other's queues now.")
        Banner(style: .info, text: "Close the app and go about your day.")
    }
    .padding()
    .background(Palette.canvas)
}
