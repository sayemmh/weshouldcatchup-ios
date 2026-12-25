"""What the test friend says and when. Plain logic: sound goes in and out 10 ms at a time."""

from __future__ import annotations

import math
import threading
import wave
from array import array
from pathlib import Path

RATE = 16_000
FRAME_MS = 10
FRAME_BYTES = RATE * FRAME_MS // 1000 * 2  # 16-bit, one channel
SILENCE = bytes(FRAME_BYTES)

SPEECH_LEVEL = 500  # Quiet rooms sit well below this, speech well above.
MIN_SPEECH_MS = 200
PAUSE_ENDS_TURN_MS = 1_200
LONGEST_TURN_MS = 8_000
KEEP_BEFORE_SPEECH_MS = 200
WAIT_FOR_FRIEND_MS = 65_000  # The server gives a call 60 seconds to connect.
LONGEST_CALL_MS = 180_000
SILENT_TURNS_BEFORE_BYE = 2


def beep() -> bytes:
    count = RATE // 5
    fade = RATE // 100
    samples = array("h")
    for i in range(count):
        edge = min(1.0, i / fade, (count - i) / fade)
        samples.append(round(5_000 * edge * math.sin(2 * math.pi * 660 * i / RATE)))
    return samples.tobytes()


def pause(ms: int) -> bytes:
    return SILENCE * (ms // FRAME_MS)


def load_sounds(folder: Path) -> dict[str, bytes]:
    sounds = {}
    for path in sorted(folder.glob("*.wav")):
        with wave.open(str(path)) as file:
            assert (file.getframerate(), file.getnchannels(), file.getsampwidth()) == (RATE, 1, 2), path
            sounds[path.stem] = file.readframes(file.getnframes())
    return sounds


def is_loud(frame: bytes) -> bool:
    samples = array("h", frame)
    return sum(s * s for s in samples) > SPEECH_LEVEL**2 * max(1, len(samples))


class Conversation:
    """
    Greets, then takes turns: listens, plays back what it heard, and asks again. It never listens
    while it talks, so it can't end up echoing itself.

    `next_frame` is called by one thread every 10 ms, `hear` and the arrivals by another.
    """

    def __init__(self, sounds: dict[str, bytes], coming_back: bool):
        self._sounds = sounds
        self._coming_back = coming_back
        self._lock = threading.Lock()
        self._friend_here = False
        self._friend_left = False
        self._listening = False
        self._heard: list[bytes] = []
        self._frames = self._script()

    def friend_arrived(self) -> None:
        self._friend_here = True

    def friend_left(self) -> None:
        self._friend_left = True

    def hear(self, sound: bytes) -> None:
        with self._lock:
            if self._listening:
                self._heard.append(bytes(sound))

    def next_frame(self) -> bytes | None:
        """The next 10 ms to say, or None once the call is over."""
        if self._friend_left:
            return None
        return next(self._frames, None)

    # Written as a script: each `yield` is 10 ms going by.

    def _script(self):
        waited = 0
        while not self._friend_here:
            if waited >= WAIT_FOR_FRIEND_MS:
                return
            waited += FRAME_MS
            yield SILENCE

        said = 0
        for frame in self._talk():
            if said >= LONGEST_CALL_MS:
                break
            said += FRAME_MS
            yield frame
        self._stop_listening()
        yield from self._say(self._sounds["bye"], pause(500))

    def _talk(self):
        yield from self._say(pause(700), self._sounds["hello"])
        silent_turns = 0
        after = "coming_back" if self._coming_back else "again"
        while True:
            yield from self._say(pause(200), beep())
            turn = yield from self._listen()
            if turn:
                silent_turns = 0
                yield from self._say(turn, pause(400), self._sounds[after])
                after = "again"
            else:
                silent_turns += 1
                if silent_turns >= SILENT_TURNS_BEFORE_BYE:
                    return
                yield from self._say(self._sounds["heard_nothing"])

    @staticmethod
    def _say(*parts: bytes):
        for part in parts:
            for start in range(0, len(part), FRAME_BYTES):
                yield part[start : start + FRAME_BYTES].ljust(FRAME_BYTES, b"\0")

    def _listen(self):
        """Ends when they pause after speaking. Returns what they said, or nothing."""
        with self._lock:
            self._heard = []
            self._listening = True
        speech = quiet = 0
        kept = bytearray()
        for _ in range(LONGEST_TURN_MS // FRAME_MS):
            yield SILENCE
            with self._lock:
                arrived, self._heard = self._heard, []
            for frame in arrived:
                kept += frame
                if is_loud(frame):
                    speech += FRAME_MS
                    quiet = 0
                else:
                    quiet += FRAME_MS
                    if not speech:  # Don't play back the wait before they spoke.
                        del kept[: -(KEEP_BEFORE_SPEECH_MS // FRAME_MS * FRAME_BYTES)]
            if not arrived:  # A muted phone sends nothing at all.
                quiet += FRAME_MS
            if speech >= MIN_SPEECH_MS and quiet >= PAUSE_ENDS_TURN_MS:
                break
        self._stop_listening()
        return bytes(kept) if speech >= MIN_SPEECH_MS else b""

    def _stop_listening(self) -> None:
        with self._lock:
            self._listening = False
            self._heard = []
