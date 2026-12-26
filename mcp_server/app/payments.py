import hmac, hashlib, json
from datetime import datetime
from fastapi import APIRouter, Request, HTTPException, Depends
from sqlalchemy.orm import Session
from .database import get_db
from . import models
import os

router = APIRouter(prefix="/payments", tags=["payments"])
WEBHOOK_SECRET = os.getenv("PAYMENT_WEBHOOK_SECRET", "change-me-webhook-secret")

def _verify_signature(body: bytes, sig: str) -> bool:
    expected = hmac.new(WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig or "")

@router.post("/webhook")
async def webhook(request: Request, db: Session = Depends(get_db)):
    body = await request.body()
    sig = request.headers.get("X-Signature", "")
    if not _verify_signature(body, sig):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")
    try:
        payload = json.loads(body)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON")
    event_id = payload.get("id") or payload.get("event_id")
    if event_id:
        if db.query(models.AuditLog).filter_by(tool_name=f"webhook:{event_id}").first():
            return {"ok": True, "idempotent": True}
    # TODO: look up order via payload["data"]["order_id"], verify amount, flip to CONFIRMED
    db.add(models.AuditLog(user_id=0, tool_name=f"webhook:{event_id}", result_ok=True))
    db.commit()
    return {"ok": True, "received": True}