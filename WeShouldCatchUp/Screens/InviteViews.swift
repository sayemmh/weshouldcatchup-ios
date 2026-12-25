import SwiftUI
import WSCUCore

struct InviteView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                SheetTitle("Invite")
                Text("Who have you been meaning to call?").type(.body).foregroundStyle(Palette.muted).padding(.bottom, 12)
                InviteChoices()
            }
            .padding(.horizontal, Layout.side)
            .padding(.bottom, 32)
        }
        .foregroundStyle(Palette.ink)
    }
}

/// The three ways to add someone. One person at a time, always: that's what makes it mean something.
struct InviteChoices: View {
    @Environment(AppStore.self) private var store
    private let contacts = Services.shared.contacts

    private enum Lookup: Equatable { case notAsked, looking, found([KnownPerson]), failed, denied }
    @State private var lookup = Lookup.notAsked
    @State private var asked: Set<String> = []
    @State private var isMaking = false
    @State private var message: ReadyMessage?
    @State private var myLink: InviteLink?
    @State private var isResetting = false

    private struct ReadyMessage: Identifiable {
        let id = UUID()
        var contact: PickedContact
        var link: InviteLink
    }

    static func text(for link: InviteLink) -> String {
        "We should catch up. I'm on WSCU: when we're both around, it connects us on a call. \(link.url.absoluteString)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            alreadyHere
            Row {
                TitleAndDetail(title: "Someone in your contacts", detail: "Text them a link that's only for them", style: .row)
            } end: {
                Button("Pick") { Task { if let picked = await ContactPicker.pick() { await invite(picked) } } }.buttonStyle(RowButton(isMain: true)).disabled(isMaking)
            }
            Row {
                TitleAndDetail(title: "Your own link", detail: "Share it anywhere. You say yes to each person", style: .row)
            } end: {
                if let myLink {
                    ShareLink(item: myLink.url, message: Text("We should catch up.")) { Text("Share") }.buttonStyle(RowButton())
                } else {
                    Button("Share") {}.buttonStyle(RowButton()).disabled(true)
                }
            }
            if myLink != nil {
                Button("Replace your link") { isResetting = true }.buttonStyle(PlainButton()).underline()
            }
        }
        .task {
            myLink = await store.myLink()
            if contacts.access == .allowed { await look() } else if contacts.access == .denied { lookup = .denied }
        }
        .sheet(item: $message) { ready in
            if MessageComposer.isAvailable {
                MessageComposer(to: ready.contact.number, text: Self.text(for: ready.link)) { sent in
                    message = nil
                    if sent { store.notice = AppStore.Notice("Sent. You'll hear when \(ready.contact.name) is in.") }
                }
                .ignoresSafeArea()
            } else {
                ShareByHand(name: ready.contact.name, link: ready.link)
                    .presentationDetents([.medium])
                    .presentationBackground(Palette.page)
            }
        }
        .confirmationDialog("Replace your link?", isPresented: $isResetting, titleVisibility: .visible) {
            Button("Replace", role: .destructive) { Task { if let new = await store.myLink(reset: true) { myLink = new } } }
        } message: {
            Text("The old one stops working everywhere you've shared it. Friends you already have stay.")
        }
    }

    @ViewBuilder private var alreadyHere: some View {
        switch lookup {
        case .notAsked, .looking, .failed:
            Row {
                TitleAndDetail(
                    title: "See who's already here",
                    detail: lookup == .failed ? "Couldn't check just now" : "Checks your contacts. Names stay on your phone", style: .row)
            } end: {
                Button(lookup == .looking ? "Looking" : (lookup == .failed ? "Try again" : "Look")) {
                    Task { if await contacts.ask() { await look() } else { lookup = .denied } }
                }
                .buttonStyle(RowButton()).disabled(lookup == .looking)
            }
        case .found(let people):
            ForEach(people) { person in
                Row {
                    TitleAndDetail(title: person.name, detail: "Already here", style: .row)
                } end: {
                    Button(asked.contains(person.id) ? "Asked" : "Ask") {
                        Task { if await store.ask(person) { asked.insert(person.id) } }
                    }
                    .buttonStyle(RowButton()).disabled(asked.contains(person.id))
                }
            }
            if people.isEmpty {
                Row { TitleAndDetail(title: "Nobody new is here yet", detail: "You could be the one who brings them", style: .row) } end: {}
            }
        case .denied:
            Row {
                TitleAndDetail(title: "See who's already here", detail: "Contacts are off for WSCU", style: .row)
            } end: {
                Button("Turn on") { URL(string: UIApplication.openSettingsURLString).map { UIApplication.shared.open($0) } }
                    .buttonStyle(RowButton())
            }
        }
    }

    private func look() async {
        lookup = .looking
        let names = await contacts.hashedNames()
        if let people = await store.peopleAlreadyHere(names: names) { lookup = .found(people) } else { lookup = .failed }
    }

    private func invite(_ contact: PickedContact) async {
        isMaking = true
        defer { isMaking = false }
        let hash = PhoneNumbers.normalize(contact.number, region: contacts.region).map(PhoneNumbers.hash)
        guard let link = await store.createInvite(name: contact.name, phoneHash: hash) else { return }
        message = ReadyMessage(contact: contact, link: link)
    }
}

/// When this device can't send texts.
private struct ShareByHand: View {
    var name: String
    var link: InviteLink

    var body: some View {
        Page {
            VStack(alignment: .leading, spacing: 12) {
                SheetTitle("A link for \(name)")
                Text("It only works for one person.").type(.body).foregroundStyle(Palette.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } actions: {
            ShareLink(item: InviteChoices.text(for: link)) { Text("Share it") }.buttonStyle(MainButton())
        }
    }
}

/// Someone's link was opened.
struct AcceptInviteView: View {
    @Environment(AppStore.self) private var store
    var invite: AppStore.PendingInvite
    @State private var isAnswering = false

    var body: some View {
        Page(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 16) {
                    Cup(handle: 140).frame(width: 120, height: 120)
                    Cup(isFull: false, handle: 38).frame(width: 120, height: 120)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 20)
                Text("\(invite.info.inviterName) wants to catch up").type(.title).accessibilityAddTraits(.isHeader)
                Text(invite.info.kind == .personal
                    ? "Say yes and you'll hear when either of you is around."
                    : "Say yes and we'll check with \(invite.info.inviterName). Then you'll hear when either of you is around.")
                    .type(.body).foregroundStyle(Palette.muted)
            }
        } actions: {
            Button("Yes, let's") {
                Task {
                    isAnswering = true
                    await store.answerInvite(yes: true)
                    isAnswering = false
                }
            }
            .buttonStyle(MainButton(isWorking: isAnswering)).disabled(isAnswering)
            Button("Not now") { Task { await store.answerInvite(yes: false) } }.buttonStyle(PlainButton())
        }
        .overlay { NoticeBar() }
    }
}
