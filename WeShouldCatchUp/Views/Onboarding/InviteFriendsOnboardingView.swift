import SwiftUI
import ContactsUI
import MessageUI

struct InviteFriendsOnboardingView: View {

    var onComplete: () -> Void

    @State private var selectedContacts: [SelectedContact] = []
    @State private var showContactPicker = false
    @State private var showMessageComposer = false
    @State private var currentMessageRecipient: String?
    @State private var currentMessageBody: String?
    @State private var sendIndex: Int = 0
    @State private var inviteLinks: [String: String] = [:]
    @State private var isCreatingLinks = false
    @State private var errorMessage: String?

    private let requiredInvites = 3

    var body: some View {
        ZStack {
            Palette.canvas
                .ignoresSafeArea()

            VStack(spacing: Space.xxl) {
                Spacer()

                SheetHeader(
                    icon: "person.3",
                    title: "Invite 3 friends",
                    subtitle: "The app works best when your people are on it. Pick 3 friends you'd actually want to catch up with."
                )
                selectedContactsList

                if selectedContacts.count < requiredInvites {
                    addContactButton
                }

                Spacer()

                bottomSection
            }
            .padding(.horizontal, Space.xxl)
            .padding(.vertical, Space.xxxl)
        }
        .sheet(isPresented: $showContactPicker) {
            ContactPickerView(onSelect: { name, phone in
                let contact = SelectedContact(name: name, phone: phone)
                if !selectedContacts.contains(where: { $0.phone == phone }) {
                    selectedContacts.append(contact)
                }
            })
            .ignoresSafeArea()
        }
        .sheet(isPresented: $showMessageComposer) {
            if let recipient = currentMessageRecipient,
               let body = currentMessageBody {
                MessageComposeView(
                    recipients: [recipient],
                    body: body,
                    onFinished: { result in
                        showMessageComposer = false
                        if result != .sent {
                            // SMS cancelled — delete the catchup we created
                            let contact = selectedContacts[sendIndex]
                            if let link = inviteLinks[contact.phone] {
                                let catchupId = link.components(separatedBy: "/").last ?? ""
                                if !catchupId.isEmpty {
                                    Task { try? await APIService.shared.removeCatchup(catchupId: catchupId) }
                                }
                                inviteLinks.removeValue(forKey: contact.phone)
                            }
                        }
                        sendIndex += 1
                        sendNextOrFinish()
                    }
                )
                .ignoresSafeArea()
            }
        }
    }

    // MARK: - Selected Contacts

    private var selectedContactsList: some View {
        VStack(spacing: Space.md) {
            ForEach(selectedContacts) { contact in
                Card(padding: Space.md) {
                    HStack(spacing: Space.md) {
                        AvatarView(name: contact.name, size: 40)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(contact.name)
                                .font(Typography.body)
                                .foregroundColor(Palette.ink)
                            Text(contact.phone)
                                .font(Typography.caption)
                                .foregroundColor(Palette.inkSecondary)
                        }

                        Spacer()

                        Button {
                            selectedContacts.removeAll { $0.id == contact.id }
                            inviteLinks.removeValue(forKey: contact.phone)
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundColor(Palette.inkTertiary)
                        }
                        .buttonStyle(.pressable)
                    }
                }
            }

            ForEach(0..<max(0, requiredInvites - selectedContacts.count), id: \.self) { _ in
                Card(padding: Space.md) {
                    HStack(spacing: Space.md) {
                        Circle()
                            .strokeBorder(Palette.hairline, lineWidth: 1)
                            .frame(width: 40, height: 40)

                        Text("Add a friend")
                            .font(Typography.body)
                            .foregroundColor(Palette.inkTertiary)

                        Spacer()
                    }
                }
                .opacity(0.6)
            }
        }
    }

    // MARK: - Add Contact Button

    private var addContactButton: some View {
        Button {
            showContactPicker = true
        } label: {
            HStack(spacing: Space.sm) {
                Image(systemName: "plus")
                    .font(.system(size: 14, weight: .medium))
                Text("Choose from Contacts")
                    .font(Typography.callout)
            }
            .foregroundColor(Palette.accent)
            .padding(.vertical, Space.md)
        }
        .buttonStyle(.pressable)
    }

    // MARK: - Bottom Section

    private var bottomSection: some View {
        VStack(spacing: Space.md) {
            if let errorMessage {
                Banner(style: .error, text: errorMessage)
            }

            PrimaryButton(
                title: selectedContacts.count < requiredInvites
                    ? "Pick \(requiredInvites - selectedContacts.count) more"
                    : "Send Invites",
                isLoading: isCreatingLinks,
                isEnabled: selectedContacts.count >= requiredInvites
            ) {
                Task { await createLinksAndSend() }
            }

            TextButton(title: "Skip for now") {
                onComplete()
            }
            .padding(.vertical, Space.sm)
        }
    }

    // MARK: - Create Links + Send

    private func createLinksAndSend() async {
        guard MFMessageComposeViewController.canSendText() else {
            errorMessage = "SMS isn't available on this device."
            return
        }

        isCreatingLinks = true
        errorMessage = nil

        for contact in selectedContacts where inviteLinks[contact.phone] == nil {
            if let link = await QueueViewModel().createInviteLink(invitedName: contact.name) {
                inviteLinks[contact.phone] = link
            }
        }

        isCreatingLinks = false

        if inviteLinks.count < selectedContacts.count {
            errorMessage = "Couldn't create all invite links. Check your connection and try again."
            return
        }

        sendIndex = 0
        sendNextOrFinish()
    }

    private func sendNextOrFinish() {
        guard sendIndex < selectedContacts.count else {
            onComplete()
            return
        }
        let contact = selectedContacts[sendIndex]
        let link = inviteLinks[contact.phone] ?? "https://weshouldcatchup.app"
        currentMessageRecipient = contact.phone
        currentMessageBody = "I keep saying we should catch up — so I actually did something about it. When we're both free, this connects us for a real call: \(link)"
        showMessageComposer = true
    }
}

// MARK: - SelectedContact

struct SelectedContact: Identifiable {
    let id = UUID()
    let name: String
    let phone: String
}

// MARK: - ContactPickerView

struct ContactPickerView: UIViewControllerRepresentable {
    var onSelect: (String, String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onSelect: onSelect)
    }

    func makeUIViewController(context: Context) -> CNContactPickerViewController {
        let picker = CNContactPickerViewController()
        picker.delegate = context.coordinator
        picker.predicateForEnablingContact = NSPredicate(format: "phoneNumbers.@count > 0")
        return picker
    }

    func updateUIViewController(_ uiViewController: CNContactPickerViewController, context: Context) {}

    class Coordinator: NSObject, CNContactPickerDelegate {
        let onSelect: (String, String) -> Void

        init(onSelect: @escaping (String, String) -> Void) {
            self.onSelect = onSelect
        }

        func contactPicker(_ picker: CNContactPickerViewController, didSelect contact: CNContact) {
            let name = [contact.givenName, contact.familyName]
                .filter { !$0.isEmpty }
                .joined(separator: " ")

            if let phone = contact.phoneNumbers.first?.value.stringValue {
                onSelect(name.isEmpty ? "Unknown" : name, phone)
            }
        }
    }
}

// MARK: - MessageComposeView

struct MessageComposeView: UIViewControllerRepresentable {
    let recipients: [String]
    let body: String
    let onFinished: (MessageComposeResult) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onFinished: onFinished)
    }

    func makeUIViewController(context: Context) -> MFMessageComposeViewController {
        let controller = MFMessageComposeViewController()
        controller.recipients = recipients
        controller.body = body
        controller.messageComposeDelegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ uiViewController: MFMessageComposeViewController, context: Context) {}

    class Coordinator: NSObject, MFMessageComposeViewControllerDelegate {
        let onFinished: (MessageComposeResult) -> Void

        init(onFinished: @escaping (MessageComposeResult) -> Void) {
            self.onFinished = onFinished
        }

        func messageComposeViewController(
            _ controller: MFMessageComposeViewController,
            didFinishWith result: MessageComposeResult
        ) {
            controller.dismiss(animated: true)
            onFinished(result)
        }
    }
}

#Preview {
    InviteFriendsOnboardingView {
        print("Onboarding complete")
    }
}
