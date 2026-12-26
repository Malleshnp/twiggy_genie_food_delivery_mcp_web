import json, secrets
from datetime import datetime, timedelta, timezone
from typing import Optional
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from . import models
from .config import GST_RATE, DELIVERY_FEE, DRAFT_EXPIRY, MCP_ENDPOINT
from .security import sha256_hex
from .rate_limit import check_rate_limit
from .schemas import (
    SearchRestaurantsArgs, ManageCartArgs, PlaceOrderArgs, TrackOrderArgs
)

def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)

def _compact_dish(d):
    return {
        "id": d.id,
        "name": d.name,
        "price": round(float(d.price), 2),
        "rating": None,
        "veg": bool(d.is_veg),
        "available": bool(d.is_available),
    }

def _compact_restaurant(r, dishes=None):
    out = {
        "id": r.id,
        "name": r.name,
        "rating": r.rating,
        "is_open": bool(r.is_open),
    }
    if dishes is not None:
        out["dishes"] = [_compact_dish(d) for d in dishes]
    return out

def _clean_public_dish(d, restaurant_rating):
    return {
        "id": d.id,
        "name": d.name,
        "price": round(float(d.price), 2),
        "rating": restaurant_rating,
        "veg": bool(d.is_veg),
        "available": bool(d.is_available),
    }

def expire_old_orders(db: Session):
    now = _now()
    stale = db.query(models.Order).filter(
        models.Order.status == "LOCKED",
        models.Order.checkout_token_expires_at < now,
    ).all()
    for o in stale:
        o.status = "CANCELLED"
    if stale:
        db.commit()

def _get_owned_cart(db: Session, user_id: int):
    return db.query(models.CartItem).filter(models.CartItem.user_id == user_id).all()

def _recalculate_order(db: Session, user_id: int, restaurant_id: int, address_id: int):
    cart = _get_owned_cart(db, user_id)
    if not cart:
        raise ValueError("Your cart is empty. Add items before placing an order.")
    rest = db.query(models.Restaurant).filter(models.Restaurant.id == restaurant_id).first()
    if not rest:
        raise ValueError("Restaurant not found.")
    if not rest.is_open:
        raise ValueError(f"{rest.name} is currently closed. Please choose another restaurant.")
    addr = db.query(models.SavedAddress).filter(
        models.SavedAddress.id == address_id,
        models.SavedAddress.user_id == user_id,
    ).first()
    if not addr:
        raise ValueError("Address not found or does not belong to you.")

    order_items = []
    subtotal = 0.0
    for ci in cart:
        dish = db.query(models.Dish).filter(models.Dish.id == ci.dish_id).first()
        if not dish:
            raise ValueError("An item in your cart no longer exists.")
        if dish.restaurant_id != restaurant_id:
            raise ValueError("Your cart contains items from a different restaurant. Please clear your cart first.")
        if not dish.is_available:
            raise ValueError(f"'{dish.name}' is sold out.")
        line = round(float(dish.price) * ci.quantity, 2)
        subtotal += line
        order_items.append({
            "dish_id": dish.id,
            "name": dish.name,
            "quantity": ci.quantity,
            "unit_price": round(float(dish.price), 2),
            "line_total": line,
        })
    subtotal = round(subtotal, 2)
    gst = round(subtotal * GST_RATE, 2)
    delivery = round(DELIVERY_FEE, 2)
    total = round(subtotal + gst + delivery, 2)
    return rest, addr, order_items, subtotal, gst, delivery, total

def _redact_args(args: dict) -> dict:
    redacted = {}
    for k, v in (args or {}).items():
        if k in {"confirmation_token", "idempotency_key"} and isinstance(v, str):
            redacted[k] = v[:6] + "…"
        elif k in {"address_id"}:
            redacted[k] = v
        else:
            redacted[k] = v
    return redacted

def _audit(db: Session, user_id: int, tool: str, args: dict, ok: bool):
    try:
        db.add(models.AuditLog(
            user_id=user_id,
            tool_name=tool,
            args_redacted=json.dumps(_redact_args(args))[:2000],
            result_ok=ok,
        ))
        db.commit()
    except Exception:
        db.rollback()

def _ok(data: dict) -> dict:
    data["ok"] = True
    return data

def _err(msg: str) -> dict:
    return {"ok": False, "error": msg}

def search_restaurants(db: Session, user_id: int, raw_args: dict) -> dict:
    try:
        args = SearchRestaurantsArgs(**(raw_args or {}))
    except Exception as e:
        return _err(f"Invalid arguments: {e}")
    try:
        check_rate_limit(db, user_id)
    except ValueError as e:
        return _err(str(e))
    expire_old_orders(db)

    q = db.query(models.Restaurant)
    if args.query:
        q = q.filter(models.Restaurant.name.ilike(f"%{args.query}%"))
    if args.min_rating is not None:
        q = q.filter(models.Restaurant.rating >= args.min_rating)
    rests = q.order_by(models.Restaurant.rating.desc()).limit(args.limit * 3).all()

    results = []
    for r in rests:
        dq = db.query(models.Dish).filter(models.Dish.restaurant_id == r.id)
        if args.veg_only:
            dq = dq.filter(models.Dish.is_veg == True)
        if args.max_price is not None:
            dq = dq.filter(models.Dish.price <= args.max_price)
        dq = dq.filter(models.Dish.is_available == True)
        dishes = dq.order_by(models.Dish.price.asc()).limit(5).all()
        if dishes:
            results.append({
                **_compact_restaurant(r),
                "dishes": [_clean_public_dish(d, r.rating) for d in dishes],
            })
        if len(results) >= args.limit:
            break

    if not results:
        dq = db.query(models.Dish).filter(models.Dish.is_available == True)
        if args.veg_only:
            dq = dq.filter(models.Dish.is_veg == True)
        dq = dq.order_by(models.Dish.price.asc()).limit(3)
        closest = dq.all()
        return _ok({
            "note": "No exact match. Here are closest available options.",
            "results": [{
                "id": d.id, "name": d.name, "price": round(float(d.price), 2),
                "veg": bool(d.is_veg),
            } for d in closest],
        })
    return _ok({"results": results})

def get_saved_addresses(db: Session, user_id: int, raw_args: dict) -> dict:
    try:
        check_rate_limit(db, user_id)
    except ValueError as e:
        return _err(str(e))
    addrs = db.query(models.SavedAddress).filter(
        models.SavedAddress.user_id == user_id
    ).order_by(models.SavedAddress.id.asc()).limit(50).all()
    return _ok({"addresses": [
        {"id": a.id, "label": a.label, "address_line": a.address_line}
        for a in addrs
    ]})

def manage_cart(db: Session, user_id: int, raw_args: dict) -> dict:
    try:
        args = ManageCartArgs(**(raw_args or {}))
    except Exception as e:
        return _err(f"Invalid arguments: {e}")
    try:
        check_rate_limit(db, user_id)
    except ValueError as e:
        return _err(str(e))
    expire_old_orders(db)

    if args.action == "clear":
        db.query(models.CartItem).filter(models.CartItem.user_id == user_id).delete()
        db.commit()
        return _ok({"message": "Cart cleared.", "cart": []})
    if args.dish_id is None:
        return _err("dish_id is required for add, update, or remove.")

    dish = db.query(models.Dish).filter(models.Dish.id == args.dish_id).first()
    if not dish or not dish.is_available:
        return _err("Dish not found or currently unavailable.")

    existing = db.query(models.CartItem).filter(
        models.CartItem.user_id == user_id,
        models.CartItem.dish_id == args.dish_id,
    ).first()

    if args.action == "add":
        other = db.query(models.CartItem).join(
            models.Dish, models.CartItem.dish_id == models.Dish.id
        ).filter(
            models.CartItem.user_id == user_id,
            models.Dish.restaurant_id != dish.restaurant_id,
        ).first()
        if other:
            return _err("Your cart has items from another restaurant. Clear your cart first.")
        if existing:
            existing.quantity = min(existing.quantity + args.quantity, 50)
        else:
            db.add(models.CartItem(user_id=user_id, dish_id=args.dish_id, quantity=args.quantity))
    elif args.action == "update":
        if not existing:
            return _err("Item is not in your cart.")
        existing.quantity = min(args.quantity, 50)
    elif args.action == "remove":
        if existing:
            db.delete(existing)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return _err("Could not update cart due to a conflict. Please retry.")

    cart = _get_owned_cart(db, user_id)
    return _ok({"cart": [{"dish_id": c.dish_id, "quantity": c.quantity} for c in cart]})

def place_order(db: Session, user_id: int, raw_args: dict) -> dict:
    try:
        args = PlaceOrderArgs(**(raw_args or {}))
    except Exception as e:
        return _err(f"Invalid arguments: {e}")
    try:
        check_rate_limit(db, user_id)
    except ValueError as e:
        return _err(str(e))
    expire_old_orders(db)

    if args.idempotency_key:
        prior = db.query(models.Order).filter(
            models.Order.user_id == user_id,
            models.Order.idempotency_key == args.idempotency_key,
        ).first()
        if prior:
            return _ok({
                "order_id": prior.id,
                "status": prior.status,
                "total": round(prior.total, 2),
                "payment_method": prior.payment_method,
                "idempotent_replay": True,
                "note": "Returned the existing order for this idempotency key.",
            })

    try:
        rest, addr, items, subtotal, gst, delivery, total = _recalculate_order(
            db, user_id, args.restaurant_id, args.address_id
        )
    except ValueError as e:
        return _err(str(e))

    if args.payment_method == "COD":
        if not args.confirmation_token:
            token = secrets.token_urlsafe(32)
            token_hash = sha256_hex(token)
            payload = {
                "restaurant_id": args.restaurant_id,
                "address_id": args.address_id,
                "items": items,
                "total": total,
            }
            db.add(models.ConfirmationToken(
                user_id=user_id,
                token_hash=token_hash,
                payload_json=json.dumps(payload),
                expires_at=_now() + timedelta(minutes=10),
            ))
            db.commit()
            summary = ", ".join(f"{i['quantity']}x {i['name']}" for i in items)
            return {
                "ok": False,
                "requires_confirmation": True,
                "confirmation_token": token,
                "confirmation_message": (
                    f"Please confirm COD order from {rest.name} to {addr.address_line}: "
                    f"{summary}. Total: ₹{total}. "
                    "Ask the user to explicitly say yes, then call place_order again with this token."
                ),
                "draft": {
                    "restaurant_id": args.restaurant_id,
                    "address_id": args.address_id,
                    "items": items,
                    "subtotal": subtotal,
                    "gst": gst,
                    "delivery_fee": delivery,
                    "total": total,
                },
            }
        ct = db.query(models.ConfirmationToken).filter(
            models.ConfirmationToken.token_hash == sha256_hex(args.confirmation_token),
            models.ConfirmationToken.user_id == user_id,
        ).first()
        if not ct:
            return _err("Confirmation token is invalid.")
        if ct.used:
            return _err("Confirmation token already used.")
        if ct.expires_at < _now():
            return _err("Confirmation token expired. Please restart the order.")

    token = secrets.token_urlsafe(32)
    token_hash = sha256_hex(token)
    order = models.Order(
        user_id=user_id,
        restaurant_id=args.restaurant_id,
        address_id=args.address_id,
        status="LOCKED",
        payment_method=args.payment_method,
        subtotal=subtotal,
        gst=gst,
        delivery_fee=delivery,
        total=total,
        idempotency_key=args.idempotency_key,
        checkout_token_hash=token_hash,
        checkout_token_expires_at=_now() + DRAFT_EXPIRY,
    )
    try:
        db.add(order)
        db.flush()
        for it in items:
            db.add(models.OrderItem(order_id=order.id, **it))
        db.query(models.CartItem).filter(models.CartItem.user_id == user_id).delete()
        if args.payment_method == "COD" and args.confirmation_token:
            ct.used = True
        db.commit()
    except IntegrityError:
        db.rollback()
        return _err("Order conflict. Please retry with a new idempotency key.")
    except Exception:
        db.rollback()
        return _err("Could not place the order. Please try again.")

    checkout_link = f"{MCP_ENDPOINT.rsplit('/mcp', 1)[0]}/checkout/{token}"
    return _ok({
        "order_id": order.id,
        "status": order.status,
        "total": round(order.total, 2),
        "payment_method": order.payment_method,
        "checkout_link": checkout_link,
        "expires_in_minutes": int(DRAFT_EXPIRY.total_seconds() // 60),
        "cod_available": order.payment_method == "COD",
    })

def track_order(db: Session, user_id: int, raw_args: dict) -> dict:
    try:
        args = TrackOrderArgs(**(raw_args or {}))
    except Exception as e:
        return _err(f"Invalid arguments: {e}")
    try:
        check_rate_limit(db, user_id)
    except ValueError as e:
        return _err(str(e))
    order = db.query(models.Order).filter(
        models.Order.id == args.order_id,
        models.Order.user_id == user_id,
    ).first()
    if not order:
        return _err("Order not found or does not belong to you.")
    return _ok({
        "order_id": order.id,
        "status": order.status,
        "total": round(order.total, 2),
        "payment_method": order.payment_method,
        "items": [
            {"name": i.name, "quantity": i.quantity, "line_total": i.line_total}
            for i in order.items
        ],
    })