from datetime import datetime, timedelta, timezone
from sqlalchemy.orm import Session
from . import models
from .config import RATE_LIMIT_PER_MINUTE

def check_rate_limit(db: Session, user_id: int):
    from sqlalchemy import text
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    cutoff = now - timedelta(seconds=60)
    if db.bind.dialect.name == "sqlite":
        db.execute(text("BEGIN IMMEDIATE"))
    count = db.query(models.RateLimitEvent).filter(
        models.RateLimitEvent.user_id == user_id,
        models.RateLimitEvent.created_at >= cutoff,
    ).count()
    if count >= RATE_LIMIT_PER_MINUTE:
        db.rollback()
        raise ValueError("Too many requests from your account in the last minute. Please wait and try again.")
    db.add(models.RateLimitEvent(user_id=user_id, created_at=now))
    db.commit()