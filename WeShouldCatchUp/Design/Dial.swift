import SwiftUI
import WSCUCore

/// Sixty marks around a cup, lit up to a point, with a knob at the end.
struct DialMarks: View {
    var fraction: Double
    var knob: CGFloat = 30

    var body: some View {
        Canvas { context, size in
            let centre = CGPoint(x: size.width / 2, y: size.height / 2)
            let radius = min(size.width, size.height) / 2 - knob / 2 - 1

            func point(_ turn: Double, _ distance: CGFloat) -> CGPoint {
                let angle = turn * 2 * .pi - .pi / 2
                return CGPoint(x: centre.x + cos(angle) * distance, y: centre.y + sin(angle) * distance)
            }

            for index in 0..<TimeDial.markCount {
                let turn = Double(index) / Double(TimeDial.markCount)
                let isLit = turn <= fraction && fraction > 0
                let length = radius * (index % 15 == 0 ? 0.16 : 0.105)
                var mark = Path()
                mark.move(to: point(turn, radius))
                mark.addLine(to: point(turn, radius - length))
                context.stroke(mark, with: .color(isLit ? Palette.lit : Palette.line), lineWidth: isLit ? 3 : 2)
            }
            let end = point(fraction, radius)
            context.fill(
                Path(ellipseIn: CGRect(x: end.x - knob / 2, y: end.y - knob / 2, width: knob, height: knob)),
                with: .color(Palette.lit))
        }
        .accessibilityHidden(true)
    }
}

/// Turn it to say how long you're around.
struct TimeDialView: View {
    @Binding var dial: TimeDial
    /// "until 6:40"
    var detail: String
    private let phrases = Phrases()

    var body: some View {
        GeometryReader { space in
            let side = min(space.size.width, space.size.height)
            ZStack {
                DialMarks(fraction: dial.fraction)
                Cup(handle: 38, hasSaucer: false).frame(width: side * 0.78, height: side * 0.78)
                VStack(spacing: 6) {
                    Text(phrases.duration(minutes: dial.minutes))
                        .font(.custom("InterTight-Medium", fixedSize: side * 0.122))
                        .tracking(-1)
                        .contentTransition(.numericText(value: Double(dial.minutes)))
                    Text(detail).font(.custom("InterTight-Regular", size: side * 0.05)).foregroundStyle(Palette.onCoffee)
                }
                .foregroundStyle(.white)
                .frame(width: side * 0.5)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge) // The cup doesn't grow, so words in it can't much.
            }
            .frame(width: side, height: side)
            .contentShape(.circle)
            .gesture(
                DragGesture(minimumDistance: 0).onChanged { touch in
                    let x = touch.location.x - side / 2, y = touch.location.y - side / 2
                    // The middle of the cup has no direction to speak of.
                    guard hypot(x, y) > side * 0.18 else { return }
                    withAnimation(.snappy(duration: 0.2)) { _ = dial.drag(toAngle: TimeDial.angle(x: x, y: y)) }
                })
            .position(x: space.size.width / 2, y: space.size.height / 2)
        }
        .aspectRatio(1, contentMode: .fit)
        .sensoryFeedback(.selection, trigger: dial.minutes)
        .accessibilityElement()
        .accessibilityLabel("How long you're around")
        .accessibilityValue("\(phrases.spokenDuration(minutes: dial.minutes)), \(detail)")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: dial.adjust(bySteps: 1)
            case .decrement: dial.adjust(bySteps: -1)
            @unknown default: break
            }
        }
        .accessibilityIdentifier("dial")
    }
}
