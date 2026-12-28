from datetime import datetime
from sqlalchemy import (
    Column, Integer, String, Float, Boolean, DateTime, ForeignKey, Text, UniqueConstraint
)
from sqlalchemy.orm import relationship, Mapped, mapped_column, Mapped, mapped_column
from .database import Base

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    email = Column(String(200), unique=True, nullable=False, index=True)
    name = Column(String(200), nullable=False)
    password_hash = Column(String(256), nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

class Restaurant(Base):
    __tablename__ = "restaurants"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    rating = Column(Float, default=0.0)
    is_open = Column(Boolean, default=True)

class Dish(Base):
    __tablename__ = "dishes"
    id = Column(Integer, primary_key=True, index=True)
    restaurant_id = Column(Integer, ForeignKey("restaurants.id"), nullable=False, index=True)
    name = Column(String(200), nullable=False)
    price = Column(Float, nullable=False)
    is_veg = Column(Boolean, default=True)
    is_available = Column(Boolean, default=True)

class CartItem(Base):
    __tablename__ = "cart_items"
    __table_args__ = (UniqueConstraint("user_id", "dish_id", name="uq_cart_user_dish"),)
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    dish_id = Column(Integer, ForeignKey("dishes.id"), nullable=False)
    quantity = Column(Integer, default=1, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

class SavedAddress(Base):
    __tablename__ = "saved_addresses"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    label = Column(String(50), default="Home")
    address_line = Column(Text, nullable=False)

class Order(Base):
    __tablename__ = "orders"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    restaurant_id = Column(Integer, ForeignKey("restaurants.id"), nullable=False)
    address_id = Column(Integer, ForeignKey("saved_addresses.id"), nullable=False)
    status = Column(String(30), default="LOCKED", nullable=False)
    payment_method = Column(String(20), default="COD", nullable=False)
    subtotal = Column(Float, default=0.0)
    gst = Column(Float, default=0.0)
    delivery_fee = Column(Float, default=0.0)
    total = Column(Float, default=0.0)
    idempotency_key = Column(String(128), nullable=True)
    checkout_token_hash = Column(String(128), unique=True, nullable=True, index=True)
    checkout_token_expires_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    items = relationship("OrderItem", back_populates="order", cascade="all, delete-orphan")

    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_order_user_idem"
        ),
    )
    idempotency_key = Column(String(128), nullable=True)
    idempotency_request_hash = Column(String(64), nullable=True)

class OrderItem(Base):
    __tablename__ = "order_items"
    id = Column(Integer, primary_key=True)
    order_id = Column(Integer, ForeignKey("orders.id"), nullable=False)
    dish_id = Column(Integer, ForeignKey("dishes.id"), nullable=False)
    name = Column(String(200))
    quantity = Column(Integer, default=1)
    unit_price = Column(Float, default=0.0)
    line_total = Column(Float, default=0.0)
    order = relationship("Order", back_populates="items")

class ConfirmationToken(Base):
    __tablename__ = "confirmation_tokens"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, nullable=False, index=True)
    token_hash = Column(String(128), unique=True, nullable=False, index=True)
    payload_json = Column(Text, nullable=False)
    used = Column(Boolean, default=False)
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

class OAuthCode(Base):
    __tablename__ = "oauth_codes"
    id = Column(Integer, primary_key=True)
    code_hash = Column(String(128), unique=True, nullable=False, index=True)
    user_id = Column(Integer, nullable=False)
    client_id = Column(String(2048), nullable=False)
    resource = Column(String(2048), nullable=True)
    redirect_uri = Column(String(2048), nullable=False)
    code_challenge = Column(String(200), nullable=False)
    scopes = Column(String(200), default="mcp:read mcp:write")
    used = Column(Boolean, default=False)
    expires_at = Column(DateTime, nullable=False)

class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, index=True)
    tool_name = Column(String(100), index=True)
    args_redacted = Column(Text)
    result_ok = Column(Boolean)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

class RateLimitEvent(Base):
    __tablename__ = "rate_limit_events"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, index=True)
    created_at = Column(DateTime, index=True)

class RevokedToken(Base):
    __tablename__ = "revoked_tokens"
    id = Column(Integer, primary_key=True)
    jti = Column(String(64), unique=True, index=True, nullable=False)
    revoked_at = Column(DateTime, default=datetime.utcnow)

class OAuthPendingCredential(Base):
    __tablename__ = "oauth_pending_credentials"

    id = Column(Integer, primary_key=True, index=True)
    code_hash = Column(String(64), unique=True, nullable=False, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    client_id = Column(String(2048), nullable=True)
    resource = Column(String(2048), nullable=True)
    encrypted_backend_token = Column(Text, nullable=False)
    scopes = Column(String(500), nullable=False, default="mcp:read")
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class MCPAccessGrant(Base):
    __tablename__ = "mcp_access_grants"

    id = Column(Integer, primary_key=True, index=True)
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    client_id = Column(String(2048), nullable=True)
    resource = Column(String(2048), nullable=True)
    scopes = Column(String(500), nullable=False, default="mcp:read")
    encrypted_backend_token = Column(Text, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    revoked_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

