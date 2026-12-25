"""Joins an Agora voice channel and holds a conversation there."""

import logging
import ssl
import threading
import time
from collections.abc import Iterator

# Agora's kit turns off certificate checks for the whole program when it loads. Put them back.
_checked = ssl._create_default_https_context
from agora.rtc.agora_base import (  # noqa: E402
    AgoraServiceConfig,
    AudioProfileType,
    AudioScenarioType,
    AudioSubscriptionOptions,
    ChannelProfileType,
    ClientRoleType,
    RTCConnConfig,
    RtcConnectionPublishConfig,
)
from agora.rtc.agora_service import AgoraService  # noqa: E402
from agora.rtc.audio_frame_observer import IAudioFrameObserver  # noqa: E402
from agora.rtc.rtc_connection_observer import IRTCConnectionObserver  # noqa: E402

ssl._create_default_https_context = _checked

from conversation import FRAME_BYTES, FRAME_MS, RATE, Conversation  # noqa: E402

log = logging.getLogger("test-friend")
CONNECT_WITHIN_S = 15


class CouldNotJoin(Exception):
    pass


class Events(IRTCConnectionObserver):
    def __init__(self, conversation: Conversation):
        self.conversation = conversation
        self.settled = threading.Event()
        self.connected = False
        self.lost = False

    def on_connected(self, conn, info, reason):
        self.connected = True
        self.settled.set()

    def on_connection_failure(self, conn, info, reason):
        log.warning("Could not connect, reason %s", reason)
        self.lost = True
        self.settled.set()

    def on_disconnected(self, conn, info, reason):
        self.lost = True
        self.settled.set()

    def on_user_joined(self, conn, user_id):
        self.conversation.friend_arrived()

    def on_user_left(self, conn, user_id, reason):
        self.conversation.friend_left()


class Ears(IAudioFrameObserver):
    def __init__(self, conversation: Conversation):
        self.conversation = conversation

    def on_playback_audio_frame_before_mixing(self, user, channel, uid, frame, vad_state, vad_bytes):
        self.conversation.hear(bytes(frame.buffer))
        return 1


class Voice:
    """One per process: Agora's engine is shared by every call."""

    def __init__(self, app_id: str, folder: str):
        self.app_id = app_id
        config = AgoraServiceConfig()
        config.appid = app_id
        config.audio_scenario = AudioScenarioType.AUDIO_SCENARIO_CHORUS
        config.log_path = f"{folder}/agora.log"
        config.data_dir = config.config_dir = folder
        self._service = AgoraService()
        if (result := self._service.initialize(config)) != 0:
            raise CouldNotJoin(f"Agora's engine did not start ({result})")

    def talk(self, channel: str, token: str, uid: int, conversation: Conversation) -> Iterator[None]:
        """Yields once it is in the channel, then talks until the conversation is over."""
        connection = self._service.create_rtc_connection(
            RTCConnConfig(
                auto_subscribe_audio=1,
                client_role_type=ClientRoleType.CLIENT_ROLE_BROADCASTER,
                channel_profile=ChannelProfileType.CHANNEL_PROFILE_LIVE_BROADCASTING,
                audio_subs_options=AudioSubscriptionOptions(
                    pcm_data_only=1, bytes_per_sample=2, number_of_channels=1, sample_rate_hz=RATE
                ),
            ),
            # Not the kit's "AI server" setting: that one needs a matching setting in the app.
            RtcConnectionPublishConfig(
                audio_profile=AudioProfileType.AUDIO_PROFILE_DEFAULT,
                audio_scenario=AudioScenarioType.AUDIO_SCENARIO_CHORUS,
            ),
        )
        if not connection or not connection.conn_handle:
            raise CouldNotJoin("No connection")
        events = Events(conversation)
        try:
            connection.register_observer(events)
            connection.get_local_user().set_playback_audio_frame_before_mixing_parameters(1, RATE)
            connection.register_audio_frame_observer(Ears(conversation), 0, None)
            if (result := connection.connect(token, channel, str(uid))) != 0:
                raise CouldNotJoin(f"Agora refused to connect ({result})")
            if not events.settled.wait(CONNECT_WITHIN_S) or not events.connected:
                raise CouldNotJoin("Never got into the channel")
            connection.publish_audio()
            yield
            self._speak(connection, conversation, events)
        finally:
            connection.disconnect()
            connection.release()

    @staticmethod
    def _speak(connection, conversation: Conversation, events: Events) -> None:
        due = time.monotonic()
        while not events.lost and (frame := conversation.next_frame()) is not None:
            assert len(frame) == FRAME_BYTES
            connection.push_audio_pcm_data(bytearray(frame), RATE, 1)
            due += FRAME_MS / 1000
            time.sleep(max(0.0, due - time.monotonic()))
