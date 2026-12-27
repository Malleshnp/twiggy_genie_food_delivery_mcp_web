from fastapi import FastAPI, Depends, HTTPException, WebSocket, WebSocketDisconnect, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session, selectinload
from sqlalchemy import text, select
from geoalchemy2.elements import WKTElement
from jose import jwt, JWTError
from datetime import datetime, timezone, timedelta
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
from sqlalchemy import func
import asyncio
from pydantic import BaseModel, Field
from app.ai_services import handle_chat
from decimal import Decimal, ROUND_HALF_UP



import math
from datetime import datetime, timezone, timedelta
from sqlalchemy import text, select, func
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pathlib import Path

from app.config import (
    FRONTEND_ORIGINS, JWT_SECRET, JWT_ALGORITHM,
    GST_PERCENT, DELIVERY_FEE, PLATFORM_FEE, FREE_DELIVERY_ABOVE
)
from app.database import Base, engine, get_db
from app.models import User, Restaurant, MenuItem, Order, OrderItem, DeliveryLocation
from app.schemas import (
    SignupIn, LoginIn, RestaurantIn, MenuItemIn, OrderCreateIn,
    AssignRiderIn, LocationIn, StatusIn
)
import hashlib
import json
from sqlalchemy.exc import IntegrityError
from app.models import (
    User, Restaurant, MenuItem, Order, OrderItem,
    DeliveryLocation, UserAddress, Cart, CartItem
)
from app.security import hash_password, verify_password, create_access_token
from app.dependencies import get_current_user, require_roles
from app.realtime import manager


app = FastAPI(title="Twiggy Genie API", description="Food ordering backend with PostGIS delivery tracking", version="1.0.0")

@app.get("/health")
def health():
    return {"status": "ok"}   

def money(value):
    return Decimal(str(value)).quantize(
        Decimal("0.01"),
        rounding=ROUND_HALF_UP
    )

class AIChatIn(BaseModel):
    session_id: str = Field(min_length=1, max_length=100)
    message: str = Field(min_length=1, max_length=2000)

class CartItemAddIn(BaseModel):
    menu_item_id: int = Field(gt=0)
    quantity: int = Field(default=1, ge=1, le=50)


class CartItemQuantityIn(BaseModel):
    quantity: int = Field(ge=1, le=50)

class MultiCheckoutIn(BaseModel):
    delivery_address: str = Field(min_length=5, max_length=1000)
    payment_method: str = "cod"
    delivery_latitude: float | None = None
    delivery_longitude: float | None = None

class AddressCreateIn(BaseModel):
    label: str = Field(default="Home", max_length=50)
    recipient_name: str = Field(min_length=2, max_length=120)
    phone: str = Field(min_length=8, max_length=30)
    address_text: str = Field(min_length=10, max_length=1000)
    is_default: bool = False


class AddressDefaultIn(BaseModel):
    is_default: bool = True




@app.post("/api/ai/chat")
async def ai_chat(
    data: AIChatIn,
    user=Depends(get_current_user),
):
    return await handle_chat(
        user_id=user.id,
        session_id=data.session_id,
        user_text=data.message,
    )


app.add_middleware(
    CORSMiddleware,
    allow_origins=FRONTEND_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

limiter = Limiter(key_func=get_remote_address)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


@app.on_event("startup")
def startup():
    with engine.begin() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis"))
        # Ensure audit columns/tables exist even without manual SQL
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS last_logout_at timestamptz"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts integer DEFAULT 0"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until timestamptz"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS location text"))
        conn.execute(text("ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_failed_reason text"))
        conn.execute(text("ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at timestamptz"))
        conn.execute(text("ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz"))
        conn.execute(text("ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at timestamptz"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_online boolean DEFAULT false"))
        conn.execute(text("""
            CREATE TABLE IF NOT EXISTS auth_events (
              id bigserial PRIMARY KEY, user_id integer, event_type text NOT NULL,
              ip_address text, user_agent text, success boolean NOT NULL DEFAULT true,
              created_at timestamptz NOT NULL DEFAULT now())
        """))
        conn.execute(text("""
            CREATE TABLE IF NOT EXISTS order_status_history (
              id bigserial PRIMARY KEY, order_id integer NOT NULL, status text NOT NULL,
              changed_by integer, changed_at timestamptz NOT NULL DEFAULT now())
        """))
        conn.execute(text("""
            CREATE TABLE IF NOT EXISTS payment_events (
              id bigserial PRIMARY KEY, order_id integer NOT NULL, event_type text NOT NULL,
              amount double precision, method text, failure_reason text,
              created_at timestamptz NOT NULL DEFAULT now())
        """))
    Base.metadata.create_all(bind=engine)


@app.get("/api/health")
def health():
    return {"status": "healthy", "application": "Twiggy Genie"}


def _ip(request: Request) -> str | None:
    return request.client.host if request.client else None

def _ua(request: Request) -> str:
    return (request.headers.get("user-agent") or "")[:255]

def log_auth_event(db: Session, user_id: int | None, event_type: str, request: Request, success: bool = True):
    db.execute(text("""
        INSERT INTO auth_events (user_id, event_type, ip_address, user_agent, success, created_at)
        VALUES (:uid, :ev, :ip, :ua, :ok, now())
    """), {"uid": user_id, "ev": event_type, "ip": _ip(request), "ua": _ua(request), "ok": success})

def log_status_history(db: Session, order_id: int, status: str, changed_by: int | None):
    db.execute(text("""
        INSERT INTO order_status_history (order_id, status, changed_by, changed_at)
        VALUES (:oid, :st, :cb, now())
    """), {"oid": order_id, "st": status, "cb": changed_by})

def log_payment_event(db: Session, order_id: int, event_type: str, amount: float | None, method: str | None, failure_reason: str | None = None):
    db.execute(text("""
        INSERT INTO payment_events (order_id, event_type, amount, method, failure_reason, created_at)
        VALUES (:oid, :ev, :amt, :m, :fr, now())
    """), {"oid": order_id, "ev": event_type, "amt": amount, "m": method, "fr": failure_reason})


def user_json(user):
    return {"id": user.id, "name": user.name, "email": user.email, "phone": user.phone, "role": user.role}

def restaurant_json(r):
    return {
        "id": r.id, "name": r.name, "description": r.description,
        "cuisine": r.cuisine, "address": r.address, "image_url": r.image_url,
        "is_open": r.is_open,
        "menu": [menu_json(m) for m in r.menu_items if m.is_available]
    }

def menu_json(m):
    return {
        "id": m.id, "restaurant_id": m.restaurant_id, "name": m.name,
        "description": m.description, "price": m.price, "image_url": m.image_url,
        "is_veg": m.is_veg, "is_available": m.is_available
    }

def order_json(o):
    from sqlalchemy.orm import object_session
    sess = object_session(o)
    customer = sess.get(User, o.customer_id) if sess and o.customer_id else None
    restaurant = sess.get(Restaurant, o.restaurant_id) if sess and o.restaurant_id else None
    rider = sess.get(User, o.delivery_partner_id) if sess and o.delivery_partner_id else None
    return {
        "id": o.id, "customer_id": o.customer_id, "restaurant_id": o.restaurant_id,
        "delivery_partner_id": o.delivery_partner_id, "status": o.status,
        "delivery_address": o.delivery_address, "payment_method": o.payment_method,
        "payment_status": o.payment_status, "subtotal": o.subtotal, "gst": o.gst,
        "delivery_fee": o.delivery_fee, "platform_fee": o.platform_fee, "total": o.total,
        "total_amount": float(o.total) if o.total is not None else 0,
        "cash_to_collect": float(o.total) if o.payment_method == "cod" and o.total is not None else 0,
        "customer_name": customer.name if customer else None,
        "customer_phone": customer.phone if customer else None,
        "restaurant_name": restaurant.name if restaurant else None,
        "restaurant_phone": getattr(restaurant, "phone", None) if restaurant else None,
        "restaurant_address": restaurant.address if restaurant else None,
        "delivery_partner_name": rider.name if rider else None,
        "delivery_partner_phone": rider.phone if rider else None,
        "customer": {
            "name": customer.name if customer else "Customer",
            "phone": customer.phone if customer else "",
            "address": o.delivery_address,
            "lat": o.delivery_latitude,
            "lng": o.delivery_longitude,
        },
        "restaurant": {
            "name": restaurant.name if restaurant else "Restaurant",
            "phone": getattr(restaurant, "phone", "") if restaurant else "",
            "address": restaurant.address if restaurant else "",
        },
        "created_at": o.created_at.isoformat() if o.created_at else None,
        "paid_at": getattr(o, "paid_at", None).isoformat() if getattr(o, "paid_at", None) else None,
        "delivered_at": getattr(o, "delivered_at", None).isoformat() if getattr(o, "delivered_at", None) else None,
        "cancelled_at": getattr(o, "cancelled_at", None).isoformat() if getattr(o, "cancelled_at", None) else None,
        "items": [{
            "menu_item_id": i.menu_item_id, "name": i.item_name,
            "price": i.unit_price, "quantity": i.quantity
        } for i in o.items]
    }

def can_view_order(user, order):
    return user.role == "admin" or user.id == order.customer_id or user.id == order.delivery_partner_id



@app.post("/api/auth/signup")
@limiter.limit("5/minute")
def signup(request: Request, data: SignupIn, db: Session = Depends(get_db)):
    email = data.email.lower()

    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(
            status_code=409,
            detail="Email already registered"
        )

    if not any(c.isalpha() for c in data.password) or not any(c.isdigit() for c in data.password):
        raise HTTPException(
            status_code=422,
            detail="Password must contain letters and numbers"
        )

    # Owners must provide their restaurant name.
    if data.role == "restaurant_owner" and not data.restaurant_name:
        raise HTTPException(
            status_code=422,
            detail="Restaurant name is required for owner signup"
        )

    try:
        user = User(
            name=data.name,
            email=email,
            phone=data.phone,
            password_hash=hash_password(data.password),
            role=data.role
        )

        db.add(user)
        db.flush()  # Generates user.id without committing.

        # Automatically create and link the owner's restaurant.
        if user.role == "restaurant_owner":
            restaurant = Restaurant(
                owner_id=user.id,
                name=data.restaurant_name.strip()
            )
            db.add(restaurant)

        log_auth_event(db, user.id, "signup", request, True)

        db.commit()
        db.refresh(user)

    except Exception:
        db.rollback()
        raise

    token = create_access_token(user.id, user.role)

    return {
        "access_token": token,
        "token_type": "bearer",
        "user": user_json(user)
    }


@app.post("/api/auth/login")
@limiter.limit("10/minute")
def login(request: Request, data: LoginIn, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == data.email.lower()))
    if not user:
        log_auth_event(db, None, "failed_login", request, False)
        db.commit()
        raise HTTPException(status_code=401, detail="Incorrect email or password")

    # check lock + failed attempts via raw SQL
    row = db.execute(text("""
        SELECT failed_login_attempts, locked_until
        FROM users WHERE id = :id
    """), {"id": user.id}).mappings().first()
    locked_until = row["locked_until"] if row else None
    failed_attempts = (row["failed_login_attempts"] or 0) if row else 0

    now = datetime.now(timezone.utc)
    if locked_until and locked_until > now:
        raise HTTPException(status_code=423, detail="Account temporarily locked. Try again later.")

    if not verify_password(data.password, user.password_hash):
        failed_attempts += 1
        new_locked = now + timedelta(minutes=15) if failed_attempts >= 5 else None
        if new_locked:
            failed_attempts = 0
        db.execute(text("""
            UPDATE users
            SET failed_login_attempts = :fa,
                locked_until = COALESCE(:lu, locked_until)
            WHERE id = :id
        """), {"fa": failed_attempts, "lu": new_locked, "id": user.id})
        log_auth_event(db, user.id, "failed_login", request, False)
        db.commit()
        raise HTTPException(status_code=401, detail="Incorrect email or password")

    if not user.is_active:
        raise HTTPException(status_code=403, detail="Account disabled")

    db.execute(text("""
        UPDATE users
        SET failed_login_attempts = 0,
            locked_until = NULL,
            last_login_at = now()
        WHERE id = :id
    """), {"id": user.id})
    log_auth_event(db, user.id, "login", request, True)
    db.commit()
    db.refresh(user)
    token = create_access_token(user.id, user.role)
    return {"access_token": token, "token_type": "bearer", "user": user_json(user)}


@app.post("/api/auth/logout")
def logout(request: Request, db: Session = Depends(get_db), user=Depends(get_current_user)):
    db.execute(text("UPDATE users SET last_logout_at = now() WHERE id = :id"), {"id": user.id})
    log_auth_event(db, user.id, "logout", request, True)
    db.commit()
    return {"message": "Logged out"}

@app.get("/api/auth/me")
def me(user=Depends(get_current_user)):
    return {"user": user_json(user)}



def user_json(user):
    return {
        "id": user.id, "name": user.name, "email": user.email,
        "phone": user.phone, "role": user.role,
        "location": getattr(user, "location", None)
    }

@app.patch("/api/auth/location")
def update_location(data: dict, db: Session = Depends(get_db), user=Depends(get_current_user)):
    loc = str(data.get("location") or "").strip()[:120]
    if not loc:
        raise HTTPException(status_code=422, detail="Location is required")
    db.execute(text("UPDATE users SET location = :loc WHERE id = :id"), {"loc": loc, "id": user.id})
    db.commit()
    row = db.execute(text("SELECT location FROM users WHERE id = :id"), {"id": user.id}).mappings().first()
    u = user_json(user)
    u["location"] = row["location"] if row else loc
    return {"user": u}


@app.patch("/api/auth/profile")
def update_profile(data: dict, db: Session = Depends(get_db), user=Depends(get_current_user)):
    if "name" in data:
        name = str(data["name"]).strip()
        if len(name) < 2:
            raise HTTPException(status_code=422, detail="Name must be at least 2 characters")
        user.name = name[:120]
    if "phone" in data:
        phone = str(data["phone"]).strip()
        if phone and not phone.replace("+", "").isdigit():
            raise HTTPException(status_code=422, detail="Invalid phone number")
        user.phone = phone[:30]
    db.commit()
    db.refresh(user)
    return {"user": user_json(user)}


from sqlalchemy import func


@app.get("/api/search")
def search_food_and_restaurants(
    q: str,
    limit: int = 10,
    db: Session = Depends(get_db)
):
    query = q.strip()

    if len(query) < 2:
        return {
            "data": {
                "restaurants": [],
                "dishes": []
            }
        }

    safe = (
        query.replace("\\", "\\\\")
        .replace("%", "\\%")
        .replace("_", "\\_")
    )
    pattern = f"%{safe}%"
    limit = max(1, min(limit, 20))

    # Search restaurants
    restaurant_rows = db.scalars(
        select(Restaurant).where(
            Restaurant.name.ilike(pattern)
            | Restaurant.cuisine.ilike(pattern)
            | Restaurant.description.ilike(pattern)
            | Restaurant.address.ilike(pattern)
        ).order_by(Restaurant.id.desc()).limit(limit)
    ).all()

    # Search available dishes and their restaurants
    dish_rows = db.execute(
        select(MenuItem, Restaurant)
        .join(Restaurant, MenuItem.restaurant_id == Restaurant.id)
        .where(
            MenuItem.is_available.is_(True),
            MenuItem.name.ilike(pattern)
            | MenuItem.description.ilike(pattern)
        )
        .order_by(MenuItem.id.desc())
        .limit(limit)
    ).all()

    restaurants = [
        restaurant_json(
            r,
            DEFAULT_LAT,
            DEFAULT_LON,
            include_menu=False
        )
        for r in restaurant_rows
    ]

    dishes = [
        {
            **menu_json(item),
            "restaurant_name": restaurant.name,
            "restaurant_image": restaurant.image_url,
            "restaurant_open": restaurant.is_open
        }
        for item, restaurant in dish_rows
    ]

    return {
        "data": {
            "restaurants": restaurants,
            "dishes": dishes
        }
    }


@app.get("/api/restaurants")
def list_restaurants(
    q: str | None = None,
    cuisine: str | None = None,
    veg: str | None = None,
    open: str | None = None,
    sort: str | None = None,
    min_price: float | None = None,
    max_price: float | None = None,
    min_rating: float | None = None,
    limit: int = 8,
    offset: int = 0,
    lat: float | None = None,
    lon: float | None = None,
    db: Session = Depends(get_db)
):
    # user location for ETA: query params or default
    user_lat = lat if lat is not None else DEFAULT_LAT
    user_lon = lon if lon is not None else DEFAULT_LON

    stmt = select(Restaurant)

    if q:
        q_clean = q.strip()
        if q_clean:
            safe = q_clean.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            pattern = f"%{safe}%"
            stmt = stmt.where(
                Restaurant.name.ilike(pattern)
                | Restaurant.cuisine.ilike(pattern)
                | Restaurant.address.ilike(pattern)
                | Restaurant.description.ilike(pattern)
                | Restaurant.menu_items.any(
                    (MenuItem.name.ilike(pattern)) &
                    (MenuItem.is_available.is_(True))
                )
            )

    if cuisine:
        c = cuisine.strip()
        if c:
            stmt = stmt.where(Restaurant.cuisine.ilike(f"%{c}%"))

    if open is not None and open.lower() in ("true", "false"):
        stmt = stmt.where(Restaurant.is_open == (open.lower() == "true"))

    if min_rating is not None:
        stmt = stmt.where(Restaurant.rating >= min_rating)

    # Price filter: restaurants whose menu has at least one item in range
    if min_price is not None or max_price is not None:
        sub = select(MenuItem.restaurant_id)
        if min_price is not None:
            sub = sub.where(MenuItem.price >= min_price)
        if max_price is not None:
            sub = sub.where(MenuItem.price <= max_price)
        stmt = stmt.where(Restaurant.id.in_(sub.distinct()))

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0

    # Sorting
    if sort == "rating":
        stmt = stmt.order_by(Restaurant.rating.desc(), Restaurant.id.desc())
    elif sort == "cost-asc":
        stmt = stmt.order_by(Restaurant.id.asc())
    elif sort == "cost-desc":
        stmt = stmt.order_by(Restaurant.id.desc())
    else:
        stmt = stmt.order_by(Restaurant.id.desc())

    limit = max(1, min(int(limit or 8), 50))
    offset = max(0, int(offset or 0))
    rows = db.scalars(stmt.offset(offset).limit(limit)).all()

    output = []
    for r in rows:
        item = restaurant_json(r, user_lat, user_lon, include_menu=False)
        if veg is not None and veg.lower() in ("true", "false"):
            want_veg = (veg.lower() == "true")
            item["menu"] = [m for m in [menu_json(m) for m in r.menu_items if m.is_available] if m["is_veg"] == want_veg]
        output.append(item)

    return {"data": output, "total": total}


@app.get("/api/restaurants/{restaurant_id}")
def get_restaurant(restaurant_id: int, lat: float | None = None, lon: float | None = None, db: Session = Depends(get_db)):
    r = db.get(Restaurant, restaurant_id)
    if not r:
        raise HTTPException(status_code=404, detail="Restaurant not found")
    return {"data": restaurant_json(r, lat or DEFAULT_LAT, lon or DEFAULT_LON)}

@app.get("/api/owner/restaurants")
def get_owner_restaurants(
    db: Session = Depends(get_db),
    user=Depends(require_roles("restaurant_owner", "admin"))
):
    stmt = select(Restaurant)

    if user.role != "admin":
        stmt = stmt.where(Restaurant.owner_id == user.id)

    restaurants = db.scalars(stmt.order_by(Restaurant.id.asc())).all()

    return {
        "data": [restaurant_json(r) for r in restaurants]
    }

@app.post("/api/restaurants")
def create_restaurant(data: RestaurantIn, db: Session = Depends(get_db),
                      user=Depends(require_roles("restaurant_owner", "admin"))):
    r = Restaurant(owner_id=user.id, **data.model_dump())
    db.add(r); db.commit(); db.refresh(r)
    return {"data": restaurant_json(r)}


@app.get("/api/restaurants/{restaurant_id}/menu-items")
def get_restaurant_menu_items(
    restaurant_id: int,
    db: Session = Depends(get_db)
):
    restaurant = db.get(Restaurant, restaurant_id)

    if not restaurant:
        raise HTTPException(
            status_code=404,
            detail="Restaurant not found"
        )

    items = db.scalars(
        select(MenuItem)
        .where(MenuItem.restaurant_id == restaurant_id)
        .order_by(MenuItem.id.asc())
    ).all()

    return {
        "data": [
            menu_json(item)
            for item in items
        ]
    }


@app.post("/api/restaurants/{restaurant_id}/menu-items")
def add_menu_item(restaurant_id: int, data: MenuItemIn, db: Session = Depends(get_db),
                  user=Depends(require_roles("restaurant_owner", "admin"))):
    r = db.get(Restaurant, restaurant_id)
    if not r: raise HTTPException(status_code=404, detail="Restaurant not found")
    if user.role != "admin" and r.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Not your restaurant")
    item = MenuItem(restaurant_id=restaurant_id, **data.model_dump())
    db.add(item); db.commit(); db.refresh(item)
    return {"data": menu_json(item)}


@app.patch("/api/menu-items/{item_id}")
def update_menu_item(item_id: int, data: dict, db: Session = Depends(get_db),
                     user=Depends(require_roles("restaurant_owner", "admin"))):
    item = db.get(MenuItem, item_id)
    if not item: raise HTTPException(status_code=404, detail="Menu item not found")
    restaurant = db.get(Restaurant, item.restaurant_id)
    if user.role != "admin" and restaurant.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Not your restaurant")
    for key in ("name", "description", "image_url"):
        if key in data and data[key] is not None:
            setattr(item, key, str(data[key])[:500])
    if "price" in data:
        try: price = float(data["price"])
        except (ValueError, TypeError): raise HTTPException(status_code=422, detail="Invalid price")
        if price < 0: raise HTTPException(status_code=422, detail="Price must be non-negative")
        item.price = price
    if "is_veg" in data: item.is_veg = bool(data["is_veg"])
    if "is_available" in data: item.is_available = bool(data["is_available"])
    db.commit(); db.refresh(item)
    return {"data": menu_json(item)}


@app.delete("/api/menu-items/{item_id}")
def delete_menu_item(item_id: int, db: Session = Depends(get_db),
                     user=Depends(require_roles("restaurant_owner", "admin"))):
    item = db.get(MenuItem, item_id)
    if not item: raise HTTPException(status_code=404, detail="Menu item not found")
    restaurant = db.get(Restaurant, item.restaurant_id)
    if user.role != "admin" and restaurant.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Not your restaurant")
    db.delete(item); db.commit()
    return {"message": "Menu item deleted"}


# ---------- Database-backed customer cart ----------


def get_or_create_cart(
    db: Session,
    user_id: int,
    restaurant_id: int
):
    cart = db.scalar(
        select(Cart)
        .where(
            Cart.user_id == user_id,
            Cart.restaurant_id == restaurant_id
        )
        .with_for_update()
    )

    if cart:
        return cart

    cart = Cart(
        user_id=user_id,
        restaurant_id=restaurant_id
    )
    db.add(cart)
    db.flush()

    return cart


def cart_json(cart: Cart):
    return {
        "id": cart.id,
        "restaurant_id": cart.restaurant_id,
        "restaurant_name": (
            cart.restaurant.name if cart.restaurant else None
        ),
        "updated_at": (
            cart.updated_at.isoformat()
            if cart.updated_at else None
        ),
        "items": [
            {
                "menu_item_id": line.menu_item_id,
                "quantity": line.quantity,
                "added_at": (
                    line.added_at.isoformat()
                    if line.added_at else None
                ),
                "menu_item": {
                    "id": line.menu_item.id,
                    "restaurant_id": line.menu_item.restaurant_id,
                    "name": line.menu_item.name,
                    "description": line.menu_item.description,
                    "price": line.menu_item.price,
                    "image_url": line.menu_item.image_url,
                    "is_veg": line.menu_item.is_veg,
                    "is_available": line.menu_item.is_available,
                }
            }
            for line in cart.items
        ]
    }



@app.get("/api/cart")
def get_cart(
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer"))
):
    carts = db.scalars(
        select(Cart)
        .where(Cart.user_id == user.id)
        .order_by(Cart.id)
    ).all()

    return {
        "data": {
            "carts": [cart_json(cart) for cart in carts]
        }
    }



@app.post("/api/cart/items")
def add_cart_item(
    data: CartItemAddIn,
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer"))
):
    try:
        # 1. Validate the menu item.
        item = db.get(MenuItem, data.menu_item_id)

        if not item or not item.is_available:
            raise HTTPException(
                status_code=404,
                detail="Menu item is unavailable"
            )

        # 2. Validate the restaurant.
        restaurant = db.get(Restaurant, item.restaurant_id)

        if not restaurant or not restaurant.is_open:
            raise HTTPException(
                status_code=400,
                detail="Restaurant is unavailable"
            )

        # 3. Get or create this customer's cart for this restaurant.
        # The helper locks an existing cart.
        cart = get_or_create_cart(
            db,
            user.id,
            item.restaurant_id
        )

        # 4. Lock the cart row before modifying its items.
        cart = db.scalar(
            select(Cart)
            .where(Cart.id == cart.id)
            .with_for_update()
        )

        if not cart:
            raise HTTPException(
                status_code=500,
                detail="Could not load customer cart"
            )

        # 5. Find an existing item in this cart.
        existing = db.scalar(
            select(CartItem).where(
                CartItem.cart_id == cart.id,
                CartItem.menu_item_id == item.id
            )
        )

        if existing:
            new_quantity = existing.quantity + data.quantity

            if new_quantity > 50:
                raise HTTPException(
                    status_code=422,
                    detail="Maximum quantity per item is 50"
                )

            existing.quantity = new_quantity

        else:
            if data.quantity > 50:
                raise HTTPException(
                    status_code=422,
                    detail="Maximum quantity per item is 50"
                )

            db.add(
                CartItem(
                    cart_id=cart.id,
                    menu_item_id=item.id,
                    quantity=data.quantity
                )
            )

        # 6. Update and commit.
        cart.updated_at = datetime.now(timezone.utc)
        db.commit()

        # 7. Reload the cart with its updated items.
        cart = db.scalar(
            select(Cart).where(Cart.id == cart.id)
        )

        return {"data": cart_json(cart)}

    except HTTPException:
        db.rollback()
        raise

    except Exception:
        db.rollback()
        raise



@app.patch("/api/cart/items/{menu_item_id}")
def update_cart_item(
    menu_item_id: int,
    data: CartItemQuantityIn,
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer"))
):
    try:
        cart = db.scalar(
            select(Cart)
            .join(CartItem, CartItem.cart_id == Cart.id)
            .join(MenuItem, MenuItem.id == CartItem.menu_item_id)
            .where(
                Cart.user_id == user.id,
                MenuItem.id == menu_item_id
            )
            .with_for_update()
        )

        if not cart:
            raise HTTPException(404, "Cart item not found")

        line = db.scalar(
            select(CartItem).where(
                CartItem.cart_id == cart.id,
                CartItem.menu_item_id == menu_item_id
            )
        )

        line.quantity = data.quantity
        cart.updated_at = datetime.now(timezone.utc)

        db.commit()
        db.refresh(cart)

        return {"data": cart_json(cart)}

    except Exception:
        db.rollback()
        raise


@app.delete("/api/cart/items/{menu_item_id}")
def remove_cart_item(
    menu_item_id: int,
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer"))
):
    try:
        cart = db.scalar(
            select(Cart)
            .join(CartItem, CartItem.cart_id == Cart.id)
            .where(
                Cart.user_id == user.id,
                CartItem.menu_item_id == menu_item_id
            )
            .with_for_update()
        )

        if not cart:
            raise HTTPException(404, "Cart item not found")

        line = db.scalar(
            select(CartItem).where(
                CartItem.cart_id == cart.id,
                CartItem.menu_item_id == menu_item_id
            )
        )

        db.delete(line)
        cart.updated_at = datetime.now(timezone.utc)

        db.commit()
        db.refresh(cart)

        return {"data": cart_json(cart)}

    except Exception:
        db.rollback()
        raise



@app.delete("/api/cart")
def clear_cart(
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer"))
):
    try:
        carts = db.query(Cart).filter(
            Cart.user_id == user.id
        ).all()

        cart_ids = [cart.id for cart in carts]

        if cart_ids:
            db.query(CartItem).filter(
                CartItem.cart_id.in_(cart_ids)
            ).delete(synchronize_session=False)

            db.query(Cart).filter(
                Cart.id.in_(cart_ids)
            ).delete(synchronize_session=False)

        db.commit()

        return {
            "message": "All carts cleared",
            "data": {"carts": []}
        }

    except Exception:
        db.rollback()
        raise


@app.post("/api/orders/preview")
def preview_order(
    data: OrderCreateIn,
    db: Session = Depends(get_db),
    user=Depends(get_current_user)
):
    restaurant = db.get(Restaurant, data.restaurant_id)

    if not restaurant:
        raise HTTPException(
            status_code=404,
            detail="Restaurant not found"
        )

    subtotal = Decimal("0.00")

    for line in data.items:
        item = db.get(MenuItem, line.menu_item_id)

        if (
            not item
            or item.restaurant_id != restaurant.id
            or not item.is_available
        ):
            raise HTTPException(
                status_code=400,
                detail=f"Menu item {line.menu_item_id} is unavailable"
            )

        subtotal += money(item.price) * line.quantity

    subtotal = money(subtotal)

    gst = money(
        subtotal * GST_PERCENT / Decimal("100")
    )

    delivery_fee = (
        Decimal("0.00")
        if subtotal >= FREE_DELIVERY_ABOVE
        else money(DELIVERY_FEE)
    )

    platform_fee = money(PLATFORM_FEE)

    total = money(
        subtotal + gst + delivery_fee + platform_fee
    )

    return {
        "subtotal": subtotal,
        "gst": gst,
        "delivery_fee": delivery_fee,
        "platform_fee": platform_fee,
        "total": total
    }
@app.post("/api/orders")
def create_order(
    data: OrderCreateIn,
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer"))
):
    if data.payment_method not in ("card", "upi", "cod"):
        raise HTTPException(
            status_code=400,
            detail="payment_method must be card, upi, or cod"
        )

    # --------------------------------------------------
    # IDEMPOTENCY: identify repeated order submissions
    # --------------------------------------------------
    request_hash = None

    if data.idempotency_key:
        request_payload = {
            "restaurant_id": data.restaurant_id,
            "items": sorted(
                [
                    {
                        "menu_item_id": item.menu_item_id,
                        "quantity": item.quantity
                    }
                    for item in data.items
                ],
                key=lambda item: item["menu_item_id"]
            ),
            "delivery_address": data.delivery_address,
            "payment_method": data.payment_method,
            "delivery_latitude": data.delivery_latitude,
            "delivery_longitude": data.delivery_longitude
        }

        request_hash = hashlib.sha256(
            json.dumps(
                request_payload,
                sort_keys=True,
                separators=(",", ":")
            ).encode("utf-8")
        ).hexdigest()

        existing_order = db.query(Order).filter(
            Order.customer_id == user.id,
            Order.idempotency_key == data.idempotency_key
        ).first()

        if existing_order:
            if existing_order.idempotency_request_hash != request_hash:
                raise HTTPException(
                    status_code=409,
                    detail="Idempotency key was already used for a different order."
                )

            return {"data": order_json(existing_order)}

    # --------------------------------------------------
    # VALIDATE RESTAURANT
    # --------------------------------------------------
    restaurant = db.get(Restaurant, data.restaurant_id)

    if not restaurant or not restaurant.is_open:
        raise HTTPException(
            status_code=400,
            detail="Restaurant is unavailable"
        )

    # --------------------------------------------------
    # VALIDATE ITEMS AND CALCULATE SUBTOTAL
    # --------------------------------------------------
    lines = []
    subtotal = Decimal("0.00")

    for line in data.items:
        item = db.get(MenuItem, line.menu_item_id)

        if (
            not item
            or item.restaurant_id != restaurant.id
            or not item.is_available
        ):
            raise HTTPException(
                status_code=400,
                detail=f"Menu item {line.menu_item_id} is unavailable"
            )

        unit_price = money(item.price)

        lines.append((item, line.quantity, unit_price))
        subtotal += unit_price * line.quantity

    subtotal = money(subtotal)

    # --------------------------------------------------
    # CALCULATE ORDER CHARGES
    # --------------------------------------------------
    gst = money(
        subtotal * GST_PERCENT / Decimal("100")
    )

    delivery_fee = (
        Decimal("0.00")
        if subtotal >= FREE_DELIVERY_ABOVE
        else money(DELIVERY_FEE)
    )

    platform_fee = money(PLATFORM_FEE)

    total = money(
        subtotal + gst + delivery_fee + platform_fee
    )

    # --------------------------------------------------
    # CREATE ORDER
    # --------------------------------------------------
    order = Order(
        customer_id=user.id,
        restaurant_id=restaurant.id,
        delivery_address=data.delivery_address,
        delivery_latitude=data.delivery_latitude,
        delivery_longitude=data.delivery_longitude,
        payment_method=data.payment_method,
        payment_status=(
            "PENDING"
            if data.payment_method != "cod"
            else "PAY_ON_DELIVERY"
        ),
        subtotal=subtotal,
        gst=gst,
        delivery_fee=delivery_fee,
        platform_fee=platform_fee,
        total=total,

        # Idempotency fields
        idempotency_key=data.idempotency_key,
        idempotency_request_hash=request_hash
    )

    for item, qty, unit_price in lines:
        order.items.append(
            OrderItem(
                menu_item_id=item.id,
                item_name=item.name,
                unit_price=unit_price,
                quantity=qty
            )
        )

    db.add(order)

    try:
        db.commit()
        db.refresh(order)

    except IntegrityError:
        db.rollback()

        # Another simultaneous request may have created this order.
        if data.idempotency_key:
            existing_order = db.query(Order).filter(
                Order.customer_id == user.id,
                Order.idempotency_key == data.idempotency_key
            ).first()

            if existing_order:
                if existing_order.idempotency_request_hash != request_hash:
                    raise HTTPException(
                        status_code=409,
                        detail="Idempotency key was already used for a different order."
                    )

                return {"data": order_json(existing_order)}

        raise

    # --------------------------------------------------
    # ORDER STATUS HISTORY
    # --------------------------------------------------
    log_status_history(
        db,
        order.id,
        order.status or "PLACED",
        user.id
    )

    # --------------------------------------------------
    # PAYMENT EVENT
    # --------------------------------------------------
    log_payment_event(
        db,
        order.id,
        "initiated",
        float(order.total),
        order.payment_method
    )

    # --------------------------------------------------
    # CLEAR ONLY THIS RESTAURANT'S CUSTOMER CART
    # --------------------------------------------------
    selected_cart = db.scalar(
        select(Cart).where(
            Cart.user_id == user.id,
            Cart.restaurant_id == data.restaurant_id
        )
    )

    if selected_cart:
        db.query(CartItem).filter(
            CartItem.cart_id == selected_cart.id
        ).delete(synchronize_session=False)

        db.delete(selected_cart)

    db.commit()

    return {"data": order_json(order)}

@app.post("/api/orders/multi-checkout")
def multi_checkout(
    data: MultiCheckoutIn,
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer"))
):
    if data.payment_method not in ("card", "upi", "cod"):
        raise HTTPException(
            status_code=400,
            detail="payment_method must be card, upi, or cod"
        )

    try:
        # Lock all carts belonging to this customer.
        carts = db.scalars(
            select(Cart)
            .where(Cart.user_id == user.id)
            .order_by(Cart.id)
            .with_for_update()
        ).all()

        # Ignore empty carts.
        carts = [cart for cart in carts if cart.items]

        if not carts:
            raise HTTPException(
                status_code=400,
                detail="Your cart is empty."
            )

        created_orders = []
        combined_subtotal = Decimal("0.00")
        combined_gst = Decimal("0.00")
        combined_delivery = Decimal("0.00")
        combined_platform = Decimal("0.00")
        combined_total = Decimal("0.00")

        for cart in carts:
            if not cart.restaurant_id:
                raise HTTPException(
                    status_code=400,
                    detail=f"Cart {cart.id} has no restaurant."
                )

            restaurant = db.get(Restaurant, cart.restaurant_id)

            if not restaurant or not restaurant.is_open:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"{restaurant.name if restaurant else 'A restaurant'} "
                        "is unavailable."
                    )
                )

            lines = []
            subtotal = Decimal("0.00")

            for cart_line in cart.items:
                item = db.get(MenuItem, cart_line.menu_item_id)

                if (
                    not item
                    or item.restaurant_id != restaurant.id
                    or not item.is_available
                ):
                    raise HTTPException(
                        status_code=400,
                        detail=(
                            f"{cart_line.menu_item_id} is unavailable "
                            f"at {restaurant.name}."
                        )
                    )

                quantity = int(cart_line.quantity)

                if quantity < 1 or quantity > 50:
                    raise HTTPException(
                        status_code=400,
                        detail="Invalid cart quantity."
                    )

                unit_price = money(item.price)
                lines.append((item, quantity, unit_price))
                subtotal += unit_price * quantity

            subtotal = money(subtotal)
            gst = money(
                subtotal * GST_PERCENT / Decimal("100")
            )

            delivery_fee = (
                Decimal("0.00")
                if subtotal >= FREE_DELIVERY_ABOVE
                else money(DELIVERY_FEE)
            )

            platform_fee = money(PLATFORM_FEE)

            total = money(
                subtotal + gst + delivery_fee + platform_fee
            )

            order = Order(
                customer_id=user.id,
                restaurant_id=restaurant.id,
                delivery_address=data.delivery_address,
                payment_method=data.payment_method,
                payment_status=(
                    "PENDING"
                    if data.payment_method != "cod"
                    else "PAY_ON_DELIVERY"
                ),
                subtotal=subtotal,
                gst=gst,
                delivery_fee=delivery_fee,
                platform_fee=platform_fee,
                total=total
            )

            for item, quantity, unit_price in lines:
                order.items.append(
                    OrderItem(
                        menu_item_id=item.id,
                        item_name=item.name,
                        unit_price=unit_price,
                        quantity=quantity
                    )
                )

            db.add(order)
            db.flush()

            log_status_history(
                db,
                order.id,
                order.status or "PLACED",
                user.id
            )

            log_payment_event(
                db,
                order.id,
                "initiated",
                float(order.total),
                order.payment_method
            )

            created_orders.append(order)

            combined_subtotal += subtotal
            combined_gst += gst
            combined_delivery += delivery_fee
            combined_platform += platform_fee
            combined_total += total

        # Remove all customer carts only after every order is created.
        for cart in carts:
            db.query(CartItem).filter(
                CartItem.cart_id == cart.id
            ).delete(synchronize_session=False)

            db.delete(cart)

        # One transaction: all orders and cart clearing succeed together.
        db.commit()

        for order in created_orders:
            db.refresh(order)

        return {
            "data": {
                "orders": [
                    order_json(order)
                    for order in created_orders
                ],
                "order_ids": [
                    order.id for order in created_orders
                ],
                "restaurant_count": len(created_orders),
                "subtotal": float(money(combined_subtotal)),
                "gst": float(money(combined_gst)),
                "delivery_fee": float(money(combined_delivery)),
                "platform_fee": float(money(combined_platform)),
                "total": float(money(combined_total))
            }
        }

    except HTTPException:
        db.rollback()
        raise

    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Checkout failed. No orders were placed. Please try again."
        )



@app.get("/api/orders")
def list_orders(
    limit: int = 100,
    offset: int = 0,
    db: Session = Depends(get_db),
    user=Depends(get_current_user)
):
    # Keep pagination within safe limits.
    limit = max(1, min(limit, 100))
    offset = max(0, offset)

    filters = []

    if user.role == "customer":
        filters.append(Order.customer_id == user.id)

    elif user.role == "delivery_partner":
        filters.append(
            (Order.delivery_partner_id == user.id)
            | (
                (Order.delivery_partner_id.is_(None))
                & (Order.status == "READY")
            )
        )

    elif user.role == "restaurant_owner":
        restaurant_ids = select(Restaurant.id).where(
            Restaurant.owner_id == user.id
        )
        filters.append(Order.restaurant_id.in_(restaurant_ids))

    # Count matching orders for pagination.
    total = db.scalar(
        select(func.count(Order.id)).where(*filters)
    ) or 0

    # Fetch orders and their items in batches.
    stmt = (
        select(Order)
        .where(*filters)
        .options(selectinload(Order.items))
        .order_by(Order.created_at.desc(), Order.id.desc())
        .limit(limit)
        .offset(offset)
    )

    rows = db.scalars(stmt).all()

    return {
        "data": [order_json(order) for order in rows],
        "total": total,
        "limit": limit,
        "offset": offset,
        "has_more": offset + len(rows) < total
    }

@app.get("/api/orders/{order_id}")
def get_order(order_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    order = db.get(Order, order_id)
    if not order: raise HTTPException(status_code=404, detail="Order not found")
    allowed = can_view_order(user, order)
    if user.role == "restaurant_owner":
        restaurant = db.get(Restaurant, order.restaurant_id)
        allowed = bool(restaurant and restaurant.owner_id == user.id)
    if not allowed: raise HTTPException(status_code=403, detail="Not allowed to view this order")
    return {"data": order_json(order)}


NEXT_STATUS = {
    "customer": {
        "PLACED": ["CANCELLED"],
    },
    "restaurant_owner": {
        "PLACED": ["ACCEPTED", "CANCELLED"],
        "ACCEPTED": ["PREPARING"],
        "PREPARING": ["READY"],
    },
    "delivery_partner": {
        "READY": ["OUT_FOR_DELIVERY"],
        "OUT_FOR_DELIVERY": ["DELIVERED"],
    },
}


@app.patch("/api/orders/{order_id}/status")
async def update_order_status(order_id: int, data: StatusIn, db: Session = Depends(get_db),
                              user=Depends(get_current_user)):
    order = db.get(Order, order_id)
    if not order: raise HTTPException(status_code=404, detail="Order not found")
    allowed = False
    if user.role == "admin": allowed = True
    elif user.role == "customer": allowed = (order.customer_id == user.id)
    elif user.role == "restaurant_owner":
        restaurant = db.get(Restaurant, order.restaurant_id)
        allowed = bool(restaurant and restaurant.owner_id == user.id)
    elif user.role == "delivery_partner":
        allowed = (order.delivery_partner_id == user.id) or (order.delivery_partner_id is None and order.status == "READY")
    if not allowed: raise HTTPException(status_code=403, detail="Not allowed to update this order")

    if user.role == "admin":
        allowed_transitions = {"CONFIRMED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"}
    else:
        allowed_transitions = set(NEXT_STATUS.get(user.role, {}).get(order.status, []))
    if data.status not in allowed_transitions:
        raise HTTPException(status_code=400, detail="Invalid status transition for your role")

    if user.role == "delivery_partner" and order.delivery_partner_id is None and data.status == "OUT_FOR_DELIVERY":
        order.delivery_partner_id = user.id

    order.status = data.status
    if data.status == "DELIVERED":
        db.execute(text("UPDATE orders SET delivered_at = now() WHERE id = :id"), {"id": order.id})
    if data.status == "CANCELLED":
        db.execute(text("UPDATE orders SET cancelled_at = now() WHERE id = :id"), {"id": order.id})
    log_status_history(db, order.id, order.status, user.id)
    db.commit()
    await manager.broadcast(order.id, {"type": "order_status", "status": order.status})
    if order.status == "READY" and order.delivery_partner_id is None:
        await broadcast_ready_order(order_json(order))
    return {"data": order_json(order)}



@app.post("/api/orders/{order_id}/payment")
def record_payment(
    order_id: int,
    data: dict,
    db: Session = Depends(get_db),
    user=Depends(get_current_user)
):
    order = db.get(Order, order_id)

    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    if user.role != "admin" and user.id != order.customer_id:
        raise HTTPException(status_code=403, detail="Not allowed")

    # COD orders do not use online payment processing.
    if str(order.payment_method).lower() == "cod":
        raise HTTPException(
            status_code=400,
            detail="Cash on delivery orders cannot use online payment."
        )

    # Never trust payment success/failure reported by the browser.
    if order.payment_status == "PAID":
        return {"data": order_json(order)}

    # No verified payment gateway is configured yet.
    # Keep the order payment status unchanged.
    raise HTTPException(
        status_code=503,
        detail="Online payment processing is not configured. Payment was not recorded."
    )


@app.post("/api/orders/{order_id}/assign-rider")
def assign_rider(order_id: int, data: AssignRiderIn, db: Session = Depends(get_db),
                 user=Depends(get_current_user)):
    order = db.get(Order, order_id)
    if not order: raise HTTPException(status_code=404, detail="Order not found")
    restaurant = db.get(Restaurant, order.restaurant_id)
    allowed = user.role == "admin" or (user.role == "restaurant_owner" and restaurant and restaurant.owner_id == user.id)
    if not allowed: raise HTTPException(status_code=403, detail="Only the restaurant owner or admin can assign a rider")
    rider = db.get(User, data.delivery_partner_id)
    if not rider or rider.role != "delivery_partner":
        raise HTTPException(status_code=400, detail="Selected user is not a delivery partner")
    order.delivery_partner_id = rider.id
    db.commit()
    return {"message": "Delivery partner assigned", "data": order_json(order)}


@app.post("/api/tracking/orders/{order_id}/location")
async def update_delivery_location(order_id: int, data: LocationIn, db: Session = Depends(get_db),
                                   rider=Depends(require_roles("delivery_partner"))):
    order = db.get(Order, order_id)
    if not order or order.delivery_partner_id != rider.id:
        raise HTTPException(status_code=403, detail="This order is not assigned to you")
    if order.status not in ("OUT_FOR_DELIVERY",):
        raise HTTPException(status_code=400, detail="Location updates only allowed while out for delivery")
    point = WKTElement(f"POINT({data.longitude} {data.latitude})", srid=4326)
    location = DeliveryLocation(order_id=order_id, delivery_partner_id=rider.id, location=point,
                                recorded_at=datetime.now(timezone.utc))
    db.add(location); db.commit()
    message = {"type": "rider_location", "order_id": order_id, "latitude": data.latitude,
               "longitude": data.longitude, "recorded_at": location.recorded_at.isoformat()}
    await manager.broadcast(order_id, message)
    return {"message": "Location updated", "data": message}


@app.get("/api/tracking/orders/{order_id}/location")
def get_delivery_location(order_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    order = db.get(Order, order_id)
    if not order: raise HTTPException(status_code=404, detail="Order not found")
    allowed = user.role == "admin" or user.id in (order.customer_id, order.delivery_partner_id)
    if user.role == "restaurant_owner":
        restaurant = db.get(Restaurant, order.restaurant_id)
        allowed = bool(restaurant and restaurant.owner_id == user.id)
    if not allowed: raise HTTPException(status_code=403, detail="Not allowed to track this order")
    row = db.execute(text("""
        SELECT ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude, recorded_at
        FROM delivery_locations WHERE order_id = :order_id
        ORDER BY recorded_at DESC LIMIT 1
    """), {"order_id": order_id}).mappings().first()
    if not row: return {"data": None, "message": "No rider location received yet"}
    return {"data": {"latitude": row["latitude"], "longitude": row["longitude"],
                     "recorded_at": row["recorded_at"].isoformat() if row["recorded_at"] else None}}


@app.websocket("/api/tracking/ws/{order_id}")
async def tracking_websocket(websocket: WebSocket, order_id: int, token: str):
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(payload.get("sub", "0"))
    except (JWTError, ValueError):
        await websocket.close(code=1008); return
    db = next(get_db())
    try:
        user = db.get(User, user_id); order = db.get(Order, order_id)
        if not user or not order:
            await websocket.close(code=1008); return
        allowed = user.role == "admin" or user.id in (order.customer_id, order.delivery_partner_id)
        if user.role == "restaurant_owner":
            restaurant = db.get(Restaurant, order.restaurant_id)
            allowed = bool(restaurant and restaurant.owner_id == user.id)
        if not allowed:
            await websocket.close(code=1008); return
    finally:
        db.close()
    await manager.connect(order_id, websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(order_id, websocket)


# --- Delivery Partner (Rider) Endpoints ---

@app.patch("/api/rider/duty")
def update_rider_duty(payload: dict, db: Session = Depends(get_db),
                      rider=Depends(require_roles("delivery_partner"))):
    is_online = bool(payload.get("is_online", False))
    rider.is_online = is_online
    db.commit()
    return {"is_online": rider.is_online}


@app.get("/api/delivery/orders/available")
def get_available_delivery_orders(db: Session = Depends(get_db),
                                  rider=Depends(require_roles("delivery_partner"))):
    orders = db.scalars(
        select(Order)
        .where(Order.status.in_(["READY", "ready"]), Order.delivery_partner_id.is_(None))
        .order_by(Order.created_at.asc())
    ).all()
    return [order_json(o) for o in orders]


@app.post("/api/delivery/orders/{order_id}/accept")
def accept_delivery_order(order_id: int, db: Session = Depends(get_db),
                          rider=Depends(require_roles("delivery_partner"))):
    if not rider.is_online:
        raise HTTPException(status_code=400, detail="Go online before accepting orders")
    order = db.scalars(
        select(Order).where(Order.id == order_id).with_for_update()
    ).first()
    if not order or order.status.upper() != "READY" or order.delivery_partner_id is not None:
        raise HTTPException(status_code=409, detail="Order is no longer available")
    order.delivery_partner_id = rider.id
    order.status = "ASSIGNED"
    db.commit()
    db.refresh(order)
    return order_json(order)


@app.patch("/api/delivery/orders/{order_id}/status")
async def update_delivery_order_status(order_id: int, payload: dict, db: Session = Depends(get_db),
                                       rider=Depends(require_roles("delivery_partner"))):
    order = db.get(Order, order_id)
    if not order or order.delivery_partner_id != rider.id:
        raise HTTPException(status_code=403, detail="This order is not assigned to you")
    new_status = str(payload.get("status", "")).upper()
    allowed_transitions = {
        "ASSIGNED": {"PICKED_UP", "OUT_FOR_DELIVERY"},
        "PICKED_UP": {"OUT_FOR_DELIVERY", "DELIVERED"},
        "OUT_FOR_DELIVERY": {"DELIVERED"},
    }
    current = order.status.upper()
    if new_status not in allowed_transitions.get(current, set()):
        raise HTTPException(status_code=400, detail=f"Invalid transition from {current} to {new_status}")
    order.status = new_status
    if new_status == "DELIVERED" and order.payment_method == "cod":
        order.payment_status = "PAID"
    db.commit()
    db.refresh(order)
    await manager.broadcast(order_id, {"type": "order_status", "order_id": order_id, "status": order.status})
    return order_json(order)


@app.post("/api/delivery/location")
async def update_rider_location(data: LocationIn, db: Session = Depends(get_db),
                                rider=Depends(require_roles("delivery_partner"))):
    active_order = db.scalars(
        select(Order).where(
            Order.delivery_partner_id == rider.id,
            Order.status.in_(["ASSIGNED", "PICKED_UP", "OUT_FOR_DELIVERY"])
        ).order_by(Order.id.desc())
    ).first()
    if active_order:
        point = WKTElement(f"POINT({data.longitude} {data.latitude})", srid=4326)
        location = DeliveryLocation(
            order_id=active_order.id, delivery_partner_id=rider.id,
            location=point, recorded_at=datetime.now(timezone.utc)
        )
        db.add(location)
        db.commit()
        await manager.broadcast(active_order.id, {
            "type": "rider_location", "order_id": active_order.id,
            "latitude": data.latitude, "longitude": data.longitude,
            "recorded_at": location.recorded_at.isoformat()
        })
    return {"ok": True}


@app.get("/api/delivery/orders/completed")
def get_completed_delivery_orders(db: Session = Depends(get_db),
                                  rider=Depends(require_roles("delivery_partner"))):
    orders = db.scalars(
        select(Order)
        .where(Order.delivery_partner_id == rider.id, Order.status.in_(["DELIVERED", "delivered"]))
        .order_by(Order.id.desc())
        .limit(50)
    ).all()
    return [order_json(o) for o in orders]


DELIVERY_PARTNER_SOCKETS: set[WebSocket] = set()


async def broadcast_ready_order(order_payload: dict):
    dead = []
    for ws in list(DELIVERY_PARTNER_SOCKETS):
        try:
            await ws.send_json({"type": "order_ready", "order": order_payload})
        except Exception:
            dead.append(ws)
    for ws in dead:
        DELIVERY_PARTNER_SOCKETS.discard(ws)


@app.websocket("/api/delivery/ws")
async def delivery_partner_websocket(websocket: WebSocket, token: str = ""):
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(payload.get("sub", "0"))
    except (JWTError, ValueError):
        await websocket.close(code=1008)
        return
    db = next(get_db())
    try:
        user = db.get(User, user_id)
        if not user or user.role != "delivery_partner":
            await websocket.close(code=1008)
            return
    finally:
        db.close()
    await websocket.accept()
    DELIVERY_PARTNER_SOCKETS.add(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        DELIVERY_PARTNER_SOCKETS.discard(websocket)


# ---- Serve frontend ----
FRONTEND_DIR = Path(__file__).resolve().parent.parent.parent / "frontend"

if FRONTEND_DIR.exists():
    app.mount("/css", StaticFiles(directory=FRONTEND_DIR / "css"), name="css")
    app.mount("/js", StaticFiles(directory=FRONTEND_DIR / "js"), name="js")

    @app.get("/index.html")
    def serve_index(): return FileResponse(FRONTEND_DIR / "index.html")

    @app.get("/pages/{name}")
    def serve_pages(name: str):
        f = FRONTEND_DIR / "pages" / name
        if not f.exists(): raise HTTPException(status_code=404, detail="Page not found")
        return FileResponse(f)

    @app.get("/dashboards/{name}")
    def serve_dash(name: str):
        f = FRONTEND_DIR / "dashboards" / name
        if not f.exists(): raise HTTPException(status_code=404, detail="Page not found")
        return FileResponse(f)

    @app.get("/")
    def root_redirect(): return FileResponse(FRONTEND_DIR / "index.html")


    # ---------- Profile ----------
def _user_profile(db: Session, user_id: int) -> dict:
    row = db.execute(text("""
        SELECT id, name, email, phone, role, photo_url, address, saved_addresses,
               payment_methods, diet, allergens, budget, favourites,
               notification_prefs, theme, language, two_factor_enabled, location,
               last_login_at, last_logout_at
        FROM users WHERE id = :id
    """), {"id": user_id}).mappings().first()
    return dict(row) if row else {}

@app.get("/api/profile")
def get_profile(db: Session = Depends(get_db), user=Depends(get_current_user)):
    p = _user_profile(db, user.id)
    p["id"] = user.id
    p["email"] = user.email
    p["name"] = p.get("name") or user.name
    p["phone"] = p.get("phone") or user.phone
    p["role"] = user.role
    return {"user": p}

@app.patch("/api/profile")
def update_profile(data: dict, db: Session = Depends(get_db), user=Depends(get_current_user)):
    allowed_text = {
        "name": 120, "phone": 30, "photo_url": 500, "diet": 20,
        "theme": 10, "language": 10, "location": 120
    }
    sets, params = [], {"id": user.id}
    for k, maxlen in allowed_text.items():
        if k in data and data[k] is not None:
            sets.append(f"{k} = :{k}")
            params[k] = str(data[k])[:maxlen]
    if "budget" in data:
        try: b = float(data["budget"])
        except (ValueError, TypeError): raise HTTPException(422, "Invalid budget")
        if b < 0: raise HTTPException(422, "Budget must be >= 0")
        sets.append("budget = :budget"); params["budget"] = b
    for k in ("address", "saved_addresses", "payment_methods", "allergens",
              "favourites", "notification_prefs"):
        if k in data:
            sets.append(f"{k} = CAST(:{k} AS jsonb)")
            params[k] = json.dumps(data[k])
    if "two_factor_enabled" in data:
        sets.append("two_factor_enabled = :tfa"); params["tfa"] = bool(data["two_factor_enabled"])

    if sets:
        db.execute(text(f"UPDATE users SET {', '.join(sets)} WHERE id = :id"), params)
        db.commit()
    p = _user_profile(db, user.id)
    return {"user": p}

@app.post("/api/profile/change-password")
def change_password(data: dict, db: Session = Depends(get_db), user=Depends(get_current_user)):
    cur = str(data.get("current_password") or "")
    new = str(data.get("new_password") or "")
    if not verify_password(cur, user.password_hash):
        raise HTTPException(401, "Current password is incorrect")
    if len(new) < 8 or not any(c.isalpha() for c in new) or not any(c.isdigit() for c in new):
        raise HTTPException(422, "New password must be 8+ chars with letters and numbers")
    db.execute(text("UPDATE users SET password_hash = :h WHERE id = :id"),
               {"h": hash_password(new), "id": user.id})
    db.commit()
    return {"message": "Password changed"}

@app.delete("/api/profile")
def delete_account(db: Session = Depends(get_db), user=Depends(get_current_user)):
    # deactivate instead of hard delete to preserve order history
    db.execute(text("UPDATE users SET is_active = FALSE WHERE id = :id"), {"id": user.id})
    db.commit()
    return {"message": "Account deleted"}

# ---------- Addresses ----------
@app.post("/api/profile/addresses")
def add_address(data: dict, db: Session = Depends(get_db), user=Depends(get_current_user)):
    p = _user_profile(db, user.id)
    addrs = p.get("saved_addresses") or []
    addr = {
        "label": str(data.get("label") or "Home")[:40],
        "line": str(data.get("line") or "")[:200],
        "city": str(data.get("city") or "")[:80],
        "pincode": str(data.get("pincode") or "")[:6],
        "phone": str(data.get("phone") or "")[:20],
    }
    if not addr["line"] or not addr["city"]:
        raise HTTPException(422, "Address line and city are required")
    addrs.append(addr)
    db.execute(text("UPDATE users SET saved_addresses = CAST(:a AS jsonb) WHERE id = :id"),
               {"a": json.dumps(addrs), "id": user.id})
    db.commit()
    return {"saved_addresses": addrs}

@app.delete("/api/profile/addresses/{idx}")
def remove_address(idx: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    p = _user_profile(db, user.id)
    addrs = p.get("saved_addresses") or []
    if idx < 0 or idx >= len(addrs):
        raise HTTPException(404, "Address not found")
    addrs.pop(idx)
    db.execute(text("UPDATE users SET saved_addresses = CAST(:a AS jsonb) WHERE id = :id"),
               {"a": json.dumps(addrs), "id": user.id})
    db.commit()
    return {"saved_addresses": addrs}

# ---------- Payment methods ----------
@app.post("/api/profile/payment-methods")
def add_payment_method(data: dict, db: Session = Depends(get_db), user=Depends(get_current_user)):
    p = _user_profile(db, user.id)
    methods = p.get("payment_methods") or []
    method = {
        "type": str(data.get("type") or "upi")[:20],          # upi | card
        "label": str(data.get("label") or "")[:80],           # e.g. "user@upi" or "HDFC •••• 1234"
        "last4": str(data.get("last4") or "")[:4],
        "is_default": bool(data.get("is_default")),
    }
    if not method["label"]:
        raise HTTPException(422, "Payment label is required")
    if method["is_default"]:
        for m in methods: m["is_default"] = False
    methods.append(method)
    db.execute(text("UPDATE users SET payment_methods = CAST(:m AS jsonb) WHERE id = :id"),
               {"m": json.dumps(methods), "id": user.id})
    db.commit()
    return {"payment_methods": methods}

@app.delete("/api/profile/payment-methods/{idx}")
def remove_payment_method(idx: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    p = _user_profile(db, user.id)
    methods = p.get("payment_methods") or []
    if idx < 0 or idx >= len(methods):
        raise HTTPException(404, "Payment method not found")
    methods.pop(idx)
    db.execute(text("UPDATE users SET payment_methods = CAST(:m AS jsonb) WHERE id = :id"),
               {"m": json.dumps(methods), "id": user.id})
    db.commit()
    return {"payment_methods": methods}

# ---------- Favourites ----------
@app.post("/api/profile/favourites/{restaurant_id}")
def toggle_favourite(restaurant_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    p = _user_profile(db, user.id)
    favs = list(p.get("favourites") or [])
    if restaurant_id in favs:
        favs.remove(restaurant_id)
    else:
        favs.append(restaurant_id)
    db.execute(text("UPDATE users SET favourites = CAST(:f AS jsonb) WHERE id = :id"),
               {"f": json.dumps(favs), "id": user.id})
    db.commit()
    return {"favourites": favs}

# ---------- Notifications prefs ----------
@app.patch("/api/profile/notifications")
def update_notifications(data: dict, db: Session = Depends(get_db), user=Depends(get_current_user)):
    prefs = {
        "general": bool(data.get("general", True)),
        "sms": bool(data.get("sms", False)),
    }
    db.execute(text("UPDATE users SET notification_prefs = CAST(:n AS jsonb) WHERE id = :id"),
               {"n": json.dumps(prefs), "id": user.id})
    db.commit()
    return {"notification_prefs": prefs}


 #m2
DEFAULT_LAT = 12.9716
DEFAULT_LON = 77.5946

def haversine_km(lat1, lon1, lat2, lon2):
    R = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))

def compute_eta_min(restaurant, user_lat=None, user_lon=None):
    prep = getattr(restaurant, "prep_time_min", None) or 15

    latitude = getattr(restaurant, "latitude", None)
    longitude = getattr(restaurant, "longitude", None)

    if (latitude is not None and longitude is not None
            and user_lat is not None and user_lon is not None):
        km = haversine_km(user_lat, user_lon, latitude, longitude)
    else:
        km = 3.0  # fallback

    # Travel speed ~25 km/h in city
    travel = round(km * 2.4, 1)

    return int(round(prep + travel)), round(km, 1)
def restaurant_json(r, user_lat=None, user_lon=None, include_menu=True):
    eta, km = compute_eta_min(r, user_lat, user_lon)
    data = {
        "id": r.id, "name": r.name, "description": r.description,
        "cuisine": r.cuisine, "address": r.address, "image_url": r.image_url,
        "is_open": r.is_open,
        "rating": getattr(r, "rating", None),
        "rating_count": getattr(r, "rating_count", 0),
        "prep_time_min": getattr(r, "prep_time_min", 15),
        "delivery_time_min": eta,
        "distance_km": km,
    }
    if include_menu:
        data["menu"] = [menu_json(m) for m in r.menu_items if m.is_available]
    return data


SIM_STATE = {}  # order_id -> asyncio.Task

async def _simulate_order(order_id: int):
    """Advance PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED with delays."""
    steps = [
        ("ACCEPTED", 5),
        ("PREPARING", 10),
        ("OUT_FOR_DELIVERY", 15),
        ("DELIVERED", 20),
    ]
    db = next(get_db())
    try:
        for status, delay in steps:
            await asyncio.sleep(delay)
            order = db.get(Order, order_id)
            if not order or order.status in ("DELIVERED", "CANCELLED"):
                break
            order.status = status
            if status == "DELIVERED":
                db.execute(text("UPDATE orders SET delivered_at = now() WHERE id = :id"), {"id": order_id})
            db.commit()
            try:
                await manager.broadcast(order_id, {"type": "order_status", "status": status})
            except Exception:
                pass
    finally:
        db.close()
        SIM_STATE.pop(order_id, None)

@app.post("/api/orders/{order_id}/simulate")
async def simulate_order(order_id: int, db: Session = Depends(get_db), user=Depends(get_current_user)):
    order = db.get(Order, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    if user.role != "admin" and user.id != order.customer_id:
        raise HTTPException(status_code=403, detail="Not allowed")
    if order_id in SIM_STATE:
        return {"message": "Simulator already running", "order_id": order_id}
    SIM_STATE[order_id] = asyncio.create_task(_simulate_order(order_id))
    return {"message": "Simulator started", "order_id": order_id}



 #m2



@app.get("/api/addresses")
def get_addresses(
    db: Session = Depends(get_db),
    user=Depends(get_current_user)
):
    addresses = db.scalars(
        select(UserAddress)
        .where(UserAddress.user_id == user.id)
        .order_by(UserAddress.is_default.desc(), UserAddress.id.desc())
    ).all()

    return {
        "addresses": [
            {
                "id": a.id,
                "label": a.label,
                "recipient_name": a.recipient_name,
                "phone": a.phone,
                "address_text": a.address_text,
                "is_default": a.is_default
            }
            for a in addresses
        ]
    }


@app.post("/api/addresses")
def create_address(
    data: AddressCreateIn,
    db: Session = Depends(get_db),
    user=Depends(get_current_user)
):
    try:
        if data.is_default:
            db.query(UserAddress).filter(
                UserAddress.user_id == user.id
            ).update(
                {"is_default": False},
                synchronize_session=False
            )

        address = UserAddress(
            user_id=user.id,
            label=data.label,
            recipient_name=data.recipient_name,
            phone=data.phone,
            address_text=data.address_text,
            is_default=data.is_default
        )

        db.add(address)
        db.flush()

        # Make the first saved address the default automatically.
        if db.query(UserAddress).filter(
            UserAddress.user_id == user.id
        ).count() == 1:
            address.is_default = True

        db.commit()
        db.refresh(address)

        return {
            "message": "Address saved successfully",
            "address_id": address.id,
            "is_default": address.is_default
        }

    except Exception:
        db.rollback()
        raise


@app.patch("/api/addresses/{address_id}/default")
def set_default_address(
    address_id: int,
    db: Session = Depends(get_db),
    user=Depends(get_current_user)
):
    address = db.query(UserAddress).filter(
        UserAddress.id == address_id,
        UserAddress.user_id == user.id
    ).first()

    if not address:
        raise HTTPException(status_code=404, detail="Address not found")

    try:
        db.query(UserAddress).filter(
            UserAddress.user_id == user.id
        ).update(
            {"is_default": False},
            synchronize_session=False
        )

        address.is_default = True
        db.commit()

        return {"message": "Default address updated"}

    except Exception:
        db.rollback()
        raise


@app.delete("/api/addresses/{address_id}")
def delete_address(
    address_id: int,
    db: Session = Depends(get_db),
    user=Depends(get_current_user)
):
    address = db.query(UserAddress).filter(
        UserAddress.id == address_id,
        UserAddress.user_id == user.id
    ).first()

    if not address:
        raise HTTPException(status_code=404, detail="Address not found")

    was_default = address.is_default

    try:
        db.delete(address)
        db.flush()

        if was_default:
            next_address = db.query(UserAddress).filter(
                UserAddress.user_id == user.id
            ).order_by(UserAddress.id.desc()).first()

            if next_address:
                next_address.is_default = True

        db.commit()

        return {"message": "Address deleted successfully"}

    except Exception:
        db.rollback()
        raise

@app.get("/api/ai/history")
async def ai_history(session_id: str, user=Depends(get_current_user)):
    from app.ai_services import load_session
    sess = await load_session(user.id, session_id)
    return {"history": sess.get("history", []), "cart": sess.get("cart", [])}