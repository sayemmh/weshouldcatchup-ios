import http.client
import json
import threading
import unittest

from main import Voices, serve

APP = "0123456789abcdef0123456789abcdef"
ASK = {"appId": APP, "channel": "wscu_" + "a" * 36, "token": "token", "uid": 2, "comingBack": True}


class FakeVoice:
    started = 0

    def __init__(self, app_id, folder):
        FakeVoice.started += 1
        self.app_id = app_id
        self.asked = []
        self.fails = False
        self.finish = threading.Event()

    def talk(self, channel, token, uid, conversation):
        self.asked.append((channel, token, uid, conversation._coming_back))
        if self.fails:
            raise RuntimeError("no")
        yield
        self.finish.wait(5)


class ServiceTests(unittest.TestCase):
    def setUp(self):
        FakeVoice.started = 0
        self.voices = Voices(FakeVoice)
        self.server = serve(0, self.voices)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def ask(self, body, path="/talk"):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        self.addCleanup(connection.close)
        connection.request("POST", path, body if isinstance(body, bytes) else json.dumps(body))
        return connection.getresponse()

    def test_says_when_it_joined_and_when_it_is_over(self):
        response = self.ask(ASK)
        self.assertEqual(response.status, 200)
        self.assertEqual(response.readline(), b"joined\n")  # Before the call is over.
        voice = self.voices.get(APP)
        self.assertFalse(voice.finish.is_set())
        voice.finish.set()
        self.assertEqual(response.read(), b"done\n")
        self.assertEqual(voice.asked, [(ASK["channel"], "token", 2, True)])

    def test_two_calls_at_once_share_one_engine(self):
        first, second = self.ask(ASK), self.ask(ASK)
        self.assertEqual((first.readline(), second.readline()), (b"joined\n", b"joined\n"))
        self.voices.get(APP).finish.set()
        self.assertEqual(FakeVoice.started, 1)

    def test_says_so_when_it_cannot_join(self):
        self.voices.get(APP).fails = True
        with self.assertLogs("test-friend", "ERROR"):
            self.assertEqual(self.ask(ASK).status, 502)

    def test_refuses_anything_odd(self):
        for change in [
            {"appId": "x"}, {"channel": "someone-elses"}, {"token": ""}, {"uid": 3}, {"uid": True}, {"comingBack": "yes"},
        ]:
            self.assertEqual(self.ask({**ASK, **change}).status, 400, change)
        for body in [b"", b"{", b"[]", b"x" * 9_000]:
            self.assertEqual(self.ask(body).status, 400, body[:5])
        self.assertEqual(self.ask(ASK, "/other").status, 404)


if __name__ == "__main__":
    unittest.main()
