#!/usr/bin/env python3
"""Local static server for Model Compass with /model-compass trailing-slash redirect."""

from __future__ import annotations

import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"
PREFIX = "/model-compass"


class CompassHandler(SimpleHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path == PREFIX or self.path.startswith(PREFIX + "?"):
            suffix = self.path[len(PREFIX):]
            self.send_response(301)
            self.send_header("Location", PREFIX + "/" + suffix)
            self.end_headers()
            return
        if self.path.startswith(PREFIX + "/"):
            self.path = self.path[len(PREFIX):]
        super().do_GET()

    def do_HEAD(self) -> None:
        if self.path == PREFIX or self.path.startswith(PREFIX + "?"):
            suffix = self.path[len(PREFIX):]
            self.send_response(301)
            self.send_header("Location", PREFIX + "/" + suffix)
            self.end_headers()
            return
        if self.path.startswith(PREFIX + "/"):
            self.path = self.path[len(PREFIX):]
        super().do_HEAD()


def main() -> None:
    handler = functools.partial(CompassHandler, directory=str(PUBLIC_DIR))
    server = ThreadingHTTPServer(("127.0.0.1", 8772), handler)
    print(f"Serving {PUBLIC_DIR} on http://127.0.0.1:8772{PREFIX}/", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
