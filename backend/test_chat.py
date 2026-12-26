import requests

BASE = "http://localhost:8000"

# 1) Login (change email/password to a real seeded user)
login = requests.post(f"{BASE}/api/auth/login", json={
    "email": "test@example.com",
    "password": "password123"
})
print("LOGIN:", login.status_code, login.text)
token = login.json().get("access_token") or login.json().get("token")
assert token, "No token returned — check login schema/endpoint"

headers = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}
SID = "test1"

for msg in ["order something", "2 paneer tikka", "make it two", "yes"]:
    r = requests.post(f"{BASE}/api/ai/chat", headers=headers,
                      json={"message": msg, "session_id": SID})
    print(msg, "->", r.status_code, r.text)