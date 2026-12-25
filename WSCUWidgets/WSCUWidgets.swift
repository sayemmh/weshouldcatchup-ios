import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit
import WSCUCore

@main
struct WSCUWidgetBundle: WidgetBundle {
    var body: some Widget {
        AroundLiveActivity()
        AroundControl()
    }
}

/// "I'm around" in Control Center, on the Lock Screen and on the Action button.
struct AroundControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sayem.WeShouldCatchUp.around") {
            ControlWidgetButton(action: GoAroundIntent()) {
                Label("I'm around", systemImage: "cup.and.saucer.fill")
            }
        }
        .displayName("I'm around")
        .description("Let a few friends know you've got time to talk.")
    }
}

struct AroundLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AroundAttributes.self) { context in
            LockScreenStatus(state: ShownState(context))
                .environment(\.colorScheme, .dark)
                .activityBackgroundTint(Palette.espresso)
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let state = ShownState(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Cup(isFull: state.kind != .over, hasSaucer: false).frame(width: 40, height: 40)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(state.title).type(.row).foregroundStyle(.white).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    state.countdown.type(.row).foregroundStyle(Palette.caramel).frame(width: 64, alignment: .trailing)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if state.hasButtons { StatusButtons().padding(.top, 4) }
                }
            } compactLeading: {
                Cup(isFull: state.kind != .over, hasSaucer: false).frame(width: 24, height: 24)
            } compactTrailing: {
                if state.kind == .asking {
                    Text("Still?").font(.caption.weight(.semibold)).foregroundStyle(Palette.caramel)
                } else {
                    state.countdown.font(.caption.weight(.semibold)).foregroundStyle(Palette.caramel).frame(maxWidth: 48)
                }
            } minimal: {
                Cup(isFull: state.kind != .over, hasSaucer: false).frame(width: 22, height: 22)
            }
            .keylineTint(Palette.caramel)
        }
    }
}

/// Works out what's true now, even if the server's update never reached the phone: the status
/// goes stale at the end time, which is itself the moment to ask.
struct ShownState {
    enum Kind { case around, asking, talking, over }
    var kind: Kind
    var start: Date
    var end: Date
    var friendName: String?

    init(_ context: ActivityViewContext<AroundAttributes>) {
        start = context.attributes.startedAt
        end = context.state.endDate
        friendName = context.state.friendName
        switch (context.state.phase, context.isStale) {
        case (.talking, _): kind = .talking
        case (.around, false): kind = .around
        case (.around, true): kind = .asking
        case (.checkIn, false): kind = .asking
        case (.checkIn, true): kind = .over
        }
    }

    var title: String {
        switch kind {
        case .around: "You're around"
        case .asking: "Still around?"
        case .talking: friendName.map { "Talking to \($0)" } ?? "Talking"
        case .over: "Not around any more"
        }
    }

    var hasButtons: Bool { kind == .around || kind == .asking }

    @ViewBuilder var countdown: some View {
        if kind == .around, end > .now {
            Text(timerInterval: Date.now...end, countsDown: true).monospacedDigit().multilineTextAlignment(.trailing)
        } else {
            Text("")
        }
    }
}

struct LockScreenStatus: View {
    var state: ShownState

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(alignment: .firstTextBaseline) {
                Text(state.title).type(.row)
                Spacer(minLength: 8)
                state.countdown.type(.small).foregroundStyle(Palette.muted).frame(maxWidth: 90, alignment: .trailing)
            }
            if state.kind == .around, state.end > state.start {
                ProgressView(timerInterval: state.start...state.end, countsDown: true, label: { EmptyView() }, currentValueLabel: { EmptyView() })
                    .progressViewStyle(.linear)
                    .tint(Palette.caramel)
            }
            if state.kind == .asking {
                Text("If you don't answer, it turns itself off.").type(.small).foregroundStyle(Palette.muted)
            }
            if state.hasButtons { StatusButtons() }
        }
        .foregroundStyle(.white)
        .padding(18)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

struct StatusButtons: View {
    var body: some View {
        HStack(spacing: 10) {
            Button(intent: StopAroundIntent()) {
                Text("Stop").type(.smallButton).frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.plain)
            .background(Color(hex: 0x4B3225), in: .capsule)
            .foregroundStyle(.white)

            Button(intent: StayLongerIntent()) {
                Text("30 more min").type(.smallButton).frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.plain)
            .background(Palette.caramel, in: .capsule)
            .foregroundStyle(Palette.espresso)
        }
    }
}
