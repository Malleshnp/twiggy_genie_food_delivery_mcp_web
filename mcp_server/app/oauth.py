
import hmac
import html
import re
import secrets
import httpx
import logging

logger = logging.getLogger(__name__)

from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from fastapi import (
    APIRouter,
    Form,
    Query,
    Depends,
    HTTPException,
    Request,
)
from fastapi.responses import HTMLResponse, RedirectResponse, JSONResponse
from sqlalchemy.orm import Session
from sqlalchemy import update

from .database import get_db
from . import models
from .security import sha256_hex, verify_pkce, encrypt_backend_token
from .config import BACKEND_BASE_URL, MCP_ENDPOINT, MCP_BASE_URL
from .cimd import fetch_client_metadata


router = APIRouter(prefix="/oauth", tags=["oauth"])

MCP_TOKEN_MINUTES = 60
ALLOWED_SCOPES = {"mcp:read", "mcp:write"}


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


async def _validate_authorization(
    response_type,
    client_id,
    redirect_uri,
    code_challenge,
    code_challenge_method,
    state,
    scope,
    resource,
):
    if response_type != "code":
        raise HTTPException(400, "Unsupported response_type")

    if not client_id:
        raise HTTPException(400, "Missing client_id")

    # The client ID is the HTTPS CIMD metadata document URL.
    try:
        metadata = await fetch_client_metadata(client_id)
    except (ValueError, httpx.HTTPError):
        raise HTTPException(400, "Invalid or unavailable CIMD client metadata")

    # Exact redirect URI matching is required.
    if redirect_uri not in metadata["redirect_uris"]:
        raise HTTPException(400, "Invalid redirect_uri")

    if code_challenge_method != "S256":
        raise HTTPException(400, "Only S256 PKCE supported")

    # RFC 7636 code challenge format.
    if (
        not code_challenge
        or not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", code_challenge)
    ):
        raise HTTPException(400, "Invalid PKCE challenge")

    if not isinstance(state, str) or len(state) > 512:
        raise HTTPException(400, "Invalid state")

    if not resource or not hmac.compare_digest(resource, MCP_ENDPOINT):
        raise HTTPException(400, "Invalid resource")

    requested_scopes = set(scope.split())

    if not requested_scopes or not requested_scopes.issubset(ALLOWED_SCOPES):
        raise HTTPException(400, "Invalid scope")

    # If the client declares supported scopes, enforce that declaration.
    client_scope = metadata.get("scope")

    if client_scope is not None:
        supported_client_scopes = set(client_scope.split())

        if not requested_scopes.issubset(supported_client_scopes):
            raise HTTPException(400, "Requested scope is not supported by client")

    return metadata, " ".join(sorted(requested_scopes))


@router.get("/authorize", response_class=HTMLResponse)
async def authorize_page(
    response_type: str = Query(...),
    client_id: str = Query(...),
    redirect_uri: str = Query(...),
    code_challenge: str = Query(...),
    code_challenge_method: str = Query("S256"),
    state: str = Query(""),
    scope: str = Query("mcp:read mcp:write"),
    resource: str = Query(...),
):
    metadata, clean_scope = await _validate_authorization(
        response_type,
        client_id,
        redirect_uri,
        code_challenge,
        code_challenge_method,
        state,
        scope,
        resource,
    )

    # Protect the login form against cross-site form submissions.
    csrf_token = secrets.token_urlsafe(32)

    client_name = html.escape(metadata["client_name"])

    form = f"""
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Connect Twiggy Genie</title>
    </head>
    <body style="font-family:sans-serif;max-width:420px;margin:3rem auto;padding:0 16px;">
      <h2>Connect your Twiggy Genie account</h2>
      <p><b>{client_name}</b> is requesting access to your account.</p>
      <p>Requested permissions: <b>{html.escape(clean_scope)}</b></p>
      <form method="post" action="/oauth/authorize">
        <input type="hidden" name="csrf_token" value="{html.escape(csrf_token)}">
        <input type="hidden" name="response_type" value="code">
        <input type="hidden" name="client_id" value="{html.escape(client_id)}">
        <input type="hidden" name="redirect_uri" value="{html.escape(redirect_uri)}">
        <input type="hidden" name="code_challenge" value="{html.escape(code_challenge)}">
        <input type="hidden" name="code_challenge_method" value="S256">
        <input type="hidden" name="state" value="{html.escape(state)}">
        <input type="hidden" name="scope" value="{html.escape(clean_scope)}">
        <input type="hidden" name="resource" value="{html.escape(resource)}">

        <label>Email<br>
          <input name="email" type="email" required style="width:100%">
        </label><br><br>

        <label>Password<br>
          <input name="password" type="password" required style="width:100%">
        </label><br><br>

        <button type="submit" style="padding:8px 16px;">
          Sign in and allow
        </button>
      </form>
    </body>
    </html>
    """

    response = HTMLResponse(form)

    response.set_cookie(
        key="oauth_csrf",
        value=csrf_token,
        httponly=True,
        secure=MCP_BASE_URL.startswith("https://"),
        samesite="lax",
        max_age=600,
        path="/oauth/authorize",
    )

    return response


@router.post("/authorize")
async def authorize_submit(
    request: Request,
    email: str = Form(...),
    password: str = Form(...),
    csrf_token: str = Form(...),
    response_type: str = Form(...),
    client_id: str = Form(...),
    redirect_uri: str = Form(...),
    code_challenge: str = Form(...),
    code_challenge_method: str = Form("S256"),
    state: str = Form(""),
    scope: str = Form("mcp:read mcp:write"),
    resource: str = Form(...),
    db: Session = Depends(get_db),
):
    # Validate the double-submit CSRF token.
    csrf_cookie = request.cookies.get("oauth_csrf")

    if (
        not csrf_cookie
        or not hmac.compare_digest(csrf_cookie, csrf_token)
    ):
        raise HTTPException(400, "Invalid authorization form. Please try again.")

    # Re-fetch/revalidate client metadata on POST.
    # Never trust hidden form fields from the browser.
    metadata, clean_scope = await _validate_authorization(
        response_type,
        client_id,
        redirect_uri,
        code_challenge,
        code_challenge_method,
        state,
        scope,
        resource,
    )

    # Authenticate the customer against the existing backend.
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                f"{BACKEND_BASE_URL}/api/auth/login",
                json={
                    "email": email.strip(),
                    "password": password,
                },
            )
    except httpx.RequestError:
        raise HTTPException(
            503,
            "Authentication backend is unavailable."
        )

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
        raise HTTPException(
            502,
            "Invalid authentication response from backend."
        )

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
        client_id=client_id,
        resource=resource,
        encrypted_backend_token=encrypt_backend_token(backend_token),
        scopes=clean_scope,
        expires_at=expiry,
    )

    authorization_code = models.OAuthCode(
        code_hash=code_hash,
        user_id=user_id,
        client_id=client_id,
        resource=resource,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        scopes=clean_scope,
        expires_at=expiry,
    )

    try:
        db.add(pending)
        db.add(authorization_code)
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Failed to create OAuth authorization grant")
        raise HTTPException(
            status_code=500,
            detail="Could not create authorization grant."
        )

    params = {"code": code}

    if state:
        params["state"] = state

    separator = "&" if "?" in redirect_uri else "?"

    redirect = RedirectResponse(
        f"{redirect_uri}{separator}{urlencode(params)}",
        status_code=302,
    )

    redirect.delete_cookie(
        key="oauth_csrf",
        path="/oauth/authorize",
    )

    return redirect


@router.get("/callback")
def callback(
    code: str = Query(...),
    state: str = Query(""),
):
    return HTMLResponse(
        "<h3>Authorization code received.</h3>"
        "<p>Your AI connector can now exchange this code for an access token.</p>"
    )


@router.post("/token")
async def token_endpoint(
    grant_type: str = Form(...),
    code: str = Form(None),
    redirect_uri: str = Form(None),
    client_id: str = Form(...),
    client_secret: str = Form(None),
    code_verifier: str = Form(None),
    resource: str = Form(...),
    db: Session = Depends(get_db),
):
    # CIMD public clients use token_endpoint_auth_method=none.
    if client_secret:
        return JSONResponse(
            status_code=401,
            content={"error": "invalid_client"},
        )

    if grant_type != "authorization_code":
        return JSONResponse(
            status_code=400,
            content={"error": "unsupported_grant_type"},
        )

    if not code or not code_verifier or not redirect_uri:
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_request"},
        )

    if not resource or not hmac.compare_digest(resource, MCP_ENDPOINT):
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_target"},
        )

    # Revalidate the client metadata at token exchange.
    try:
        metadata = await fetch_client_metadata(client_id)
    except (ValueError, httpx.HTTPError):
        return JSONResponse(
            status_code=401,
            content={"error": "invalid_client"},
        )

    if redirect_uri not in metadata["redirect_uris"]:
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"},
        )

    code_hash = sha256_hex(code)
    now = _now()

    authorization_code = db.query(models.OAuthCode).filter(
        models.OAuthCode.code_hash == code_hash,
        models.OAuthCode.client_id == client_id,
        models.OAuthCode.resource == resource,
        models.OAuthCode.redirect_uri == redirect_uri,
    ).first()

    pending = db.query(models.OAuthPendingCredential).filter(
        models.OAuthPendingCredential.code_hash == code_hash,
        models.OAuthPendingCredential.client_id == client_id,
        models.OAuthPendingCredential.resource == resource,
    ).first()

    if (
        not authorization_code
        or not pending
        or authorization_code.used
        or authorization_code.expires_at < now
        or pending.expires_at < now
    ):
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"},
        )

    if (
    pending.user_id != authorization_code.user_id
    or pending.scopes != authorization_code.scopes
    or pending.client_id != authorization_code.client_id
    or pending.resource != authorization_code.resource
    or pending.expires_at != authorization_code.expires_at
):
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"},
    )

    # Validate RFC 7636 code_verifier format.
    if (
        not isinstance(code_verifier, str)
        or not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", code_verifier)
    ):
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"},
        )

    # Verify PKCE before consuming the authorization code.
    if not verify_pkce(code_verifier, authorization_code.code_challenge):
        return JSONResponse(
            status_code=400,
            content={"error": "invalid_grant"},
        )

    # Atomically claim the authorization code.
    claim = db.execute(
        update(models.OAuthCode)
        .where(
            models.OAuthCode.code_hash == code_hash,
            models.OAuthCode.client_id == client_id,
            models.OAuthCode.resource == resource,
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
            content={"error": "invalid_grant"},
        )

    access_token = secrets.token_urlsafe(48)

    grant = models.MCPAccessGrant(
        token_hash=sha256_hex(access_token),
        user_id=pending.user_id,
        client_id=client_id,
        resource=resource,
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
        raise HTTPException(
            500,
            "Could not complete token exchange."
        )

    return {
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": MCP_TOKEN_MINUTES * 60,
        "scope": grant.scopes,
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
