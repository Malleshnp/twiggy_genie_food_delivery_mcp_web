# Twiggy Genie --- Backend API Reference

## 1. Overview

The Twiggy Genie backend is a FastAPI application. The frontend and MCP
server communicate with it through HTTP APIs.

**Local backend URL:** `http://127.0.0.1:8000`

The endpoint list below reflects routes identified in the current
project. Request and response schemas can evolve; use the actual
Pydantic schemas and route handlers as the final contract.

## 2. Authentication conventions

Protected endpoints require the backend's supported authentication
mechanism, typically a Bearer access token.

Example:

``` http
Authorization: Bearer <backend-access-token>
Content-Type: application/json
```

Never paste real tokens into issue trackers, README files, screenshots
or logs.

The backend must derive the acting user from the validated credential.
Do not trust a user ID supplied in a request body as proof of identity.

## 3. Endpoint inventory

### Authentication and profile

  -----------------------------------------------------------------------
  Method                  Endpoint                Purpose
  ----------------------- ----------------------- -----------------------
  `POST`                  `/api/auth/login`       Authenticate a user

  `PATCH`                 `/api/auth/location`    Update the
                                                  authenticated user's
                                                  location
  -----------------------------------------------------------------------

### Restaurants and menus

  ------------------------------------------------------------------------------------
  Method                  Endpoint                             Purpose
  ----------------------- ------------------------------------ -----------------------
  `GET`                   `/api/restaurants`                   Search and filter
                                                               restaurants

  `GET`                   `/api/restaurants/{id}/menu-items`   Retrieve menu items for
                                                               a restaurant
  ------------------------------------------------------------------------------------

Restaurant listing supports query parameters identified in the
implementation:

-   `q`
-   `cuisine`
-   `veg`
-   `open`
-   `sort`
-   `min_price`
-   `max_price`
-   `min_rating`
-   `limit`
-   `offset`
-   `lat`
-   `lon`

Example:

``` http
GET /api/restaurants?q=Bengaluru&limit=8&offset=0
```

### Customer addresses

  -----------------------------------------------------------------------
  Method                  Endpoint                Purpose
  ----------------------- ----------------------- -----------------------
  `GET`                   `/api/addresses`        Retrieve the
                                                  authenticated
                                                  customer's saved
                                                  addresses

  -----------------------------------------------------------------------

### Cart

  ----------------------------------------------------------------------------------
  Method                  Endpoint                           Purpose
  ----------------------- ---------------------------------- -----------------------
  `GET`                   `/api/cart`                        Retrieve the
                                                             authenticated
                                                             customer's cart

  `POST`                  `/api/cart/items`                  Add an item

  `PATCH`                 `/api/cart/items/{menu_item_id}`   Update an item's
                                                             quantity

  `DELETE`                `/api/cart/items/{menu_item_id}`   Remove an item

  `DELETE`                `/api/cart`                        Clear the cart
  ----------------------------------------------------------------------------------

Example add-item request shape used by the MCP integration:

``` json
{
  "menu_item_id": 123,
  "quantity": 1
}
```

Use a real menu-item ID belonging to the selected restaurant. Do not use
the illustrative ID above as a production request.

### Orders

  ---------------------------------------------------------------------------------
  Method                  Endpoint                          Purpose
  ----------------------- --------------------------------- -----------------------
  `POST`                  `/api/orders/preview`             Calculate and validate
                                                            an order preview

  `POST`                  `/api/orders`                     Create an order

  `GET`                   `/api/orders/{id}`                Retrieve an order

  `PATCH`                 `/api/orders/{id}/status`         Update an order status

  `POST`                  `/api/orders/{id}/payment`        Record a supported
                                                            payment event

  `POST`                  `/api/orders/{id}/assign-rider`   Assign a delivery
                                                            partner

  `POST`                  `/api/orders/{id}/simulate`       Execute the supported
                                                            simulation workflow
  ---------------------------------------------------------------------------------

Order creation must be protected by authentication, authorization,
validation and idempotency controls.

### Delivery and tracking

  --------------------------------------------------------------------------------------
  Method                  Endpoint                               Purpose
  ----------------------- -------------------------------------- -----------------------
  `GET`                   `/api/tracking/orders/{id}/location`   Retrieve tracking
                                                                 location for an order

  --------------------------------------------------------------------------------------

Additional delivery-partner routes exist in the project. Their exact
paths, methods, request models and valid status transitions should be
documented from the current delivery router implementation before being
listed as a stable public API.

## 4. Order preview and fees

The backend currently uses these configured values:

  Setting                     Value
  ------------------------- -------
  GST                            5%
  Delivery fee                  ₹30
  Platform fee                   ₹5
  Free-delivery threshold      ₹499

The backend calculates the authoritative preview. Clients should display
the returned totals rather than calculate a separate payable amount.

## 5. MCP-to-backend mapping

  ------------------------------------------------------------------------
  MCP tool                            Backend API used
  ----------------------------------- ------------------------------------
  `search_restaurants`                `GET /api/restaurants`; may also
                                      retrieve
                                      `/api/restaurants/{id}/menu-items`

  `get_saved_addresses`               `GET /api/addresses`

  `manage_cart`                       Cart GET/POST/PATCH/DELETE endpoints

  `place_order` preview stage         Address/cart reads and
                                      `POST /api/orders/preview`

  `place_order` confirmation stage    `POST /api/orders`

  `track_order`                       `GET /api/orders/{id}` and
                                      tracking-location endpoint
  ------------------------------------------------------------------------

The MCP server calls the backend with the authenticated customer's
backend credential. The backend remains responsible for authorization
and ownership validation.

## 6. Response and error handling

Clients should:

-   Check the HTTP status code.
-   Parse the response body using the documented response schema.
-   Handle validation errors separately from authentication and
    authorization errors.
-   Treat an empty result list as a valid result when the request
    succeeds.
-   Avoid interpreting an HTTP 200 as proof that a business operation
    succeeded without inspecting the returned application-level status.
-   Never retry a non-idempotent order-creation request blindly.

For MCP tool calls, also inspect the MCP result's `isError` flag.

## 7. API contract maintenance

When adding or changing an endpoint:

1.  Update the FastAPI route and Pydantic schema.
2.  Add authentication and role/ownership checks.
3.  Add validation and error responses.
4.  Add automated tests.
5.  Update this reference with the exact request and response schema.
6.  Update the MCP tool mapping if the endpoint is used by MCP.
7.  Keep OpenAPI documentation in sync.

## 8. Interactive API documentation

When the backend is running, inspect its generated OpenAPI documentation
at:

-   Swagger UI: `http://127.0.0.1:8000/docs`
-   ReDoc: `http://127.0.0.1:8000/redoc`
-   OpenAPI JSON: `http://127.0.0.1:8000/openapi.json`

Do not expose production API documentation publicly unless that is an
intentional deployment decision.
