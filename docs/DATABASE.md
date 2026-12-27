# Twiggy Genie --- Database Documentation

## 1. Database overview

Twiggy Genie uses **Supabase PostgreSQL** as the primary persistent
store for platform business data. SQLAlchemy models define the
application's database mapping, and Alembic manages schema migrations.

PostGIS is used for geographic data, including delivery-location
information.

> **Accuracy note:** This document records the table names and
> field-level facts confirmed during project inspection. It does not
> invent column lists, foreign-key cardinalities, indexes or constraints
> that have not been verified against the current migration history and
> live schema. Treat the live database and migrations as authoritative.

## 2. Database responsibilities

The database stores:

-   User accounts and role-related information.
-   Restaurant records and menu items.
-   Customer delivery addresses.
-   Shopping carts and cart items.
-   Orders and order line items.
-   Order status history.
-   Payment events.
-   Delivery locations.
-   Authentication and application audit-related records.

## 3. Identified tables

  ------------------------------------------------------------------------
  Table                    Domain                  Purpose
  ------------------------ ----------------------- -----------------------
  `users`                  Identity                User accounts and
                                                   account-related
                                                   information

  `restaurants`            Restaurant              Restaurant profile,
                                                   availability and
                                                   discovery attributes

  `menu_items`             Menu                    Dishes/menu items
                                                   offered by restaurants

  `user_addresses`         Customer                Saved delivery
                                                   addresses

  `carts`                  Cart                    Customer cart records

  `cart_items`             Cart                    Individual items and
                                                   quantities in carts

  `orders`                 Order                   Order-level details and
                                                   totals

  `order_items`            Order                   Items belonging to an
                                                   order

  `order_status_history`   Order                   Historical order-status
                                                   changes

  `payment_events`         Payment                 Payment-related event
                                                   records

  `delivery_locations`     Delivery                Rider/delivery
                                                   geographic location
                                                   data

  `auth_events`            Security                Authentication event
                                                   records

  `intents`                Application             Intent-related
                                                   application data
  ------------------------------------------------------------------------

The database also includes PostGIS infrastructure such as
`spatial_ref_sys`.

## 4. Domain relationship overview

The following is a **conceptual domain map**, not a generated
foreign-key diagram. Confirm exact foreign keys and optionality from the
current SQLAlchemy models and Alembic migrations before using it as a
physical schema diagram.

``` mermaid
erDiagram
    USERS ||--o{ USER_ADDRESSES : saves
    USERS ||--o{ CARTS : owns
    RESTAURANTS ||--o{ MENU_ITEMS : offers
    CARTS ||--o{ CART_ITEMS : contains
    MENU_ITEMS ||--o{ CART_ITEMS : selected_as
    USERS ||--o{ ORDERS : places
    RESTAURANTS ||--o{ ORDERS : receives
    ORDERS ||--o{ ORDER_ITEMS : contains
    MENU_ITEMS ||--o{ ORDER_ITEMS : ordered_as
    ORDERS ||--o{ ORDER_STATUS_HISTORY : records
    ORDERS ||--o{ PAYMENT_EVENTS : has
    USERS ||--o{ DELIVERY_LOCATIONS : associated_with
```

**Important:** The diagram expresses the business concepts and likely
relationship directions. It does not assert that every relationship is
implemented with exactly these foreign keys, or that every relationship
is mandatory. Validate against `app/models.py` and the live schema.

## 5. Important model facts confirmed during inspection

The project model/database comparison previously reported:

``` text
Missing: []
Extra: []
```

This indicated that the compared application model tables and database
tables were aligned at the time of that check.

Previously confirmed restaurant attributes include:

-   `code`
-   `rating`
-   `rating_count`
-   `prep_time_min`
-   `latitude`
-   `longitude`

The delivery-location model uses a PostGIS geography point with SRID
4326.

The database has used floating-point storage for some monetary fields in
the existing schema. Before changing money types, plan a migration and
review rounding behavior. For new financial calculations,
fixed-precision decimal/numeric storage is generally preferable to
binary floating point.

## 6. Data ownership rules

-   A customer may access only their own addresses, cart and orders.
-   Restaurant owners must be restricted to restaurants they are
    authorized to manage.
-   Delivery partners must be restricted to assigned or otherwise
    authorized delivery work.
-   Backend services must enforce these rules; hiding UI elements is not
    authorization.
-   MCP tools must use the authenticated customer's backend identity and
    must not accept a client-supplied user ID as proof of ownership.

## 7. Migrations and schema changes

Alembic is the schema migration mechanism.

Useful commands from the backend directory:

``` powershell
# Show current migration revision
.\.venv\Scripts\alembic.exe current

# Show migration history
.\.venv\Scripts\alembic.exe history

# Show the latest migration revision
.\.venv\Scripts\alembic.exe heads

# Generate a migration after reviewing model changes
.\.venv\Scripts\alembic.exe revision --autogenerate -m "describe schema change"

# Review the generated migration before applying it
# Then apply approved migrations
.\.venv\Scripts\alembic.exe upgrade head
```

Never apply an autogenerated migration without reviewing its operations.
Pay particular attention to destructive column/table changes, data
conversions, indexes, constraints and PostGIS types.

## 8. Safe database inspection

Use read-only inspection first. Do not reset the database, drop tables
or truncate business data to solve application bugs.

Examples of useful checks:

``` sql
-- List application tables in the public schema
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
ORDER BY table_name;

-- Inspect columns for a known table
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'restaurants'
ORDER BY ordinal_position;
```

## 9. MCP operational storage versus business storage

The MCP server has its own operational persistence for MCP-specific
records, such as:

-   OAuth grants and authorization state.
-   MCP audit records.
-   One-time order confirmation snapshots/tokens.

This MCP storage must not become a second business database. Customers,
restaurants, menu items, carts, orders and payment records remain in the
backend's PostgreSQL database.

## 10. Recommended future database documentation

For a fully generated physical schema reference, add:

-   Exact column names and PostgreSQL types for every table.
-   Primary keys and foreign keys.
-   Unique and check constraints.
-   Indexes and query patterns.
-   Nullable versus required fields.
-   Enum definitions.
-   Cascade/delete behavior.
-   PostGIS geometry/geography SRIDs.
-   Migration revision that introduced each object.

Generate these from the current live schema and migration files rather
than maintaining guessed details by hand.
