import os
from datetime import timedelta
from pathlib import Path

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
except ImportError:
    pass

def _require(name: str) -> str:
    v = os.getenv(name)
    if not v:
        raise RuntimeError(f"Missing required env var: {name}")
    return v

MCP_TOKEN_ENCRYPTION_KEY = _require("MCP_TOKEN_ENCRYPTION_KEY")
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./mcp_test.db")
JWT_SECRET = _require("JWT_SECRET")
if len(JWT_SECRET) < 32:
    raise RuntimeError("JWT_SECRET must be at least 32 chars")
JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60

MCP_BASE_URL = os.getenv("MCP_BASE_URL", "http://localhost:8100").rstrip("/")
MCP_ENDPOINT = f"{MCP_BASE_URL}/mcp"
# Existing FastAPI backend (source of truth for business operations)
BACKEND_BASE_URL = os.getenv(
    "BACKEND_BASE_URL",
    "http://127.0.0.1:8000"
).rstrip("/")

GST_RATE = float(os.getenv("GST_RATE", "0.05"))
DELIVERY_FEE = float(os.getenv("DELIVERY_FEE", "40.0"))
DRAFT_EXPIRY_MINUTES = int(os.getenv("DRAFT_EXPIRY_MINUTES", "15"))
DRAFT_EXPIRY = timedelta(minutes=DRAFT_EXPIRY_MINUTES)
RATE_LIMIT_PER_MINUTE = int(os.getenv("RATE_LIMIT_PER_MINUTE", "30"))

OAUTH_CLIENT_ID = os.getenv("OAUTH_CLIENT_ID", "Twiggy Genie")
OAUTH_CLIENT_SECRET = os.getenv("OAUTH_CLIENT_SECRET", "dev-client-secret")
OAUTH_REDIRECT_URI = os.getenv("OAUTH_REDIRECT_URI", f"{MCP_BASE_URL}/oauth/callback")
ALLOWED_ORIGINS = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", MCP_BASE_URL).split(",") if o.strip()]