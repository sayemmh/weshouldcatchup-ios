import AgoraRtcKit
import AVFoundation
import Foundation
import WSCUCore

/// Voice calls between two people, over Agora.
@MainActor final class AgoraVoice: NSObject, Voice {
    private var engine: AgoraRtcEngineKit?
    private var listener: VoiceListener?

    func requestMicrophone() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: true
        case .denied: false
        default: await AVAudioApplication.requestRecordPermission()
        }
    }

    func join(_ pass: VoicePass) -> AsyncStream<VoiceEvent> {
        leave()
        let (events, continuation) = AsyncStream.makeStream(of: VoiceEvent.self)
        let listener = VoiceListener(continuation)
        self.listener = listener

        let config = AgoraRtcEngineConfig()
        config.appId = Config.agoraAppID
        let engine = AgoraRtcEngineKit.sharedEngine(with: config, delegate: listener)
        self.engine = engine
        engine.setChannelProfile(.communication)
        engine.setAudioProfile(.speechStandard)
        engine.disableVideo()
        engine.enableAudio()
        engine.setDefaultAudioRouteToSpeakerphone(false)

        let options = AgoraRtcChannelMediaOptions()
        options.channelProfile = .communication
        options.clientRoleType = .broadcaster
        options.publishMicrophoneTrack = true
        options.autoSubscribeAudio = true
        let result = engine.joinChannel(
            byToken: pass.agoraToken, channelId: pass.agoraChannel, uid: UInt(pass.uid), mediaOptions: options)
        if result != 0 { continuation.yield(.failed) }
        return events
    }

    func renew(token: String) { engine?.renewToken(token) }
    func setMuted(_ muted: Bool) { engine?.muteLocalAudioStream(muted) }
    func setSpeaker(_ on: Bool) { engine?.setEnableSpeakerphone(on) }

    func leave() {
        listener?.finish()
        listener = nil
        guard let engine else { return }
        engine.leaveChannel(nil)
        self.engine = nil
        AgoraRtcEngineKit.destroy()
        // Lets music or a podcast pick up where it left off.
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// Turns Agora's callbacks into the few events the app cares about.
private final class VoiceListener: NSObject, AgoraRtcEngineDelegate {
    private let events: AsyncStream<VoiceEvent>.Continuation
    private var wasReconnecting = false

    init(_ events: AsyncStream<VoiceEvent>.Continuation) { self.events = events }

    func finish() { events.finish() }

    func rtcEngine(_ engine: AgoraRtcEngineKit, didJoinChannel channel: String, withUid uid: UInt, elapsed: Int) {
        events.yield(.joined)
    }
    func rtcEngine(_ engine: AgoraRtcEngineKit, didJoinedOfUid uid: UInt, elapsed: Int) {
        events.yield(.friendJoined)
    }
    func rtcEngine(_ engine: AgoraRtcEngineKit, didOfflineOfUid uid: UInt, reason: AgoraUserOfflineReason) {
        events.yield(.friendLeft)
    }
    func rtcEngine(_ engine: AgoraRtcEngineKit, tokenPrivilegeWillExpire token: String) {
        events.yield(.passExpiring)
    }
    func rtcEngineRequestToken(_ engine: AgoraRtcEngineKit) {
        events.yield(.passExpiring)
    }
    func rtcEngine(
        _ engine: AgoraRtcEngineKit, connectionChangedTo state: AgoraConnectionState, reason: AgoraConnectionChangedReason
    ) {
        switch state {
        case .reconnecting:
            wasReconnecting = true
            events.yield(.reconnecting)
        case .connected where wasReconnecting:
            wasReconnecting = false
            events.yield(.reconnected)
        case .failed:
            events.yield(.failed)
        default: break
        }
    }
}
