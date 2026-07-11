import SwiftUI

// MARK: - CallHistoryView

struct CallHistoryView: View {

    @Environment(\.dismiss) private var dismiss

    @State private var calls: [CallHistoryItem] = []
    @State private var isLoading: Bool = false
    @State private var errorMessage: String?

    private let api = APIService.shared

    var body: some View {
        NavigationStack {
            ZStack {
                Palette.canvas
                    .ignoresSafeArea()

                Group {
                    if isLoading {
                        loadingView
                    } else if calls.isEmpty {
                        emptyStateView
                    } else {
                        callListView
                    }
                }
            }
            .navigationTitle("Call History")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    TextButton(title: "Close") {
                        dismiss()
                    }
                }
            }
            .task {
                await fetchHistory()
            }
        }
    }

    // MARK: - Loading View

    private var loadingView: some View {
        VStack(spacing: Space.md) {
            ProgressView()
            Text("Loading...")
                .font(Typography.footnote)
                .foregroundColor(Palette.inkSecondary)
        }
    }

    // MARK: - Empty State

    private var emptyStateView: some View {
        VStack(spacing: Space.md) {
            Image(systemName: "phone")
                .font(.system(size: 40, weight: .light))
                .foregroundColor(Palette.inkTertiary)

            Text("No calls yet")
                .font(Typography.titleSmall)
                .foregroundColor(Palette.ink)

            Text("Tap I'm Free to get started.")
                .font(Typography.body)
                .foregroundColor(Palette.inkSecondary)
        }
        .padding(.horizontal, Space.xxl)
    }

    // MARK: - Call List

    private var callListView: some View {
        ScrollView {
            LazyVStack(spacing: Space.sm) {
                ForEach(calls) { call in
                    callRow(call)
                }
            }
            .padding(.horizontal, Space.lg)
            .padding(.top, Space.md)
        }
    }

    // MARK: - Call Row

    private func callRow(_ call: CallHistoryItem) -> some View {
        Card {
            HStack(spacing: Space.md) {
                // Avatar
                AvatarView(name: call.otherUser.name, size: 42)

                // Details
                VStack(alignment: .leading, spacing: Space.xs) {
                    Text(call.otherUser.name)
                        .font(Typography.headline)
                        .foregroundColor(Palette.ink)

                    HStack(spacing: Space.sm) {
                        Text(formattedDate(call.startedAt))
                            .font(Typography.caption)
                            .foregroundColor(Palette.inkSecondary)

                        if let duration = call.duration {
                            Text(formattedCallDuration(duration))
                                .font(Typography.caption)
                                .foregroundColor(Palette.inkSecondary)
                        }
                    }
                }

                Spacer()

                Image(systemName: "phone")
                    .font(.system(size: 12, weight: .regular))
                    .foregroundColor(Palette.inkTertiary)
            }
        }
    }

    // MARK: - Formatting Helpers

    /// Formats an ISO 8601 date string as a relative date (e.g. "Yesterday", "Jan 15").
    private func formattedDate(_ isoString: String) -> String {
        guard let date = ISO8601DateFormatter().date(from: isoString) else {
            return isoString
        }

        let calendar = Calendar.current
        let now = Date()

        if calendar.isDateInToday(date) {
            return "Today"
        } else if calendar.isDateInYesterday(date) {
            return "Yesterday"
        } else {
            let formatter = DateFormatter()
            if calendar.component(.year, from: date) == calendar.component(.year, from: now) {
                formatter.dateFormat = "MMM d"
            } else {
                formatter.dateFormat = "MMM d, yyyy"
            }
            return formatter.string(from: date)
        }
    }

    /// Formats a duration in seconds to a human-readable string (e.g. "12 min", "3 min 45 sec").
    private func formattedCallDuration(_ seconds: Int) -> String {
        let minutes = seconds / 60
        let secs = seconds % 60

        if minutes == 0 {
            return "\(secs) sec"
        } else if secs == 0 {
            return "\(minutes) min"
        } else {
            return "\(minutes) min \(secs) sec"
        }
    }

    // MARK: - Fetch

    @MainActor
    private func fetchHistory() async {
        isLoading = true
        errorMessage = nil
        do {
            calls = try await api.fetchCallHistory()
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }
}

// MARK: - Preview

#Preview {
    CallHistoryView()
}
