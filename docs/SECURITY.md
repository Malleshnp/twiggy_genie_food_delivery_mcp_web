# Twiggy Genie --- Security Architecture

## 1. Security objectives

Twiggy Genie handles customer accounts, addresses, carts, orders,
restaurant operations and delivery information. Security must protect:

-   Confidentiality of customer and operational data.
-   Integrity of carts, orders, payment events and delivery status.
-   Authentication and authorization across all user roles.
-   MCP client access to approved capabilities only.
-   Availability and resilience of backend services.

## 2. Security boundaries

``` mermaid
flowchart TB
    U["Customer / Owner / Rider"]
    B["Browser frontend"]
    API["FastAPI security boundary"]
    DB[("Supabase PostgreSQL")]
    AI["AI / MCP client"]
    OAUTH["OAuth 2.1 + PKCE"]
    MCP["MCP authorization and tool boundary"]

    U --> B
    B -->|"Authenticated API request"| API
    API -->|"Authorized data access"| DB

    AI --> OAUTH
    OAUTH --> MCP
    MCP -->|"Scoped tool request"| API
```

The frontend is an untrusted client. The MCP server is also a client of
the backend, not a replacement for backend authorization.

## 3. Authentication

### Web application

-   Authenticate users through the backend.
-   Validate credentials and issue the configured session/access
    credential.
-   Enforce token expiry and invalidation rules.
-   Do not store passwords in plaintext.
-   Do not place secrets in frontend JavaScript or public configuration.

### MCP

The MCP server uses OAuth authorization code with PKCE.

The tested local flow successfully completed authorization, state
validation and token exchange. The returned token was a Bearer token
with `mcp:read mcp:write` scope and a reported lifetime of 3600 seconds.

The MCP server stores token hashes and encrypted backend credentials
according to its implementation. Raw credentials must not be logged or
committed.

## 4. Authorization and role separation

Authorization must be checked on the backend for every protected
operation.

-   Customers can access their own customer resources.
-   Restaurant owners can access only resources belonging to restaurants
    they are authorized to manage.
-   Delivery partners can access only delivery work and information they
    are authorized to handle.
-   MCP tools must use the authenticated identity and must not accept
    caller-supplied IDs as authorization evidence.

UI visibility is not a security control.

## 5. MCP scopes

  Scope         Intended use
  ------------- ----------------------------------------------
  `mcp:read`    Read-only tools
  `mcp:write`   Cart mutations and order workflow operations

The MCP protocol layer checks the scope required by each tool before
dispatch. The backend must still independently authorize the
corresponding API request.

## 6. Token and secret handling

Never commit or disclose:

-   Database URLs or passwords.
-   JWT signing secrets.
-   OAuth client secrets.
-   Encryption keys.
-   Backend access tokens.
-   MCP access tokens.
-   Authorization codes.
-   PKCE verifiers.
-   Payment-provider credentials.

Recommended controls:

-   Use environment variables locally.
-   Use a managed secret store in production.
-   Rotate secrets according to an operational policy.
-   Restrict secret access to the services that require it.
-   Redact authorization headers and tokens from logs.
-   Use TLS for all production client and service-to-service
    communication.

## 7. Order and payment integrity

### Order creation

-   Validate the address and cart on the server.
-   Recalculate totals on the backend.
-   Use idempotency keys for order creation.
-   Require explicit confirmation for the MCP two-stage order workflow.
-   Validate confirmation-token ownership, expiry and single-use state.
-   Revalidate the preview before creating the order.
-   Do not treat a preview as a placed order.

### Payments

The current backend rejects unverified frontend-supplied online-payment
success claims. Online payment must not be recorded as successful
without server-side verification from a configured payment provider.

COD is a pay-on-delivery workflow. UPI/card options in an interface or
draft payload do not by themselves establish a working payment
integration.

Before enabling online payments, implement and test:

-   Provider order/session creation on the server.
-   Signature or webhook verification.
-   Amount and currency verification.
-   Idempotent event processing.
-   Replay protection.
-   Payment-state reconciliation.
-   Secure handling of provider credentials.

## 8. Input validation and abuse prevention

-   Validate request bodies using Pydantic schemas.
-   Bound list limits, quantities and string lengths.
-   Validate IDs and resource ownership.
-   Apply rate limits to login, OAuth, MCP and expensive API operations.
-   Use request timeouts for backend calls from MCP.
-   Avoid logging full request bodies when they may contain personal
    data.
-   Return safe error messages without stack traces or secrets.

## 9. Sessions and distributed deployment

The current MCP protocol implementation uses in-memory session state.
This is acceptable for controlled local testing but is not sufficient
for a multi-instance deployment where requests may reach different
workers.

Before scaling MCP horizontally:

-   Use Redis or another shared session store.
-   Define session expiry and cleanup.
-   Ensure OAuth grant state is persisted consistently.
-   Make confirmation-token consumption atomic.
-   Verify behavior during restarts and concurrent requests.

## 10. Privacy and data minimization

-   Return only the customer data required for the requested operation.
-   Do not expose one customer's address, cart, order or tracking data
    to another customer.
-   Avoid retaining unnecessary personal data in MCP audit logs.
-   Define retention and deletion policies for logs and operational
    records.
-   Restrict access to delivery location data.

## 11. Production security checklist

-   [ ] HTTPS enforced on frontend, backend and MCP.
-   [ ] Production OAuth issuer and redirect URIs configured
    consistently.
-   [ ] Secrets stored outside source control.
-   [ ] Backend role and ownership checks tested.
-   [ ] MCP scope checks tested.
-   [ ] Token expiry and revocation tested.
-   [ ] Rate limiting enabled.
-   [ ] Logs redact tokens and sensitive data.
-   [ ] MCP sessions use shared storage for multiple instances.
-   [ ] Order idempotency and confirmation replay protection tested.
-   [ ] Payment provider verification implemented before online payments
    are enabled.
-   [ ] Database backups and access restrictions configured.
-   [ ] Security and dependency updates reviewed regularly.
