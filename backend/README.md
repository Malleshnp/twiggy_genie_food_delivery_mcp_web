# Twiggy Genie FastAPI backend

This is a starter backend for your existing HTML/CSS/JavaScript Twiggy Genie frontend.
It uses FastAPI, Supabase PostgreSQL, PostGIS, JWT authentication and WebSockets.

## 1. Create the Supabase database

1. Open your Supabase project.
2. Go to **Project Settings -> Database** and copy a PostgreSQL connection string.
3. Go to **Database -> Extensions**, search for `postgis`, and enable it.
4. Use the connection string in the `.env` file. It should start with:
   `postgresql+psycopg://`
   If Supabase gives you a URI beginning `postgresql://`, change the beginning to
   `postgresql+psycopg://` for this project.

Do not share your database password or JWT secret.

## 2. Install and configure (PowerShell)

Open PowerShell in the `backend` folder (the folder containing this README):

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env
```

Paste your Supabase connection string into `DATABASE_URL` in `.env`.
Replace `JWT_SECRET` with a long random secret.

## 3. Run

```powershell
python -m uvicorn app.main:app --reload
```

Open:
- API: http://127.0.0.1:8000
- Swagger testing: http://127.0.0.1:8000/docs
- Health: http://127.0.0.1:8000/api/health

## 4. Main endpoints

- `POST /api/auth/signup`
- `POST /api/auth/login`
- `GET /api/auth/me`
- `GET /api/restaurants`
- `GET /api/restaurants/{restaurant_id}`
- `POST /api/restaurants` (restaurant_owner/admin)
- `POST /api/restaurants/{restaurant_id}/menu-items`
- `POST /api/orders/preview`
- `POST /api/orders`
- `GET /api/orders`
- `GET /api/orders/{order_id}`
- `PATCH /api/orders/{order_id}/status`
- `POST /api/orders/{order_id}/assign-rider`
- `POST /api/tracking/orders/{order_id}/location` (assigned delivery partner)
- `GET /api/tracking/orders/{order_id}/location`
- `WS /api/tracking/ws/{order_id}?token=YOUR_JWT`

## 5. Delivery partner live tracking

The delivery partner's app/device sends GPS coordinates to the location endpoint.
Send `latitude` and `longitude` as JSON with a Bearer token:

```json
{
  "latitude": 12.9716,
  "longitude": 77.5946
}
```

The API stores a PostGIS `geography(Point,4326)` point. Longitude is stored as X,
latitude as Y. The API broadcasts each update to customers connected to the order's
WebSocket URL. The customer frontend must connect to that WebSocket and update its map
marker when it receives a `rider_location` message.

For real device tracking, the delivery partner must grant GPS permission and the
delivery partner app must periodically send coordinates. A browser cannot track a
rider unless that browser/device is the one carrying the rider's phone.

## 6. Important notes

- This is a working starter, not a finished production food-delivery platform.
- Create a user with role `restaurant_owner` or `delivery_partner` through a controlled
  admin process before testing those flows. Public signup deliberately creates only
  `customer` accounts.
- The API does not process real card/UPI payments. It records the selected method only.
  Integrate a payment gateway before accepting real payments.
- Configure your frontend API base URL to `http://127.0.0.1:8000/api` and attach
  `Authorization: Bearer <access_token>` to protected requests.
- For production, add migrations (Alembic), rate limiting, stronger validation,
  audit logging, HTTPS, and a proper admin user-management workflow.
