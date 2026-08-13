"""Focused regression tests for the self-hosted login gate."""

from __future__ import annotations

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.api.lib.auth import AuthSettings
from apps.api.main import require_workspace_login
from apps.api.routes.auth import router as auth_router


class AuthRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = TemporaryDirectory()
        app = FastAPI()
        app.state.auth_settings = AuthSettings(
            enabled=True,
            username="admin",
            password="correct-horse-battery-staple",
            secret="test-signing-secret",
            session_seconds=3600,
            cookie_secure=False,
            registration_enabled=True,
            users_path=Path(self.temp_dir.name) / "auth-users.json",
        )
        app.middleware("http")(require_workspace_login)
        app.include_router(auth_router)

        @app.get("/api/private")
        def private_endpoint() -> dict[str, bool]:
            return {"ok": True}

        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_protected_api_requires_a_login_session(self) -> None:
        self.assertEqual(self.client.get("/api/private").status_code, 401)

        wrong = self.client.post(
            "/api/auth/login",
            json={"username": "admin", "password": "wrong-password"},
        )
        self.assertEqual(wrong.status_code, 401)

        login = self.client.post(
            "/api/auth/login",
            json={"username": "admin", "password": "correct-horse-battery-staple"},
        )
        self.assertEqual(login.status_code, 200)
        self.assertEqual(self.client.get("/api/private").status_code, 200)

        logout = self.client.post("/api/auth/logout")
        self.assertEqual(logout.status_code, 200)
        self.assertEqual(self.client.get("/api/private").status_code, 401)

    def test_registration_creates_a_separate_login_account(self) -> None:
        created = self.client.post(
            "/api/auth/register",
            json={"username": "buyer@example.com", "password": "new-account-password"},
        )
        self.assertEqual(created.status_code, 200)
        self.assertEqual(created.json()["username"], "buyer@example.com")
        self.assertEqual(self.client.get("/api/private").status_code, 200)
