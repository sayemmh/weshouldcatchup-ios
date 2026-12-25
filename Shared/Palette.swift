import SwiftUI

/// Coffee colours. Milk screens are for choosing; espresso screens mean something is live.
/// Every colour adapts, so a live screen only has to ask for the dark scheme.
enum Palette {
    /// The page.
    static let page = adaptive(light: 0xFAF6F1, dark: 0x22130C)
    /// Main text.
    static let ink = adaptive(light: 0x22130C, dark: 0xFFFFFF)
    /// Quieter text. At least 4.5:1 on the page.
    static let muted = adaptive(light: 0x75604F, dark: 0xCDB9A6)
    /// Hairlines and unlit dial marks.
    static let line = adaptive(light: 0xDCCBB9, dark: 0x4B3225)
    /// The outline of a quiet button. Strong enough to be seen as a control.
    static let outline = adaptive(light: 0x22130C, dark: 0xA98B74)
    /// The main button, and the text on it.
    static let fill = adaptive(light: 0x22130C, dark: 0xFFFFFF)
    static let onFill = adaptive(light: 0xFFFFFF, dark: 0x22130C)
    /// People and time.
    static let accent = adaptive(light: 0xC98A4F, dark: 0xE0A15E)
    /// Lit dial marks.
    static let lit = adaptive(light: 0x43261A, dark: 0xE0A15E)
    /// Only for deleting and blocking.
    static let danger = adaptive(light: 0xB3261E, dark: 0xFFB4A8)

    static let espresso = Color(hex: 0x22130C)
    static let coffee = Color(hex: 0x43261A)
    static let crema = Color(hex: 0xC98A4F)
    static let caramel = Color(hex: 0xE0A15E)
    static let shine = Color(hex: 0x8B5A3C)
    static let onCoffee = Color(hex: 0xF0DECB)

    static let cupWhite = adaptive(light: 0xFFFFFF, dark: 0xF4E9DD)
    static let cupEdge = adaptive(light: 0xD9C7B4, dark: 0x8A6A53)
    static let cupInside = adaptive(light: 0xF3EADF, dark: 0xE4D5C5)
    static let cupBottom = adaptive(light: 0xEBDFD1, dark: 0xD8C6B3)
    static let saucer = adaptive(light: 0xF0E5D8, dark: 0x2E1B12)
    static let saucerRing = adaptive(light: 0xE3D3C1, dark: 0x3D261A)

    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light) })
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

extension Color {
    init(hex: UInt32) { self.init(uiColor: UIColor(hex: hex)) }
}

/// Inter Tight, large and close-set. Sizes follow the person's text size setting.
enum TextStyle {
    /// A friend's name while you talk.
    case name
    /// "Maya's around"
    case offer
    /// The first thing on a screen.
    case hero
    /// A screen's title.
    case title
    /// A friend in a list.
    case person
    case row
    case button
    case body
    case small
    case smallButton
    /// The call clock.
    case clock

    private var spec: (font: String, size: CGFloat, base: Font.TextStyle, tracking: CGFloat) {
        switch self {
        case .name: ("InterTight-Medium", 100, .largeTitle, -5)
        case .offer: ("InterTight-Medium", 56, .largeTitle, -2.5)
        case .hero: ("InterTight-Medium", 44, .largeTitle, -1.5)
        case .title: ("InterTight-Medium", 40, .largeTitle, -1.4)
        case .person: ("InterTight-Medium", 24, .title2, -0.4)
        case .row: ("InterTight-Medium", 20, .title3, -0.2)
        case .button: ("InterTight-Medium", 18, .headline, 0)
        case .body: ("InterTight-Regular", 18, .body, 0)
        case .small: ("InterTight-Regular", 16, .subheadline, 0)
        case .smallButton: ("InterTight-Medium", 16, .subheadline, 0)
        case .clock: ("InterTight-Regular", 56, .largeTitle, -2)
        }
    }

    var font: Font { .custom(spec.font, size: spec.size, relativeTo: spec.base) }
    var tracking: CGFloat { spec.tracking }
}

extension View {
    func type(_ style: TextStyle) -> some View { font(style.font).tracking(style.tracking) }
}
