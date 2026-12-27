# backend/app/ai_services.py
# backend/app/ai_services.py
import os
import re
import json
import asyncio

import redis.asyncio as redis
from google import genai
from google.genai import types
from sqlalchemy import select, text
from starlette.concurrency import run_in_threadpool

from app.database import SessionLocal
from app.models import User, Restaurant, MenuItem, Order, OrderItem
from app.config import (
    GST_PERCENT,
    DELIVERY_FEE,
    PLATFORM_FEE,
    FREE_DELIVERY_ABOVE,
)

# ==================== CONFIG ====================
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "GEMINI_MODEL=gemini-3.5-flash-lite")

SESSION_TTL = 86400          # 24 hours
MAX_CART_ITEMS = 30
MAX_QTY_PER_ITEM = 50
LLM_TIMEOUT = 50

AFFIRMATIVES = {"yes", "y", "yeah", "yep", "confirm", "place order", "place it", "go ahead", "sure"}
NEGATIVES = {"no", "n", "cancel", "stop", "nope", "don't"}

gemini_client = genai.Client(api_key=GEMINI_API_KEY) if GEMINI_API_KEY else None
redis_client = redis.from_url(REDIS_URL, decode_responses=True)


# ==================== REDIS SESSION ====================
def _key(user_id, session_id):
    return f"Twiggy Genie:genie:{user_id}:{session_id}"


async def load_session(user_id, session_id):
    raw = await redis_client.get(_key(user_id, session_id))
    if raw:
        return json.loads(raw)

    return {
        "history": [],
        "cart": [],
        "restaurant_id": None,
        "restaurant_name": None,
        "delivery_address": None,
        "pending_confirmation": False,
    }


async def save_session(user_id, session_id, sess):
    sess["history"] = sess.get("history", [])[-20:]
    await redis_client.setex(
        _key(user_id, session_id),
        SESSION_TTL,
        json.dumps(sess),
    )


async def clear_session(user_id, session_id):
    await redis_client.delete(_key(user_id, session_id))


# ==================== DB HELPERS (SYNC SQLALCHEMY) ====================
def _db_restaurants():
    with SessionLocal() as db:
        restaurants = db.scalars(
            select(Restaurant).where(Restaurant.is_open.is_(True))
        ).all()
        return [
            {"id": r.id, "name": r.name, "cuisine": r.cuisine}
            for r in restaurants
        ]


def _db_menu(restaurant_id):
    with SessionLocal() as db:
        restaurant = db.get(Restaurant, restaurant_id)
        if not restaurant or not restaurant.is_open:
            return None, []

        items = db.scalars(
            select(MenuItem).where(
                MenuItem.restaurant_id == restaurant_id,
                MenuItem.is_available.is_(True),
            )
        ).all()

        return (
            {"id": restaurant.id, "name": restaurant.name},
            [
                {
                    "id": item.id,
                    "name": item.name,
                    "description": item.description,
                    "price": item.price,
                    "is_veg": item.is_veg,
                }
                for item in items
            ],
        )


def _db_find_menu_item(restaurant_id, search_text):
    with SessionLocal() as db:
        query = select(MenuItem).where(MenuItem.is_available.is_(True))
        if restaurant_id:
            query = query.where(MenuItem.restaurant_id == restaurant_id)
        items = db.scalars(query).all()

        search_words = set(re.findall(r"[a-z0-9]+", (search_text or "").lower()))
        matches = []

        for item in items:
            item_words = set(re.findall(r"[a-z0-9]+", item.name.lower()))
            if search_words and search_words.intersection(item_words):
                restaurant = db.get(Restaurant, item.restaurant_id)
                if restaurant and restaurant.is_open:
                    matches.append({
                        "id": item.id,
                        "name": item.name,
                        "price": item.price,
                        "restaurant_id": restaurant.id,
                        "restaurant_name": restaurant.name,
                    })
        return matches


def _db_find_restaurant_by_name(name_query: str):
    q = re.sub(r"[^a-z0-9 ]", "", (name_query or "").lower()).strip()
    if not q:
        return None
    tokens = [t for t in q.split() if len(t) > 2]

    with SessionLocal() as db:
        rows = db.scalars(
            select(Restaurant).where(Restaurant.is_open.is_(True))
        ).all()

        for r in rows:
            rn = re.sub(r"[^a-z0-9 ]", "", (r.name or "").lower())
            if q in rn or rn in q:
                return {"id": r.id, "name": r.name, "cuisine": r.cuisine}

        best, best_score = None, 0
        for r in rows:
            rn = re.sub(r"[^a-z0-9 ]", "", (r.name or "").lower())
            score = sum(1 for t in tokens if t in rn)
            if score > best_score:
                best, best_score = r, score

        if best and best_score > 0:
            return {"id": best.id, "name": best.name, "cuisine": best.cuisine}
    return None


def _db_latest_order(user_id):
    with SessionLocal() as db:
        order = db.scalars(
            select(Order)
            .where(Order.customer_id == user_id)
            .order_by(Order.id.desc())
        ).first()
        if not order:
            return None
        return {
            "order_id": order.id,
            "status": order.status,
            "total": float(order.total),
            "payment_method": order.payment_method,
            "payment_status": order.payment_status,
            "delivery_address": order.delivery_address,
        }


def _db_create_order(user_id, restaurant_id, cart, address):
    with SessionLocal() as db:
        try:
            user = db.get(User, user_id)
            if not user or not user.is_active:
                raise ValueError("Customer account is unavailable.")

            restaurant = db.get(Restaurant, restaurant_id)
            if not restaurant or not restaurant.is_open:
                raise ValueError("Restaurant is unavailable.")

            if not address or not address.strip():
                raise ValueError("Delivery address is required.")

            if not cart:
                raise ValueError("Your cart is empty.")

            order_lines = []
            subtotal = 0.0

            for line in cart:
                item = db.get(MenuItem, int(line["menu_item_id"]))
                qty = int(line["qty"])

                if not item or item.restaurant_id != restaurant.id or not item.is_available:
                    raise ValueError(f"{line.get('name', 'A cart item')} is unavailable.")

                if qty < 1 or qty > MAX_QTY_PER_ITEM:
                    raise ValueError("Item quantity must be between 1 and 50.")

                order_lines.append((item, qty))
                subtotal += item.price * qty

            subtotal = round(subtotal, 2)
            gst = round(subtotal * GST_PERCENT / 100, 2)
            delivery_fee = 0 if subtotal >= FREE_DELIVERY_ABOVE else DELIVERY_FEE
            total = round(subtotal + gst + delivery_fee + PLATFORM_FEE, 2)

            order = Order(
                customer_id=user_id,
                restaurant_id=restaurant.id,
                delivery_address=address.strip(),
                payment_method="cod",
                payment_status="PAY_ON_DELIVERY",
                subtotal=subtotal,
                gst=gst,
                delivery_fee=delivery_fee,
                platform_fee=PLATFORM_FEE,
                total=total,
            )

            for item, qty in order_lines:
                order.items.append(
                    OrderItem(
                        menu_item_id=item.id,
                        item_name=item.name,
                        unit_price=item.price,
                        quantity=qty,
                    )
                )

            db.add(order)
            db.commit()
            db.refresh(order)

            db.execute(
                text("""
                    INSERT INTO order_status_history
                    (order_id, status, changed_by, changed_at)
                    VALUES (:oid, :status, :uid, now())
                """),
                {"oid": order.id, "status": order.status or "PLACED", "uid": user_id},
            )

            db.execute(
                text("""
                    INSERT INTO payment_events
                    (order_id, event_type, amount, method, failure_reason, created_at)
                    VALUES (:oid, :event, :amount, :method, NULL, now())
                """),
                {"oid": order.id, "event": "initiated", "amount": total, "method": "cod"},
            )

            db.commit()

            return {
                "order_id": order.id,
                "status": order.status,
                "payment_method": "cod",
                "payment_status": order.payment_status,
                "subtotal": subtotal,
                "gst": gst,
                "delivery_fee": delivery_fee,
                "platform_fee": PLATFORM_FEE,
                "total": total,
            }
        except Exception:
            db.rollback()
            raise


def _preview(cart):
    if not cart:
        return "Your cart is empty."

    subtotal = sum(float(i["price"]) * int(i["qty"]) for i in cart)
    gst = round(subtotal * GST_PERCENT / 100, 2)
    delivery_fee = 0 if subtotal >= FREE_DELIVERY_ABOVE else DELIVERY_FEE
    total = round(subtotal + gst + delivery_fee + PLATFORM_FEE, 2)

    lines = [
        f"{i['name']} × {i['qty']} — ₹{i['price'] * i['qty']:.2f}"
        for i in cart
    ]
    lines.extend([
        f"Subtotal: ₹{subtotal:.2f}",
        f"GST: ₹{gst:.2f}",
        f"Delivery fee: ₹{delivery_fee:.2f}",
        f"Platform fee: ₹{PLATFORM_FEE:.2f}",
        f"Total: ₹{total:.2f}",
    ])
    return "\n".join(lines)


# ==================== GEMINI TOOLS ====================
def _gemini_tool_declarations():
    return [types.Tool(function_declarations=[
        types.FunctionDeclaration(
            name="search_restaurants",
            description="List open restaurants, optionally filtered by name or cuisine.",
            parameters={
                "type": "object",
                "properties": {"query": {"type": "string"}},
            },
        ),
        types.FunctionDeclaration(
            name="get_menu",
            description="Get available menu for a restaurant by id.",
            parameters={
                "type": "object",
                "properties": {"restaurant_id": {"type": "integer"}},
                "required": ["restaurant_id"],
            },
        ),
        types.FunctionDeclaration(
            name="update_cart",
            description="Add, set quantity, or remove a dish in the user's draft cart.",
            parameters={
                "type": "object",
                "properties": {
                    "restaurant_id": {"type": "integer"},
                    "dish_name": {"type": "string"},
                    "quantity": {"type": "integer"},
                    "action": {"type": "string", "enum": ["add", "set", "remove"]},
                },
            },
        ),
        types.FunctionDeclaration(
            name="show_cart",
            description="Show the current draft cart and totals.",
            parameters={"type": "object", "properties": {}},
        ),
        types.FunctionDeclaration(
            name="set_delivery_address",
            description="Save the delivery address for this session.",
            parameters={
                "type": "object",
                "properties": {"address": {"type": "string"}},
                "required": ["address"],
            },
        ),
        types.FunctionDeclaration(
            name="track_order",
            description="Show the user's latest order status.",
            parameters={"type": "object", "properties": {}},
        ),
        types.FunctionDeclaration(
            name="prepare_checkout",
            description="Validate cart + address and mark pending confirmation so the user can confirm with yes/no.",
            parameters={"type": "object", "properties": {}},
        ),
    ])]


async def _run_tool_for_gemini(name: str, args: dict, sess: dict, user_id: int):
    if name == "search_restaurants":
        rows = await run_in_threadpool(_db_restaurants)
        q = (args.get("query") or "").lower()
        if q:
            rows = [
                r for r in rows
                if q in (r["name"] or "").lower() or q in (r["cuisine"] or "").lower()
            ]
        return {"restaurants": rows[:10]}

    if name == "get_menu":
        rest, menu = await run_in_threadpool(_db_menu, int(args["restaurant_id"]))
        if not rest:
            return {"error": "Restaurant unavailable."}
        sess["restaurant_id"] = rest["id"]
        sess["restaurant_name"] = rest["name"]
        return {"restaurant": rest, "menu": menu}

    if name == "update_cart":
        rid = int(args.get("restaurant_id") or sess.get("restaurant_id") or 0)
        dish_name = (args.get("dish_name") or "").strip()
        qty = int(args.get("quantity", 1))
        action = args.get("action", "add")

        if not rid and dish_name:
            found = await run_in_threadpool(_db_find_restaurant_by_name, dish_name)
            if found:
                rid = found["id"]
                sess["restaurant_id"] = found["id"]
                sess["restaurant_name"] = found["name"]

        if not rid:
            return {"error": "Please choose a restaurant first."}

        sess["restaurant_id"] = rid

        if qty < 1 or qty > MAX_QTY_PER_ITEM:
            return {"error": f"Quantity must be between 1 and {MAX_QTY_PER_ITEM}."}

        matches = await run_in_threadpool(_db_find_menu_item, rid, dish_name)
        if not matches:
            return {"error": f"'{dish_name}' was not found on the menu."}
        if len(matches) > 1:
            return {"ambiguous": True, "matches": matches}

        item = matches[0]
        cart = sess.get("cart", [])
        existing = next((l for l in cart if l["menu_item_id"] == item["id"]), None)

        if action == "add":
            if existing:
                if existing["qty"] + qty > MAX_QTY_PER_ITEM:
                    return {"error": "Maximum quantity per item is 50."}
                existing["qty"] += qty
            else:
                if len(cart) >= MAX_CART_ITEMS:
                    return {"error": "Cart item limit reached."}
                cart.append({
                    "menu_item_id": item["id"],
                    "name": item["name"],
                    "price": item["price"],
                    "qty": qty,
                })
        elif action == "set" and existing:
            existing["qty"] = qty
        elif action == "remove" and existing:
            cart.remove(existing)

        sess["cart"] = cart
        sess["pending_confirmation"] = False
        return {"cart": cart, "preview": _preview(cart)}

    if name == "show_cart":
        return {"cart": sess.get("cart", []), "preview": _preview(sess.get("cart", []))}

    if name == "set_delivery_address":
        addr = (args.get("address") or "").strip()
        if len(addr) < 3:
            return {"error": "Address too short."}
        sess["delivery_address"] = addr
        return {"delivery_address": addr}

    if name == "track_order":
        latest = await run_in_threadpool(_db_latest_order, user_id)
        return {"order": latest} if latest else {"error": "No orders found."}

    if name == "prepare_checkout":
        if not sess.get("cart"):
            return {"error": "Cart is empty."}
        if not sess.get("delivery_address"):
            return {"error": "Delivery address required before checkout."}
        sess["pending_confirmation"] = True
        return {
            "cart": sess.get("cart", []),
            "preview": _preview(sess["cart"]),
            "delivery_address": sess["delivery_address"],
            "message": "Confirm this order? (yes/no)",
        }

    return {"error": f"Unknown tool {name}"}


async def _gemini_handle(user_id, session_id, sess, user_text):
    if not gemini_client:
        return None

    system = (
        "You are Genie, the Twiggy Genie food-ordering assistant. "
        "Use the provided tools to search restaurants, view menus, edit the cart, "
        "save the delivery address, show the cart, track orders, and prepare checkout.\n"
        "Rules:\n"
        "1. Ask ONLY the questions genuinely needed for the current step.\n"
        "2. If a request is vague ('order something'), ask one short question about restaurant or cuisine.\n"
        "3. Remember context across turns ('make it two', 'swap the paneer').\n"
        "4. Never invent dishes or prices; always use real DB data via tools.\n"
        "5. Before checkout, show cart preview + delivery address and ask the user to confirm with yes/no.\n"
        "6. Do NOT place an order yourself; when user confirms, the app handles it after 'yes'.\n"
        f"Session state: restaurant={sess.get('restaurant_name')} (id={sess.get('restaurant_id')}), "
        f"cart={json.dumps(sess.get('cart', []))}, "
        f"delivery_address={sess.get('delivery_address')}, "
        f"pending_confirmation={sess.get('pending_confirmation')}"
    )

    history = sess.get("history", [])[-10:]
    history_text = "\n".join(f"{m['role']}: {m['content']}" for m in history)
    contents = f"{history_text}\nuser: {user_text}".strip()

    for _ in range(6):
        try:
            resp = await asyncio.wait_for(
                asyncio.to_thread(
                    gemini_client.models.generate_content,
                    model=GEMINI_MODEL,
                    contents=contents,
                    config=types.GenerateContentConfig(
                        system_instruction=system,
                        tools=_gemini_tool_declarations(),
                    ),
                ),
                timeout=LLM_TIMEOUT,
            )
        except asyncio.TimeoutError:
            return {
                "reply": "Genie is thinking slowly right now. Please try again.",
                "cart": sess.get("cart", []),
                "awaiting_confirmation": sess.get("pending_confirmation", False),
            }
        except Exception as e:
            print("GEMINI ERROR:", e)
            return None

        parts = (
            resp.candidates[0].content.parts
            if resp.candidates and resp.candidates[0].content.parts
            else []
        )
        function_calls = [p.function_call for p in parts if getattr(p, "function_call", None)]
        texts = [p.text for p in parts if getattr(p, "text", None)]

        if not function_calls:
            return {
                "reply": ("\n".join(texts).strip() or "Tell me what you'd like to order."),
                "cart": sess.get("cart", []),
                "awaiting_confirmation": sess.get("pending_confirmation", False),
            }

        tool_log = []
        for fc in function_calls:
            args = dict(fc.args or {})
            res = await _run_tool_for_gemini(fc.name, args, sess, user_id)
            tool_log.append(f"{fc.name}({json.dumps(args)}) -> {json.dumps(res)}")

        contents += "\nTool results:\n" + "\n".join(tool_log)

    return {
        "reply": "Sorry, I got stuck. Could you rephrase?",
        "cart": sess.get("cart", []),
        "awaiting_confirmation": sess.get("pending_confirmation", False),
    }


# ==================== MAIN HANDLER ====================
async def handle_chat(user_id, session_id, user_text):
    sess = await load_session(user_id, session_id)
    message = (user_text or "").strip()
    lower = message.lower()

    if not message:
        return {"reply": "Please enter a message."}

    # 1) HARD YES GATE
    if lower in AFFIRMATIVES:
        if not sess.get("pending_confirmation"):
            return {"reply": "There is no order waiting for confirmation."}
        if not sess.get("delivery_address"):
            return {"reply": "Please provide your delivery address before confirming."}
        if not sess.get("cart"):
            return {"reply": "Your cart is empty."}

        lock_key = f"Twiggy Genie:genie:lock:{user_id}:{session_id}"
        locked = await redis_client.set(lock_key, "1", nx=True, ex=10)
        if not locked:
            return {"reply": "Your order is already being processed."}

        try:
            result = await run_in_threadpool(
                _db_create_order,
                user_id,
                sess["restaurant_id"],
                sess["cart"],
                sess["delivery_address"],
            )
        except ValueError as exc:
            await redis_client.delete(lock_key)
            return {"reply": str(exc)}
        except Exception:
            await redis_client.delete(lock_key)
            return {"reply": "I couldn't place your order. Please try again."}

        sess["cart"] = []
        sess["pending_confirmation"] = False
        sess["history"].append({
            "role": "assistant",
            "content": f"Your order #{result['order_id']} has been placed.",
        })
        await save_session(user_id, session_id, sess)
        await redis_client.delete(lock_key)

        return {
            "reply": (
                f"Your order #{result['order_id']} has been placed successfully.\n"
                f"Subtotal: ₹{result['subtotal']:.2f}\n"
                f"GST: ₹{result['gst']:.2f}\n"
                f"Delivery fee: ₹{result['delivery_fee']:.2f}\n"
                f"Platform fee: ₹{result['platform_fee']:.2f}\n"
                f"Total: ₹{result['total']:.2f}\n"
                "Payment: Cash on Delivery."
            ),
            "order": result,
            "cart": [],
            "awaiting_confirmation": False,
        }

    # 2) HARD NO GATE
    if lower in NEGATIVES:
        sess["pending_confirmation"] = False
        await save_session(user_id, session_id, sess)
        return {
            "reply": "Order confirmation cancelled.",
            "cart": sess.get("cart", []),
            "awaiting_confirmation": False,
        }

        # ---- Explicit cart / track shortcuts (before Gemini) ----
    if lower in {"cart", "show cart", "my cart", "view cart", "show my cart"}:
        return {
            "reply": _preview(sess.get("cart", [])) if sess.get("cart") else "Your cart is empty.",
            "cart": sess.get("cart", []),
        }

    if any(p in lower for p in ("track", "order status", "where is my order", "my order")):
        latest = await run_in_threadpool(_db_latest_order, user_id)
        if not latest:
            return {"reply": "You don't have any orders yet."}
        return {
            "reply": (
                f"Order #{latest['order_id']}\n"
                f"Status: {latest['status']}\n"
                f"Total: ₹{latest['total']:.2f}\n"
                f"Payment: {latest['payment_method']} ({latest['payment_status']})\n"
                f"Delivery to: {latest['delivery_address']}"
            )
        }

    if lower in {"show restaurants", "restaurants", "show places", "top in my area", "near me", "nearby"}:
        restaurants = await run_in_threadpool(_db_restaurants)
        if not restaurants:
            return {"reply": "No open restaurants are available right now."}
        lines = [
            f"{r['id']}. {r['name']} — {r['cuisine'] or 'Various cuisine'}"
            for r in restaurants
        ]
        return {"reply": "Available restaurants:\n" + "\n".join(lines), "restaurants": restaurants}

    # ---- 3. INSTANT: TRACK ORDER ----
    if any(p in lower for p in ("track", "order status", "where is my order", "my order", "orders")):
        latest = await run_in_threadpool(_db_latest_order, user_id)
        if not latest:
            return {"reply": "You don't have any orders yet."}
        return {
            "reply": (
                f"Order #{latest['order_id']}\n"
                f"Status: {latest['status']}\n"
                f"Total: ₹{latest['total']:.2f}\n"
                f"Payment: {latest['payment_method']} ({latest['payment_status']})\n"
                f"Delivery to: {latest['delivery_address']}"
            ),
            "order": latest,
        }

    # ---- 4. INSTANT: SHOW CART ----
    if lower in {"cart", "show cart", "my cart", "view cart"}:
        return {
            "reply": _preview(sess["cart"]) if sess["cart"] else "Your cart is empty.",
            "cart": sess.get("cart", []),
            "awaiting_confirmation": False,
        }

    # ---- 5. INSTANT: SHOW RESTAURANTS ----
    if any(w in lower for w in ("restaurant", "restaurants", "show places", "top in", "near me", "nearby")):
        restaurants = await run_in_threadpool(_db_restaurants)
        if not restaurants:
            return {"reply": "No open restaurants are available right now."}
        lines = [
            f"{r['id']}. {r['name']} — {r['cuisine'] or 'Various cuisine'}"
            for r in restaurants
        ]
        return {"reply": "Available restaurants:\n" + "\n".join(lines), "restaurants": restaurants}

    # ---- 6. INSTANT: SELECT RESTAURANT ----
    m = re.match(r"^(?:select|choose|restaurant)\s*#?\s*(\d+)$", lower)
    if m:
        rid = int(m.group(1))
        restaurant, menu = await run_in_threadpool(_db_menu, rid)
        if not restaurant:
            return {"reply": "That restaurant is unavailable."}
        sess["restaurant_id"] = restaurant["id"]
        sess["restaurant_name"] = restaurant["name"]
        sess["cart"] = []
        sess["pending_confirmation"] = False
        await save_session(user_id, session_id, sess)
        lines = [f"{i['id']}. {i['name']} — ₹{i['price']:.2f}" for i in menu]
        return {
            "reply": f"Menu for {restaurant['name']}:\n" + ("\n".join(lines) if lines else "No available menu items."),
            "menu": menu,
        }

    # ---- 7. INSTANT: ADDRESS CAPTURE ----
    if lower.startswith(("address:", "deliver to:", "delivery address:")):
        addr = re.sub(
            r"^(address:|deliver to:|delivery address:)\s*", "", message, flags=re.I
        ).strip()
        if len(addr) < 3:
            return {"reply": "Please enter a complete delivery address."}
        sess["delivery_address"] = addr
        await save_session(user_id, session_id, sess)
        if sess["cart"]:
            sess["pending_confirmation"] = True
            return {
                "reply": f"Address saved:\n{addr}\n\n{_preview(sess['cart'])}\n\nConfirm order? (yes/no)",
                "cart": sess["cart"],
                "awaiting_confirmation": True,
            }
        return {"reply": f"Delivery address saved:\n{addr}", "cart": []}

    # ---- 8. INSTANT: CHECKOUT ----
    if lower in {"checkout", "place order"}:
        if not sess["cart"]:
            return {"reply": "Your cart is empty."}
        if not sess.get("delivery_address"):
            return {"reply": "Please enter your delivery address first. Example: Address: Flat 101, Bengaluru."}
        sess["pending_confirmation"] = True
        await save_session(user_id, session_id, sess)
        return {
            "reply": f"{_preview(sess['cart'])}\n\nDeliver to: {sess['delivery_address']}\n\nConfirm order? (yes/no)",
            "cart": sess["cart"],
            "awaiting_confirmation": True,
        }

    # ---- 9. INSTANT: ADD / REMOVE / SET CART ITEM ----
    if any(w in lower for w in ("add", "remove", "delete", "want", "order", "get me", "set")) or any(
        dish in lower for dish in ("paneer", "tikka", "biryani", "pizza", "burger", "dosa", "idli", "sambar", "meal", "combo")
    ):
        # Auto-select restaurant if "from <restaurant>" is present
        m_from = re.search(r"\bfrom\s+(.+)$", message, flags=re.I)
        if m_from:
            found = await run_in_threadpool(_db_find_restaurant_by_name, m_from.group(1))
            if found:
                sess["restaurant_id"] = found["id"]
                sess["restaurant_name"] = found["name"]

        # If no restaurant selected, try searching all restaurants for the dish
        if not sess.get("restaurant_id"):
            search_text = re.sub(r"\b(from)\b.*$", "", lower, flags=re.I)
            search_text = re.sub(r"\b(add|remove|delete|to|cart|want|order|please|one|two|three|four|five|\d+)\b", " ", search_text).strip()
            matches = await run_in_threadpool(_db_find_menu_item, None, search_text)
            if not matches:
                return {"reply": "Please select a restaurant first. Type 'show restaurants'."}
            if len(matches) > 1:
                # group by restaurant
                opts = [f"{i['id']}. {i['name']} — ₹{i['price']:.2f} ({i['restaurant_name']})" for i in matches[:6]]
                return {"reply": "Which item do you mean?\n" + "\n".join(opts), "matches": matches}
            item = matches[0]
            sess["restaurant_id"] = item["restaurant_id"]
            sess["restaurant_name"] = item["restaurant_name"]
        else:
            q_match = re.search(r"\b(\d+|one|two|three|four|five)\b", lower)
            words = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
            qty = 1
            if q_match:
                tok = q_match.group(1)
                qty = int(tok) if tok.isdigit() else words.get(tok, 1)

            search_text = re.sub(r"\bfrom\b.*$", "", lower, flags=re.I)
            search_text = re.sub(r"\b(add|remove|delete|to|cart|want|order|please|one|two|three|four|five|\d+)\b", " ", search_text).strip()
            matches = await run_in_threadpool(_db_find_menu_item, sess["restaurant_id"], search_text)
            if not matches:
                return {"reply": f"I couldn't find that item in {sess.get('restaurant_name')}. Type 'select {sess['restaurant_id']}' to see the menu."}
            if len(matches) > 1:
                opts = [f"{i['id']}. {i['name']} — ₹{i['price']:.2f}" for i in matches]
                return {"reply": "Which menu item did you mean?\n" + "\n".join(opts), "matches": matches}
            item = matches[0]

        is_remove = any(w in lower for w in ("remove", "delete"))

        if is_remove:
            sess["cart"] = [l for l in sess["cart"] if l["menu_item_id"] != item["id"]]
            await save_session(user_id, session_id, sess)
            return {
                "reply": f"Removed {item['name']} from cart.\n\n{_preview(sess['cart'])}",
                "cart": sess["cart"],
                "awaiting_confirmation": False,
            }

        q_match = re.search(r"\b(\d+|one|two|three|four|five)\b", lower)
        words = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5}
        qty = 1
        if q_match:
            tok = q_match.group(1)
            qty = int(tok) if tok.isdigit() else words.get(tok, 1)

        existing = next((l for l in sess["cart"] if l["menu_item_id"] == item["id"]), None)
        if existing:
            existing["qty"] += qty
        else:
            sess["cart"].append({
                "menu_item_id": item["id"],
                "name": item["name"],
                "price": item["price"],
                "qty": qty,
            })

        await save_session(user_id, session_id, sess)
        return {
            "reply": f"Added {qty} × {item['name']}.\n\n{_preview(sess['cart'])}\n\nAnything else?",
            "cart": sess["cart"],
            "awaiting_confirmation": False,
        }

    # ---- 10. GEMINI ONLY FOR OPEN-ENDED TEXT ----
    result = await _gemini_handle(user_id, session_id, sess, message)
    if result is not None:
        sess.setdefault("history", []).append({"role": "user", "content": message})
        sess["history"].append({"role": "assistant", "content": result["reply"]})
        await save_session(user_id, session_id, sess)
        return result

    # ---- 11. FAST FALLBACK ----
    return {"reply": "Try 'show restaurants', 'show my cart', 'track my order', or 'add 2 paneer tikka'."}

    
