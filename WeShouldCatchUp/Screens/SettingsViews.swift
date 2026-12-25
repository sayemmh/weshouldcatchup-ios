import SwiftUI
import WSCUCore

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @Environment(SignIn.self) private var signIn
    @Environment(Notifications.self) private var notifications
    @Environment(\.openURL) private var openURL
    @State private var page: SubPage?
    @State private var name = ""
    @State private var isSigningOut = false
    @State private var isDeleting = false
    @State private var isLeaving = false
    private let phrases = Phrases()

    enum SubPage: String, Identifiable { case history, blocked, quiet; var id: String { rawValue } }

    private var limit: Int { store.user?.dailyLimit ?? 4 }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SheetTitle("Settings")

                heading("You")
                Row {
                    TextField("Your name", text: $name).type(.row).submitLabel(.done).textContentType(.givenName).onSubmit(saveName)
                        .frame(minHeight: 44)
                } end: {
                    if !name.isEmpty, name != store.user?.displayName { Button("Save", action: saveName).buttonStyle(RowButton(isMain: true)) }
                }
                Row {
                    Toggle(isOn: discoverable) {
                        TitleAndDetail(title: "Contacts can find you", detail: "Only people who already have your number", style: .row)
                    }
                    .tint(Palette.accent)
                } end: {}
                link("Past catch-ups") { page = .history }

                heading("Notifications")
                if notifications.permission == .denied || notifications.permission == .notAsked {
                    Row {
                        TitleAndDetail(title: "Notifications are off", detail: "You'll only hear while WSCU is open", style: .row)
                    } end: {
                        Button("Turn on") {
                            if notifications.permission == .denied { notifications.openSettings() } else { Task { await notifications.ask() } }
                        }
                        .buttonStyle(RowButton(isMain: true))
                    }
                }
                Row {
                    Stepper(value: dailyLimit, in: 0...20) {
                        TitleAndDetail(
                            title: limit == 0 ? "None when a friend's around" : "Up to \(limit) a day",
                            detail: limit == 0 ? "You can still open WSCU to see who is" : "When a friend's around, across everyone", style: .row)
                    }
                    .accessibilityValue(limit == 0 ? "None" : "Up to \(limit) a day")
                } end: {}
                link("Hours when you never want any", detail: quietSummary) { page = .quiet }

                heading("Help")
                link("Blocked people") { page = .blocked }
                link("Get help") { openURL(Config.support) }
                link("Terms") { openURL(Config.terms) }
                link("Privacy") { openURL(Config.privacy) }

                heading("Leaving")
                link("Sign out") { isSigningOut = true }
                Row {
                    Button("Delete your account") { isDeleting = true }.buttonStyle(PlainButton(color: Palette.danger))
                } end: {}
            }
            .padding(.horizontal, Layout.side)
            .padding(.bottom, 40)
        }
        .foregroundStyle(Palette.ink)
        .disabled(isLeaving)
        .overlay { if isLeaving { ProgressView() } }
        .onAppear { name = store.user?.displayName ?? "" }
        .task { await notifications.refresh() }
        .sheet(item: $page) { page in
            Group {
                switch page {
                case .history: HistoryView()
                case .blocked: BlockedView()
                case .quiet: QuietTimesView()
                }
            }
            .foregroundStyle(Palette.ink)
            .presentationBackground(Palette.page)
        }
        .confirmationDialog("Sign out?", isPresented: $isSigningOut, titleVisibility: .visible) {
            Button("Sign out") { leave { true } }
        } message: { Text("You'll stop being around, and this phone won't get notifications.") }
        .confirmationDialog("Delete your account?", isPresented: $isDeleting, titleVisibility: .visible) {
            Button("Delete everything", role: .destructive) { leave { await store.deleteAccount() } }
        } message: { Text("Your name, number, friends and history are deleted straight away. This can't be undone.") }
    }

    private func leave(_ work: @escaping () async -> Bool) {
        Task {
            isLeaving = true
            await store.prepareToSignOut()
            // If deleting failed they're still here, so put this phone back on the list.
            if await work() { signIn.signOut() } else { await store.load() }
            isLeaving = false
        }
    }

    private func saveName() { Task { _ = await store.saveName(name) } }

    private var discoverable: Binding<Bool> {
        Binding(get: { store.user?.discoverable ?? true }, set: { on in Task { await store.setDiscoverable(on) } })
    }
    private var dailyLimit: Binding<Int> {
        Binding(get: { limit }, set: { new in Task { await store.setDailyLimit(new) } })
    }
    private var quietSummary: String {
        let times = store.user?.quietTimes ?? []
        if times.isEmpty { return "None set. A Focus always works too" }
        return times.map { "\(phrases.quietDays($0)), \(phrases.quietTime($0))" }.joined(separator: "\n")
    }

    private func heading(_ text: String) -> some View {
        Text(text).type(.small).foregroundStyle(Palette.muted).padding(.top, 28).padding(.bottom, 8).accessibilityAddTraits(.isHeader)
    }

    private func link(_ title: String, detail: String? = nil, action: @escaping () -> Void) -> some View {
        Row {
            Button(action: action) {
                TitleAndDetail(title: title, detail: detail, style: .row)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain)
        } end: {}
    }
}

private struct QuietTimesView: View {
    @Environment(AppStore.self) private var store
    @State private var times: [QuietTime] = []
    @State private var hasLoaded = false
    private let phrases = Phrases()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SheetTitle("Quiet hours")
                Text("No notifications in these hours, on top of any Focus you use.").type(.body).foregroundStyle(Palette.muted).padding(.bottom, 16)
                ForEach(times.indices, id: \.self) { index in
                    Row {
                        VStack(alignment: .leading, spacing: 12) {
                            HStack {
                                DatePicker("From", selection: minutes(index, \.startMinute), displayedComponents: .hourAndMinute).labelsHidden().accessibilityLabel("From")
                                Text("to").type(.body)
                                DatePicker("To", selection: minutes(index, \.endMinute), displayedComponents: .hourAndMinute).labelsHidden().accessibilityLabel("To")
                                Spacer()
                                Button { times.remove(at: index) } label: { Image(systemName: "xmark").font(.system(size: 16)).frame(width: 44, height: 44) }
                                    .accessibilityLabel("Remove these hours")
                            }
                            days(index)
                        }
                    } end: {}
                }
                Button(times.isEmpty ? "Add hours" : "Add more hours") {
                    times.append(QuietTime(startMinute: 22 * 60, endMinute: 8 * 60))
                }
                .buttonStyle(OutlineButton()).padding(.top, 20)
            }
            .padding(.horizontal, Layout.side)
            .padding(.bottom, 32)
        }
        .onAppear {
            times = store.user?.quietTimes ?? []
            hasLoaded = true
        }
        .onChange(of: times) { _, new in
            // Hours with no days or no length would do nothing, so they aren't saved.
            let useful = new.filter { !$0.days.isEmpty && $0.startMinute != $0.endMinute }
            if hasLoaded, useful != store.user?.quietTimes { Task { await store.setQuietTimes(useful) } }
        }
        .overlay { NoticeBar() }
    }

    private func minutes(_ index: Int, _ key: WritableKeyPath<QuietTime, Int>) -> Binding<Date> {
        Binding(
            get: {
                guard times.indices.contains(index) else { return .now }
                let minute = times[index][keyPath: key]
                return Calendar.current.date(bySettingHour: minute / 60 % 24, minute: minute % 60, second: 0, of: .now) ?? .now
            },
            set: { date in
                guard times.indices.contains(index) else { return }
                let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
                times[index][keyPath: key] = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
            })
    }

    private func days(_ index: Int) -> some View {
        let names = Calendar.current.veryShortStandaloneWeekdaySymbols, full = Calendar.current.weekdaySymbols
        return HStack(spacing: 4) {
            ForEach(0..<7, id: \.self) { day in
                let isOn = times.indices.contains(index) && times[index].days.contains(day)
                Button {
                    guard times.indices.contains(index) else { return }
                    var chosen = Set(times[index].days)
                    if isOn { chosen.remove(day) } else { chosen.insert(day) }
                    times[index].days = chosen.sorted()
                } label: {
                    Text(names[day]).type(.smallButton).frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(isOn ? Palette.onFill : Palette.ink)
                        .background(isOn ? Palette.fill : .clear, in: .rect(cornerRadius: 12))
                        .overlay { if !isOn { RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.line, lineWidth: 1) } }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(full[day])
                .accessibilityAddTraits(isOn ? .isSelected : [])
            }
        }
    }
}

private struct BlockedView: View {
    @Environment(AppStore.self) private var store
    @State private var people: [Person]?
    @State private var hasFailed = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SheetTitle("Blocked")
                if hasFailed { Text("Couldn't load this just now.").type(.body).foregroundStyle(Palette.muted) }
                else if people?.isEmpty == true { Text("Nobody.").type(.body).foregroundStyle(Palette.muted) }
                ForEach(people ?? []) { person in
                    Row { Text(person.name).type(.person) } end: {
                        Button("Unblock") { Task { if await store.unblock(person) { people?.removeAll { $0 == person } } } }.buttonStyle(RowButton())
                    }
                }
            }
            .padding(.horizontal, Layout.side)
        }
        .task {
            people = await store.blockedPeople()
            hasFailed = people == nil
        }
    }
}

private struct HistoryView: View {
    @Environment(AppStore.self) private var store
    @State private var calls: [PastCall]?
    @State private var hasFailed = false
    private let phrases = Phrases()

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                SheetTitle("Past catch-ups")
                if hasFailed { Text("Couldn't load this just now.").type(.body).foregroundStyle(Palette.muted) }
                else if calls?.isEmpty == true { Text("Your calls will show up here.").type(.body).foregroundStyle(Palette.muted) }
                ForEach(calls ?? []) { call in
                    Row {
                        TitleAndDetail(
                            title: call.otherUser.name,
                            detail: "\(call.durationSeconds < 60 ? "Under a minute" : phrases.spokenDuration(minutes: call.durationSeconds / 60)), \(phrases.ago(call.startedAt, now: store.now))")
                    } end: {}
                }
            }
            .padding(.horizontal, Layout.side)
        }
        .task {
            calls = await store.callHistory()
            hasFailed = calls == nil
        }
    }
}
