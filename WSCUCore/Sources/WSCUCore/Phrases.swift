import Foundation

/// The app's small sentences about time, in one place so they stay consistent and tested.
public struct Phrases: Sendable {
    public var calendar: Calendar
    public var locale: Locale

    public init(calendar: Calendar = .current, locale: Locale = .current) {
        self.calendar = calendar
        self.locale = locale
    }

    /// "6:40", or "18:40" where people use the 24-hour clock.
    public func time(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        let hour = parts.hour ?? 0, minute = parts.minute ?? 0
        let isTwelveHour = locale.hourCycle == .oneToTwelve || locale.hourCycle == .zeroToEleven
        let shown = isTwelveHour ? "\(hour % 12 == 0 ? 12 : hour % 12)" : (hour < 10 ? "0\(hour)" : "\(hour)")
        return "\(shown):\(minute < 10 ? "0" : "")\(minute)"
    }

    /// "15 min", "1 hour", "1 hr 15", "2 hours"
    public func duration(minutes: Int) -> String {
        let hours = minutes / 60, rest = minutes % 60
        if hours == 0 { return "\(rest) min" }
        if rest == 0 { return hours == 1 ? "1 hour" : "\(hours) hours" }
        return "\(hours) hr \(rest)"
    }

    /// Spoken form for VoiceOver: "1 hour 15 minutes"
    public func spokenDuration(minutes: Int) -> String {
        let hours = minutes / 60, rest = minutes % 60
        let hourPart = hours == 0 ? nil : (hours == 1 ? "1 hour" : "\(hours) hours")
        let minutePart = rest == 0 ? nil : (rest == 1 ? "1 minute" : "\(rest) minutes")
        return [hourPart, minutePart].compactMap { $0 }.joined(separator: " ")
    }

    /// "12 minutes with Maya", or "A quick hello with Maya" under a minute.
    public func callTitle(seconds: Int, name: String) -> String {
        let minutes = Int((Double(seconds) / 60).rounded(.down))
        return minutes < 1 ? "A quick hello with \(name)" : "\(spokenDuration(minutes: minutes)) with \(name)"
    }

    /// "12:04" or "1:02:09"
    public func clock(seconds: Int) -> String {
        let seconds = max(0, seconds)
        let hours = seconds / 3600, minutes = seconds % 3600 / 60, rest = seconds % 60
        let tail = "\(hours > 0 && minutes < 10 ? "0" : "")\(minutes):\(rest < 10 ? "0" : "")\(rest)"
        return hours > 0 ? "\(hours):\(tail)" : tail
    }

    /// "today", "yesterday", "5 days ago", "3 weeks ago", "in October", "in March 2025"
    public func ago(_ date: Date, now: Date) -> String {
        let days = daysBetween(date, now)
        switch days {
        case ..<1: return "today"
        case 1: return "yesterday"
        case 2..<14: return "\(days) days ago"
        case 14..<56: return "\(days / 7) weeks ago"
        default:
            let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
            var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month(.wide)
            if !sameYear { style = style.year() }
            return "in \(date.formatted(style))"
        }
    }

    /// The line under a friend's name.
    public func friendLine(_ friend: Friend, now: Date) -> String {
        if friend.isAround {
            return friend.aroundUntil.map { "Around until \(time($0))" } ?? "Around now"
        }
        if let returns = friend.returnsAt, returns > now {
            let days = max(1, daysBetween(now, returns))
            return days == 1 ? "Back on your list tomorrow" : "Back on your list in \(days) days"
        }
        guard let talked = friend.lastTalkedAt else { return "Haven't talked yet" }
        return "Talked \(ago(talked, now: now))"
    }

    /// The line under a friend's name on a call or an offer.
    public func lastTalkLine(_ lastTalkedAt: Date?, now: Date) -> String {
        guard let lastTalkedAt else { return "Your first catch-up here" }
        return "You last talked \(ago(lastTalkedAt, now: now))"
    }

    public func rhythm(days: Int) -> String {
        switch days {
        case 0: "Any time"
        case 7: "Every week"
        case 14: "Every 2 weeks"
        case 30: "Every month"
        case 90: "Every 3 months"
        default: "Every \(days) days"
        }
    }

    public static let rhythmChoices = [0, 7, 14, 30, 90]

    /// "10:00 pm to 7:00 am"
    public func quietTime(_ quiet: QuietTime) -> String {
        "\(minuteOfDay(quiet.startMinute)) to \(minuteOfDay(quiet.endMinute))"
    }

    public func quietDays(_ quiet: QuietTime) -> String {
        let days = Set(quiet.days)
        if days.count == 7 { return "Every day" }
        if days == [1, 2, 3, 4, 5] { return "Weekdays" }
        if days == [0, 6] { return "Weekends" }
        var symbols = calendar
        symbols.locale = locale
        return days.sorted().map { symbols.shortWeekdaySymbols[$0] }.joined(separator: ", ")
    }

    private func minuteOfDay(_ minute: Int) -> String {
        var utc = calendar
        utc.timeZone = .gmt
        let style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: utc, timeZone: .gmt)
        return Date(timeIntervalSinceReferenceDate: Double(minute * 60)).formatted(style)
    }

    private func daysBetween(_ start: Date, _ end: Date) -> Int {
        calendar.dateComponents([.day], from: calendar.startOfDay(for: start), to: calendar.startOfDay(for: end)).day ?? 0
    }
}
