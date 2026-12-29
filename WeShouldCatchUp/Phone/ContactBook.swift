import Contacts
import ContactsUI
import MessageUI
import SwiftUI
import WSCUCore

/// Reads contacts to find people already here, and picks one person to invite.
@MainActor final class ContactBook {
    enum Access { case notAsked, allowed, denied }
    private let isDemo: Bool

    init(isDemo: Bool) { self.isDemo = isDemo }

    var region: String { Locale.current.region?.identifier ?? "US" }

    var access: Access {
        if isDemo { return .notAsked }
        switch CNContactStore.authorizationStatus(for: .contacts) {
        case .notDetermined: return .notAsked
        case .denied, .restricted: return .denied
        default: return .allowed  // Full, or the few people they chose.
        }
    }

    func ask() async -> Bool {
        if isDemo { return true }
        return (try? await CNContactStore().requestAccess(for: .contacts)) ?? false
    }

    /// Scrambled number to the name I know them by. Only the scrambled half is ever sent.
    func hashedNames() async -> [String: String] {
        let region = region
        if isDemo {
            let people = [PhoneContact(name: "Noor", numbers: ["4045550111"]), PhoneContact(name: "Dan from work", numbers: ["4045550112"])]
            return ContactMatching.index(people, region: "US", hash: PhoneNumbers.hash)
        }
        return await Task.detached(priority: .userInitiated) {
            var people: [PhoneContact] = []
            let keys = [CNContactFormatter.descriptorForRequiredKeys(for: .fullName), CNContactPhoneNumbersKey as CNKeyDescriptor]
            try? CNContactStore().enumerateContacts(with: CNContactFetchRequest(keysToFetch: keys)) { contact, _ in
                let name = CNContactFormatter.string(from: contact, style: .fullName) ?? ""
                people.append(PhoneContact(name: name, numbers: contact.phoneNumbers.map(\.value.stringValue)))
            }
            return ContactMatching.index(people, region: region, hash: PhoneNumbers.hash)
        }.value
    }
}

/// Someone picked from the contacts list. Needs no permission: only this person is shared.
struct PickedContact: Identifiable, Equatable {
    let id = UUID()
    var name: String
    var number: String
}

/// Apple's contact list. Presented directly, because it comes up blank inside a SwiftUI sheet.
@MainActor final class ContactPicker: NSObject, @preconcurrency CNContactPickerDelegate {
    private static var current: ContactPicker?
    private var answer: CheckedContinuation<PickedContact?, Never>?

    static func pick() async -> PickedContact? {
        guard current == nil, let screen = topScreen() else { return nil }
        let choosing = ContactPicker()
        current = choosing
        defer { current = nil }
        let picker = CNContactPickerViewController()
        picker.displayedPropertyKeys = [CNContactPhoneNumbersKey]
        picker.predicateForEnablingContact = NSPredicate(format: "phoneNumbers.@count > 0")
        // One number: picked straight away. Several: opens the contact to choose.
        picker.predicateForSelectionOfContact = NSPredicate(format: "phoneNumbers.@count == 1")
        picker.delegate = choosing
        return await withCheckedContinuation { answer in
            choosing.answer = answer
            screen.present(picker, animated: true)
        }
    }

    private static func topScreen() -> UIViewController? {
        let windows = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }
        var top = windows.first?.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }

    private func finish(_ contact: CNContact?, _ number: String?) {
        defer { answer = nil }
        guard let contact, let number else { answer?.resume(returning: nil); return }
        let fullName = CNContactFormatter.string(from: contact, style: .fullName) ?? "your friend"
        answer?.resume(returning: PickedContact(name: contact.givenName.isEmpty ? fullName : contact.givenName, number: number))
    }

    func contactPicker(_ picker: CNContactPickerViewController, didSelect contact: CNContact) {
        finish(contact, contact.phoneNumbers.first?.value.stringValue)
    }
    func contactPicker(_ picker: CNContactPickerViewController, didSelect property: CNContactProperty) {
        finish(property.contact, (property.value as? CNPhoneNumber)?.stringValue)
    }
    func contactPickerDidCancel(_ picker: CNContactPickerViewController) { finish(nil, nil) }
}

/// A text message, ready to send. The person presses send themselves.
struct MessageComposer: UIViewControllerRepresentable {
    var to: String
    var text: String
    var onDone: (Bool) -> Void

    static var isAvailable: Bool { MFMessageComposeViewController.canSendText() }

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }
    func makeUIViewController(context: Context) -> MFMessageComposeViewController {
        let composer = MFMessageComposeViewController()
        composer.recipients = [to]
        composer.body = text
        composer.messageComposeDelegate = context.coordinator
        return composer
    }
    func updateUIViewController(_ controller: MFMessageComposeViewController, context: Context) {}

    final class Coordinator: NSObject, MFMessageComposeViewControllerDelegate {
        let onDone: (Bool) -> Void
        init(onDone: @escaping (Bool) -> Void) { self.onDone = onDone }
        func messageComposeViewController(_ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult) {
            onDone(result == .sent)
        }
    }
}
