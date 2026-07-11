import SwiftUI

enum Constants {
    // MARK: - API
    /// Cloud Run backend base URL.
    static let backendBaseURL = "https://weshouldcatchup-api-395053466295.us-east1.run.app"

    // MARK: - Agora
    /// Agora App ID from the Agora Console. MUST match the backend's AGORA_APP_ID.
    static let agoraAppID = "ea5bfbc0e9184dbea8d5b48b37babfe2"

    // MARK: - Deep Links
    static let universalLinkHost = "weshouldcatchup.app"
    static let invitePathPrefix = "/invite/"

    // MARK: - Timing
    static let pingTimeoutSeconds: TimeInterval = 60
    static let callEndedAutoDismissSeconds: TimeInterval = 5

    // MARK: - DEPRECATED design shims
    //
    // The design system lives in Theme.swift (Palette / Typography / Space /
    // Radius). These aliases exist only so unmigrated call sites keep compiling
    // identically — new code must use the Theme.swift tokens directly.

    enum Colors {
        static let primary = Palette.accent
        static let primaryDark = Palette.accentPressed
        static let primaryLight = Palette.accentSoft
        static let background = Palette.canvas
        static let backgroundDark = Color(hex: 0xF3ECE3)   // oat milk (unused tone)
        static let cardBackground = Palette.surface
        static let textPrimary = Palette.ink
        static let textSecondary = Palette.inkSecondary
        static let textTertiary = Palette.inkTertiary
        static let border = Palette.hairline
        static let destructive = Palette.destructive
        static let success = Palette.success
        static let callBackground = Palette.callBackground
        static let canvas = Palette.canvas
        static let surface = Palette.surface
        static let hairline = Palette.hairline
        static let accent = Palette.accent
        static let accentSoft = Palette.accentSoft
        static let onAccent = Palette.onAccent
    }

    enum Layout {
        static let horizontalPadding: CGFloat = 24
        static let sectionSpacing: CGFloat = 32
        static let cornerRadius: CGFloat = 12
        static let cornerRadiusSmall: CGFloat = 8
        static let buttonHeight: CGFloat = 56
        static let imFreeButtonSize: CGFloat = 160
    }
}
