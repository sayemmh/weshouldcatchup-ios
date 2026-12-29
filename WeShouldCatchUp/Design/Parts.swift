import Accessibility
import SwiftUI
import WSCUCore

/// Numbers used everywhere, so screens line up.
enum Layout {
    static let side: CGFloat = 28
    static let bottom: CGFloat = 20
    static let buttonHeight: CGFloat = 60
}

// MARK: Buttons

/// The one main thing on a screen.
struct MainButton: ButtonStyle {
    var isWorking = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .type(.button)
            .opacity(isWorking ? 0 : 1)
            .overlay { if isWorking { ProgressView().tint(Palette.onFill) } }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: Layout.buttonHeight)
            .foregroundStyle(Palette.onFill)
            .background(Palette.fill, in: .capsule)
            .opacity(isEnabled ? 1 : 0.4)
            .pressed(configuration.isPressed)
    }
}

/// The other choice beside a main button.
struct OutlineButton: ButtonStyle {
    var minHeight: CGFloat = Layout.buttonHeight

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .type(.button)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: minHeight)
            .foregroundStyle(Palette.ink)
            .contentShape(.capsule)
            .overlay { Capsule().strokeBorder(Palette.outline, lineWidth: 1) }
            .pressed(configuration.isPressed)
    }
}

/// A small button at the end of a row.
struct RowButton: ButtonStyle {
    var isMain = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .type(.smallButton)
            .padding(.horizontal, 20)
            .frame(minHeight: 44)
            .foregroundStyle(isMain ? Palette.onFill : Palette.ink)
            .background(isMain ? Palette.fill : .clear, in: .capsule)
            .contentShape(.capsule)
            .overlay { if !isMain { Capsule().strokeBorder(Palette.outline, lineWidth: 1) } }
            .fixedSize()
            .pressed(configuration.isPressed)
    }
}

/// Words that can be tapped.
struct PlainButton: ButtonStyle {
    var color = Palette.ink

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .type(.button)
            .foregroundStyle(color)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(.rect)
            .opacity(configuration.isPressed ? 0.5 : 1)
    }
}

private struct Pressed: ViewModifier {
    var isPressed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        // Only the press moves. Otherwise a button that shifts when tapped slides over what it added.
        content.animation(.snappy(duration: 0.18)) { button in
            button
                .scaleEffect(isPressed && !reduceMotion ? 0.97 : 1)
                .opacity(isPressed ? 0.85 : 1)
        }
    }
}

extension View {
    fileprivate func pressed(_ isPressed: Bool) -> some View { modifier(Pressed(isPressed: isPressed)) }
}

// MARK: Layout

/// Content that scrolls only when it has to, over buttons that stay by the thumb.
struct Page<Content: View, Actions: View>: View {
    var alignment: Alignment = .top
    @ViewBuilder var content: Content
    @ViewBuilder var actions: Actions

    var body: some View {
        GeometryReader { screen in
            ScrollView {
                content
                    .padding(.horizontal, Layout.side)
                    .frame(maxWidth: .infinity, minHeight: screen.size.height, alignment: alignment)
                    .environment(\.pageHeight, screen.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 12) { actions }
                .padding(.horizontal, Layout.side)
                .padding(.top, 12)
                .padding(.bottom, Layout.bottom)
                .background(Palette.page)
        }
        .foregroundStyle(Palette.ink)
        .background(Palette.page.ignoresSafeArea())
    }
}

private struct PageHeight: EnvironmentKey { static let defaultValue: CGFloat = 0 }

extension EnvironmentValues {
    /// The room a page has above its buttons.
    fileprivate(set) var pageHeight: CGFloat {
        get { self[PageHeight.self] }
        set { self[PageHeight.self] = newValue }
    }
}

/// A picture with words under it, filling a page. The words get the room they need at any text size,
/// and the picture gets what's left.
struct PictureAndWords<Picture: View, Words: View>: View {
    var tallest: CGFloat
    @ViewBuilder var picture: Picture
    @ViewBuilder var words: Words
    @Environment(\.pageHeight) private var pageHeight

    var body: some View {
        Arrangement(pageHeight: pageHeight, tallest: tallest) {
            ZStack { picture }.accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 12) { words }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private struct Arrangement: SwiftUI.Layout {
        var pageHeight: CGFloat
        var tallest: CGFloat
        private let shortest: CGFloat = 120, top: CGFloat = 8, gap: CGFloat = 20, bottom: CGFloat = 16

        private func heights(width: CGFloat, _ parts: Subviews) -> (picture: CGFloat, words: CGFloat) {
            let words = parts[1].sizeThatFits(ProposedViewSize(width: width, height: nil)).height
            return (min(tallest, max(shortest, pageHeight - words - top - gap - bottom)), words)
        }

        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            let width = proposal.replacingUnspecifiedDimensions().width
            let (picture, words) = heights(width: width, subviews)
            return CGSize(width: width, height: max(pageHeight, top + picture + gap + words + bottom))
        }

        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            let (picture, words) = heights(width: bounds.width, subviews)
            subviews[0].place(
                at: CGPoint(x: bounds.midX, y: bounds.minY + top), anchor: .top,
                proposal: ProposedViewSize(width: bounds.width, height: picture))
            subviews[1].place(
                at: CGPoint(x: bounds.minX, y: bounds.maxY - bottom - words), anchor: .topLeading,
                proposal: ProposedViewSize(width: bounds.width, height: words))
        }
    }
}

/// A hairline-topped line with something at the end.
struct Row<Main: View, End: View>: View {
    @ViewBuilder var main: Main
    @ViewBuilder var end: End

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(Palette.line).frame(height: 1)
            HStack(spacing: 12) {
                main.frame(maxWidth: .infinity, alignment: .leading)
                end
            }
            .padding(.vertical, 12)
            .frame(minHeight: 72)
        }
    }
}

struct TitleAndDetail: View {
    var title: String
    var detail: String?
    var style: TextStyle = .person
    var hasDot = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                if hasDot { Circle().fill(Palette.accent).frame(width: 12, height: 12).accessibilityHidden(true) }
                Text(title).type(style)
            }
            if let detail { Text(detail).type(.small).foregroundStyle(Palette.muted) }
        }
        .fixedSize(horizontal: false, vertical: true) // Wraps rather than ending in dots.
        .accessibilityElement(children: .combine)
    }
}

/// A sheet's title with Done beside it.
struct SheetTitle: View {
    var text: String
    @Environment(\.dismiss) private var dismiss

    init(_ text: String) { self.text = text }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) { title; Spacer(minLength: 16); done }
            VStack(alignment: .leading) { done; title }
        }
        .padding(.top, 28)
        .padding(.bottom, 16)
    }

    private var title: some View { Text(text).type(.title).accessibilityAddTraits(.isHeader) }
    private var done: some View { Button("Done") { dismiss() }.buttonStyle(PlainButton()) }
}

/// A short message that shows itself out.
struct NoticeBar: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        VStack {
            if let notice = store.notice {
                Text(notice.text)
                    .type(.small)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 22)
                    .padding(.vertical, 14)
                    .foregroundStyle(Palette.onFill)
                    .background(Palette.fill, in: .rect(cornerRadius: 24))
                    .padding(.horizontal, Layout.side)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture { store.notice = nil }
                    .accessibilityAddTraits(.isStaticText)
                    .task(id: notice.id) {
                        AccessibilityNotification.Announcement(notice.text).post()
                        try? await Task.sleep(for: .seconds(5))
                        if store.notice?.id == notice.id { store.notice = nil }
                    }
            }
            Spacer(minLength: 0)
        }
        .animation(.snappy, value: store.notice)
    }
}

extension AppStore.Call.Stage {
    var isTalking: Bool { if case .talking = self { true } else { false } }
}

/// Two people at one table. Set at an angle and in different sizes: side by side, they look like eyes.
struct TwoCups: View {
    var isMineFull = true
    var isTheirsFull = true

    var body: some View {
        GeometryReader { space in
            let unit = space.size.width / 560
            Cup(isFull: isTheirsFull, handle: 140)
                .frame(width: 284 * unit, height: 284 * unit).position(x: 142 * unit, y: 142 * unit)
            Cup(isFull: isMineFull, handle: 38)
                .frame(width: 238 * unit, height: 238 * unit).position(x: 440 * unit, y: 236 * unit)
        }
        .aspectRatio(560 / 356, contentMode: .fit)
        .accessibilityHidden(true)
    }
}
