#!/usr/bin/env python3
"""Minimal HTTP server for the Tafseer Pipeline web UI with live log streaming.

Serves index.html and runs the pipeline in the background when a Drive link
is submitted via POST /run.  Logs are streamed to the browser in real-time
via Server-Sent Events (SSE) at GET /logs.

No bash or WSL is required — the venv's Python is called directly.

Usage:
    python server.py

Then open http://localhost:8080 in your browser.
"""

import json
import subprocess
import os
import time
import hashlib
import secrets
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

PORT = 8080
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
LOG_FILE = os.path.join(SCRIPT_DIR, 'pipeline.log')

# Path to the virtual environment's Python interpreter
VENV_PYTHON = os.path.join(SCRIPT_DIR, 'yt_venv', 'Scripts', 'python.exe')

# Track the currently running process and its log file handle
_current_process = None
_log_fp = None

# ─── Simple password auth ───
# Set PASSWORD env var, or edit this default (change it!)
PASSWORD = os.environ.get('PIPELINE_PASSWORD', 'tafseer2024')
# Store as hash so it's not in plaintext in memory dumps
PASSWORD_HASH = hashlib.sha256(PASSWORD.encode()).hexdigest()

def check_auth(handler):
    """Check Authorization header for Basic auth or ?password= query param."""
    # Check query param first (easier for browser)
    from urllib.parse import urlparse, parse_qs
    parsed = urlparse(handler.path)
    query = parse_qs(parsed.query)
    if 'password' in query:
        provided = hashlib.sha256(query['password'][0].encode()).hexdigest()
        if secrets.compare_digest(provided, PASSWORD_HASH):
            return True

    # Check Basic Auth header
    auth = handler.headers.get('Authorization', '')
    if auth.startswith('Basic '):
        import base64
        try:
            decoded = base64.b64decode(auth[6:]).decode('utf-8')
            # Format: "username:password" — we only check password
            provided_pass = decoded.split(':', 1)[-1] if ':' in decoded else decoded
            provided = hashlib.sha256(provided_pass.encode()).hexdigest()
            if secrets.compare_digest(provided, PASSWORD_HASH):
                return True
        except Exception:
            pass

    return False


class PipelineHandler(SimpleHTTPRequestHandler):
    """Serves static files, launches the pipeline, and streams logs via SSE."""

    # ── POST /run ── Launch the pipeline with a Drive link ────────────────────

    def do_POST(self):
        global _current_process, _log_fp
        if self.path != '/run':
            self._json({'success': False, 'error': 'Not found'})
            return

        # Require authentication
        if not check_auth(self):
            self._require_auth()
            return

        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length)
        try:
            data = json.loads(body)
            link = data.get('link', '').strip()
            if not link:
                self._json({'success': False, 'error': 'No link provided'})
                return

            # Verify the virtual environment exists
            if not os.path.exists(VENV_PYTHON):
                msg = (
                    'Virtual environment not found ('
                    f'{VENV_PYTHON}). '
                    'Please create it first:\n'
                    '  python -m venv yt_venv\n'
                    '  yt_venv\\Scripts\\activate\n'
                    '  pip install -r requirements.txt'
                )
                self._json({'success': False, 'error': msg})
                return

            # Truncate the log file so the SSE listener starts fresh
            with open(LOG_FILE, 'w') as f:
                pass

            # Launch the pipeline in the background; stdout+stderr -> log file
            # Using -u for unbuffered output so logs stream in real-time
            _log_fp = open(LOG_FILE, 'a')
            _current_process = subprocess.Popen(
                [VENV_PYTHON, '-u', 'tafseer_pipeline.py', link],
                cwd=SCRIPT_DIR,
                stdout=_log_fp,
                stderr=subprocess.STDOUT,
            )

            self._json({'success': True, 'pid': _current_process.pid})
        except Exception as e:
            self._json({'success': False, 'error': str(e)})

    def _require_auth(self):
        self.send_response(401)
        self.send_header('WWW-Authenticate', 'Basic realm="Tafseer Pipeline"')
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(b'{"success": false, "error": "Authentication required"}')

    # ── GET /logs ── SSE stream of log lines ────────────────────────────────────

    def do_GET(self):
        # Protect /logs endpoint too
        if self.path.startswith('/logs'):
            if not check_auth(self):
                self._require_auth()
                return
            self._stream_logs()
        else:
            super().do_GET()

    def _stream_logs(self):
        """Tail the log file and push new lines to the client via SSE."""
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'keep-alive')
        self.end_headers()

        try:
            with open(LOG_FILE, 'r') as f:
                while True:
                    line = f.readline()
                    if line:
                        # SSE format: each event is "data: <text>\n\n"
                        safe = line.rstrip('\n\r')
                        self.wfile.write(f"data: {safe}\n\n".encode('utf-8'))
                        self.wfile.flush()
                    else:
                        time.sleep(0.3)
                        # If the process has exited and there's nothing left to read,
                        # tell the browser we're done.
                        if _current_process and _current_process.poll() is not None:
                            self.wfile.write(b"data: [PIPELINE COMPLETE]\n\n")
                            self.wfile.flush()
                            break
        except (BrokenPipeError, ConnectionResetError):
            pass  # Client closed the connection — that's fine
        except Exception:
            pass

    # ── Helpers ─────────────────────────────────────────────────────────────────

    def _json(self, data):
        response = json.dumps(data).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def log_message(self, fmt, *args):
        pass  # Suppress default request logging


if __name__ == '__main__':
    print(f"Starting server at http://localhost:{PORT}")
    print("Open your browser to http://localhost:{PORT}")
    server = ThreadingHTTPServer(('localhost', PORT), PipelineHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
