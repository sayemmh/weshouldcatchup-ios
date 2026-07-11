import SwiftUI

/// The standard input surface: padded white field, hairline stroke that warms
/// to accent on focus. Apply to a TextField via `.appTextField(focused:)`.
struct AppTextFieldStyle: ViewModifier {
    var isFocused: Bool = false

    func body(content: Content) -> some View {
        content
            .font(Typography.bodyLarge)
            .foregroundColor(Palette.ink)
            .padding(.horizontal, Space.lg)
            .padding(.vertical, Space.lg)
            .background(Palette.surface)
            .clipShape(RoundedRectangle(cornerRadius: Radius.md, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.md, style: .continuous)
                    .stroke(isFocused ? Palette.accent : Palette.hairline,
                            lineWidth: isFocused ? 1.5 : 1)
            )
            .animation(Motion.fade, value: isFocused)
    }
}

extension View {
    func appTextField(focused: Bool = false) -> some View {
        modifier(AppTextFieldStyle(isFocused: focused))
    }
}

#Preview {
    struct Demo: View {
        @State var text = ""
        @FocusState var focused: Bool
        var body: some View {
            VStack(spacing: Space.lg) {
                TextField("First name", text: $text)
                    .focused($focused)
                    .appTextField(focused: focused)
                TextField("Unfocused", text: .constant(""))
                    .appTextField()
            }
            .padding()
            .background(Palette.canvas)
        }
    }
    return Demo()
}
