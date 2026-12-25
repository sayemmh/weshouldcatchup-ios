import math
import unittest
from array import array
from pathlib import Path

from conversation import (
    FRAME_BYTES,
    FRAME_MS,
    LONGEST_CALL_MS,
    RATE,
    SILENCE,
    WAIT_FOR_FRIEND_MS,
    Conversation,
    beep,
    load_sounds,
)


def tone(ms: int, level: int, pitch: int = 220) -> bytes:
    return array("h", (round(level * math.sin(2 * math.pi * pitch * i / RATE)) for i in range(RATE * ms // 1000))).tobytes()


# Stand-ins that are easy to find in the output.
SOUNDS = {name: tone(100, 3_000, 300 + 50 * i) for i, name in enumerate(["hello", "again", "coming_back", "heard_nothing", "bye"])}
SPEECH = tone(600, 6_000)
BEEP = beep()


class Call:
    """Plays a call. The friend says each line right after a beep."""

    def __init__(self, coming_back=False, lines=(), always_talking=False):
        self.conversation = Conversation(SOUNDS, coming_back)
        self.lines = list(lines)
        self.always_talking = always_talking
        self.said = bytearray()

    def run(self, most_ms=400_000) -> int:
        mouth = b""
        for ms in range(0, most_ms, FRAME_MS):
            frame = self.conversation.next_frame()
            if frame is None:
                return ms
            assert len(frame) == FRAME_BYTES
            self.said += frame
            if self.said.endswith(BEEP) and self.lines:
                mouth = self.lines.pop(0)
            if self.always_talking:
                self.conversation.hear(SPEECH[:FRAME_BYTES])
            elif mouth:
                self.conversation.hear(mouth[:FRAME_BYTES])
                mouth = mouth[FRAME_BYTES:]
        raise AssertionError("The call never ended")

    def order(self) -> list[str]:
        parts = {**SOUNDS, "beep": beep(), "their words": SPEECH[FRAME_BYTES:]}
        found = []
        for name, sound in parts.items():
            at = self.said.find(sound)
            while at >= 0:
                found.append((at, name))
                at = self.said.find(sound, at + 1)
        return [name for _, name in sorted(found)]


class ConversationTests(unittest.TestCase):
    def test_greets_and_plays_back_what_it_heard(self):
        call = Call(lines=[SPEECH])
        call.conversation.friend_arrived()
        call.run()
        self.assertEqual(
            call.order(),
            ["hello", "beep", "their words", "again", "beep", "heard_nothing", "beep", "bye"],
        )

    def test_does_not_play_back_the_wait_before_they_spoke(self):
        call = Call(lines=[tone(5_000, 100) + SPEECH])
        call.conversation.friend_arrived()
        call.run()
        self.assertIn("their words", call.order())
        gap = call.said.find(SPEECH) - (call.said.find(BEEP) + len(BEEP))
        listened = 5_600 + 1_200
        self.assertAlmostEqual(gap / FRAME_BYTES * FRAME_MS, listened + 200, delta=30)

    def test_says_once_that_it_will_be_around(self):
        call = Call(coming_back=True, lines=[SPEECH, SPEECH])
        call.conversation.friend_arrived()
        call.run()
        self.assertEqual(
            call.order()[:9],
            ["hello", "beep", "their words", "coming_back", "beep", "their words", "again", "beep", "heard_nothing"],
        )

    def test_waits_quietly_for_the_friend_and_gives_up(self):
        call = Call()
        lasted = call.run()
        self.assertEqual(lasted, WAIT_FOR_FRIEND_MS)
        self.assertEqual(call.said.strip(b"\0"), b"")

    def test_leaves_when_the_friend_leaves(self):
        conversation = Conversation(SOUNDS, False)
        conversation.friend_arrived()
        for _ in range(50):
            self.assertIsNotNone(conversation.next_frame())
        conversation.friend_left()
        self.assertIsNone(conversation.next_frame())

    def test_never_talks_for_longer_than_a_few_minutes(self):
        call = Call(always_talking=True)
        call.conversation.friend_arrived()
        lasted = call.run()
        self.assertLess(lasted, LONGEST_CALL_MS + 2_000)
        self.assertEqual(call.order()[-1], "bye")

    def test_room_noise_is_not_speech(self):
        call = Call(lines=[tone(3_000, 200)])
        call.conversation.friend_arrived()
        call.run()
        self.assertEqual(call.order(), ["hello", "beep", "heard_nothing", "beep", "bye"])

    def test_does_not_hear_while_it_talks(self):
        conversation = Conversation(SOUNDS, False)
        conversation.friend_arrived()
        said = b""
        while not said.endswith(SOUNDS["hello"][-FRAME_BYTES:]):
            conversation.hear(SPEECH[:FRAME_BYTES])
            said += conversation.next_frame()
        self.assertEqual(conversation._heard, [])

    def test_the_real_phrases_are_all_there(self):
        sounds = load_sounds(Path(__file__).parent / "sounds")
        self.assertEqual(set(sounds), set(SOUNDS))
        for name, sound in sounds.items():
            self.assertGreater(len(sound), RATE, name)
            self.assertNotEqual(sound.strip(b"\0"), b"")
        self.assertEqual(len(SILENCE), 320)


if __name__ == "__main__":
    unittest.main()
