#!/usr/bin/env python3
"""
Gemo local process manager (backend/process_server.py) — v1.19.0 (P3)

A secure local backend owned by Gemo: real process creation and management on
the user's machine — real shell execution, correct working directory, streamed
stdout/stderr, exit codes, timeouts and cancellation, long-running processes,
port discovery, and cleanup on shutdown. No simulation, no fake output.

Security model (P8):
- Binds 127.0.0.1 ONLY. All process endpoints require the pairing token
  (Authorization: Bearer <token>) generated at startup (or GEMO_PROCESS_TOKEN).
- The token never appears in logs or responses. CORS reflects ONLY local
  origins (127.0.0.1/localhost) — remote sites cannot call this server even
  with a stolen token from the browser (no ACAO -> browser blocks reads).
- Workspace boundary: every cwd/path is realpath-resolved and must stay inside
  GEMO_PROCESS_WORKSPACE (symlink-safe via os.path.realpath on both sides).
- Env allowlist: provider/API-key-looking variables are refused (the same
  forbidden patterns as the frontend sanitizeEnv) — secrets never reach child
  processes through this path.
- Resource limits: max concurrent processes, output buffer caps, hard timeout
  with kill, atexit + SIGTERM cleanup of every child.

Run:  python3 backend/process_server.py   (binds 127.0.0.1:8766)
"""

import atexit
import json
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = int(os.environ.get("GEMO_PROCESS_PORT", "8766"))
WORKSPACE = os.path.realpath(os.environ.get("GEMO_PROCESS_WORKSPACE", os.getcwd()))
PAIRING_TOKEN = os.environ.get("GEMO_PROCESS_TOKEN") or None  # generated at startup if unset

MAX_PROCESSES = 16
MAX_OUTPUT_BUFFER = 200_000          # per process, chars (stdout+stderr combined ledger)
MAX_ONESHOT_OUTPUT = 60_000          # /exec response cap (matches frontend EXECUTION_LIMITS)
DEFAULT_TIMEOUT_MS = 120_000
ENV_FORBIDDEN = [
    re.compile(p, re.IGNORECASE)
    for p in (
        r"^OPENAI_API_KEY$", r"^API_KEY$", r"^.*SECRET.*$", r"^.*TOKEN$",
        r"^GEMO_", r"^ANTHROPIC", r"^DEEPSEEK", r"^.*_KEY$",
    )
]

# process id -> record
PROCESSES: dict = {}
PROC_LOCK = threading.Lock()
PROC_SEQ = [0]

class ProcRecord:
    def __init__(self, pid_key, argv, cwd, started_at):
        self.key = pid_key
        self.argv = argv
        self.cwd = cwd
        self.started_at = started_at
        self.proc = None            # subprocess.Popen
        self.events = []            # [{seq, stream, text, at}]
        self.seq = 0
        self.exit_code = None
        self.finished_at = None
        self.deadline = None        # time.time() seconds
        self.buffered = 0
        self.killed_reason = None

    def emit(self, stream, text):
        if self.buffered >= MAX_OUTPUT_BUFFER:
            if self.buffered == MAX_OUTPUT_BUFFER:
                self.buffered += 1
                self.events.append({
                    "seq": self.next_seq(), "stream": "note",
                    "text": f"[output capped at {MAX_OUTPUT_BUFFER} chars]", "at": time.time(),
                })
            return
        room = MAX_OUTPUT_BUFFER - self.buffered
        text = text if len(text) <= room else text[:room] + "…[truncated]"
        self.buffered += len(text)
        self.events.append({
            "seq": self.next_seq(), "stream": stream, "text": text, "at": time.time(),
        })

    def next_seq(self):
        self.seq += 1
        return self.seq

def reader_thread(record, stream_name, pipe):
    try:
        for raw in iter(pipe.readline, b""):
            record.emit(stream_name, raw.decode("utf-8", "replace"))
    finally:
        try:
            pipe.close()
        except Exception:  # noqa: BLE001
            pass

def reaper(record, timeout_ms):
    try:
        record.proc.wait(timeout=max(1, timeout_ms / 1000.0))
    except subprocess.TimeoutExpired:
        record.killed_reason = "timeout"
        try:
            record.proc.kill()
            record.proc.wait(timeout=5)
        except Exception:  # noqa: BLE001
            pass
    finally:
        record.exit_code = record.proc.returncode
        record.finished_at = time.time()

def resolve_inside_workspace(raw):
    """Symlink-safe workspace boundary: realpath both sides, then containment."""
    candidate = os.path.realpath(os.path.join(WORKSPACE, raw))
    if candidate == WORKSPACE or candidate.startswith(WORKSPACE + os.sep):
        return candidate
    return None

def sanitize_env(env):
    clean = {}
    for key, value in (env or {}).items():
        if isinstance(key, str) and isinstance(value, str):
            if not any(p.match(key) for p in ENV_FORBIDDEN):
                clean[key] = value
    return clean

def find_free_port(start=3000, end=3999):
    for port in range(start, end):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return None

def cleanup_all(reason="shutdown"):
    with PROC_LOCK:
        for record in PROCESSES.values():
            if record.exit_code is None and record.proc is not None:
                record.killed_reason = reason
                try:
                    record.proc.kill()
                except Exception:  # noqa: BLE001
                    pass
                record.exit_code = record.proc.returncode if record.proc else None
                record.finished_at = time.time()

atexit.register(lambda: cleanup_all("server-shutdown"))

class ProcessHandler(BaseHTTPRequestHandler):
    server_version = "GemoProcess/1.19.0"

    # ---- plumbing -----------------------------------------------------

    def _cors_headers(self):
        """P8: reflect ONLY local origins. Remote origins get no ACAO -> the
        browser refuses to let their pages read responses ( CSRF/unauthorized
        local requests stay unreadable even with a stolen token)."""
        origin = self.headers.get("Origin") or ""
        try:
            host = urllib.parse.urlparse(origin).hostname or ""
        except Exception:  # noqa: BLE001
            host = ""
        if origin and host in ("127.0.0.1", "localhost", "::1"):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        elif not origin:
            # same-origin / curl — no CORS needed; still send nothing to remote
            self.send_header("Access-Control-Allow-Origin", "http://127.0.0.1")

    def _authorized(self):
        header = self.headers.get("Authorization", "")
        return header == f"Bearer {PAIRING_TOKEN}"

    def _json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self._cors_headers()
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 1_000_000:
            return None
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:  # noqa: BLE001
            return None

    def log_message(self, fmt, *args):
        safe = (fmt % args).replace(PAIRING_TOKEN, "***") if PAIRING_TOKEN else (fmt % args)
        print("[gemo-process] " + safe)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors_headers()
        self.send_header("Access-Control-Max-Age", "86400")
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ---- GET -----------------------------------------------------------

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/health":
            if not self._authorized():
                return self._json(401, {"ok": False, "error": "pairing token required"})
            with PROC_LOCK:
                alive = sum(1 for r in PROCESSES.values() if r.exit_code is None)
            return self._json(200, {
                "ok": True,
                "version": "1.19.0",
                "workspace": WORKSPACE,
                "capabilities": ["terminal", "python", "node", "git", "file", "process", "ports"],
                "aliveProcesses": alive,
                "maxProcesses": MAX_PROCESSES,
            })
        return self._json(404, {"ok": False, "error": "not found"})

    # ---- POST ----------------------------------------------------------

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        route = parsed.path
        if not self._authorized():
            return self._json(401, {"ok": False, "error": "pairing token required"})
        payload = self._body() or {}
        if route == "/exec":
            return self._exec(payload)
        if route == "/process/spawn":
            return self._spawn(payload)
        if route == "/process/read":
            return self._read(payload)
        if route == "/process/wait":
            return self._wait(payload)
        if route == "/process/kill":
            return self._kill(payload)
        if route == "/process/list":
            return self._list()
        if route == "/process/cleanup":
            cleanup_all("requested")
            return self._json(200, {"ok": True, "cleaned": True})
        if route == "/ports/free":
            port = find_free_port(
                int(payload.get("from", 3000)), int(payload.get("to", 3999))
            )
            return self._json(200, {"ok": port is not None, "port": port})
        if route == "/ports/check":
            checked = {}
            for port in payload.get("ports", [])[:20]:
                if isinstance(port, int) and 1 <= port <= 65535:
                    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                        sock.settimeout(0.2)
                        checked[str(port)] = sock.connect_ex(("127.0.0.1", port)) == 0
            return self._json(200, {"ok": True, "listening": checked})
        if route == "/files/list":
            prefix = str(payload.get("prefix", ""))
            resolved = resolve_inside_workspace(prefix or ".")
            if resolved is None:
                return self._json(400, {"ok": False, "error": "path escapes workspace"})
            files = []
            for dirpath, _dirnames, filenames in os.walk(resolved):
                for name in filenames[:200]:
                    full = os.path.join(dirpath, name)
                    rel = os.path.relpath(full, WORKSPACE).replace(os.sep, "/")
                    if len(files) < 500:
                        try:
                            files.append({"path": rel, "size": os.path.getsize(full)})
                        except OSError:
                            files.append({"path": rel, "size": 0})
            return self._json(200, {"ok": True, "files": files})
        if route == "/files/read":
            resolved = resolve_inside_workspace(str(payload.get("path", "")))
            if resolved is None or not os.path.isfile(resolved):
                return self._json(400, {"ok": False, "error": "path escapes workspace or missing"})
            try:
                with open(resolved, "r", encoding="utf-8", errors="replace") as handle:
                    content = handle.read(2_000_000)
                return self._json(200, {"ok": True, "content": content})
            except OSError as error:
                return self._json(500, {"ok": False, "error": str(error)})
        return self._json(404, {"ok": False, "error": "not found"})

    # ---- endpoints -----------------------------------------------------

    def _exec(self, payload):
        command = payload.get("command")
        if isinstance(command, list):
            command = [str(c) for c in command]
            shell = False
        elif isinstance(command, str):
            command = ["/bin/sh", "-c", command]
            shell = False
        else:
            return self._json(400, {"ok": False, "error": "command required (string or argv array)"})
        cwd = resolve_inside_workspace(str(payload.get("cwd", ".")) or ".")
        if cwd is None:
            return self._json(400, {"ok": False, "error": "cwd escapes workspace boundary"})
        timeout_ms = min(max(int(payload.get("timeoutMs", DEFAULT_TIMEOUT_MS)), 1000), 600_000)
        env = sanitize_env(payload.get("env"))
        started = time.time()
        try:
            completed = subprocess.run(
                command,
                cwd=cwd,
                env={**{k: v for k, v in os.environ.items()
                        if not any(p.match(k) for p in ENV_FORBIDDEN)}, **env},
                capture_output=True,
                timeout=timeout_ms / 1000.0,
                text=True,
                errors="replace",
            )
            stdout = completed.stdout or ""
            stderr = completed.stderr or ""
            if len(stdout) + len(stderr) > MAX_ONESHOT_OUTPUT:
                stdout = stdout[: int(MAX_ONESHOT_OUTPUT * 0.6)]
                stderr = stderr[: int(MAX_ONESHOT_OUTPUT * 0.4)]
                stderr += f"\n…[output truncated to {MAX_ONESHOT_OUTPUT} chars]"
            return self._json(200, {
                "ok": completed.returncode == 0,
                "stdout": stdout,
                "stderr": stderr,
                "exitCode": completed.returncode,
                "durationMs": int((time.time() - started) * 1000),
                "executor": "local-backend",
            })
        except subprocess.TimeoutExpired:
            return self._json(200, {
                "ok": False, "stdout": "", "stderr": f"timeout after {timeout_ms}ms",
                "exitCode": None, "durationMs": int((time.time() - started) * 1000),
                "executor": "local-backend",
            })
        except FileNotFoundError as error:
            return self._json(200, {
                "ok": False, "stdout": "", "stderr": f"command not found: {error}",
                "exitCode": 127, "durationMs": int((time.time() - started) * 1000),
                "executor": "local-backend",
            })

    def _spawn(self, payload):
        command = payload.get("command")
        if isinstance(command, str):
            command = ["/bin/sh", "-c", command]
        elif isinstance(command, list):
            command = [str(c) for c in command]
        else:
            return self._json(400, {"ok": False, "error": "command required"})
        cwd = resolve_inside_workspace(str(payload.get("cwd", ".")) or ".")
        if cwd is None:
            return self._json(400, {"ok": False, "error": "cwd escapes workspace boundary"})
        timeout_ms = min(max(int(payload.get("timeoutMs", DEFAULT_TIMEOUT_MS)), 1000), 3_600_000)
        env = sanitize_env(payload.get("env"))
        with PROC_LOCK:
            alive = sum(1 for r in PROCESSES.values() if r.exit_code is None)
            if alive >= MAX_PROCESSES:
                return self._json(429, {"ok": False, "error": f"process cap reached ({MAX_PROCESSES})"})
            PROC_SEQ[0] += 1
            key = f"proc_{PROC_SEQ[0]}_{int(time.time() * 1000) % 100000}"
            record = ProcRecord(key, command, cwd, time.time())
            try:
                record.proc = subprocess.Popen(
                    command,
                    cwd=cwd,
                    env={**{k: v for k, v in os.environ.items()
                            if not any(p.match(k) for p in ENV_FORBIDDEN)}, **env},
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    stdin=subprocess.DEVNULL,
                )
            except FileNotFoundError as error:
                return self._json(200, {"ok": False, "error": f"command not found: {error}"})
            PROCESSES[key] = record
        threading.Thread(target=reader_thread, args=(record, "stdout", record.proc.stdout), daemon=True).start()
        threading.Thread(target=reader_thread, args=(record, "stderr", record.proc.stderr), daemon=True).start()
        threading.Thread(target=reaper, args=(record, timeout_ms), daemon=True).start()
        return self._json(200, {
            "ok": True, "processId": key, "pid": record.proc.pid,
            "argv": command, "cwd": cwd, "timeoutMs": timeout_ms,
        })

    def _read(self, payload):
        key = str(payload.get("processId", ""))
        with PROC_LOCK:
            record = PROCESSES.get(key)
        if record is None:
            return self._json(404, {"ok": False, "error": "unknown process"})
        since = int(payload.get("sinceSeq", 0))
        events = [e for e in record.events if e["seq"] > since]
        return self._json(200, {
            "ok": True, "events": events, "exitCode": record.exit_code,
            "finished": record.exit_code is not None,
            "killedReason": record.killed_reason,
        })

    def _wait(self, payload):
        key = str(payload.get("processId", ""))
        with PROC_LOCK:
            record = PROCESSES.get(key)
        if record is None:
            return self._json(404, {"ok": False, "error": "unknown process"})
        timeout_ms = min(max(int(payload.get("timeoutMs", 5000)), 100), 60_000)
        deadline = time.time() + timeout_ms / 1000.0
        while record.exit_code is None and time.time() < deadline:
            time.sleep(0.1)
        return self._json(200, {
            "ok": True, "exitCode": record.exit_code,
            "finished": record.exit_code is not None,
            "durationMs": int((time.time() - record.started_at) * 1000),
        })

    def _kill(self, payload):
        key = str(payload.get("processId", ""))
        with PROC_LOCK:
            record = PROCESSES.get(key)
        if record is None:
            return self._json(404, {"ok": False, "error": "unknown process"})
        if record.exit_code is not None:
            return self._json(200, {"ok": True, "alreadyFinished": True})
        record.killed_reason = "killed"
        try:
            record.proc.kill()
            return self._json(200, {"ok": True})
        except Exception as error:  # noqa: BLE001
            return self._json(500, {"ok": False, "error": str(error)})

    def _list(self):
        with PROC_LOCK:
            items = [
                {
                    "processId": r.key, "argv": r.argv, "cwd": r.cwd,
                    "startedAt": r.started_at, "exitCode": r.exit_code,
                    "finished": r.exit_code is not None,
                    "events": len(r.events),
                }
                for r in PROCESSES.values()
            ]
        return self._json(200, {"ok": True, "processes": items})


def main():
    global PAIRING_TOKEN
    if not PAIRING_TOKEN:
        PAIRING_TOKEN = "gemo_" + __import__("secrets").token_urlsafe(24)
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, lambda *_: sys.exit(0))
        except ValueError:
            pass
    server = ThreadingHTTPServer((HOST, PORT), ProcessHandler)
    print(f"[gemo-process] Gemo local process manager on http://{HOST}:{PORT}")
    print(f"[gemo-process] workspace: {WORKSPACE}")
    print(f"[gemo-process] pairing token (paste into Gemo settings): {PAIRING_TOKEN}")
    try:
        server.serve_forever()
    except (KeyboardInterrupt, SystemExit):
        print("\n[gemo-process] stopping — killing all children")
        cleanup_all("server-shutdown")
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
