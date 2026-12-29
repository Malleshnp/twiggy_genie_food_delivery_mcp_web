import json
import secrets as _secrets
from fastapi import APIRouter, Request, Depends, HTTPException, Response
from fastapi.responses import JSONResponse
from httpcore import request
from sqlalchemy.orm import Session
from .database import get_db
from . import models
from .config import MCP_ENDPOINT

from datetime import datetime, timezone
from .security import sha256_hex, decrypt_backend_token
from . import tools

router = APIRouter()

SUPPORTED_PROTOCOLS = {"2024-11-05", "2025-03-26", "2025-06-18"}
_sessions = {}  # session_id -> token hash # in-memory; production: Redis


def _www_auth_header() -> str:
    from .config import MCP_BASE_URL
    return f'Bearer resource_metadata="{MCP_BASE_URL}/.well-known/oauth-protected-resource/mcp"'

def _jsonrpc_error(id_, code, message):
    return JSONResponse(status_code=200, content={
        "jsonrpc": "2.0", "id": id_,
        "error": {"code": code, "message": message},
    })

def _extract_auth(request: Request, db: Session):
    auth = request.headers.get("authorization", "")

    if not auth.lower().startswith("bearer "):
        raise HTTPException(
            status_code=401,
            detail="Missing Bearer token",
            headers={"WWW-Authenticate": _www_auth_header()},
        )

    token = auth.split(" ", 1)[1].strip()

    if not token:
        raise HTTPException(
            status_code=401,
            detail="Invalid access token",
            headers={"WWW-Authenticate": _www_auth_header()},
        )

    token_hash = sha256_hex(token)

    grant = db.query(models.MCPAccessGrant).filter(
        models.MCPAccessGrant.token_hash == token_hash
    ).first()

    now = datetime.now(timezone.utc).replace(tzinfo=None)

    if (
        not grant
        or grant.revoked_at is not None
        or grant.expires_at <= now
    ):
        raise HTTPException(
            status_code=401,
            detail="Invalid, expired, or revoked MCP access token",
            headers={"WWW-Authenticate": _www_auth_header()},
        )
    # Enforce OAuth resource/audience binding
    if not grant.resource or grant.resource != MCP_ENDPOINT:
        raise HTTPException(
            status_code=401,
            detail="Access token is not valid for this MCP resource",
            headers={"WWW-Authenticate": _www_auth_header()},
        )

    try:
        backend_token = decrypt_backend_token(
            grant.encrypted_backend_token
        )
    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Unable to validate linked backend credentials",
            headers={"WWW-Authenticate": _www_auth_header()},
        )

    scopes = set((grant.scopes or "").split())

    return grant.user_id, backend_token, scopes


@router.get("/mcp")
def mcp_get():
    return Response(status_code=405, headers={"Allow": "POST"})


@router.post("/mcp")
async def mcp_endpoint(request: Request, db: Session = Depends(get_db)):
    try:
        body = await request.json()
    except Exception:
        return _jsonrpc_error(None, -32700, "Parse error")

    if body.get("jsonrpc") != "2.0":
        return _jsonrpc_error(body.get("id"), -32600, "Invalid Request")

    method = body.get("method")
    params = body.get("params") or {}
    req_id = body.get("id")

    if method == "initialize":
        try:
            _extract_auth(request, db)
        except HTTPException as e:
            return JSONResponse(
                status_code=e.status_code,
                content={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32001, "message": e.detail},
                },
                headers=e.headers or {},
            )

        client_ver = params.get("protocolVersion")
        negotiated = (
            client_ver
            if client_ver in SUPPORTED_PROTOCOLS
            else "2025-03-26"
        )

        sid = _secrets.token_urlsafe(24)

        auth_header = request.headers.get("authorization", "")
        access_token = auth_header.split(" ", 1)[1].strip()
        _sessions[sid] = sha256_hex(access_token)

        resp = JSONResponse(content={
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": negotiated,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {
                    "name": "twiggy-genie-mcp",
                    "version": "1.0.0",
                },
            },
        })

        resp.headers["Mcp-Session-Id"] = sid
        return resp

    if method == "notifications/initialized":
        try:
            _extract_auth(request, db)
        except HTTPException as e:
            return JSONResponse(
                status_code=e.status_code,
                content={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32001, "message": e.detail},
                },
                headers=e.headers or {},
            )

        return Response(status_code=202)

    try:
        user_id, backend_token, scopes = _extract_auth(request, db)
    except HTTPException as e:
        return JSONResponse(
            status_code=e.status_code,
            content={"jsonrpc": "2.0", "id": req_id,
                     "error": {"code": -32001, "message": e.detail}},
            headers=e.headers or {},
        )
    if method == "tools/list":
        if "mcp:read" not in scopes:
            return _jsonrpc_error(
                req_id,
                -32003,
                "Insufficient scope: mcp:read required"
            )

        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {"tools": TOOLS}
        }

    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        fn = DISPATCH.get(name)

        if not fn:
            return _jsonrpc_error(req_id, -32602, f"Unknown tool: {name}")

        required_scope = (
            "mcp:write"
            if name in ("manage_cart", "place_order")
            else "mcp:read"
        )

        if required_scope not in scopes:
            return _jsonrpc_error(
                req_id,
                -32003,
                f"Insufficient scope: {required_scope} required"
            )

        try:
            from . import metrics as _metrics
            _metrics.inc("mcp_calls_total")
        except Exception:
            pass

        try:
            result = fn(db, user_id, backend_token, args)
        except Exception:
            db.rollback()
            result = {
                "ok": False,
                "error": "Internal error while processing request."
            }

        tools._audit(db, user_id, name, args, bool(result.get("ok")))

        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "content": [{"type": "text", "text": json.dumps(result)}],
                "isError": not bool(result.get("ok")),
            },
        }

    return _jsonrpc_error(req_id, -32601, f"Method not found: {method}")

TOOLS = [
    {
        "name": "search_restaurants",
        "description": "Search restaurants and dishes with optional veg, price, and rating filters.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "veg_only": {"type": "boolean"},
                "max_price": {"type": "number"},
                "min_rating": {"type": "number"},
                "limit": {"type": "integer", "default": 5},
            },
        },
    },
    {
        "name": "get_saved_addresses",
        "description": "List the authenticated user's saved delivery addresses.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "manage_cart",
        "description": "Add, update, remove, or clear items in the cart.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["add", "update", "remove", "clear"]},
                "dish_id": {"type": "integer"},
                "quantity": {"type": "integer", "default": 1},
            },
            "required": ["action"],
        },
    },
    {
        "name": "place_order",
        "description": "Create a locked order draft and return a short-lived one-time checkout link. Never charges cards.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "restaurant_id": {"type": "integer"},
                "address_id": {"type": "integer"},
                "payment_method": {"type": "string", "enum": ["COD", "UPI", "CARD"]},
                "idempotency_key": {"type": "string"},
                "confirmation_token": {"type": "string"},
            },
            "required": ["restaurant_id", "address_id"],
        },
    },
    {
        "name": "track_order",
        "description": "Track an order belonging to the authenticated user.",
        "inputSchema": {
            "type": "object",
            "properties": {"order_id": {"type": "integer"}},
            "required": ["order_id"],
        },
    },
]

DISPATCH = {
    "search_restaurants": tools.search_restaurants,
    "get_saved_addresses": tools.get_saved_addresses,
    "manage_cart": tools.manage_cart,
    "place_order": tools.place_order,
    "track_order": tools.track_order,
}