from fastapi import FastAPI, Depends, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy.orm import Session
from .database import engine, Base, get_db
from . import models, oauth, mcp_protocol
from .config import ALLOWED_ORIGINS, MCP_ENDPOINT, MCP_BASE_URL
from .security import sha256_hex, hash_password
from datetime import datetime, timezone
from . import payments
from . import metrics

Base.metadata.create_all(bind=engine)

app = FastAPI(title="Twiggy Genie MCP Server", docs_url=None, redoc_url=None)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(oauth.router)
app.include_router(mcp_protocol.router)
app.include_router(payments.router)
app.include_router(metrics.router)

@app.get("/health")
def health():
    return {"status": "ok"}

@app.get("/.well-known/mcp.json")
def mcp_metadata():
    return {
        "name": "Twiggy Genie",
        "version": "1.0.0",
        "transport": "streamable-http",
        "endpoint": MCP_ENDPOINT,
        "auth": "oauth2.1_pkce",
    }

@app.get("/client-metadata.json", include_in_schema=False)
def client_metadata():
    metadata_url = (
        f"{MCP_BASE_URL.rstrip('/')}/client-metadata.json"
    )

    return JSONResponse(
        content={
            "client_id": metadata_url,
            "client_name": "Twiggy Genie CIMD Test Client",
            "redirect_uris": [
                "http://localhost:8100/oauth/callback"
            ],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code"],
            "response_types": ["code"],
            "scope": "mcp:read mcp:write"
        }
    )

@app.get("/.well-known/oauth-protected-resource/mcp")
@app.get("/.well-known/oauth-protected-resource")
def oauth_protected_resource():
    from .config import MCP_BASE_URL, MCP_ENDPOINT
    return {
        "resource": MCP_ENDPOINT,
        "authorization_servers": [MCP_BASE_URL],
        "bearer_methods_supported": ["header"],
        "scopes_supported": ["mcp:read", "mcp:write"],
    }

@app.get("/.well-known/oauth-authorization-server")
def oauth_authorization_server_metadata():
    return {
        "issuer": MCP_BASE_URL,
        "authorization_endpoint": f"{MCP_BASE_URL}/oauth/authorize",
        "token_endpoint": f"{MCP_BASE_URL}/oauth/token",
        "revocation_endpoint": f"{MCP_BASE_URL}/oauth/revoke",

        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],

        # Public clients: no client secret
        "token_endpoint_auth_methods_supported": ["none"],

        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": ["mcp:read", "mcp:write"],

        # CIMD support
        "client_id_metadata_document_supported": True,
    }

@app.get("/mcp/connect-info")
def connect_info():
    return {
        "mcp_url": MCP_ENDPOINT,
        "steps": [
            "1. Copy the MCP URL above.",
            "2. Open Claude/ChatGPT connector settings and paste the URL.",
            "3. Sign in with your Twiggy Genie credentials and approve scopes.",
        ],
    }

@app.post("/checkout/{token}/confirm", response_class=HTMLResponse)
def checkout_confirm(token: str, db: Session = Depends(get_db)):
    from sqlalchemy import text
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if db.bind.dialect.name == "postgresql":
        row = db.execute(
            text("SELECT id FROM orders WHERE checkout_token_hash = :h FOR UPDATE"),
            {"h": sha256_hex(token)},
        ).first()
        order = db.query(models.Order).get(row[0]) if row else None
    else:
        order = db.query(models.Order).filter(
            models.Order.checkout_token_hash == sha256_hex(token)
        ).with_for_update().first()
    if not order or order.status != "LOCKED":
        return HTMLResponse("<h3>Invalid or already processed checkout.</h3>", status_code=400)
    if order.checkout_token_expires_at and order.checkout_token_expires_at < now:
        order.status = "CANCELLED"
        db.commit()
        return HTMLResponse("<h3>Checkout link expired.</h3>", status_code=400)
    order.status = "CONFIRMED"
    db.commit()
    return HTMLResponse(f"<h3>Order #{order.id} confirmed! Total ₹{order.total}.</h3>")


@app.get("/checkout/{token}", response_class=HTMLResponse)
def checkout_page(token: str, db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    order = db.query(models.Order).filter(
        models.Order.checkout_token_hash == sha256_hex(token)
    ).first()

    if not order or order.status != "LOCKED":
        raise HTTPException(status_code=404, detail="Checkout link not found or already processed")

    if order.checkout_token_expires_at and order.checkout_token_expires_at < now:
        order.status = "CANCELLED"
        db.commit()
        return HTMLResponse("<h3>Checkout link expired.</h3>", status_code=400)

    return HTMLResponse(f"""
    <!DOCTYPE html>
    <html>
    <head>
        <title>Confirm Order</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
    </head>
    <body>
        <h2>Confirm your order</h2>
        <p>Order number: #{order.id}</p>
        <p>Total: ₹{order.total}</p>
        <p>Payment method: {order.payment_method}</p>
        <form method="post" action="/checkout/{token}/confirm">
            <button type="submit">Confirm order</button>
        </form>
    </body>
    </html>
    """)


@app.post("/checkout/{token}/confirm", response_class=HTMLResponse)
def checkout_confirm(token: str, db: Session = Depends(get_db)):
    from sqlalchemy import text

    now = datetime.now(timezone.utc).replace(tzinfo=None)

    if db.bind.dialect.name == "postgresql":
        row = db.execute(
            text("SELECT id FROM orders WHERE checkout_token_hash = :h FOR UPDATE"),
            {"h": sha256_hex(token)},
        ).first()
        order = db.query(models.Order).get(row[0]) if row else None
    else:
        order = db.query(models.Order).filter(
            models.Order.checkout_token_hash == sha256_hex(token)
        ).with_for_update().first()

    if not order or order.status != "LOCKED":
        return HTMLResponse(
            "<h3>Invalid or already processed checkout.</h3>",
            status_code=400,
        )

    if order.checkout_token_expires_at and order.checkout_token_expires_at < now:
        order.status = "CANCELLED"
        db.commit()
        return HTMLResponse("<h3>Checkout link expired.</h3>", status_code=400)

    order.status = "CONFIRMED"
    db.commit()

    return HTMLResponse(
        f"<h3>Order #{order.id} confirmed! Total ₹{order.total}.</h3>"
    )
