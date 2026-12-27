# Twiggy Genie --- System Architecture

> **Crave. Tap. Eat.**\
> Architecture overview for the Twiggy Genie food-delivery platform.

## 1. Purpose and scope

Twiggy Genie is a multi-role food-delivery platform. Its web application
serves customers, restaurant owners and delivery partners. A FastAPI
backend owns business rules and API access. Supabase PostgreSQL is the
system of record for business data. A separate MCP server exposes
selected backend capabilities to authorized AI clients.

This document describes the logical architecture and the integration
boundaries. It is not a substitute for the implementation-level API,
schema or deployment references in this `docs/` directory.

## 2. Architecture at a glance

``` mermaid
flowchart TB
    subgraph Clients["Client experiences"]
        C["Customer dashboard"]
        R["Restaurant owner dashboard"]
        D["Delivery partner dashboard"]
        AI["AI assistant / MCP client"]
    end

    subgraph Web["Web application"]
        FE["HTML · CSS · JavaScript"]
        AUTHUI["Frontend session and API layer"]
    end

    subgraph Services["Application services"]
        API["FastAPI backend"]
        AUTH["Authentication · roles · authorization"]
        ORD["Restaurant · menu · cart · order services"]
        DEL["Delivery · rider · tracking services"]
        PAY["Payment-event handling"]
        MCP["Twiggy Genie MCP server"]
        OAUTH["OAuth 2.1 authorization code + PKCE"]
        TOOLS["MCP tool registry and dispatcher"]
    end

    subgraph Data["Persistence"]
        PG[("Supabase PostgreSQL")]
        GEO["PostGIS geography data"]
        MCPDB[("MCP operational state\nOAuth grants · audit · confirmations")]
    end

    C --> FE
    R --> FE
    D --> FE
    FE --> AUTHUI
    AUTHUI --> API

    AI --> OAUTH
    OAUTH --> MCP
    MCP --> TOOLS
    TOOLS -->|"Authenticated backend API calls"| API

    API --> AUTH
    API --> ORD
    API --> DEL
    API --> PAY

    AUTH --> PG
    ORD --> PG
    DEL --> PG
    PAY --> PG
    PG --- GEO

    MCP --> MCPDB
```

### Architectural rule

**The FastAPI backend is the authority for business operations.** The
frontend and MCP server are clients of that backend. They must not
independently decide order totals, user permissions, payment completion
or valid order/delivery state transitions.

## 3. Components and responsibilities

  -----------------------------------------------------------------------
  Component               Main responsibilities   Must not become
                                                  responsible for
  ----------------------- ----------------------- -----------------------
  Frontend                Present dashboards,     Authoritative pricing,
                          collect input, display  payment verification,
                          API results             access control

  FastAPI backend         Authentication,         Rendering the frontend
                          authorization,          
                          validation, business    
                          workflows and API       
                          responses               

  Supabase PostgreSQL     Persistent business     Frontend session
                          records and relational  presentation
                          integrity               

  PostGIS                 Spatial representation  Business authorization
                          and geographic queries  

  MCP server              OAuth-protected tool    Maintaining a second
                          access, protocol        source of truth for
                          handling, backend API   business data
                          orchestration           

  MCP operational         MCP-specific grants,    Customers, restaurants,
  database                audit records and       carts or orders
                          confirmation state      
  -----------------------------------------------------------------------

## 4. Main request flows

### 4.1 Web application request

``` mermaid
sequenceDiagram
    actor User
    participant Browser as Twiggy Genie frontend
    participant API as FastAPI backend
    participant DB as Supabase PostgreSQL

    User->>Browser: Uses dashboard
    Browser->>API: HTTPS request with session credentials
    API->>API: Authenticate and authorize
    API->>API: Validate input and business rules
    API->>DB: Read or write business data
    DB-->>API: Query result
    API-->>Browser: Structured API response
    Browser-->>User: Updated interface
```

### 4.2 MCP authorization and tool call

``` mermaid
sequenceDiagram
    actor Customer
    participant Client as MCP client
    participant OAuth as MCP OAuth endpoints
    participant MCP as MCP protocol server
    participant API as FastAPI backend
    participant DB as Supabase PostgreSQL

    Client->>OAuth: Discover authorization metadata
    Client->>OAuth: Authorization request + PKCE challenge
    OAuth->>Customer: Customer login/consent flow
    Customer->>OAuth: Authenticate
    OAuth-->>Client: Authorization code
    Client->>OAuth: Code + PKCE verifier
    OAuth-->>Client: MCP access token
    Client->>MCP: initialize / tools/list
    Client->>MCP: tools/call + Bearer token
    MCP->>MCP: Validate grant, expiry and scope
    MCP->>API: Backend request using customer's credential
    API->>API: Re-check authentication and permissions
    API->>DB: Execute business operation
    DB-->>API: Result
    API-->>MCP: API response
    MCP-->>Client: MCP tool result
```

The MCP server's backend call is not a bypass around backend
authorization. The backend remains responsible for validating the
customer and resource ownership.

### 4.3 Order preview and confirmation

``` mermaid
flowchart TD
    A["Customer requests checkout preview"] --> B["MCP validates address"]
    B --> C["MCP retrieves selected restaurant cart"]
    C --> D["Backend calculates order preview"]
    D --> E["MCP stores one-time confirmation snapshot"]
    E --> F["Return items, address, payment method and total"]
    F --> G{"Customer explicitly confirms?"}
    G -- "No" --> H["No order is created"]
    G -- "Yes" --> I["Validate token, expiry, ownership and snapshot"]
    I --> J["Revalidate preview and total"]
    J --> K["Backend creates order using idempotency key"]
    K --> L["Mark confirmation token used after success"]
```

The preview stage is not an order-placement operation. A real order must
not be created without explicit customer confirmation.

## 5. Data ownership and trust boundaries

-   PostgreSQL is the source of truth for business data.
-   The backend validates ownership for customer addresses, carts and
    orders.
-   The MCP server stores only MCP operational state needed for
    authorization, auditing and safe confirmation workflows.
-   An MCP token is not the same credential as the backend access token.
-   Raw access tokens, passwords, PKCE verifiers and encryption keys
    must never be committed to source control or documentation.
-   Client-supplied payment-success claims are not proof of payment.

## 6. Deployment topology

A production deployment may use separate services for:

1.  Static frontend hosting or a web server.
2.  FastAPI backend application.
3.  MCP server application.
4.  Supabase PostgreSQL.
5.  Redis or another shared store if required for distributed sessions,
    rate limiting or ephemeral state.
6.  Centralized logs, metrics and alerting.

The backend and MCP server should be independently deployable but use
compatible API contracts and configuration.

## 7. Scaling considerations

-   Run multiple stateless backend workers behind a reverse proxy or
    load balancer where appropriate.
-   Use connection pooling appropriate to the PostgreSQL provider's
    limits.
-   Move in-memory MCP session state to a shared store before running
    multiple MCP instances.
-   Apply per-user and per-tool rate limits.
-   Use request timeouts and bounded retries for service-to-service
    calls.
-   Make order creation idempotent.
-   Keep long-running delivery and tracking updates out of synchronous
    request paths when the workload requires background processing.
-   Monitor API latency, database pool saturation, failed
    authentication, tool errors and payment-event reconciliation.

## 8. Related documentation

-   [Database design](DATABASE.md)
-   [Backend API reference](API_REFERENCE.md)
-   [Security model](SECURITY.md)
-   [Testing strategy and results](TESTING.md)
-   [Deployment guide](DEPLOYMENT.md)
