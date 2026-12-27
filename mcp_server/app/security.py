import base64, hashlib, hmac, secrets
from datetime import datetime, timedelta, timezone
import jwt
from jwt.exceptions import InvalidTokenError
from cryptography.fernet import Fernet, InvalidToken
from .config import MCP_TOKEN_ENCRYPTION_KEY


from fastapi import HTTPException
from .config import JWT_SECRET, JWT_ALGORITHM, ACCESS_TOKEN_EXPIRE_MINUTES, MCP_BASE_URL

def _now_utc():
    return datetime.now(timezone.utc)

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return base64.b64encode(salt + dk).decode()

def verify_password(password: str, stored: str) -> bool:
    try:
        raw = base64.b64decode(stored.encode())
        salt, dk = raw[:16], raw[16:]
        calc = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
        return hmac.compare_digest(dk, calc)
    except Exception:
        return False

def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()

from .config import JWT_SECRET, JWT_ALGORITHM, ACCESS_TOKEN_EXPIRE_MINUTES, MCP_BASE_URL

JWT_ISSUER = "foodapp-mcp"
JWT_AUDIENCE = "foodapp-mcp-api"

def create_access_token(user_id: int, scopes: str = "mcp:read mcp:write") -> str:
    now = _now_utc()
    payload = {
        "sub": str(user_id),
        "scopes": scopes,
        "iss": JWT_ISSUER,
        "aud": JWT_AUDIENCE,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)).timestamp()),
        "jti": secrets.token_urlsafe(16),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)

def decode_access_token(token: str) -> dict:
    try:
        payload = jwt.decode(
            token, JWT_SECRET, algorithms=[JWT_ALGORITHM],
            issuer=JWT_ISSUER, audience=JWT_AUDIENCE,
        )
    except InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid or expired access token")
    from .database import SessionLocal
    from . import models
    db = SessionLocal()
    try:
        if db.query(models.RevokedToken).filter(models.RevokedToken.jti == payload.get("jti")).first():
            raise HTTPException(status_code=401, detail="Token has been revoked")
    finally:
        db.close()
    return payload

def verify_pkce(verifier: str, challenge: str) -> bool:
    computed = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()
    ).rstrip(b"=").decode()
    return hmac.compare_digest(computed, challenge)


def encrypt_backend_token(token: str) -> str:
    """Encrypt a FastAPI access token before storing it in MCP SQLite."""
    if not token:
        raise ValueError("Backend access token cannot be empty.")

    cipher = Fernet(MCP_TOKEN_ENCRYPTION_KEY.encode())
    return cipher.encrypt(token.encode()).decode()


def decrypt_backend_token(encrypted_token: str) -> str:
    """Decrypt a stored FastAPI access token when calling the backend."""
    if not encrypted_token:
        raise ValueError("Encrypted backend token is missing.")

    cipher = Fernet(MCP_TOKEN_ENCRYPTION_KEY.encode())

    try:
        return cipher.decrypt(encrypted_token.encode()).decode()
    except InvalidToken:
        raise ValueError("Backend token could not be decrypted.")
