# 🍔 Twiggy Genie

**Crave. Tap. Eat.** — A full-stack food delivery platform with a FastAPI + PostgreSQL/PostGIS backend, a multi-role vanilla JS frontend (Customer, Restaurant Owner, Delivery Partner), an AI Food Assistant, live Leaflet GPS order tracking, and an MCP Server.

---

## 1. Project Structure

```text
Twiggy_genie/
├── backend/                  # FastAPI REST & WebSocket API + PostgreSQL/Supabase
│   ├── app/
│   │   ├── main.py           # API routes, WebSockets, role guards
│   │   ├── models.py         # SQLAlchemy + GeoAlchemy2 models
│   │   ├── schemas.py        # Pydantic validation schemas
│   │   ├── security.py       # PBKDF2 password hashing & JWT tokens
│   │   ├── config.py         # Environment & CORS configuration
│   │   ├── database.py       # SQLAlchemy engine & session
│   │   ├── realtime.py       # WebSocket connection manager
│   │   └── ai_services.py    # AI food assistant service
│   ├── migrations/           # Alembic database migrations
│   ├── .env.example          # Backend environment template
│   └── requirements.txt
│
├── frontend/                 # Multi-role web application
│   ├── index.html            # Customer home page
│   ├── css/                  # Stylesheets (style, components, dashboard, delivery, owner)
│   ├── js/                   # Controllers (config, api, auth, app, orders, track-map, owner, delivery, profile, ai-assistant)
│   └── pages/                # HTML pages (login, signup, restaurants, restaurant-details, checkout, orders, ai-assistant, owner, delivery, profile)
│
├── mcp_server/               # Model Context Protocol (MCP) server for Twiggy Genie
│   ├── app/                  # MCP protocol, OAuth, tools, rate-limiting, metrics
│   ├── .env.example          # MCP environment template
│   └── requirements.txt
│
├── FEATURE_TRACKER.txt       # Changelog of features & security fixes
└── .gitignore                # Protects .env files, DBs, backups, venvs, and archives
```



### Twiggy_Genie

```mermaid

flowchart TB
    subgraph FRONTEND["1. FRONTEND"]
        C[Customer Dashboard]
        O[Owner Dashboard]
        R[Delivery Partner Dashboard]
    end

    subgraph BACKEND["2. BACKEND"]
        AUTH[Authentication and RBAC]
        API[FastAPI REST APIs]
        BL[Business Logic]
    end

    subgraph DATABASE["DATABASE"]
        DB[(Supabase PostgreSQL)]
        GEO[PostGIS]
    end

    subgraph MCP["3. MCP SERVER"]
        OAUTH[OAuth 2.1 + PKCE]
        TOOLS[MCP Tools]
        HTTPX[HTTPX Backend Client]
    end

    AI[AI Assistant / MCP Client]

    C --> AUTH
    O --> AUTH
    R --> AUTH
    AUTH --> API
    API --> BL
    BL --> DB
    DB --- GEO

    AI --> OAUTH
    OAUTH --> TOOLS
    TOOLS --> HTTPX
    HTTPX --> AUTH

```

---

## 2. Twiggy Genie – Order Lifecycle

1. **Customer Places an Order**
   - Customer browses restaurants, selects food items, reviews the cart, enters delivery details, and submits checkout.

2. **Backend Creates the Order**
   - Order is stored with delivery address, payment method, and optional delivery coordinates.

3. **Restaurant Receives the Order**
   - The owner dashboard displays incoming orders for restaurant processing.

4. **Restaurant Processes the Order**
   - Restaurant accepts the order, prepares the food, and marks it ready for pickup.

5. **Delivery Partner Handles the Delivery**
   - Rider views assigned delivery information, shares GPS location, and updates delivery progress.

6. **Rider Navigates to the Customer**
   - Navigation uses saved customer coordinates when available; otherwise, it uses the delivery address.

7. **Delivery Is Completed**
   - Rider marks the order as delivered, and the backend validates and saves the status update.

8. **Customer Sees Order Progress**
   - Customer order view displays the updated order status when the tracking interface retrieves the latest backend data.


## Quick Start (End-to-End)

### 1. Configure Environment Variables

Copy the example files and fill in your own secrets (never commit `.env` files):

```powershell
Copy-Item backend\.env.example backend\.env
Copy-Item mcp_server\.env.example mcp_server\.env
```

Key variables in `backend/.env`:
- `DATABASE_URL` — PostgreSQL / Supabase connection string (with PostGIS enabled)
- `JWT_SECRET` — Strong random secret (required in `APP_ENV=production`)
- `FRONTEND_ORIGINS` — Comma-separated allowed origins (defaults include `http://127.0.0.1:8000`, `http://localhost:8000`, `http://127.0.0.1:5500`, `http://localhost:5500`)
- `APP_ENV` — `development` or `production`

### 2. Run the FastAPI Backend

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

API docs will be available at `http://127.0.0.1:8000/docs` and health check at `http://127.0.0.1:8000/health`.

### 3. Open the Frontend

FastAPI serves the frontend directly or you can use a local static server (e.g., Live Server on port `5500` or `http://127.0.0.1:8000/`).

### 4. Run the MCP Server (Optional)

```powershell
cd mcp_server
.\.venv\Scripts\Activate.ps1
uvicorn app.main:app --reload --host 127.0.0.1 --port 8001
```

---

## Core Workflows

1. **Customer**
   - `signup.html` / `login.html` → Browse `restaurants.html` → `restaurant-details.html` → Add to cart → `checkout.html` → `orders.html`
   - Track orders from `PLACED` → `CONFIRMED` → `PREPARING` → `READY` → `OUT_FOR_DELIVERY` → `DELIVERED` with **📍 Track Live** (Leaflet map + WebSocket `/api/tracking/ws/{order_id}` + 5s polling fallback) and mutual delivery-partner contact info.
   - Use **AI Assistant** (`ai-assistant.html`, login required) backed by `POST /api/ai/chat`.

2. **Restaurant Owner**
   - Login redirects to `pages/owner.html`.
   - Manage restaurants & menu items, accept/prepare orders, and mark orders `READY` (which pushes real-time notifications to online riders).
   - Click the owner profile button to open `pages/profile.html` with a **← Back to Restaurant Dashboard** link.

3. **Delivery Partner (Rider)**
   - Login redirects to `pages/delivery.html`.
   - Toggle online duty (`PATCH /api/rider/duty`), receive real-time `READY` order alerts via `/api/delivery/ws`, accept orders (`POST /api/delivery/orders/{id}/accept` with `FOR UPDATE` row locking), stream live GPS (`POST /api/delivery/location`), and mark orders `DELIVERED` (automatically marking COD orders `PAID`).
   - Click the rider header to open `pages/profile.html` with a **← Back to Delivery Dashboard** link.

---

## Security & Verification

- Passwords hashed with PBKDF2-HMAC-SHA256 (`backend/app/security.py`).
- Role-based access control (`customer`, `restaurant_owner`, `delivery_partner`, `admin`) enforced on API and WebSocket endpoints.
- Coordinate bounds validated on `LocationIn` (`latitude` `[-90, 90]`, `longitude` `[-180, 180]`).
- `.env`, `*.db`, `backups/`, `*.zip`, and `.venv/` are excluded via `.gitignore`.

Run a quick backend sanity check:

```powershell
cd backend
.\.venv\Scripts\python.exe -c "from fastapi.testclient import TestClient; from app.main import app; c = TestClient(app); print(c.get('/health').status_code, c.get('/api/restaurants').status_code)"
```
