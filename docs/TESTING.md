# Twiggy Genie --- Testing Strategy and Results

## 1. Purpose

This document records the testing approach and the results actually
observed during the current local integration session.

A test is marked **PASS** only when the relevant request was executed
and its response inspected. Tool discovery or code inspection alone is
not a successful functional test.

## 2. Test environments

  Service                 Local address
  ----------------------- ------------------------------
  FastAPI backend         `http://127.0.0.1:8000`
  MCP server              `http://localhost:8100`
  MCP protocol endpoint   `http://localhost:8100/mcp`
  Backend Swagger UI      `http://127.0.0.1:8000/docs`

Use test accounts and non-production data when possible. Do not place
real orders or mutate a customer's existing cart during read-only
integration tests.

## 3. Verified MCP test results

  --------------------------------------------------------------------------------------
  Test                    Expected              Observed result        Status
  ----------------------- --------------------- ---------------------- -----------------
  MCP metadata discovery  HTTP 200              HTTP 200               PASS

  Protected resource      HTTP 200              HTTP 200               PASS
  metadata                                                             

  OAuth                   HTTP 200              HTTP 200               PASS
  authorization-server                                                 
  metadata                                                             

  OAuth authorization     Login/authorization   HTTP 200               PASS
  page                    page                                         

  Customer authorization  Redirect with         HTTP 302               PASS
  submission              authorization code                           

  OAuth state validation  State matches         True                   PASS

  Token exchange          Access token returned HTTP 200               PASS

  Token type              Bearer                Bearer                 PASS

  Token scope             Read and write scopes `mcp:read mcp:write`   PASS

  Token expiry            Expiry returned       3600 seconds           PASS

  MCP initialize          Session established   HTTP 200               PASS

  Protocol negotiation    Supported version     `2025-03-26`           PASS
                          selected                                     

  MCP session header      Session ID returned   Present                PASS

  Authenticated           Available tools       Five tools             PASS
  `tools/list`            returned                                     

  `search_restaurants`    Restaurant results    Three records returned PASS

  `get_saved_addresses`   Address list returned Empty list; valid tool PASS
                                                response               

  Menu-item retrieval     Menu data returned    Not separately         PENDING
                                                verified               

  Read-only cart          Existing cart         Not separately         PENDING
  retrieval               returned              verified               

  Cart mutation           Correct mutation and  Not tested             NOT TESTED
                          persistence                                  

  `track_order`           Existing owned order  Not tested             PENDING
                          returned                                     

  Order preview           Preview and           Not tested             PENDING
                          confirmation                                 
                          requirement                                  

  Actual order creation   Created only after    Not executed           NOT TESTED
                          explicit confirmation                        

  Online payment          Provider-verified     Provider integration   NOT AVAILABLE
                          payment               not configured         
  --------------------------------------------------------------------------------------

## 4. Verified restaurant search

The authenticated `search_restaurants` tool call returned HTTP 200 with
`isError: false`.

Observed result:

``` json
{
  "ok": true,
  "results": [
    {
      "id": 115,
      "name": "Urban Point 115",
      "rating": 3.6,
      "is_open": true,
      "dishes": []
    },
    {
      "id": 109,
      "name": "Urban Junction 109",
      "rating": 4.6,
      "is_open": true,
      "dishes": []
    },
    {
      "id": 103,
      "name": "Green Cafe 103",
      "rating": 4.8,
      "is_open": true,
      "dishes": []
    }
  ],
  "count": 3
}
```

The returned restaurant names are test data returned by the current
backend, not a claim that these are real-world restaurant listings.

The `dishes` arrays were empty. Verify the menu endpoint separately
before treating menu retrieval as tested.

## 5. Verified saved-address retrieval

The authenticated `get_saved_addresses` call returned:

``` text
HTTP: 200
Tool error: False
```

Response content:

``` json
{
  "ok": true,
  "addresses": []
}
```

This confirms that the tool executed successfully. The tested customer
had no saved addresses, so checkout readiness was not established.

## 6. Verified OAuth and MCP initialization

Observed:

-   OAuth authorization code flow completed.
-   PKCE state validation succeeded.
-   Token endpoint returned HTTP 200.
-   Token type was `Bearer`.
-   Scopes were `mcp:read mcp:write`.
-   Reported token lifetime was 3600 seconds.
-   MCP initialization returned HTTP 200.
-   Protocol version negotiated was `2025-03-26`.
-   `Mcp-Session-Id` header was present.
-   Authenticated `tools/list` returned five tools.

Do not put actual tokens, authorization codes, verifiers or session
identifiers in this report.

## 7. Remaining functional tests

### 7.1 Menu retrieval

1.  Use a restaurant returned by the search endpoint.
2.  Call its menu-items endpoint.
3.  Verify the response contains valid item IDs, names, prices and
    availability fields as defined by the current schema.
4.  Confirm that the MCP restaurant-search implementation maps the
    returned menu data correctly.

### 7.2 Cart read verification

1.  Use the authenticated backend identity associated with the MCP
    grant.
2.  Call `GET /api/cart`.
3.  Inspect the returned cart structure.
4.  Confirm that cart ownership and restaurant association are correct.
5.  Do not add, update, remove or clear items during this test.

**Recommended enhancement:** Add a dedicated read-only MCP `get_cart`
tool. The existing `manage_cart` tool is a mutation interface and should
not be used merely to inspect a cart.

### 7.3 Order tracking

1.  Select an existing order belonging to the test customer.
2.  Call `track_order`.
3.  Verify the order response.
4.  Verify location information if available.
5.  Test that an order belonging to a different customer is denied.
6.  Do not create an order solely for this test.

### 7.4 Order preview

Only after a valid saved address and cart are available:

1.  Call `place_order` without a confirmation token.
2.  Verify that the tool returns `requires_confirmation: true`.
3.  Check the restaurant, items, address, payment method and
    backend-calculated total.
4.  Verify that no actual order has been created.
5.  Stop before submitting the confirmation token.

Never perform the confirmation stage without explicit customer approval.

## 8. Regression test categories

The following tests should be part of the ongoing automated suite.

  -----------------------------------------------------------------------
  Area                                Test coverage
  ----------------------------------- -----------------------------------
  Authentication                      Valid login, invalid credentials,
                                      expiry, logout/revocation

  Authorization                       Customer/owner/rider role
                                      boundaries and resource ownership

  Restaurants                         Search, filtering, sorting,
                                      pagination and empty results

  Menu                                Restaurant ownership, availability
                                      and valid item identifiers

  Addresses                           Create/read/update/delete and
                                      customer isolation

  Cart                                Add/update/remove/clear, quantity
                                      validation and persistence

  Checkout                            Address validation, price
                                      calculation and fee calculation

  Orders                              Idempotency, ownership, valid state
                                      transitions and history

  Payments                            Provider verification, duplicate
                                      events and invalid signatures

  Delivery                            Assignment, status transitions,
                                      location updates and access control

  MCP                                 Discovery, initialize, tools/list,
                                      tools/call and scope enforcement

  OAuth                               PKCE, state, expiry, replay,
                                      revocation and redirect validation

  Resilience                          Backend timeout, database outage,
                                      MCP restart and rate limiting
  -----------------------------------------------------------------------

## 9. Safe test rules

-   Use a dedicated test customer and test restaurant where possible.
-   Never share credentials or access tokens in test output.
-   Do not clear or modify an existing customer cart without approval.
-   Do not create real orders during read-only tests.
-   Do not mark payments successful using frontend-only evidence.
-   Avoid destructive database commands.
-   Record HTTP status, application-level result and relevant backend
    logs.
-   Clean up only test data that was created specifically for the test.

## 10. Current conclusion

The MCP discovery, OAuth/PKCE authentication, token exchange, MCP
initialization, authenticated tool listing, restaurant search and
saved-address retrieval have passed the observed local tests.

Menu retrieval, cart retrieval, order tracking and order preview remain
to be verified. Actual order creation was deliberately not executed.
Online payment is not available until a payment provider is integrated
and verified server-side.
