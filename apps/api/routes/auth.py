"""Password login endpoints for self-hosted personal workspaces."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from apps.api.lib.auth import (
    COOKIE_NAME,
    AuthSettings,
    create_session,
    password_matches,
    register_user,
    session_username,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=500)


class AuthStatusResponse(BaseModel):
    enabled: bool
    authenticated: bool
    username: str | None = None
    registration_enabled: bool = False


def _settings(request: Request) -> AuthSettings:
    return request.app.state.auth_settings


@router.get("/status", response_model=AuthStatusResponse)
def get_auth_status(request: Request) -> AuthStatusResponse:
    settings = _settings(request)
    username = session_username(request.cookies.get(COOKIE_NAME), settings)
    return AuthStatusResponse(
        enabled=settings.enabled,
        authenticated=bool(username),
        username=username,
        registration_enabled=settings.registration_enabled,
    )


@router.post("/login", response_model=AuthStatusResponse)
def login(payload: LoginRequest, request: Request, response: Response) -> AuthStatusResponse:
    settings = _settings(request)
    if not settings.enabled:
        return AuthStatusResponse(enabled=False, authenticated=True, username=settings.username)
    username = payload.username.strip()
    if not password_matches(payload.password, username, settings):
        raise HTTPException(status_code=401, detail="用户名或密码不正确")
    response.set_cookie(
        key=COOKIE_NAME,
        value=create_session(settings, username),
        max_age=settings.session_seconds,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return AuthStatusResponse(
        enabled=True, authenticated=True, username=username,
        registration_enabled=settings.registration_enabled,
    )


@router.post("/register", response_model=AuthStatusResponse)
def register(payload: LoginRequest, request: Request, response: Response) -> AuthStatusResponse:
    settings = _settings(request)
    if not settings.enabled or not settings.registration_enabled:
        raise HTTPException(status_code=403, detail="当前未开放注册")
    username = payload.username.strip()
    if len(payload.password) < 8:
        raise HTTPException(status_code=422, detail="密码至少需要 8 位")
    if not register_user(username, payload.password, settings):
        raise HTTPException(status_code=409, detail="该用户名已注册")
    response.set_cookie(
        key=COOKIE_NAME,
        value=create_session(settings, username),
        max_age=settings.session_seconds,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return AuthStatusResponse(
        enabled=True, authenticated=True, username=username, registration_enabled=True,
    )


@router.post("/logout", response_model=AuthStatusResponse)
def logout(request: Request, response: Response) -> AuthStatusResponse:
    settings = _settings(request)
    response.delete_cookie(key=COOKIE_NAME, path="/", secure=settings.cookie_secure, samesite="lax")
    return AuthStatusResponse(enabled=settings.enabled, authenticated=False)
