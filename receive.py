"""Receive expanded postings from the local browser through a one-use form."""
import json
import re
import secrets
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parent
INBOX = ROOT / "local" / "inbox"
URL = re.compile(r'https://www\.linkedin\.com/jobs/view/([0-9]+)/?')


def validate(item):
    match = URL.fullmatch(item["url"])
    if not match or not item["title"].strip() or item["title"] not in item["header"]:
        raise ValueError("Check selected job and URL")
    if len(item["body"]) < 300 or not item["body"].startswith("About the job"):
        raise ValueError("Check description")
    if item["body"].rstrip().endswith("… more") or "About the job" not in item["html"]:
        raise ValueError("Expand description first")
    return match[1]


def serve():
    path = "/" + secrets.token_urlsafe(24)
    class Receiver(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def page(self, message, status=200):
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(("<title>Opportunity Scout</title><h1>Local job archive</h1>"+message).encode())

        def do_GET(self):
            if self.path != path or self.headers["Host"] != host:
                return self.send_error(404)
            self.page('<form method="post"><label>Expanded postings<textarea name="jobs" rows="12" cols="72"></textarea></label><p><button>Save locally</button></p></form>')

        def do_POST(self):
            if self.path != path or self.headers["Host"] != host or self.headers["Origin"] != "http://" + host:
                return self.send_error(403)
            try:
                size = int(self.headers["Content-Length"])
                if not 0 < size <= 16000000:
                    return self.send_error(413)
                items = json.loads(parse_qs(self.rfile.read(size).decode())["jobs"][0])
                if not isinstance(items, list) or not items:
                    raise ValueError()
                ids = [validate(item) for item in items]
                if len(set(ids)) != len(ids):
                    raise ValueError()
            except (TypeError, ValueError, KeyError, AttributeError):
                return self.page("Invalid or duplicate posting. Check the expanded descriptions.", 400)
            INBOX.mkdir(parents=True, exist_ok=True)
            file = INBOX / (secrets.token_hex(8)+".json")
            file.write_text(json.dumps(items, ensure_ascii=False))
            self.server.saved = True
            self.page(f"Saved {len(ids)} postings to {file.name}")

    with HTTPServer(("127.0.0.1", 0), Receiver) as server:
        deadline = time.monotonic() + 300
        server.saved = False
        host = "127.0.0.1:" + str(server.server_port)
        print(f"http://{host}{path}", flush=True)
        while not server.saved and time.monotonic() < deadline:
            server.timeout = max(0, deadline - time.monotonic())
            server.handle_request()
        if not server.saved:
            raise SystemExit("Local intake expired. Start a new intake.")


if __name__ == "__main__":
    import os
    os.umask(0o077)
    serve()

