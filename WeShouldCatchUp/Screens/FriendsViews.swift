import SwiftUI
import WSCUCore

struct FriendsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var chosen: Friend?
    private let phrases = Phrases()

    private var isEmpty: Bool {
        let list = store.friendsList
        return list.friends.isEmpty && list.requests.isEmpty && list.invites.isEmpty
    }

    var body: some View {
        Page {
            LazyVStack(alignment: .leading, spacing: 0) {
                SheetTitle("Friends")
                if isEmpty {
                    Text(store.hasLoadedFriends ? "Nobody here yet. Invite someone you've been meaning to call." : "Loading")
                        .type(.body).foregroundStyle(Palette.muted)
                }
                ForEach(store.friendsList.asking) { request in
                    Row {
                        TitleAndDetail(title: request.user.name, detail: "Wants to catch up with you")
                    } end: {
                        HStack(spacing: 8) {
                            Button("No") { Task { await store.answer(request, yes: false) } }
                                .buttonStyle(RowButton()).accessibilityLabel("Say no to \(request.user.name)")
                            Button("Yes") { Task { await store.answer(request, yes: true) } }
                                .buttonStyle(RowButton(isMain: true)).accessibilityLabel("Say yes to \(request.user.name)")
                        }
                    }
                }
                ForEach(store.friendsList.sorted(at: store.now)) { friend in
                    Row {
                        Button { chosen = friend } label: {
                            TitleAndDetail(title: friend.user.name, detail: phrases.friendLine(friend, now: store.now), hasDot: friend.isAround)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("How often you catch up, and more")
                    } end: {
                        if friend.isAround {
                            Button("Talk") { Task { await store.talk(to: friend) } }
                                .buttonStyle(RowButton(isMain: true)).accessibilityLabel("Talk to \(friend.user.name)")
                        }
                    }
                }
                ForEach(store.friendsList.asked) { request in
                    Row { TitleAndDetail(title: request.user.name, detail: "Asked, not answered yet") } end: {}
                }
                ForEach(store.friendsList.invites) { invite in
                    Row {
                        TitleAndDetail(title: invite.name ?? "Someone", detail: "Invited, not here yet")
                    } end: {
                        Menu {
                            if let url = invite.url { ShareLink("Send again", item: InviteChoices.text(for: InviteLink(token: invite.token, url: url))) }
                            Button("Cancel invite", role: .destructive) { Task { await store.cancel(invite) } }
                        } label: {
                            Image(systemName: "ellipsis").font(.system(size: 20)).frame(width: 44, height: 44).contentShape(.rect)
                        }
                        .accessibilityLabel("Invite options for \(invite.name ?? "this person")")
                    }
                }
            }
        } actions: {
            Button("Invite someone") { router.sheet = .invite }.buttonStyle(MainButton())
        }
        .sheet(item: $chosen) { friend in
            FriendView(catchupId: friend.catchupId).presentationBackground(Palette.page)
        }
        .task { await store.refreshFriends() }
    }
}

struct FriendView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    var catchupId: String
    @State private var isReporting = false
    @State private var isRemoving = false
    @State private var isBlocking = false
    private let phrases = Phrases()

    private var friend: Friend? { store.friendsList.friends.first { $0.catchupId == catchupId } }

    var body: some View {
        if let friend {
            Page {
                VStack(alignment: .leading, spacing: 0) {
                    SheetTitle(friend.user.name)
                    Text(phrases.friendLine(friend, now: store.now)).type(.body).foregroundStyle(Palette.muted)
                    if friend.callCount > 0 {
                        Text(friend.callCount == 1 ? "1 catch-up so far" : "\(friend.callCount) catch-ups so far").type(.body).foregroundStyle(Palette.muted)
                    }
                    Row {
                        TitleAndDetail(title: "Catch up", detail: "If you each pick differently, the longer gap wins", style: .row)
                    } end: {
                        RhythmMenu(friend: friend) { Text(phrases.rhythm(days: friend.rhythmDays)).underline() }
                    }
                    .padding(.top, 28)
                    Row { Button("Remove from your list") { isRemoving = true }.buttonStyle(PlainButton()) } end: {}
                    Row { Button("Report a problem") { isReporting = true }.buttonStyle(PlainButton()) } end: {}
                    Row { Button("Block") { isBlocking = true }.buttonStyle(PlainButton(color: Palette.danger)) } end: {}
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } actions: {
                if friend.isAround {
                    Button("Talk to \(friend.user.name)") { Task { await store.talk(to: friend) } }.buttonStyle(MainButton())
                }
            }
            .sheet(isPresented: $isReporting) { ReportView(friend: friend) }
            .confirmationDialog("Remove \(friend.user.name)?", isPresented: $isRemoving, titleVisibility: .visible) {
                Button("Remove", role: .destructive) { Task { if await store.remove(friend) { dismiss() } } }
            } message: { Text("You'll both come off each other's list. They won't be told.") }
            .confirmationDialog("Block \(friend.user.name)?", isPresented: $isBlocking, titleVisibility: .visible) {
                Button("Block", role: .destructive) { Task { if await store.block(friend.user) { dismiss() } } }
            } message: { Text("They can't see you, find you or call you. They won't be told.") }
        } else {
            Color.clear.onAppear { dismiss() }
        }
    }
}

struct ReportView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    var friend: Friend
    @State private var reason: ReportReason?
    @State private var details = ""
    @State private var alsoBlock = true
    @State private var isSending = false

    var body: some View {
        Page {
            VStack(alignment: .leading, spacing: 0) {
                SheetTitle("Report \(friend.user.name)")
                Text("What happened? We read every report, and they won't be told.").type(.body).foregroundStyle(Palette.muted).padding(.bottom, 16)
                ForEach(ReportReason.allCases, id: \.self) { choice in
                    Row {
                        Button { reason = choice } label: {
                            HStack {
                                Text(choice.label).type(.row)
                                Spacer()
                                if reason == choice { Image(systemName: "checkmark").font(.system(size: 18, weight: .medium)) }
                            }
                            .frame(minHeight: 44)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(reason == choice ? .isSelected : [])
                    } end: {}
                }
                Row {
                    TextField("", text: $details, prompt: Text("Anything else we should know").foregroundStyle(Palette.muted), axis: .vertical)
                        .type(.body).lineLimit(1...6)
                        .accessibilityLabel("Anything else we should know")
                } end: {}
                Row { Toggle(isOn: $alsoBlock) { Text("Block them too").type(.row) }.tint(Palette.accent) } end: {}
            }
        } actions: {
            Button("Send report") {
                guard let reason else { return }
                Task {
                    isSending = true
                    let words = details.trimmingCharacters(in: .whitespacesAndNewlines)
                    if await store.report(friend, reason: reason, details: words.isEmpty ? nil : words, block: alsoBlock) { dismiss() }
                    isSending = false
                }
            }
            .buttonStyle(MainButton(isWorking: isSending)).disabled(reason == nil || isSending)
        }
        .presentationBackground(Palette.page)
        .overlay { NoticeBar() }
    }
}
