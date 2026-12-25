import FirebaseAuth
import Foundation
import Observation
import UIKit

struct SignInError: LocalizedError {
    var text: String
    var errorDescription: String? { text }
}

@MainActor protocol SignInProvider: AnyObject {
    /// Calls back now and whenever someone signs in or out.
    func start(_ onChange: @escaping (Bool) -> Void)
    func sendCode(to e164: String) async throws
    func confirm(code: String) async throws
    func signOut() throws
}

/// Phone number, then code. Holds only what those two screens need.
@MainActor @Observable final class SignIn {
    private(set) var sentTo: String?
    private(set) var isWorking = false
    var problem: String?

    @ObservationIgnored private let provider: any SignInProvider
    @ObservationIgnored var onChange: ((Bool) -> Void)?

    init(provider: any SignInProvider) { self.provider = provider }

    func start() { provider.start { [weak self] in self?.onChange?($0) } }

    func sendCode(to e164: String) async {
        await run {
            try await self.provider.sendCode(to: e164)
            self.sentTo = e164
        }
    }

    func confirm(code: String) async { await run { try await self.provider.confirm(code: code); self.sentTo = nil } }

    func changeNumber() {
        sentTo = nil
        problem = nil
    }

    func signOut() { try? provider.signOut() }

    private func run(_ work: @escaping () async throws -> Void) async {
        guard !isWorking else { return }
        isWorking = true
        problem = nil
        defer { isWorking = false }
        do { try await work() } catch { problem = error.localizedDescription }
    }
}

@MainActor final class FirebaseSignIn: SignInProvider {
    private var listener: AuthStateDidChangeListenerHandle?
    private var verificationID: String?

    func start(_ onChange: @escaping (Bool) -> Void) {
        listener = Auth.auth().addStateDidChangeListener { _, user in onChange(user != nil) }
    }

    func sendCode(to e164: String) async throws {
        do {
            verificationID = try await PhoneAuthProvider.provider().verifyPhoneNumber(e164, uiDelegate: nil)
        } catch { throw Self.explain(error) }
    }

    func confirm(code: String) async throws {
        guard let verificationID else { throw SignInError(text: "That code has run out. Ask for a new one.") }
        do {
            let credential = PhoneAuthProvider.provider().credential(withVerificationID: verificationID, verificationCode: code)
            _ = try await Auth.auth().signIn(with: credential)
        } catch { throw Self.explain(error) }
    }

    func signOut() throws { try Auth.auth().signOut() }

    nonisolated static func idToken(refresh: Bool) async throws -> String {
        guard let user = Auth.auth().currentUser else { throw SignInError(text: "You're signed out.") }
        return try await user.getIDTokenResult(forcingRefresh: refresh).token
    }

    private static func explain(_ error: any Error) -> SignInError {
        switch AuthErrorCode(rawValue: (error as NSError).code) {
        case .invalidPhoneNumber, .missingPhoneNumber: SignInError(text: "That doesn't look like a phone number. Check it and try again.")
        case .invalidVerificationCode, .missingVerificationCode: SignInError(text: "That code isn't right. Check the text and try again.")
        case .sessionExpired: SignInError(text: "That code has run out. Ask for a new one.")
        case .tooManyRequests, .quotaExceeded: SignInError(text: "Too many tries for now. Wait a while, then try again.")
        case .networkError: SignInError(text: "You're offline. Check your connection and try again.")
        case .userDisabled: SignInError(text: "This account has been closed. Contact support if that's a mistake.")
        default: SignInError(text: "That didn't work. Please try again.")
        }
    }
}

@MainActor final class DemoSignIn: SignInProvider {
    private var isSignedIn: Bool
    private var onChange: ((Bool) -> Void)?

    init(startsSignedIn: Bool) { isSignedIn = startsSignedIn }

    func start(_ onChange: @escaping (Bool) -> Void) {
        self.onChange = onChange
        onChange(isSignedIn)
    }
    func sendCode(to e164: String) async throws {}
    func confirm(code: String) async throws {
        guard code != "000000" else { throw SignInError(text: "That code isn't right. Check the text and try again.") }
        isSignedIn = true
        onChange?(true)
    }
    func signOut() throws {
        isSignedIn = false
        onChange?(false)
    }
}

extension SignIn {
    /// Phone sign-in sometimes checks for robots in a browser and comes back through a link.
    static func handles(_ url: URL) -> Bool { !LaunchOptions.current.isDemo && Auth.auth().canHandle(url) }
}
