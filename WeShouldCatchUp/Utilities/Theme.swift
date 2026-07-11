import SwiftUI

// MARK: - Theme
//
// THE design system. Premium, editorial take on the warm coffee identity:
// Fraunces for display with real size jumps, Inter for UI; generous whitespace,
// hairline dividers, one confident accent.
//
// RULES for code in Views/:
//   - Colors: use `Palette.*` (never raw Color.white/.red/.black or hex).
//   - Fonts: use `Typography.*` (never .fraunces(n)/.inter(n) with a literal).
//   - Spacing: `Space.*`. Corners: `Radius.*` via clipShape (never .cornerRadius(n)).
//   - Reuse components: PrimaryButton, Card, AvatarView, SheetHeader,
//     AppTextField, Banner, PulsingPresence — don't hand-roll them.
// Scripts/design-lint.sh greps for violations.

// MARK: - Palette
//
// Canonical color API. One namespace, semantic names. Values are the warm
// coffee palette; moving these behind asset-catalog color sets later unlocks
// dark mode with zero code churn.

enum Palette {
    // Surfaces
    static let canvas = Color(hex: 0xFBF8F4)          // warm canvas — screen background
    static let surface = Color.white                   // cards, fields, sheets
    static let surfaceMuted = Color(hex: 0xF3ECE3)    // oat milk — quiet chips/wells
    static let hairline = Color(hex: 0xECE4D9)        // borders, dividers

    // Ink (text)
    static let ink = Color(hex: 0x221A13)             // dark roast — primary text
    static let inkSecondary = Color(hex: 0x5C4F44)    // medium roast
    static let inkTertiary = Color(hex: 0x9C8E82)     // light roast — metadata

    // Accent
    static let accent = Color(hex: 0x6B4A34)          // espresso — the one brand accent
    static let accentPressed = Color(hex: 0x4F3625)   // dark espresso
    static let accentSoft = Color(hex: 0xF1E7DC)      // soft latte tint
    static let onAccent = Color.white                  // text/icons on accent

    // Utility
    static let destructive = Color(hex: 0xE5484D)     // softer red
    static let success = Color(hex: 0x3FA972)         // green — presence, confirmations
    static let callBackground = Color(hex: 0x221A13)  // dark roast for the call screen
    static let onCall = Color.white                    // text/icons on callBackground
}

// MARK: - Typography

enum Typography {
    static let display    = Font.fraunces(30, weight: .semiBold)   // hero headlines
    static let title      = Font.fraunces(24, weight: .semiBold)   // screen titles
    static let titleSmall = Font.fraunces(22, weight: .semiBold)   // sub-headlines
    static let headline   = Font.fraunces(18, weight: .medium)     // names, row headlines
    static let bodyLarge  = Font.inter(17, weight: .regular)       // text-field input
    static let body       = Font.inter(15, weight: .regular)       // body copy
    static let callout    = Font.inter(14, weight: .medium)        // emphasized labels
    static let footnote   = Font.inter(13, weight: .regular)       // fine print, errors
    static let caption    = Font.inter(12, weight: .regular)       // metadata, captions
    static let button     = Font.inter(16, weight: .semiBold)      // button labels
    static let overline   = Font.inter(11, weight: .semiBold)      // section headers (tracked)
}

enum Space {
    static let xs: CGFloat = 4
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let xl: CGFloat = 20
    static let xxl: CGFloat = 24
    static let xxxl: CGFloat = 32
}

enum Radius {
    static let sm: CGFloat = 10
    static let md: CGFloat = 14
    static let lg: CGFloat = 20
    static let pill: CGFloat = 28
}

// MARK: - Elevation

extension View {
    /// Soft, low-opacity card shadow — the standard raised surface.
    func cardElevation() -> some View {
        shadow(color: .black.opacity(0.04), radius: 12, x: 0, y: 4)
    }

    /// A slightly stronger lift for floating/emphasized surfaces.
    func raisedElevation() -> some View {
        shadow(color: .black.opacity(0.06), radius: 18, x: 0, y: 6)
    }
}
