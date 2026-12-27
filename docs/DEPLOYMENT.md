# Twiggy Genie --- Local Setup and Deployment Guide

## 1. Overview

Twiggy Genie is developed as three separately runnable components:

``` text
D:\Twiggy_genie\
├── frontend\
├── backend\
└── mcp_server\
```

-   `frontend/` contains the web application.
-   `backend/` contains the FastAPI business API.
-   `mcp_server/` contains the OAuth-protected MCP application.

Supabase PostgreSQL is the business database. The MCP server has
separate operational state for MCP-specific records.

## 2. Prerequisites

Install and configure:

-   A supported Python version compatible with the project's
    dependencies.
-   Git.
-   Access to the configured Supabase PostgreSQL project.
-   A modern web browser.
-   Node.js only if required by the frontend's tooling or JavaScript
    checks.

Use the dependency files already maintained by the project. Do not
create a second, conflicting dependency list.

## 3. Environment configuration

Each service should load its own environment configuration.

### Backend

The backend configuration includes settings such as:

-   Database connection URL.
-   JWT/authentication settings.
-   Frontend allowed origins.
-   Order fee configuration.
-   Other service-specific settings.

### MCP server

The MCP configuration includes settings such as:

-   Backend base URL.
-   MCP public base URL.
-   OAuth client ID.
-   OAuth redirect URI.
-   Token encryption and signing-related secrets, where applicable.
-   MCP database configuration.

For local integration testing, the verified configuration used:

``` text
Backend:
http://127.0.0.1:8000

MCP:
http://localhost:8100

OAuth client ID:
foodapp-mcp

OAuth redirect URI:
http://localhost:8100/oauth/callback
```

Keep the OAuth issuer and redirect host consistent. Do not mix
`localhost` and `127.0.0.1` in the same OAuth client configuration.

**Never commit `.env` files or place secret values in this document.**
Provide a `.env.example` containing variable names and safe placeholders
only.

## 4. Install and start the backend

Open PowerShell:

``` powershell
cd D:\Twiggy_genie\backend

.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

The backend should be reachable at:

``` text
http://127.0.0.1:8000
```

Open the interactive API documentation:

``` text
http://127.0.0.1:8000/docs
```

Check the terminal for startup errors and confirm that the application
can connect to PostgreSQL.

## 5. Install and start the MCP server

Open a second PowerShell terminal:

``` powershell
cd D:\Twiggy_genie\mcp_server

.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8100
```

The MCP server should be reachable at:

``` text
http://localhost:8100
```

Protocol endpoint:

``` text
http://localhost:8100/mcp
```

## 6. Start the frontend

Serve the frontend using the project's configured local frontend server
or the backend's static/page-serving setup, depending on the current
development configuration.

Do not assume that opening an HTML file directly with `file://` is
equivalent to serving it over HTTP. API requests, cookies,
authentication and CORS behavior may differ.

Ensure that the frontend API base URL points to the running backend and
that the backend CORS configuration permits the frontend origin.

## 7. Local smoke checks

### Backend

-   [ ] Backend process starts without import errors.
-   [ ] Database connection succeeds.
-   [ ] `/docs` loads.
-   [ ] Restaurant API responds.
-   [ ] Authentication works with a test account.

### MCP discovery

Check these endpoints in a browser or HTTP client:

``` text
http://localhost:8100/.well-known/mcp.json
http://localhost:8100/.well-known/oauth-protected-resource
http://localhost:8100/.well-known/oauth-authorization-server
```

The local integration test previously returned HTTP 200 for all three.

### MCP authorization and tools

-   [ ] Complete OAuth authorization with PKCE.
-   [ ] Exchange the authorization code for a token.
-   [ ] Initialize an MCP session.
-   [ ] Call authenticated `tools/list`.
-   [ ] Call `search_restaurants`.
-   [ ] Call `get_saved_addresses`.
-   [ ] Verify menu retrieval.
-   [ ] Verify cart retrieval without mutating it.
-   [ ] Verify tracking for an existing owned order.

The OAuth and first two tool calls have passed in the recorded local
test session. The remaining items are pending.

## 8. Database migrations

Run Alembic from the backend directory:

``` powershell
cd D:\Twiggy_genie\backend

.\.venv\Scripts\alembic.exe current
.\.venv\Scripts\alembic.exe heads
.\.venv\Scripts\alembic.exe history
```

Apply only reviewed migrations:

``` powershell
.\.venv\Scripts\alembic.exe upgrade head
```

Before production migration:

1.  Review the migration script.
2.  Back up the database.
3.  Test against a staging database.
4.  Confirm that the migration is safe for existing data.
5.  Apply during an appropriate deployment window.
6.  Verify application behavior afterward.

Do not drop or recreate production tables as a deployment shortcut.

## 9. Production topology

A typical production deployment can use:

``` mermaid
flowchart TB
    USER["Customers · Owners · Delivery partners"]
    CDN["HTTPS frontend hosting / CDN"]
    LB["HTTPS reverse proxy / load balancer"]
    API["FastAPI service"]
    MCP["MCP service"]
    REDIS[("Redis / shared ephemeral state")]
    DB[("Supabase PostgreSQL")]
    OBS["Logs · metrics · alerts"]

    USER --> CDN
    CDN --> LB
    LB --> API
    LB --> MCP
    API --> DB
    MCP --> API
    MCP --> REDIS
    API --> OBS
    MCP --> OBS
```

This is a recommended production topology, not a claim that all of these
services are already deployed.

## 10. Production readiness checklist

### Network and configuration

-   [ ] Use HTTPS for frontend, backend and MCP.
-   [ ] Configure production hostnames and OAuth redirect URIs.
-   [ ] Restrict CORS to trusted frontend origins.
-   [ ] Keep secrets in a managed secret store.
-   [ ] Disable development reload mode.
-   [ ] Configure health checks and graceful shutdown.

### Database

-   [ ] Confirm backups and restore procedure.
-   [ ] Review connection pooling and provider limits.
-   [ ] Apply reviewed Alembic migrations.
-   [ ] Restrict database network access and credentials.
-   [ ] Monitor slow queries and connection saturation.

### MCP and OAuth

-   [ ] Use the production issuer and redirect URI consistently.
-   [ ] Configure token expiry and revocation.
-   [ ] Use shared session state for multiple MCP instances.
-   [ ] Make confirmation-token consumption concurrency-safe.
-   [ ] Apply per-user and per-tool rate limits.
-   [ ] Align public server identity and MCP `serverInfo` branding.

### Orders and payments

-   [ ] Test order idempotency.
-   [ ] Test confirmation-token expiry and replay rejection.
-   [ ] Test customer ownership and restaurant authorization.
-   [ ] Integrate and verify the payment provider before enabling online
    payments.
-   [ ] Test payment webhook signature verification and duplicate
    events.

### Operations

-   [ ] Centralize logs and redact secrets.
-   [ ] Configure metrics and alerts.
-   [ ] Monitor error rates and latency.
-   [ ] Define incident response and rollback procedures.
-   [ ] Test recovery from backend, MCP and database restarts.

## 11. Scaling notes

The project has previously identified a target of approximately 2,000
peak concurrent users. That is a capacity target, not a demonstrated
load-test result.

Before claiming readiness for that level:

-   Run realistic load tests against the backend and MCP endpoints.
-   Measure database connection usage and query latency.
-   Tune worker counts based on CPU, memory and database limits.
-   Use shared session state for multiple MCP workers.
-   Apply caching only where correctness and freshness requirements
    permit.
-   Move slow work to background jobs where appropriate.
-   Test rate limits and overload behavior.
-   Measure end-to-end order and delivery workflows under load.

## 12. Rollback principles

-   Keep deployable application versions.
-   Back up data before risky migrations.
-   Prefer backward-compatible schema changes.
-   Do not roll back by deleting customer or order data.
-   Document how to restore the previous application version.
-   Treat database rollback separately from application rollback.

## 13. Operational security

Never include real `.env` values, database passwords, JWT secrets, OAuth
tokens, PKCE verifiers or payment credentials in deployment logs,
screenshots, issue reports or documentation.
