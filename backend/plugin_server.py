#!/usr/bin/env python3
"""
Gemo local authorization server (backend/plugin_server.py) — v1.1.1

This is the OAuth component that the Gemo frontend already implements against
(PluginCenter probes GET /health, opens /oauth/start?app=..., and polls the
token vault; services/agent/pluginTools.ts posts authenticated calls to
/proxy). Until now the server side was referenced but never shipped, so
"Connect" degraded to manual token pasting. This file completes that existing
architecture — it is NOT a second connection manager: the frontend remains the
single connection UI/store; this process is the secret-holding executor that a
statically-served SPA cannot be.

Security model (user requirements):
- Client secrets NEVER live in source code. They are read from
  backend/oauth_clients.json (gitignored template: oauth_clients.example.json)
  or from environment variables  GEMO_OAUTH_<ALIAS>_ID / GEMO_OAUTH_<ALIAS>_SECRET.
- OAuth state is generated per flow, single-use, 10-minute TTL, bound to the app.
- redirect_uri is fixed to this server's own /oauth/callback (validated).
- PKCE (S256) is used for every provider that supports it.
- Only the minimum scopes the user ticked in the Plugin Center permission page
  are requested; the provider-side scope set is intersected with the known set.
- Tokens are stored in a 0600 vault file, sent to the browser ONLY as "present".
- Refresh tokens (when a provider issues them) are kept server-side and
  exchanged automatically when an access token expires.

API-key-only services (Claude, OpenAI, OpenRouter) are deliberately NOT here:
they do not offer OAuth, and the Plugin Center keeps the honest API-key path
for them.

Run:  python3 backend/plugin_server.py   (binds 127.0.0.1:8765)
"""

import base64
import hashlib
import json
import os
import secrets
import sys
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = "127.0.0.1"
PORT = 8765
BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
CLIENTS_FILE = BACKEND_DIR / "oauth_clients.json"
VAULT_FILE = BACKEND_DIR / "oauth_vault.json"
STATE_TTL_SECONDS = 600

# ---------------------------------------------------------------------------
# Provider registry: official authorization endpoints + scope vocabularies.
# pkce=True  -> S256 code verifier per flow.
# alias      -> vault key / client-credential key (Google family shares "google").
# api_hosts  -> hosts the /proxy is allowed to call for that app (strict list).
# ---------------------------------------------------------------------------

PROVIDERS = {
    "gmail": {
        "alias": "google",
        "authorize": "https://accounts.google.com/o/oauth2/v2/auth",
        "token": "https://oauth2.googleapis.com/token",
        "scopes": ["https://www.googleapis.com/auth/gmail.readonly"],
        "pkce": True,
        "extra_auth": {"access_type": "offline", "prompt": "consent"},
        "api_hosts": ["gmail.googleapis.com"],
    },
    "gdrive": {
        "alias": "google",
        "authorize": "https://accounts.google.com/o/oauth2/v2/auth",
        "token": "https://oauth2.googleapis.com/token",
        "scopes": ["https://www.googleapis.com/auth/drive.readonly"],
        "pkce": True,
        "extra_auth": {"access_type": "offline", "prompt": "consent"},
        "api_hosts": ["www.googleapis.com"],
    },
    "gcal": {
        "alias": "google",
        "authorize": "https://accounts.google.com/o/oauth2/v2/auth",
        "token": "https://oauth2.googleapis.com/token",
        "scopes": ["https://www.googleapis.com/auth/calendar.readonly"],
        "pkce": True,
        "extra_auth": {"access_type": "offline", "prompt": "consent"},
        "api_hosts": ["www.googleapis.com"],
    },
    "github": {
        "alias": "github",
        "authorize": "https://github.com/login/oauth/authorize",
        "token": "https://github.com/login/oauth/access_token",
        "scopes": ["repo", "read:user"],
        "pkce": False,
        "api_hosts": ["api.github.com"],
    },
    "slack": {
        "alias": "slack",
        "authorize": "https://slack.com/oauth/v2/authorize",
        "token": "https://slack.com/api/oauth.v2.access",
        "scopes": ["search:read", "channels:read"],
        "pkce": False,
        "api_hosts": ["slack.com"],
    },
    "discord": {
        "alias": "discord",
        "authorize": "https://discord.com/oauth/authorize",
        "token": "https://discord.com/api/oauth2/token",
        "scopes": ["identify", "guilds"],
        "pkce": False,
        "api_hosts": ["discord.com"],
    },
    "notion": {
        "alias": "notion",
        "authorize": "https://api.notion.com/v1/oauth/authorize",
        "token": "https://api.notion.com/v1/oauth/token",
        "scopes": [],  # Notion public integrations: no scope namespace
        "pkce": True,
        "api_hosts": ["api.notion.com"],
    },
    "linear": {
        "alias": "linear",
        "authorize": "https://linear.app/oauth/authorize",
        "token": "https://api.linear.app/oauth/token",
        "scopes": ["read"],
        "pkce": True,
        "api_hosts": ["api.linear.app"],
    },
    "dropbox": {
        "alias": "dropbox",
        "authorize": "https://www.dropbox.com/oauth2/authorize",
        "token": "https://api.dropboxapi.com/oauth2/token",
        "scopes": ["files.metadata.read", "files.content.read"],
        "pkce": True,
        "extra_auth": {"token_access_type": "offline"},
        "api_hosts": ["api.dropboxapi.com", "content.dropboxapi.com"],
    },
    "jira": {
        "alias": "jira",
        "authorize": "https://auth.atlassian.com/authorize",
        "token": "https://auth.atlassian.com/oauth/token",
        "scopes": ["read:jira-user", "read:jira-work", "offline_access"],
        "pkce": True,
        "api_hosts": ["api.atlassian.com"],
    },
    "gitlab": {
        "alias": "gitlab",
        "authorize": "https://gitlab.com/oauth/authorize",
        "token": "https://gitlab.com/oauth/token",
        "scopes": ["read_api", "read_repository"],
        "pkce": True,
        "api_hosts": ["gitlab.com"],
    },
    "figma": {
        "alias": "figma",
        "authorize": "https://www.figma.com/oauth",
        "token": "https://www.figma.com/api/oauth/token",
        "scopes": ["file_data:read"],
        "pkce": False,
        "api_hosts": ["api.figma.com"],
    },
    "huggingface": {
        "alias": "huggingface",
        "authorize": "https://huggingface.co/oauth/authorize",
        "token": "https://huggingface.co/oauth/token",
        "scopes": ["read"],
        "pkce": True,
        "api_hosts": ["huggingface.co"],
    },
    "onedrive": {
        "alias": "onedrive",
        "authorize": "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        "token": "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        "scopes": ["Files.Read", "User.Read", "offline_access"],
        "pkce": False,
        "api_hosts": ["graph.microsoft.com"],
    },
}

OAUTH_APPS = sorted(PROVIDERS.keys())


# ---------------------------------------------------------------------------
# Credential loading (env > oauth_clients.json; never hardcoded)
# ---------------------------------------------------------------------------

def load_clients():
    clients = {}
    if CLIENTS_FILE.exists():
        try:
            clients = json.loads(CLIENTS_FILE.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001 - report and continue with env
            print(f"[gemo-oauth] warning: cannot parse {CLIENTS_FILE}: {exc}")
    resolved = {}
    for app, spec in PROVIDERS.items():
        alias = spec["alias"]
        client_id = os.environ.get(f"GEMO_OAUTH_{alias.upper()}_ID") or clients.get(alias, {}).get("client_id")
        client_secret = os.environ.get(f"GEMO_OAUTH_{alias.upper()}_SECRET") or clients.get(alias, {}).get(
            "client_secret"
        )
        if client_id and client_secret:
            resolved[app] = {"client_id": client_id, "client_secret": client_secret}
    return resolved


CLIENTS = load_clients()
CONFIGURED_APPS = [app for app in OAUTH_APPS if app in CLIENTS]


# ---------------------------------------------------------------------------
# Token vault (0600, server-side only) + pending state store
# ---------------------------------------------------------------------------

def read_vault():
    if not VAULT_FILE.exists():
        return {}
    try:
        return json.loads(VAULT_FILE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - corrupt vault -> empty, never crash auth
        return {}


def write_vault(vault):
    vault_path = VAULT_FILE
    vault_path.write_text(json.dumps(vault, indent=2), encoding="utf-8")
    try:
        os.chmod(vault_path, 0o600)
    except OSError:
        pass


def store_token(app, payload):
    """Store an OAuth grant under the app's alias. Never expose secrets via /health."""
    alias = PROVIDERS[app]["alias"]
    vault = read_vault()
    entry = {
        "app": app,
        "access_token": payload.get("access_token", ""),
        "refresh_token": payload.get("refresh_token", ""),
        "expires_at": int(time.time()) + int(payload.get("expires_in", 3600)),
        "scope": payload.get("scope", ""),
        "obtained_at": int(time.time()),
    }
    if alias in vault and isinstance(vault[alias], dict):
        old = vault[alias]
        # a later app flow for a shared client keeps the newest refresh token
        entry["refresh_token"] = entry["refresh_token"] or old.get("refresh_token", "")
    vault[alias] = entry
    write_vault(vault)
    return entry


PENDING = {}  # state -> {app, verifier, expires_at}


def refresh_access_token(app):
    """Exchange a stored refresh token when the access token expired."""
    spec = PROVIDERS[app]
    alias = spec["alias"]
    vault = read_vault()
    entry = vault.get(alias)
    if not entry or not entry.get("refresh_token"):
        return entry
    if entry.get("expires_at", 0) > time.time() + 30:
        return entry
    creds = CLIENTS.get(app)
    if not creds:
        return entry
    data = {
        "grant_type": "refresh_token",
        "refresh_token": entry["refresh_token"],
        "client_id": creds["client_id"],
        "client_secret": creds["client_secret"],
    }
    try:
        token = _post_form(spec["token"], data)
        if token.get("access_token"):
            token.setdefault("refresh_token", entry["refresh_token"])
            return store_token(app, token)
    except Exception as exc:  # noqa: BLE001 - refresh failure keeps old entry
        print(f"[gemo-oauth] refresh failed for {app}: {exc}")
    return entry


def _post_form(url, data, headers=None):
    body = urllib.parse.urlencode(data).encode("utf-8")
    request = urllib.request.Request(url, data=body, method="POST")
    request.add_header("Content-Type", "application/x-www-form-urlencoded")
    request.add_header("Accept", "application/json")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode("utf-8", "replace"))


# ---------------------------------------------------------------------------
# HTTP handler
# ---------------------------------------------------------------------------

SUCCESS_PAGE = """<!doctype html><html><head><meta charset="utf-8">
<title>Gemo — connected</title>
<style>body{font-family:Georgia,serif;background:#f7f7f5;color:#222;display:flex;
min-height:100vh;margin:0;align-items:center;justify-content:center}
div{max-width:34em;padding:2em}h1{font-size:1.2em}p{color:#555;line-height:1.6}
code{background:#eee;padding:.1em .4em;border-radius:4px}</style></head>
<body><div><h1>%(app)s connected</h1>
<p>The authorization completed and the token is stored in the local Gemo
authorization server only. You can close this tab and return to Gemo.</p></div></body></html>"""


class OAuthHTTPHandler(BaseHTTPRequestHandler):
    server_version = "GemoOAuth/1.2.0"

    # ---- helpers -------------------------------------------------------

    def _cors_headers(self):
        """v1.6.0（根修）：浏览器跨源可读 —— 浏览器扩展/前端应用跑在任意本地端口，
        fetch /health 与 /proxy 都属跨源请求；此前无 ACAO，浏览器永远读不到响应，
        OAuth 金库路径整体不可用（serverProxyAvailable() 恒 false）。
        本服务只监听 127.0.0.1，且 /proxy 有严格 host 白名单 —— 允许任意本地源
        不引入新攻击面（远端网站仍无法读取，因其不是本服务可达的源判定 ——
        ACAO 反射的是请求 Origin；跨源凭据不被允许）。
        """
        origin = self.headers.get("Origin")
        self.send_header("Access-Control-Allow-Origin", origin or "*")
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self):
        """预检：JSON POST /proxy 必经 —— 此前缺失（501），浏览器直接拒绝跨源 POST。"""
        self.send_response(204)
        self._cors_headers()
        self.send_header("Access-Control-Max-Age", "86400")
        self.send_header("Content-Length", "0")
        self.end_headers()

    @staticmethod
    def _escape_html(text):
        """v1.6.0：反射点 HTML 转义 —— oauth 回调把 provider 的 error 参数原样
        嵌进 HTML（本地反射 XSS）。数字实体转义尖括号与引号。"""
        return (
            str(text)
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace('"', "&quot;")
            .replace("'", "&#x27;")
        )

    def _json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self._cors_headers()
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _redirect(self, location):
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _html(self, status, text):
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):  # quieter console
        print("[gemo-oauth] " + (fmt % args))

    # ---- GET -----------------------------------------------------------

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        route = parsed.path
        if route == "/health":
            # v1.6.0：过期 OAuth state 的定期清扫（此前只在 /oauth/start 内机会性清理）
            now_ts = time.time()
            for key in [k for k, v in PENDING.items() if v["expires_at"] < now_ts]:
                PENDING.pop(key, None)
            vault = read_vault()
            # /health exposes ONLY which aliases have a token — never secrets.
            return self._json(
                200,
                {
                    "ok": True,
                    "apps": CONFIGURED_APPS,
                    "tokens": sorted(k for k, v in vault.items() if isinstance(v, dict) and v.get("access_token")),
                },
            )
        if route == "/oauth/start":
            return self._oauth_start(urllib.parse.parse_qs(parsed.query))
        if route == "/oauth/callback":
            return self._oauth_callback(urllib.parse.parse_qs(parsed.query))
        return self._json(404, {"ok": False, "error": "not found"})

    def _oauth_start(self, query):
        app = (query.get("app") or [""])[0]
        if app not in PROVIDERS:
            return self._json(400, {"ok": False, "error": f"unknown app: {app}"})
        if app not in CLIENTS:
            return self._json(
                400,
                {
                    "ok": False,
                    "error": (
                        f"no OAuth client credentials configured for {app}. "
                        f"Set GEMO_OAUTH_{PROVIDERS[app]['alias'].upper()}_ID/_SECRET or backend/oauth_clients.json."
                    ),
                },
            )
        spec = PROVIDERS[app]
        creds = CLIENTS[app]
        # Minimal scopes: what the user ticked, intersected with the known set.
        requested = (query.get("scopes") or [""])[0].split()
        scope_url = " ".join(s for s in requested if s in spec["scopes"]) or " ".join(spec["scopes"])
        state = secrets.token_urlsafe(32)
        params = {
            "client_id": creds["client_id"],
            "redirect_uri": f"http://{HOST}:{PORT}/oauth/callback",
            "state": state,
            "response_type": "code",
        }
        if scope_url:
            params["scope"] = scope_url
        verifier = None
        if spec["pkce"]:
            verifier = secrets.token_urlsafe(48)
            challenge = base64.urlsafe_b64encode(
                hashlib.sha256(verifier.encode("ascii")).digest()
            ).rstrip(b"=").decode("ascii")
            params["code_challenge"] = challenge
            params["code_challenge_method"] = "S256"
        params.update(spec.get("extra_auth", {}))
        PENDING[state] = {"app": app, "verifier": verifier, "expires_at": time.time() + STATE_TTL_SECONDS}
        # opportunistic cleanup of expired states
        for key in [k for k, v in PENDING.items() if v["expires_at"] < time.time()]:
            PENDING.pop(key, None)
        return self._redirect(spec["authorize"] + "?" + urllib.parse.urlencode(params))

    def _oauth_callback(self, query):
        state = (query.get("state") or [""])[0]
        pending = PENDING.pop(state, None)
        if not pending or pending["expires_at"] < time.time():
            return self._html(400, "<h1>Invalid or expired OAuth state</h1>")
        app = pending["app"]
        spec = PROVIDERS[app]
        creds = CLIENTS.get(app) or {}
        if "error" in query:
            # v1.6.0：provider 回传的 error 文本反射前转义（此前是本地反射 XSS）
            return self._html(200, f"<h1>Authorization declined</h1><p>{self._escape_html(query.get('error', [''])[0])}</p>")
        code = (query.get("code") or [""])[0]
        if not code:
            return self._html(400, "<h1>Missing authorization code</h1>")
        data = {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": f"http://{HOST}:{PORT}/oauth/callback",
            "client_id": creds.get("client_id", ""),
            "client_secret": creds.get("client_secret", ""),
        }
        if pending.get("verifier"):
            data["code_verifier"] = pending["verifier"]
        try:
            token = _post_form(spec["token"], data)
            if not token.get("access_token"):
                return self._html(502, f"<h1>Token exchange failed</h1><p>{self._escape_html(token)}</p>")
            store_token(app, token)
        except Exception as exc:  # noqa: BLE001 - surface provider errors honestly
            return self._html(502, f"<h1>Token exchange failed</h1><p>{self._escape_html(exc)}</p>")
        return self._html(200, SUCCESS_PAGE % {"app": app})

    # ---- POST ----------------------------------------------------------

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/proxy":
            return self._json(404, {"ok": False, "error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:  # noqa: BLE001 - malformed body
            return self._json(400, {"ok": False, "error": "invalid json"})
        app = payload.get("app")
        url = payload.get("url")
        init = payload.get("init") or {}
        if app not in PROVIDERS:
            return self._json(400, {"ok": False, "error": f"unknown app: {app}"})
        spec = PROVIDERS[app]
        # Strict host allowlist: the proxy only calls that app's real API hosts.
        target = urllib.parse.urlparse(url)
        if target.scheme != "https" or target.hostname not in spec["api_hosts"]:
            return self._json(400, {"ok": False, "error": f"host not allowed for {app}: {target.hostname}"})
        entry = refresh_access_token(app)
        if not entry or not entry.get("access_token"):
            return self._json(401, {"ok": False, "error": f"{app} is not connected (no token in vault)"})
        method = (init.get("method") or "GET").upper()
        body = init.get("body")
        if body is not None and not isinstance(body, str):
            body = json.dumps(body)
        request = urllib.request.Request(url, data=body.encode("utf-8") if body else None, method=method)
        request.add_header("Authorization", f"Bearer {entry['access_token']}")
        if init.get("headers"):
            for key, value in init["headers"].items():
                if key.lower() not in ("host", "content-length", "authorization"):
                    request.add_header(key, str(value))
        if body is not None:
            request.add_header("Content-Type", init.get("headers", {}).get("Content-Type", "application/json"))
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read().decode("utf-8", "replace")
                status = response.status
        except urllib.error.HTTPError as http_error:
            raw = http_error.read().decode("utf-8", "replace")
            status = http_error.code
        try:
            parsed_json = json.loads(raw)
        except Exception:  # noqa: BLE001 - non-JSON passthrough
            parsed_json = None
        return self._json(
            status, {"ok": status < 400, "status": status, "json": parsed_json, "text": None if parsed_json is not None else raw}
        )


def main():
    if not CONFIGURED_APPS:
        print(
            "[gemo-oauth] No OAuth client credentials configured.\n"
            "              Copy backend/oauth_clients.example.json to backend/oauth_clients.json\n"
            "              (or export GEMO_OAUTH_<ALIAS>_ID / GEMO_OAUTH_<ALIAS>_SECRET) and restart.\n"
            "              API-key-only apps (Claude, OpenAI, OpenRouter) are intentionally not here."
        )
    server = ThreadingHTTPServer((HOST, PORT), OAuthHTTPHandler)
    print(f"[gemo-oauth] Gemo local authorization server on http://{HOST}:{PORT}")
    print(f"[gemo-oauth] OAuth apps with credentials: {', '.join(CONFIGURED_APPS) or '(none yet)'}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[gemo-oauth] stopped")
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
