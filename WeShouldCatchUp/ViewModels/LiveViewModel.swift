import Foundation
import Combine

/// The ambient "I'm around" presence state.
///
/// Availability is an on/off toggle that lives on the SERVER — switching apps,
/// playing music, locking the phone, or closing the app never turn it off.
/// This view model just mirrors that flag and the little bit of rotation
/// context the server pushes down. All ping/call presentation is owned by
/// RootView's single overlay; this type deliberately knows nothing about calls.
@MainActor
class LiveViewModel: ObservableObject {

    // MARK: - Published State

    /// Whether the user is currently around (server status == "live").
    @Published var isAround: Bool = false
    /// When they flipped it on — for "around since" display.
    @Published var aroundSince: Date?
    /// True while the go-live request is in flight.
    @Published var isStarting: Bool = false
    /// True while the stop request is in flight.
    @Published var isStopping: Bool = false
    /// Who the server is currently reaching out to (from rotation_update pushes).
    /// Server-driven only — never simulated, so it's always honest.
    @Published var currentlyPingingName: String?
    @Published var errorMessage: String?

    /// "Only if a friend's already around" — never cold-ping anyone.
    /// Sticky preference, sent with each go-live.
    @Published var gentleMode: Bool = UserDefaults.standard.bool(forKey: "gentleMode") {
        didSet { UserDefaults.standard.set(gentleMode, forKey: "gentleMode") }
    }

    // MARK: - Observers

    private var cancellables = Set<AnyCancellable>()

    init() {
        // The only rotation context we surface: who's being reached out to.
        NotificationCenter.default.publisher(for: .rotationUpdate)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] notification in
                guard let info = notification.userInfo,
                      let name = info["pingingUserName"] as? String
                else { return }
                self?.currentlyPingingName = name
            }
            .store(in: &cancellables)
    }

    // MARK: - Toggle

    func goAround() async {
        isStarting = true
        errorMessage = nil
        do {
            let response = try await APIService.shared.goLive(
                interruptionMode: gentleMode ? "gentle" : "normal"
            )
            isAround = true
            aroundSince = response.liveSince.flatMap { ISO8601DateFormatter().date(from: $0) } ?? Date()
        } catch {
            errorMessage = "Couldn't turn that on. Please try again."
        }
        isStarting = false
    }

    func stopBeingAround() async {
        isStopping = true
        do {
            try await APIService.shared.cancelLive()
        } catch {
            // Best effort — reset local state either way; /me reconciles later.
        }
        isAround = false
        aroundSince = nil
        currentlyPingingName = nil
        isStopping = false
    }

    /// Reconcile with the server on launch/foreground. The server is the only
    /// source of truth — this is what makes the state honest after the app was
    /// closed, a call happened, or the soft check-in auto-paused availability.
    func refresh() async {
        #if DEBUG
        if Demo.active {
            if Demo.scenario == "around" {
                isAround = true
                aroundSince = Date()
                currentlyPingingName = "Marcus"
            }
            return
        }
        #endif
        guard let me = try? await APIService.shared.fetchMe() else { return }
        isAround = (me.status == "live")
        if isAround {
            aroundSince = me.liveSince.flatMap { ISO8601DateFormatter().date(from: $0) }
        } else {
            aroundSince = nil
            currentlyPingingName = nil
        }
    }
}
