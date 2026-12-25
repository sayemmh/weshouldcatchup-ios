"""
The test friend's voice. Our server asks it to join a call, with a token for that one call:

    POST /talk { appId, channel, token, uid, comingBack }

The answer stays open for the whole call: "joined" once it is in the channel, "done" at the end.
Cloud Run only lets our own server in, so there is nothing to check here.
"""

import json
import logging
import os
import re
import signal
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from conversation import Conversation, load_sounds

log = logging.getLogger("test-friend")
SOUNDS = load_sounds(Path(__file__).parent / "sounds")
MAX_BODY = 8 * 1024


def valid(ask) -> bool:
    return (
        isinstance(ask, dict)
        and isinstance(ask.get("appId"), str)
        and re.fullmatch(r"[0-9a-f]{32}", ask["appId"]) is not None
        and isinstance(ask.get("channel"), str)
        and re.fullmatch(r"wscu_[0-9a-f-]{36}", ask["channel"]) is not None
        and isinstance(ask.get("token"), str)
        and 0 < len(ask["token"]) < 2048
        and type(ask.get("uid")) is int
        and ask["uid"] in (1, 2)
        and isinstance(ask.get("comingBack"), bool)
    )


class Voices:
    """Starts Agora's engine for the first call, and keeps it."""

    def __init__(self, start=None):
        self._start = start
        self._voice = None
        self._lock = threading.Lock()

    def get(self, app_id: str):
        with self._lock:
            if self._voice is None:
                start = self._start
                if start is None:
                    from voice import Voice as start
                self._voice = start(app_id, tempfile.mkdtemp())
            if self._voice.app_id != app_id:
                raise ValueError("Already started for another app")
            return self._voice


def handler(voices: Voices):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        timeout = 30

        def log_message(self, *_):
            pass

        def _reply(self, status: int) -> None:
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

        def _line(self, text: str) -> None:
            data = f"{text}\n".encode()
            self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
            self.wfile.flush()

        def do_GET(self):
            self._reply(200 if self.path == "/health" else 404)

        def do_POST(self):
            if self.path != "/talk":
                return self._reply(404)
            try:
                length = int(self.headers.get("Content-Length", ""))
                if not 0 < length <= MAX_BODY:
                    raise ValueError
                ask = json.loads(self.rfile.read(length))
            except ValueError:
                return self._reply(400)
            if not valid(ask):
                return self._reply(400)

            conversation = Conversation(SOUNDS, coming_back=ask["comingBack"])
            joined = False
            try:
                talk = voices.get(ask["appId"]).talk(ask["channel"], ask["token"], ask["uid"], conversation)
                for _ in talk:
                    joined = True
                    log.info("Joined a call")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/plain")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    self._line("joined")
                log.info("The call is over")
                self._line("done")
                self.wfile.write(b"0\r\n\r\n")
            except OSError:
                self.close_connection = True  # Our server already stopped listening.
            except Exception:
                log.exception("The call failed")
                if not joined:
                    self._reply(502)
                self.close_connection = True

    return Handler


def serve(port: int, voices: Voices) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("0.0.0.0", port), handler(voices))
    server.daemon_threads = True
    return server


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    server = serve(int(os.environ.get("PORT", "8080")), Voices())
    signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown).start())
    server.serve_forever()
    # Agora's engine sometimes crashes when Python tidies up after it. There is nothing to tidy.
    os._exit(0)
