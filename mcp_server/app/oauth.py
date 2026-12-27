
import hmac
import html
import secrets
import httpx

from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from fastapi import APIRouter, Form, Query, Depends, HTTPException
from fastapi.responses import HTMLResponse, RedirectResponse, JSONResponse
from sqlalchemy.orm import Session
from sqlalchemy import update

from .database import get_db
from . import models
from .security import sha256_hex, verify_pkce, encrypt_backend_token
from .config import (
    OAUTH_CLIENT_ID,
    OAUTH_CLIENT_SECRET,
    OAUTH_REDIRECT_URI,
    BACKEND_BASE_URL,
)

router = APIRouter(prefix="/oauth", tags=["oauth"])

MCP_TOKEN_MINUTES = 60
ALLOWED_SCOPES = {"mcp:read", "mcp:write"}


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _validate_authorization(
    response_type,
    client_id,
    redirect_uri,
    code_challenge,
    code_challenge_method,
    state,
    scope,
):
    if response_type != "code":
        raise HTTPException(400, "Unsupported response_type")

    if client_id != OAUTH_CLIENT_ID:
        raise HTTPException(400, "Unknown client_id")

    if not hmac.compare_digest(redirect_uri, OAUTH_REDIRECT_URI):
        raise HTTPException(400, "Invalid redirect_uri")

    if code_challenge_method != "S256":
        raise HTTPException(400, "Only S256 PKCE supported")

    if not code_challenge or len(code_challenge) > 128:
        raise HTTPException(400, "Invalid PKCE challenge")

    if len(state) > 512:
        raise HTTPException(400, "Invalid state")

    scopes = set(scope.split())

    if not scopes or not scopes.issubset(ALLOWED_SCOPES):
        raise HTTPException(400, "Invalid scope")

    return " ".join(sorted(scopes))


@router.get("/authorize", response_class=HTMLResponse)
def authorize_page(
    response_type: str = Query(...),
    client_id: str = Query(...),
    redirect_uri: str = Query(...),
    code_challenge: str = Query(...),
    code_challenge_method: str = Query("S256"),
    state: str = Query(""),
    scope: str = Query("mcp:read mcp:write"),
):
    clean_scope = _validate_authorization(
        response_type, client_id, redirect_uri,
        code_challenge, code_challenge_method, state, scope
    )

    form = f"""
    <html><body style="font-family:sans-serif;max-width:420px;margin:3rem auto;">
    <h2>Connect your Twiggy Genie account</h2>
    <p>Sign in to authorize your AI assistant.</p>
    <p>Requested permissions: <b>{html.escape(clean_scope)}</b></p>
    <form method="post" action="/oauth/authorize">
      <input type="hidden" name="response_type" value="code">
      <input type="hidden" name="client_id" value="{html.escape(client_id)}">
      <input type="hidden" name="redirect_uri" value="{html.escape(redirect_uri)}">
      <input type="hidden" name="code_challenge" value="{html.escape(code_challenge)}">
      <input type="hidden" name="code_challenge_method" value="S256">
      <input type="hidden" name="state" value="{html.escape(state)}">
      <input type="hidden" name="scope" value="{html.escape(clean_scope)}">
      <label>Email<br><input name="email" type="email" required style="width:100%"></label><br><br>
      <label>Password<br><input name="password" type="password" required style="width:100%"></label><br><br>
      <button type="submit" style="padding:8px 16px;">Sign in and allow</button>
    </form>
    </body></html>
    """
    return HTMLResponse(form)


@router.post("/authorize")
def authorize_submit(
    email: str = Form(...),
    password: str = Form(...),
    response_type: str = Form(...),
    client_id: str = Form(...),
    redirect_uri: str = Form(...),
    code_challenge: str = Form(...),
    code_challenge_method: str = Form("S256"),
    state: str = Form(""),
    scope: str = Form("mcp:read mcp:write"),
    db: Session = Depends(get_db),
):
    clean_scope = _validate_authorization(
        response_type, client_id, redirect_uri,
        code_challenge, code_challenge_method, state, scope
    )

    try:
        response = httpx.post(
            f"{BACKEND_BASE_URL}/api/auth/login",
            json={"email": email.strip(), "password": password},
            timeout=15.0,
        )
    except httpx.RequestError:
        raise HTTPException(503, "Authentication backend is unavailable.")

    if response.status_code != 200:
        return HTMLResponse(
            "<h3>Login failed. Check your credentials and account status.</h3>",
            status_code=401,
        )

    try:
        result = response.json()
        backend_token = result["access_token"]
        user = result["user"]
        user_id = int(user["id"])
        role = user.get("role")
    except (ValueError, KeyError, TypeError):
        raise HTTPException(502, "Invalid authentication response from backend.")

    if role != "customer":
        raise HTTPException(
            403,
            "This MCP connection is currently available to customer accounts."
        )

    code = secrets.token_urlsafe(32)
    code_hash = sha256_hex(code)
    expiry = _now() + timedelta(minutes=5)

    pending = models.OAuthPendingCredential(
        code_hash=code_hash,
        user_id=user_id,
        encrypted_backend_token=encrypt_backend_token(backend_token),
        scopes=clean_scope,
        expires_at=expiry,
    )

    legacy_code = models.OAuthCode(
        code_hash=code_hash,
        user_id=user_id,
        client_id=client_id,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        scopes=clean_scope,
        expires_at=expiry,
    )

    try:
        db.add(pending)
        db.add(legacy_code)
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Could not create authorization grant.")

    params = {"code": code}
    if state:
        params["state"] = state

    separator = "&" if "?" in redirect_uri else "?"
    return RedirectResponse(
        f"{redirect_uri}{separator}{urlencode(params)}",
        status_code=302,
    )


@router.get("/callback")
def callback(code: str = Query(...), state: str = Query("")):
    return HTMLResponse(
        "<h3>Authorization code received.</h3>"
        "<p>Your AI connector can now exchange this code for an access token.</p>"
    )


@router.post("/token")
def token_endpoint(
    grant_type: str = Form(...),
    code: str = Form(None),
    redirect_uri: str = Form(None),
    client_id: str = Form(...),
    client_secret: str = Form(None),
    code_verifier: str = Form(None),
    db: Session = Depends(get_db),
):
    if client_id != OAUTH_CLIENT_ID:
        return JSONResponse(status_code=401, content={"error": "invalid_client"})

    if client_secret and not hmac.compare_digest(
        client_secret, OAUTH_CLIENT_SECRET
    ):
        return JSONResponse(status_code=401, content={"error": "invalid_client"})

    if grant_type != "authorization_code":
        return JSONResponse(status_code=400, content={"error": "unsupported_grant_type"})

    if not code or not code_verifier or not redirect_uri:
        return JSONResponse(status_code=400, content={"error": "invalid_request"})

    if not hmac.compare_digest(redirect_uri, OAUTH_REDIRECT_URI):
        return JSONResponse(status_code=400, content={"error": "invalid_grant"})

    code_hash = sha256_hex(code)
    now = _now()

    # Read the authorization code and pending credential.
    legacy_code = db.query(models.OAuthCode).filter(
        models.OAuthCode.code_hash == code_hash,
        models.OAuthCode.client_id == client_id,
        models.OAuthCode.redirect_uri == redirect_uri,
    ).first()

    pending = db.query(models.OAuthPendingCredential).filter(
        models.OAuthPendingCredential.code_hash == code_hash
    ).first()

    if (
        not legacy_code
        or not pending
        or legacy_code.used
        or legacy_code.expires_at < now
        or pending.expires_at < now
    ):
        db.rollback()
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"}
        )

    # Verify PKCE before consuming the authorization code.
    if not verify_pkce(code_verifier, legacy_code.code_challenge):
        db.rollback()
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"}
        )

    # Atomically claim the code. Only one request can change
    # used from False to True.
    claim = db.execute(
        update(models.OAuthCode)
        .where(
            models.OAuthCode.code_hash == code_hash,
            models.OAuthCode.client_id == client_id,
            models.OAuthCode.redirect_uri == redirect_uri,
            models.OAuthCode.used.is_(False),
            models.OAuthCode.expires_at >= now,
        )
        .values(used=True)
    )

    if claim.rowcount != 1:
        db.rollback()
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"}
        )
    access_token = secrets.token_urlsafe(48)

    grant = models.MCPAccessGrant(
        token_hash=sha256_hex(access_token),
        user_id=pending.user_id,
        scopes=pending.scopes,
        encrypted_backend_token=pending.encrypted_backend_token,
        expires_at=_now() + timedelta(minutes=MCP_TOKEN_MINUTES),
    )

    try:
        db.add(grant)
        db.delete(pending)
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Could not complete token exchange.")

    return {
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": MCP_TOKEN_MINUTES * 60,
        "scope": grant.scopes,
    }


@router.get("/.well-known/oauth-authorization-server")
def oauth_metadata():
    return {
        "issuer": "twiggy-genie-mcp",
        "authorization_endpoint": "/oauth/authorize",
        "token_endpoint": "/oauth/token",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": ["mcp:read", "mcp:write"],
    }


@router.post("/revoke")
def revoke(
    token: str = Form(...),
    db: Session = Depends(get_db),
):
    grant = db.query(models.MCPAccessGrant).filter(
        models.MCPAccessGrant.token_hash == sha256_hex(token)
    ).first()

    if grant and grant.revoked_at is None:
        grant.revoked_at = _now()
        db.commit()

    return {"revoked": True}
