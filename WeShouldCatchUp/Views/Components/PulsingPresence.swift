import SwiftUI

/// The one shared "alive" indicator: a breathing core with expanding, fading
/// rings. Replaces the three ad-hoc pulse animations (LiveDot, PingingDot,
/// the searching rings) so presence feels the same everywhere it appears.
struct PulsingPresence: View {
    var color: Color = Palette.success
    var coreSize: CGFloat = 10
    var ringCount: Int = 2
    var icon: String? = nil

    @State private var animating = false

    var body: some View {
        ZStack {
            ForEach(0..<ringCount, id: \.self) { index in
                Circle()
                    .stroke(color.opacity(0.35), lineWidth: 1.5)
                    .frame(width: coreSize, height: coreSize)
                    .scaleEffect(animating ? 1 + 1.1 * CGFloat(index + 1) : 1)
                    .opacity(animating ? 0 : 0.7)
                    .animation(
                        .easeOut(duration: 1.8)
                            .repeatForever(autoreverses: false)
                            .delay(Double(index) * 0.5),
                        value: animating
                    )
            }

            Circle()
                .fill(color)
                .frame(width: coreSize, height: coreSize)
                .scaleEffect(animating ? 1.12 : 0.94)
                .animation(Motion.pulse, value: animating)

            if let icon {
                Image(systemName: icon)
                    .font(.system(size: coreSize * 0.42, weight: .light))
                    .foregroundColor(Palette.onAccent)
            }
        }
        .onAppear { animating = true }
    }
}

#Preview {
    VStack(spacing: 60) {
        // Live dot scale — banner indicator.
        PulsingPresence(coreSize: 10)
        // Ambient home state scale.
        PulsingPresence(color: Palette.accent, coreSize: 72, ringCount: 3, icon: "dot.radiowaves.left.and.right")
    }
    .frame(maxWidth: .infinity, maxHeight: 400)
    .background(Palette.canvas)
}
