import SwiftUI

/// A coffee cup seen from above. Full means there's time; empty means you've talked.
struct Cup: View {
    var isFull = true
    /// Where the handle points, in degrees clockwise from three o'clock.
    var handle: Double = 38
    var hasSaucer = true

    var body: some View {
        Canvas { context, size in
            let centre = CGPoint(x: size.width / 2, y: size.height / 2)
            // The saucer reaches 1.42 times the cup's radius; without it, leave room for the handle.
            let radius = min(size.width, size.height) / 2 / (hasSaucer ? 1.42 : 1.22)

            func circle(_ scale: CGFloat) -> Path {
                let r = radius * scale
                return Path(ellipseIn: CGRect(x: centre.x - r, y: centre.y - r, width: r * 2, height: r * 2))
            }

            if hasSaucer {
                context.fill(circle(1.42), with: .color(Palette.saucer))
                context.stroke(circle(1.2), with: .color(Palette.saucerRing), lineWidth: max(1, radius * 0.02))
            }

            let edge = max(0.75, radius * 0.014)
            var turned = context
            turned.translateBy(x: centre.x, y: centre.y)
            turned.rotate(by: .degrees(handle))
            let grip = Path(
                roundedRect: CGRect(x: radius * 0.9, y: -radius * 0.17, width: radius * 0.37 * 0.82, height: radius * 0.34),
                cornerRadius: radius * 0.17)
            turned.fill(grip, with: .color(Palette.cupWhite))
            turned.stroke(grip, with: .color(Palette.cupEdge), lineWidth: edge)

            context.fill(circle(1), with: .color(Palette.cupWhite))
            context.stroke(circle(1), with: .color(Palette.cupEdge), lineWidth: edge)

            if isFull {
                context.fill(circle(0.87), with: .color(Palette.crema))
                context.fill(circle(0.81), with: .color(Palette.coffee))
                var shine = Path()
                shine.addArc(
                    center: centre, radius: radius * 0.66, startAngle: .degrees(205), endAngle: .degrees(262), clockwise: false)
                context.stroke(shine, with: .color(Palette.shine), style: StrokeStyle(lineWidth: max(1, radius * 0.045), lineCap: .round))
            } else {
                context.fill(circle(0.87), with: .color(Palette.cupInside))
                context.fill(circle(0.6), with: .color(Palette.cupBottom))
            }
        }
        .accessibilityHidden(true)
    }
}
