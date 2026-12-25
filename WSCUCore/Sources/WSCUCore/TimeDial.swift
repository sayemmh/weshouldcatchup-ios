import Foundation

/// The dial around the cup. One full turn is two hours; 12 o'clock is none.
public struct TimeDial: Equatable, Sendable {
    public static let fullTurnMinutes = 120
    public static let step = 15
    public static let range = 15...120
    public static let markCount = 60

    public private(set) var minutes: Int
    private var raw: Double

    public init(minutes: Int = 60) {
        let snapped = Self.snap(Double(minutes))
        self.minutes = snapped
        self.raw = Double(snapped)
    }

    private static func snap(_ value: Double) -> Int {
        let stepped = Int((value / Double(step)).rounded()) * step
        return min(range.upperBound, max(range.lowerBound, stepped))
    }

    public var fraction: Double { Double(minutes) / Double(Self.fullTurnMinutes) }

    /// Angle in degrees, clockwise from 12 o'clock, for a touch at an offset from the centre.
    public static func angle(x: Double, y: Double) -> Double {
        let degrees = atan2(x, -y) * 180 / .pi
        return degrees < 0 ? degrees + 360 : degrees
    }

    /// Follows a finger. Takes the short way round, so passing 12 o'clock stops at the end
    /// instead of jumping from two hours to nothing. Returns true when the snapped time changes.
    @discardableResult
    public mutating func drag(toAngle angle: Double) -> Bool {
        let target = angle / 360 * Double(Self.fullTurnMinutes)
        let full = Double(Self.fullTurnMinutes)
        var change = (target - raw).truncatingRemainder(dividingBy: full)
        if change > full / 2 { change -= full }
        if change < -full / 2 { change += full }
        raw = min(Double(Self.range.upperBound), max(Double(Self.range.lowerBound), raw + change))
        let before = minutes
        minutes = Self.snap(raw)
        return minutes != before
    }

    @discardableResult
    public mutating func adjust(bySteps steps: Int) -> Bool {
        let before = minutes
        self = TimeDial(minutes: minutes + steps * Self.step)
        return minutes != before
    }

    /// How much of the dial is lit with this much time left.
    public static func fraction(secondsLeft: TimeInterval) -> Double {
        min(1, max(0, secondsLeft / Double(fullTurnMinutes * 60)))
    }
}
