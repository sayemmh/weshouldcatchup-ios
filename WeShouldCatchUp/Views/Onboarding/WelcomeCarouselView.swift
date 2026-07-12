import SwiftUI

/// The value-prop story before any mechanics: three slides that teach the
/// loop — the broken promise, the ambient toggle, the serendipitous call.
/// One idea per screen, generous whitespace, subtle motion. Hinge-style
/// progress dots; skippable.
struct WelcomeCarouselView: View {
    let onFinished: () -> Void

    @State private var page: Int

    init(initialPage: Int = 0, onFinished: @escaping () -> Void) {
        self.onFinished = onFinished
        _page = State(initialValue: initialPage)
    }

    private struct Slide {
        let headline: String
        let body: String
    }

    private let slides: [Slide] = [
        Slide(
            headline: "“We should catch up.”",
            body: "Everyone says it. Nobody schedules the call, so it never happens."
        ),
        Slide(
            headline: "Just say you're around.",
            body: "Turn it on while you walk, drive, or do the dishes. Close the app. It stays on until you turn it off."
        ),
        Slide(
            headline: "We connect you, live.",
            body: "When a friend is around too, we ring you both. One tap and you're talking."
        ),
    ]

    var body: some View {
        ZStack {
            Palette.canvas.ignoresSafeArea()

            VStack(spacing: 0) {
                HStack {
                    Spacer()
                    TextButton(title: "Skip") { onFinished() }
                        .padding(.trailing, Constants.Layout.horizontalPadding)
                }
                .padding(.top, Space.md)

                Spacer()

                TabView(selection: $page) {
                    ForEach(slides.indices, id: \.self) { index in
                        slideView(slides[index], index: index)
                            .tag(index)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .animation(Motion.spring, value: page)

                progressDots
                    .padding(.bottom, Space.xxl)

                PrimaryButton(title: page == slides.count - 1 ? "Get started" : "Next") {
                    if page < slides.count - 1 {
                        withAnimation(Motion.spring) { page += 1 }
                    } else {
                        onFinished()
                    }
                }
                .padding(.horizontal, Constants.Layout.horizontalPadding)
                .padding(.bottom, Space.xxxl)
            }
        }
    }

    // MARK: - Slide

    private func slideView(_ slide: Slide, index: Int) -> some View {
        VStack(spacing: Space.xxl) {
            slideArt(index: index)
                .frame(height: 160)

            VStack(spacing: Space.lg) {
                Text(slide.headline)
                    .font(Typography.display)
                    .foregroundColor(Palette.ink)
                    .multilineTextAlignment(.center)

                Text(slide.body)
                    .font(Typography.body)
                    .foregroundColor(Palette.inkSecondary)
                    .multilineTextAlignment(.center)
                    .lineSpacing(4)
            }
            .padding(.horizontal, Constants.Layout.horizontalPadding + Space.sm)
        }
        .padding(.bottom, Space.xxxl)
    }

    /// SF-Symbol art per slide — no bundled illustrations needed. The pulse on
    /// slides 2 and 3 is the SAME presence language the home screen uses, so
    /// the app teaches its own vocabulary.
    @ViewBuilder
    private func slideArt(index: Int) -> some View {
        switch index {
        case 0:
            Image(systemName: "bubble.left.and.bubble.right.fill")
                .font(.system(size: 64, weight: .regular))
                .foregroundStyle(Palette.accent, Palette.accentSoft)
        case 1:
            PulsingPresence(color: Palette.accent, coreSize: 76, ringCount: 3, icon: "dot.radiowaves.left.and.right")
        default:
            HStack(spacing: Space.xxxl) {
                PulsingPresence(color: Palette.success, coreSize: 44, ringCount: 2)
                Image(systemName: "phone.fill")
                    .font(.system(size: 40, weight: .light))
                    .foregroundColor(Palette.accent)
                PulsingPresence(color: Palette.success, coreSize: 44, ringCount: 2)
            }
        }
    }

    // MARK: - Progress dots

    private var progressDots: some View {
        HStack(spacing: Space.sm) {
            ForEach(slides.indices, id: \.self) { index in
                Capsule()
                    .fill(index == page ? Palette.accent : Palette.hairline)
                    .frame(width: index == page ? 22 : 7, height: 7)
                    .animation(Motion.spring, value: page)
            }
        }
    }
}

#Preview {
    WelcomeCarouselView(onFinished: {})
}
