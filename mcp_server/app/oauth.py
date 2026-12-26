import base64, hashlib, hmac, html, secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
from fastapi import APIRouter, Form, Query, Depends, HTTPException
from fastapi.responses import HTMLResponse, RedirectResponse, JSONResponse
from sqlalchemy.orm import Session
from .database import get_db
from . import models
from .security import (
    verify_password, create_access_token, sha256_hex, verify_pkce
)
from .config import OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, OAUTH_REDIRECT_URI
import jwt
from .config import JWT_SECRET, JWT_ALGORITHM


router = APIRouter(prefix="/oauth", tags=["oauth"])

def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)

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
    if response_type != "code":
        raise HTTPException(status_code=400, detail="Unsupported response_type")
    if client_id != OAUTH_CLIENT_ID:
        raise HTTPException(status_code=400, detail="Unknown client_id")
    if code_challenge_method != "S256":
        raise HTTPException(status_code=400, detail="Only S256 PKCE supported")

    form = f"""
    <html><body style="font-family:sans-serif;max-width:420px;margin:3rem auto;">
    <h2>Sign in to connect your AI assistant</h2>
    <p>This will let your AI assistant access your Twiggy Genie account with scopes: <b>{html.escape(scope)}</b>.</p>
    <form method="post" action="/oauth/authorize">
      <input type="hidden" name="response_type" value="{html.escape(response_type)}">
      <input type="hidden" name="client_id" value="{html.escape(client_id)}">
      <input type="hidden" name="redirect_uri" value="{html.escape(redirect_uri)}">
      <input type="hidden" name="code_challenge" value="{html.escape(code_challenge)}">
      <input type="hidden" name="code_challenge_method" value="{html.escape(code_challenge_method)}">
      <input type="hidden" name="state" value="{html.escape(state)}">
      <input type="hidden" name="scope" value="{html.escape(scope)}">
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
    user = db.query(models.User).filter(models.User.email == email).first()
    if not user or not verify_password(password, user.password_hash):
        return HTMLResponse("<h3>Invalid credentials. <a href='javascript:history.back()'>Go back</a></h3>", status_code=401)

    code = secrets.token_urlsafe(32)
    db.add(models.OAuthCode(
        code_hash=sha256_hex(code),
        user_id=user.id,
        client_id=client_id,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        scopes=scope,
        expires_at=_now() + timedelta(minutes=5),
    ))
    db.commit()

    params = {"code": code}
    if state:
        params["state"] = state
    sep = "&" if "?" in redirect_uri else "?"
    return RedirectResponse(f"{redirect_uri}{sep}{urlencode(params)}", status_code=302)

@router.get("/callback")
def callback(code: str = Query(...), state: str = Query("")):
    return HTMLResponse(
        f"<h3>Authorization code received.</h3><p>State: {html.escape(state)}</p>"
        "<p>Your AI connector will now exchange this code for a token.</p>"
    )

@router.post("/token")
async def token_endpoint(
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
    if client_secret and not hmac.compare_digest(client_secret, OAUTH_CLIENT_SECRET):
        return JSONResponse(status_code=401, content={"error": "invalid_client"})

    if grant_type == "authorization_code":
        if not code or not code_verifier:
            return JSONResponse(status_code=400, content={"error": "invalid_request"})
        rec = db.query(models.OAuthCode).filter(
            models.OAuthCode.code_hash == sha256_hex(code)
        ).first()
        if not rec or rec.used or rec.expires_at < _now():
            return JSONResponse(status_code=400, content={"error": "invalid_grant"})
        if rec.redirect_uri != redirect_uri:
            return JSONResponse(status_code=400, content={"error": "invalid_grant"})
        if not verify_pkce(code_verifier, rec.code_challenge):
            return JSONResponse(status_code=400, content={"error": "invalid_grant"})
        rec.used = True
        db.commit()
        access = create_access_token(rec.user_id, rec.scopes)
        return {
            "access_token": access,
            "token_type": "Bearer",
            "expires_in": 3600,
            "scope": rec.scopes,
        }

    if grant_type == "client_credentials":
        if not client_secret or not hmac.compare_digest(client_secret, OAUTH_CLIENT_SECRET):
            return JSONResponse(status_code=401, content={"error": "invalid_client"})
        return JSONResponse(status_code=400, content={"error": "unsupported_grant_type"})

    return JSONResponse(status_code=400, content={"error": "unsupported_grant_type"})

@router.get("/.well-known/oauth-authorization-server")
def oauth_metadata():
    return {
        "issuer": "foodapp-mcp",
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
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM], options={"verify_exp": False})
        jti = payload.get("jti")
        if jti and not db.query(models.RevokedToken).filter_by(jti=jti).first():
            db.add(models.RevokedToken(jti=jti))
            db.commit()
    except Exception:
        pass
    return {"revoked": True}