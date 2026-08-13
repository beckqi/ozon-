"""Small single-admin authentication used by self-hosted Viskit deployments.

The product is normally used as a personal workspace.  Instead of exposing
provider keys and paid generation endpoints to the public internet, a server
operator can enable one password from environment variables.  Sessions are
signed (not stored in the browser in plaintext) and are verified by the API on
every protected request.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass
from pathlib import Path

COOKIE_NAME = "viskit_session"


def _truthy(value: str | None) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def _b64encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _b64decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


@dataclass(frozen=True)
class AuthSettings:
    enabled: bool
    username: str
    password: str
    secret: str
    session_seconds: int
    cookie_secure: bool
    registration_enabled: bool
    users_path: Path

    @classmethod
    def from_env(cls) -> AuthSettings:
        enabled = _truthy(os.environ.get("VISKIT_AUTH_ENABLED"))
        username = os.environ.get("VISKIT_AUTH_USERNAME", "admin").strip() or "admin"
        password = os.environ.get("VISKIT_AUTH_PASSWORD", "")
        # Deriving the signing secret keeps a single-password personal deploy
        # convenient while still invalidating old sessions when it is changed.
        secret = os.environ.get("VISKIT_AUTH_SECRET", "") or password
        raw_session_hours = os.environ.get("VISKIT_AUTH_SESSION_HOURS", "168")
        session_hours = max(1, min(24 * 30, int(raw_session_hours)))
        return cls(
            enabled=enabled,
            username=username,
            password=password,
            secret=secret,
            session_seconds=session_hours * 60 * 60,
            cookie_secure=_truthy(os.environ.get("VISKIT_AUTH_COOKIE_SECURE")),
            registration_enabled=_truthy(os.environ.get("VISKIT_AUTH_ALLOW_REGISTRATION")),
            users_path=Path(os.environ.get("VISKIT_AUTH_USERS_PATH", "data/auth-users.json")),
        )

    def validate_for_startup(self) -> None:
        if self.enabled and not self.password:
            raise RuntimeError(
                "VISKIT_AUTH_ENABLED=true requires VISKIT_AUTH_PASSWORD. "
                "Set a strong password in the server .env file."
            )


def _load_users(settings: AuthSettings) -> dict[str, dict[str, str]]:
    try:
        data = json.loads(settings.users_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _save_users(settings: AuthSettings, users: dict[str, dict[str, str]]) -> None:
    settings.users_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = settings.users_path.with_suffix(".tmp")
    temporary.write_text(json.dumps(users, ensure_ascii=False), encoding="utf-8")
    temporary.replace(settings.users_path)


def _password_hash(password: str, salt: bytes | None = None) -> tuple[str, str]:
    actual_salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=actual_salt, n=16384, r=8, p=1)
    return _b64encode(actual_salt), _b64encode(digest)


def user_exists(username: str, settings: AuthSettings) -> bool:
    return username == settings.username or username in _load_users(settings)


def register_user(username: str, password: str, settings: AuthSettings) -> bool:
    if user_exists(username, settings):
        return False
    users = _load_users(settings)
    salt, password_hash = _password_hash(password)
    users[username] = {"salt": salt, "password_hash": password_hash}
    _save_users(settings, users)
    return True


def create_session(settings: AuthSettings, username: str) -> str:
    expiry = int(time.time()) + settings.session_seconds
    payload = f"{username}\n{expiry}\n{secrets.token_urlsafe(16)}".encode()
    signature = hmac.new(settings.secret.encode("utf-8"), payload, hashlib.sha256).digest()
    return f"{_b64encode(payload)}.{_b64encode(signature)}"


def verify_session(token: str | None, settings: AuthSettings) -> bool:
    if not settings.enabled:
        return True
    if not token or "." not in token:
        return False
    encoded_payload, encoded_signature = token.split(".", 1)
    try:
        payload = _b64decode(encoded_payload)
        signature = _b64decode(encoded_signature)
        expected = hmac.new(settings.secret.encode("utf-8"), payload, hashlib.sha256).digest()
        username, expiry_text, _nonce = payload.decode("utf-8").split("\n", 2)
        expiry = int(expiry_text)
    except (UnicodeDecodeError, ValueError):
        return False
    return (
        hmac.compare_digest(signature, expected)
        and user_exists(username, settings)
        and expiry >= int(time.time())
    )


def password_matches(candidate: str, username: str, settings: AuthSettings) -> bool:
    if username == settings.username:
        return hmac.compare_digest(candidate.encode("utf-8"), settings.password.encode("utf-8"))
    record = _load_users(settings).get(username)
    if not record:
        return False
    try:
        salt = _b64decode(record["salt"])
        expected = _b64decode(record["password_hash"])
        _unused_salt, actual = _password_hash(candidate, salt)
        return hmac.compare_digest(_b64decode(actual), expected)
    except (KeyError, ValueError):
        return False


def session_username(token: str | None, settings: AuthSettings) -> str | None:
    if not verify_session(token, settings):
        return None
    try:
        return _b64decode((token or "").split(".", 1)[0]).decode("utf-8").split("\n", 1)[0]
    except (ValueError, UnicodeDecodeError):
        return None
