# Twiggy Genie — MCP Server Architecture

> **Crave. Tap. Eat.**  
> An authenticated Model Context Protocol integration that enables AI assistants to interact with approved Twiggy Genie platform capabilities.

## 1. Project Overview

The Twiggy Genie MCP server provides an AI integration layer between compatible MCP clients and the existing FastAPI backend.

It allows AI assistants to discover and execute approved platform tools through the Model Context Protocol.

The MCP server does not replace the FastAPI backend and does not independently own restaurant, cart, order, or payment business logic.

### MCP Architecture

```mermaid
flowchart TB
    subgraph CLIENT["AI Integration"]
        AI[AI Assistant]
        CLIENT_APP[MCP Compatible Client]
    end

    subgraph AUTH["Authorization Layer"]
        DISCOVERY[OAuth Discovery]
        PKCE[OAuth 2.1 and PKCE]
        AUTH_PAGE[Customer Authorization]
    end

    subgraph MCP["Twiggy Genie MCP Server"]
        HTTP[Streamable HTTP Transport]
        SESSION[MCP Session Management]
        TOKEN[Access Token Validation]
        SCOPES[Scope Authorization]
        REGISTRY[Tool Registry]
        DISPATCH[Tool Dispatcher]
        CONFIRM[Order Confirmation State]
        AUDIT[MCP Audit Records]
        HTTPX[HTTPX Backend Client]
    end

    subgraph BACKEND["FastAPI Backend"]
        API[REST API]
        RBAC[Authentication and Authorization]
        BUSINESS[Business Logic]
    end

    DB[(Supabase PostgreSQL)]

    AI --> CLIENT_APP
    CLIENT_APP --> DISCOVERY
    DISCOVERY --> PKCE
    PKCE --> AUTH_PAGE
    AUTH_PAGE --> PKCE

    CLIENT_APP --> HTTP
    HTTP --> SESSION
    SESSION --> TOKEN
    TOKEN --> SCOPES
    SCOPES --> REGISTRY
    REGISTRY --> DISPATCH

    DISPATCH --> CONFIRM
    DISPATCH --> AUDIT
    DISPATCH --> HTTPX

    HTTPX --> API
    API --> RBAC
    RBAC --> BUSINESS
    BUSINESS --> DB
```

## 2. Technology Stack

| Technology | Responsibility |
|---|---|
| Python | MCP server implementation |
| FastAPI | HTTP application |
| MCP | AI tool communication protocol |
| Streamable HTTP | MCP transport |
| OAuth 2.1 | Client authorization |
| PKCE | Authorization-code protection |
| HTTPX | Backend API communication |
| SQLite | MCP-local state where configured |
| Encryption | Backend credential protection |
| Hashing | Access-token storage |
| PostgreSQL | Main platform business data, accessed through backend |

## 3. MCP Directory Structure

```text
mcp_server/
│
├── app/
│   ├── main.py
│   ├── config.py
│   ├── database.py
│   ├── models.py
│   ├── oauth.py
│   ├── mcp_protocol.py
│   └── tools.py
│
├── .venv/
└── .env
```

## 4. MCP Responsibilities

The MCP server is responsible for:

- MCP server discovery.
- OAuth metadata discovery.
- OAuth authorization.
- PKCE verification.
- Access-token generation.
- Token validation.
- Token revocation.
- MCP session handling.
- Tool registration.
- Tool discovery.
- Tool execution.
- Scope validation.
- Backend API communication.
- Customer-specific credential handling.
- Order confirmation state.
- MCP audit logging.

## 5. MCP Client Connection

The MCP server uses Streamable HTTP.

MCP endpoint:

`http://localhost:8100/mcp`

### Connection workflow

1. MCP client discovers the server.
2. Client retrieves OAuth metadata.
3. Client starts OAuth authorization.
4. Customer authenticates.
5. Client receives authorization code.
6. Client exchanges the code using its PKCE verifier.
7. Client receives a Bearer access token.
8. Client initializes an MCP session.
9. Client discovers available tools.
10. Client executes authorized tool calls.

## 6. OAuth 2.1 and PKCE

OAuth protects access to customer-specific MCP capabilities.

### Authentication flow

```mermaid
sequenceDiagram
    participant C as MCP Client
    participant O as OAuth Server
    participant U as Customer
    participant M as MCP Server

    C->>O: Request OAuth metadata
    O-->>C: Return discovery metadata

    C->>C: Generate PKCE verifier and challenge
    C->>O: Authorization request
    O->>U: Display login/authorization
    U->>O: Authenticate and authorize
    O-->>C: Authorization code
    C->>O: Exchange code and verifier
    O->>O: Validate PKCE
    O-->>C: Bearer access token
    C->>M: Authenticated MCP request
    M->>M: Validate access token
    M-->>C: Authorized response
```

### Local configuration

```yaml
MCP_BASE_URL: http://localhost:8100

OAUTH_CLIENT_ID: foodapp-mcp

OAUTH_REDIRECT_URI: http://localhost:8100/oauth/callback
```

Use the configured canonical `localhost` hostname consistently for local OAuth testing.

## 7. OAuth Discovery Endpoints

| Endpoint | Responsibility |
|---|---|
| `/.well-known/mcp.json` | MCP discovery |
| `/.well-known/oauth-protected-resource` | Protected resource metadata |
| `/.well-known/oauth-authorization-server` | OAuth metadata |
| `/oauth/authorize` | Authorization |
| `/oauth/token` | Token exchange |
| `/oauth/revoke` | Token revocation |
| `/oauth/callback` | Callback page |
| `/mcp` | MCP protocol endpoint |
| `/mcp/connect-info` | Connection information |

## 8. OAuth Scopes

| Scope | Access |
|---|---|
| `mcp:read` | Read-only operations |
| `mcp:write` | Approved operations that modify customer data or initiate order workflows |

Each tool should declare and enforce the appropriate authorization requirements.

The MCP server must not rely on tool visibility alone as a security boundary.

## 9. MCP Tool Architecture

The current server publishes five tools.

### Tool 1: search_restaurants

Purpose: Search restaurants through the FastAPI backend.

Arguments:

| Argument | Purpose |
|---|---|
| query | Search query |
| veg_only | Vegetarian filter |
| max_price | Maximum price |
| min_rating | Minimum rating |
| limit | Result limit |

Backend mapping:

`GET /api/restaurants`

Expected functionality:

- Search restaurants.
- Apply supported filters.
- Retrieve matching restaurant information.
- Return structured results.

### Tool 2: get_saved_addresses

Purpose: Retrieve saved addresses belonging to the authenticated customer.

Backend mapping:

`GET /api/addresses`

Security:

- Uses the authenticated customer's backend identity.
- Does not accept arbitrary customer ownership identifiers.
- Returns only authorized addresses.

### Tool 3: manage_cart

Purpose: Manage the authenticated customer's cart.

Supported actions:

| Action | Operation |
|---|---|
| add | Add a menu item |
| update | Change item quantity |
| remove | Remove a menu item |
| clear | Clear cart |

Backend mapping:

| Action | Backend API |
|---|---|
| Add | `POST /api/cart/items` |
| Update | `PATCH /api/cart/items/{menu_item_id}` |
| Remove | `DELETE /api/cart/items/{menu_item_id}` |
| Clear | `DELETE /api/cart` |

The MCP server retrieves the resulting cart from the backend after successful mutations.

Recommended improvement: Add a separate read-only `get_cart` tool.

### Tool 4: place_order

Purpose: Create an order through a two-stage preview and explicit confirmation process.

Supported arguments include:

- restaurant_id
- address_id
- payment_method
- idempotency_key
- confirmation_token

Supported payment methods:

```text
COD
UPI
CARD
```

#### Stage 1: Preview

1. Validate the selected address.
2. Retrieve the authenticated customer's cart.
3. Validate restaurant and menu items.
4. Request backend order preview.
5. Generate a one-time confirmation token.
6. Save the confirmation snapshot.
7. Return the order preview.

No actual order is created during this stage.

#### Stage 2: Confirmation

1. Receive the confirmation token.
2. Validate token authenticity.
3. Check expiry.
4. Check whether the token was already used.
5. Revalidate the address and order details.
6. Verify the order preview has not materially changed.
7. Submit the order to the backend.
8. Use an idempotency key to prevent duplicate creation.
9. Mark the confirmation token as used after successful creation.

An AI assistant must not silently confirm an order on behalf of a customer.

### Tool 5: track_order

Purpose: Retrieve authorized order and delivery tracking information.

Backend mapping:

```http
GET /api/orders/{id}

GET /api/tracking/orders/{id}/location
```

Security:

- Authenticate the customer.
- Validate order ownership.
- Return only authorized order information.
- Return tracking information when available.

## 10. MCP Protocol Architecture

The MCP server uses JSON-RPC over Streamable HTTP.

### Initialization

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": {
      "name": "test-client",
      "version": "1.0.0"
    }
  }
}
```

### Tool Discovery

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/list",
  "params": {}
}
```

### Tool Execution

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "search_restaurants",
    "arguments": {
      "query": "Bengaluru",
      "limit": 3
    }
  }
}
```

## 11. MCP-to-Backend Communication

The MCP server uses HTTPX to communicate with FastAPI.

```mermaid
sequenceDiagram
    participant AI as AI Assistant
    participant MCP as MCP Server
    participant HTTP as HTTPX
    participant API as FastAPI
    participant DB as PostgreSQL

    AI->>MCP: Execute MCP tool
    MCP->>MCP: Validate OAuth token and scope
    MCP->>HTTP: Create authenticated request
    HTTP->>API: Send backend REST request
    API->>API: Validate backend identity
    API->>API: Execute business logic
    API->>DB: Read or update business data
    DB-->>API: Return result
    API-->>HTTP: Return API response
    HTTP-->>MCP: Return structured data
    MCP-->>AI: Return MCP tool result
```

The MCP server uses the customer's associated backend credentials.

This ensures the backend remains responsible for:

- Customer authentication.
- Resource ownership.
- Cart validation.
- Order creation.
- Payment validation.
- Delivery authorization.

## 12. MCP Data Storage

The MCP server may maintain its own local operational state.

Examples include:

- OAuth authorization codes.
- Hashed access tokens.
- Encrypted backend credentials.
- MCP session records.
- Order confirmation snapshots.
- One-time confirmation token state.
- Audit records.

These records are separate from the platform's business data.

Supabase PostgreSQL remains the primary business database.

For multi-instance production deployment, shared persistent session and confirmation state should replace process-local storage.

## 13. Security Architecture

### Authentication
- OAuth authorization code flow.
- PKCE verification.
- Opaque access tokens.
- Token expiry validation.
- Token revocation.

### Credential Security
- Hash stored access tokens.
- Encrypt stored backend credentials.
- Never expose backend tokens to AI clients.
- Never log raw credentials.
- Protect environment variables.

### Authorization
- Validate scopes.
- Enforce per-tool permissions.
- Use authenticated backend requests.
- Preserve backend ownership checks.

### Order Safety
- Require preview before order creation.
- Require explicit confirmation.
- Use expiring one-time confirmation tokens.
- Revalidate the order before submission.
- Use idempotency keys.

### Payment Safety
- Do not trust frontend payment success.
- Do not mark UPI/card payments paid without provider verification.
- Preserve COD as a separate pay-on-delivery workflow.

## 14. Verified MCP Integration

Previously completed tests:

| Test | Result |
|---|---|
| MCP discovery | PASS |
| Protected resource metadata | PASS |
| OAuth metadata | PASS |
| Authorization page | PASS |
| Customer authentication | PASS |
| OAuth state validation | PASS |
| Token exchange | PASS |
| Bearer token | PASS |
| Scope validation result | PASS |
| MCP initialization | PASS |
| Protocol negotiation | PASS |
| Session header | PASS |
| Authenticated tools/list | PASS |
| Restaurant search | PASS |
| Saved-address retrieval | PASS |

### Verified tool results

**search_restaurants**

Successfully returned three restaurant records for the tested query.

Menu retrieval was not independently verified.

**get_saved_addresses**

Successfully returned HTTP 200 and an empty address list for the tested customer.

An empty list is a valid response.

### Pending tests

| Test | Status |
|---|---|
| Menu retrieval | PENDING |
| Cart retrieval | PENDING |
| Cart mutation | NOT TESTED |
| Order preview | PENDING |
| Actual order creation | NOT TESTED |
| Order tracking | PENDING |
| Online payment | NOT AVAILABLE |

No actual order was placed during the integration test.

## 15. Recommended MCP Improvements

| Priority | Improvement |
|---|---|
| High | Implement a separate read-only get_cart tool |
| High | Verify menu retrieval |
| High | Test order ownership in tracking |
| High | Complete order preview testing |
| High | Implement persistent shared session storage |
| High | Configure HTTPS |
| Medium | Align MCP serverInfo branding with Twiggy Genie |
| Medium | Add automated MCP tests |
| Medium | Add structured audit logs |
| Medium | Add per-user and per-tool rate limits |
| Medium | Improve error handling |
| Medium | Add production OAuth configuration |

## 16. Local Development

MCP server directory:

`D:\Twiggy_genie\mcp_server`

Start the MCP server:

```powershell
cd D:\Twiggy_genie\mcp_server

.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8100
```

MCP endpoint:

`http://localhost:8100/mcp`

Backend dependency:

`http://127.0.0.1:8000`

The backend must be running before backend-dependent MCP tools can work.

## 17. Production Deployment Considerations

- Deploy MCP using HTTPS.
- Configure a canonical production domain.
- Register production OAuth redirect URIs.
- Store encryption keys securely.
- Use shared persistent state.
- Configure session expiry.
- Implement rate limiting.
- Monitor failed authorization attempts.
- Audit sensitive tool operations.
- Validate all backend API responses.
- Implement timeout and error handling.
- Test multiple concurrent MCP clients.
- Ensure confirmation tokens cannot be reused.
- Keep payment verification in the backend.

## 18. MCP Architecture Principles

1. MCP is an integration layer, not the business backend.
2. FastAPI remains the business-logic authority.
3. PostgreSQL remains the business-data authority.
4. OAuth protects AI client access.
5. PKCE protects authorization-code exchange.
6. Scopes control MCP tool access.
7. Backend permissions remain enforced.
8. Order creation requires explicit confirmation.
9. Payment success requires trusted verification.
10. MCP state remains separate from business data.

## 19. Final MCP Status

The current implementation has demonstrated:

- MCP discovery.
- OAuth 2.1 and PKCE authentication.
- Token exchange.
- Bearer authentication.
- MCP session initialization.
- Authenticated tool discovery.
- Restaurant search.
- Saved-address retrieval.

Menu, cart mutation, order preview, order tracking, and actual order creation require further testing.

Online payment processing is not configured.

**Current conclusion:** The MCP authentication and protocol integration are operational, while complete business-workflow verification and production hardening remain in progress.

**Twiggy Genie — Crave. Tap. Eat.**