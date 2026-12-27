
import json
import secrets
from datetime import datetime, timezone

import httpx
from sqlalchemy.orm import Session

from . import models
from .config import BACKEND_BASE_URL, DRAFT_EXPIRY
from .security import sha256_hex
from .rate_limit import check_rate_limit
from .schemas import (
    SearchRestaurantsArgs,
    ManageCartArgs,
    PlaceOrderArgs,
    TrackOrderArgs,
)


# ---------------------------------------------------------
# COMMON HELPERS
# ---------------------------------------------------------

def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _ok(data=None):
    return {"ok": True, **(data or {})}


def _err(message):
    return {"ok": False, "error": str(message)}


def _redact_args(args):
    redacted = {}

    for key, value in (args or {}).items():
        if key in {"confirmation_token", "idempotency_key"}:
            if isinstance(value, str):
                redacted[key] = value[:6] + "..."
        else:
            redacted[key] = value

    return redacted


def _audit(db, user_id, tool, args, ok):
    try:
        db.add(models.AuditLog(
            user_id=user_id,
            tool_name=tool,
            args_redacted=json.dumps(
                _redact_args(args)
            )[:2000],
            result_ok=ok,
        ))
        db.commit()
    except Exception:
        db.rollback()


def _check_limit(db, user_id):
    try:
        check_rate_limit(db, user_id)
        return None
    except ValueError as exc:
        return str(exc)


# ---------------------------------------------------------
# FASTAPI BACKEND HTTP CLIENT
# ---------------------------------------------------------

def _request(method, path, backend_token, **kwargs):
    url = f"{BACKEND_BASE_URL}{path}"

    headers = {
        "Authorization": f"Bearer {backend_token}",
        "Accept": "application/json",
    }

    try:
        with httpx.Client(timeout=25.0) as client:
            response = client.request(
                method=method,
                url=url,
                headers=headers,
                **kwargs,
            )

    except httpx.TimeoutException:
        raise ValueError(
            "The backend request timed out. Please retry."
        )

    except httpx.RequestError:
        raise ValueError(
            "Twiggy Genie backend is unavailable. "
            "Please ensure the backend is running."
        )

    try:
        body = response.json()
    except ValueError:
        body = {}

    if response.status_code >= 400:
        detail = (
            body.get("detail")
            or body.get("message")
            or f"Backend request failed ({response.status_code})."
        )

        if isinstance(detail, list):
            detail = "; ".join(
                str(item.get("msg", item))
                if isinstance(item, dict)
                else str(item)
                for item in detail
            )

        raise ValueError(str(detail))

    return body


def _data(body):
    if isinstance(body, dict):
        return body.get("data", body)
    return body


def _list_from_body(body, keys):
    value = _data(body)

    if isinstance(value, list):
        return value

    if isinstance(value, dict):
        for key in keys:
            if isinstance(value.get(key), list):
                return value[key]

    return []


# ---------------------------------------------------------
# BACKEND DATA HELPERS
# ---------------------------------------------------------

def _get_addresses(backend_token):
    body = _request(
        "GET",
        "/api/addresses",
        backend_token,
    )

    return _list_from_body(
        body,
        ("addresses", "items"),
    )


def _get_address(backend_token, address_id):
    addresses = _get_addresses(backend_token)

    for address in addresses:
        if int(address.get("id", 0)) == address_id:
            return address

    raise ValueError(
        "Address not found or does not belong to your account."
    )


def _get_carts(backend_token):
    body = _request(
        "GET",
        "/api/cart",
        backend_token,
    )

    return _list_from_body(
        body,
        ("carts",),
    )


def _get_restaurant_menu(backend_token, restaurant_id):
    body = _request(
        "GET",
        f"/api/restaurants/{restaurant_id}/menu-items",
        backend_token,
    )

    return _list_from_body(
        body,
        ("menu_items", "items", "menu"),
    )


def _get_cart_items(backend_token, restaurant_id):
    carts = _get_carts(backend_token)

    selected_cart = next(
        (
            cart for cart in carts
            if int(cart.get("restaurant_id", 0))
            == restaurant_id
        ),
        None,
    )

    if not selected_cart:
        raise ValueError(
            "Your cart has no items from this restaurant."
        )

    items = []
    summary = []

    for line in selected_cart.get("items", []):
        menu_item = line.get("menu_item") or {}

        menu_item_id = line.get("menu_item_id")
        quantity = int(line.get("quantity", 0))

        if not menu_item_id or quantity < 1:
            continue

        if not menu_item.get("is_available", True):
            raise ValueError(
                f"{menu_item.get('name', 'A menu item')} "
                "is currently unavailable."
            )

        items.append({
            "menu_item_id": int(menu_item_id),
            "quantity": quantity,
        })

        summary.append({
            "name": menu_item.get("name", "Menu item"),
            "quantity": quantity,
            "price": menu_item.get("price"),
        })

    if not items:
        raise ValueError(
            "Your selected restaurant cart is empty."
        )

    return items, summary


# ---------------------------------------------------------
# TOOL 1: SEARCH RESTAURANTS
# ---------------------------------------------------------

def search_restaurants(
    db: Session,
    user_id: int,
    backend_token: str,
    raw_args: dict,
):
    try:
        args = SearchRestaurantsArgs(**(raw_args or {}))

        limited = _check_limit(db, user_id)
        if limited:
            return _err(limited)

        params = {
            "q": args.query or None,
            "veg": True if args.veg_only else None,
            "max_price": args.max_price,
            "min_rating": args.min_rating,
            "limit": args.limit,
        }

        body = _request(
            "GET",
            "/api/restaurants",
            backend_token,
            params={
                key: value
                for key, value in params.items()
                if value is not None
            },
        )

        restaurants = _list_from_body(
            body,
            ("restaurants", "items", "results"),
        )

        results = []

        for restaurant in restaurants:
            restaurant_id = restaurant.get("id")

            if not restaurant_id:
                continue

            menu = restaurant.get("menu")

            if not isinstance(menu, list):
                try:
                    menu = _get_restaurant_menu(
                        backend_token,
                        restaurant_id,
                    )
                except ValueError:
                    menu = []

            dishes = []

            for item in menu:
                if not item.get("is_available", True):
                    continue

                price = float(item.get("price", 0))

                if (
                    args.max_price is not None
                    and price > args.max_price
                ):
                    continue

                if (
                    args.veg_only
                    and not item.get("is_veg", False)
                ):
                    continue

                dishes.append({
                    "id": item.get(
                        "id",
                        item.get("menu_item_id"),
                    ),
                    "name": item.get("name"),
                    "price": round(price, 2),
                    "rating": restaurant.get("rating"),
                    "veg": bool(item.get("is_veg")),
                    "available": True,
                })

            results.append({
                "id": restaurant_id,
                "name": restaurant.get("name"),
                "rating": restaurant.get("rating"),
                "is_open": restaurant.get("is_open"),
                "dishes": dishes[:5],
            })

        return _ok({
            "results": results,
            "count": len(results),
        })

    except Exception as exc:
        return _err(exc)


# ---------------------------------------------------------
# TOOL 2: GET SAVED ADDRESSES
# ---------------------------------------------------------

def get_saved_addresses(
    db: Session,
    user_id: int,
    backend_token: str,
    raw_args: dict,
):
    try:
        limited = _check_limit(db, user_id)

        if limited:
            return _err(limited)

        addresses = _get_addresses(backend_token)

        return _ok({
            "addresses": [
                {
                    "id": address.get("id"),
                    "label": address.get("label"),
                    "address_line": address.get("address_text"),
                    "recipient_name": address.get(
                        "recipient_name"
                    ),
                    "phone": address.get("phone"),
                    "is_default": address.get(
                        "is_default",
                        False,
                    ),
                }
                for address in addresses
            ],
        })

    except Exception as exc:
        return _err(exc)


# ---------------------------------------------------------
# TOOL 3: MANAGE CART
# ---------------------------------------------------------

def manage_cart(
    db: Session,
    user_id: int,
    backend_token: str,
    raw_args: dict,
):
    try:
        args = ManageCartArgs(**(raw_args or {}))

        limited = _check_limit(db, user_id)

        if limited:
            return _err(limited)

        if args.action == "clear":
            body = _request(
                "DELETE",
                "/api/cart",
                backend_token,
            )

            return _ok({
                "message": "Cart cleared successfully.",
                "cart": _data(body),
            })

        if args.dish_id is None:
            return _err(
                "dish_id is required for add, update, or remove."
            )

        menu_item_id = args.dish_id

        if args.action == "add":
            _request(
                "POST",
                "/api/cart/items",
                backend_token,
                json={
                    "menu_item_id": menu_item_id,
                    "quantity": args.quantity,
                },
            )

        elif args.action == "update":
            _request(
                "PATCH",
                f"/api/cart/items/{menu_item_id}",
                backend_token,
                json={
                    "quantity": args.quantity,
                },
            )

        elif args.action == "remove":
            _request(
                "DELETE",
                f"/api/cart/items/{menu_item_id}",
                backend_token,
            )

        carts = _get_carts(backend_token)

        return _ok({
            "message": "Cart updated successfully.",
            "cart": carts,
        })

    except Exception as exc:
        return _err(exc)


# ---------------------------------------------------------
# ORDER PAYMENT METHOD TRANSLATION
# ---------------------------------------------------------

def _payment_value(payment_method):
    mapping = {
        "COD": "cod",
        "UPI": "upi",
        "CARD": "card",
    }

    return mapping[payment_method]


# ---------------------------------------------------------
# TOOL 4: PLACE ORDER
# ---------------------------------------------------------

def place_order(
    db: Session,
    user_id: int,
    backend_token: str,
    raw_args: dict,
):
    try:
        args = PlaceOrderArgs(**(raw_args or {}))

        limited = _check_limit(db, user_id)

        if limited:
            return _err(limited)

        # -------------------------------------------------
        # FIRST CALL: CREATE PREVIEW AND CONFIRMATION TOKEN
        # -------------------------------------------------

        if not args.confirmation_token:
            address = _get_address(
                backend_token,
                args.address_id,
            )

            delivery_address = address.get("address_text")

            if (
                not delivery_address
                or len(delivery_address.strip()) < 5
            ):
                return _err(
                    "The selected delivery address is incomplete."
                )

            items, summary = _get_cart_items(
                backend_token,
                args.restaurant_id,
            )

            idempotency_key = (
                args.idempotency_key
                or secrets.token_urlsafe(24)
            )

            payload = {
                "restaurant_id": args.restaurant_id,
                "items": items,
                "delivery_address": delivery_address,
                "payment_method": _payment_value(
                    args.payment_method
                ),
                "idempotency_key": idempotency_key,
            }

            preview_body = _request(
                "POST",
                "/api/orders/preview",
                backend_token,
                json=payload,
            )

            preview = _data(preview_body)

            token = secrets.token_urlsafe(32)

            confirmation_data = {
                "payload": payload,
                "address_id": args.address_id,
                "summary": summary,
                "preview": preview,
            }

            db.add(models.ConfirmationToken(
                user_id=user_id,
                token_hash=sha256_hex(token),
                payload_json=json.dumps(confirmation_data),
                expires_at=_now() + DRAFT_EXPIRY,
            ))

            db.commit()

            return {
                "ok": True,
                "requires_confirmation": True,
                "confirmation_token": token,
                "confirmation_message": (
                    "Order preview is ready. Show the customer "
                    "the restaurant, items, delivery address, "
                    "payment method and total. Do not place the "
                    "order until the customer explicitly confirms."
                ),
                "draft": {
                    "restaurant_id": args.restaurant_id,
                    "address_id": args.address_id,
                    "items": summary,
                    "delivery_address": delivery_address,
                    "payment_method": args.payment_method,
                    "subtotal": preview.get("subtotal"),
                    "gst": preview.get("gst"),
                    "delivery_fee": preview.get(
                        "delivery_fee"
                    ),
                    "platform_fee": preview.get(
                        "platform_fee"
                    ),
                    "total": preview.get("total"),
                },
            }

        # -------------------------------------------------
        # SECOND CALL: VALIDATE CONFIRMATION TOKEN
        # -------------------------------------------------

        confirmation = db.query(
            models.ConfirmationToken
        ).filter(
            models.ConfirmationToken.token_hash
            == sha256_hex(args.confirmation_token),
            models.ConfirmationToken.user_id == user_id,
        ).first()

        if not confirmation:
            return _err("Confirmation token is invalid.")

        if confirmation.used:
            return _err(
                "Confirmation token has already been used."
            )

        if confirmation.expires_at < _now():
            return _err(
                "Confirmation token expired. "
                "Please restart checkout."
            )

        saved = json.loads(confirmation.payload_json)
        payload = saved["payload"]

        if (
            int(payload["restaurant_id"])
            != args.restaurant_id
            or int(saved["address_id"]) != args.address_id
            or payload["payment_method"]
            != _payment_value(args.payment_method)
        ):
            return _err(
                "The order details do not match the "
                "confirmed order. Please restart checkout."
            )

        # Recheck that the selected address still exists
        # and still belongs to this customer.
        current_address = _get_address(
            backend_token,
            args.address_id,
        )

        if (
            current_address.get("address_text")
            != payload["delivery_address"]
        ):
            return _err(
                "The delivery address changed after preview. "
                "Please review the order again."
            )

        # Recalculate the preview before creating the order.
        # This prevents silently accepting a changed total.
        latest_preview_body = _request(
            "POST",
            "/api/orders/preview",
            backend_token,
            json=payload,
        )

        latest_preview = _data(latest_preview_body)

        original_total = saved["preview"].get("total")
        latest_total = latest_preview.get("total")

        if (
            original_total is not None
            and latest_total is not None
            and round(float(original_total), 2)
            != round(float(latest_total), 2)
        ):
            return _err(
                "The order total has changed since confirmation. "
                "Please request a new preview and confirm again."
            )

        # -------------------------------------------------
        # CREATE REAL ORDER IN FASTAPI BACKEND
        # -------------------------------------------------

        body = _request(
            "POST",
            "/api/orders",
            backend_token,
            json=payload,
        )

        order = _data(body)

        if not isinstance(order, dict) or not order.get("id"):
            return _err(
                "The backend did not return a valid order confirmation."
            )

        confirmation.used = True
        db.commit()

        payment_note = (
            "Online payment is pending payment-provider integration. "
            "Payment has NOT been marked as successful."
            if args.payment_method in ("UPI", "CARD")
            else "Payment is due on delivery."
        )

        return _ok({
            "message": "Your Twiggy Genie order has been placed.",
            "order_id": order.get("id"),
            "status": order.get("status"),
            "total": order.get("total"),
            "payment_method": order.get("payment_method"),
            "payment_status": order.get("payment_status"),
            "order": order,
            "note": payment_note,
        })

    except Exception as exc:
        db.rollback()
        return _err(exc)


# ---------------------------------------------------------
# TOOL 5: TRACK ORDER
# ---------------------------------------------------------

def track_order(
    db: Session,
    user_id: int,
    backend_token: str,
    raw_args: dict,
):
    try:
        args = TrackOrderArgs(**(raw_args or {}))

        limited = _check_limit(db, user_id)

        if limited:
            return _err(limited)

        order_body = _request(
            "GET",
            f"/api/orders/{args.order_id}",
            backend_token,
        )

        order = _data(order_body)

        location_body = _request(
            "GET",
            f"/api/tracking/orders/{args.order_id}/location",
            backend_token,
        )

        location = _data(location_body)

        return _ok({
            "order": order,
            "rider_location": location,
            "message": (
                "Latest rider location retrieved."
                if location
                else (
                    "Order details retrieved. "
                    "No rider location has been received yet."
                )
            ),
        })

    except Exception as exc:
        return _err(exc)
