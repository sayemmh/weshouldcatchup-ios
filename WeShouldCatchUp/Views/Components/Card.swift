import SwiftUI

/// The standard raised surface: white card, continuous corners, hairline
/// stroke, soft elevation. Replaces the copy-pasted background/cornerRadius/
/// overlay stack that was hand-rolled across ~8 screens.
struct Card<Content: View>: View {
    var padding: CGFloat = Space.lg
    var bordered: Bool = true
    @ViewBuilder let content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface)
            .clipShape(RoundedRectangle(cornerRadius: Radius.md, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.md, style: .continuous)
                    .stroke(bordered ? Palette.hairline : .clear, lineWidth: 1)
            )
            .cardElevation()
    }
}

#Preview {
    VStack(spacing: Space.lg) {
        Card {
            Text("A standard card").font(Typography.body).foregroundColor(Palette.ink)
        }
        Card(padding: Space.xxl, bordered: false) {
            Text("Roomier, borderless").font(Typography.body).foregroundColor(Palette.ink)
        }
    }
    .padding()
    .background(Palette.canvas)
}
