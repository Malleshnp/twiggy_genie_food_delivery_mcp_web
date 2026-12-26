import base64, hashlib, secrets, httpx
import uuid

BASE = "http://localhost:8100"
test_idempotency_key = f"idem-{uuid.uuid4().hex}"

def pkce():
    v = secrets.token_urlsafe(64)
    c = base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b"=").decode()
    return v, c

def main():
    client = httpx.Client(follow_redirects=False)
    verifier, challenge = pkce()
    redirect = "http://localhost:8100/oauth/callback"

    r = client.post(f"{BASE}/oauth/authorize", data={
        "email": "alice@example.com",
        "password": "Passw0rd!",
        "response_type": "code",
        "client_id": "foodapp-mcp",
        "redirect_uri": redirect,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "scope": "mcp:read mcp:write",
        "state": "xyz",
    })
    assert r.status_code == 302, r.text
    loc = r.headers["location"]
    code = loc.split("code=")[1].split("&")[0]

    t = client.post(f"{BASE}/oauth/token", data={
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect,
        "client_id": "foodapp-mcp",
        "code_verifier": verifier,
    })
    assert t.status_code == 200, t.text
    token = t.json()["access_token"]
    H = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}

    def rpc(method, params=None):
        r = client.post(f"{BASE}/mcp", headers=H, json={
            "jsonrpc": "2.0", "id": 1, "method": method, "params": params or {},
        })
        assert r.status_code == 200, r.text
        return r.json()

    assert rpc("initialize")["result"]["serverInfo"]["name"] == "foodapp-mcp"
    tools = rpc("tools/list")["result"]["tools"]
    assert any(t["name"] == "place_order" for t in tools)

    def call(name, args):
        res = rpc("tools/call", {"name": name, "arguments": args})["result"]
        import json
        return json.loads(res["content"][0]["text"])

    s = call("search_restaurants", {"veg_only": True, "max_price": 400, "min_rating": 4})
    assert s["ok"], s
    rest_id = s["results"][0]["id"]
    dish_id = s["results"][0]["dishes"][0]["id"]

    a = call("get_saved_addresses", {})
    addr_id = a["addresses"][0]["id"]

    assert call("manage_cart", {"action": "add", "dish_id": dish_id, "quantity": 2})["ok"]

    first = call("place_order", {
        "restaurant_id": rest_id, "address_id": addr_id,
        "payment_method": "COD","idempotency_key": test_idempotency_key,
    })
    assert first.get("requires_confirmation") and first.get("confirmation_token"), first
    tok = first["confirmation_token"]

    second = call("place_order", {
        "restaurant_id": rest_id, "address_id": addr_id,
        "payment_method": "COD", "idempotency_key": test_idempotency_key,
        "confirmation_token": tok,
    })
    assert second["ok"], second

    replay = call("place_order", {
        "restaurant_id": rest_id, "address_id": addr_id,
        "payment_method": "COD", "idempotency_key": test_idempotency_key,
    })
    assert replay.get("idempotent_replay"), replay

    track = call("track_order", {"order_id": second["order_id"]})
    assert track["ok"] and track["status"] == "LOCKED"

    print("ALL TESTS PASSED")
    print("Checkout link:", second["checkout_link"])

if __name__ == "__main__":
    main()