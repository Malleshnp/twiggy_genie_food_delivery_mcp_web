from alembic import op

revision = "20261224_01"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE menu_items
        ALTER COLUMN price TYPE NUMERIC(12,2)
        USING ROUND(price::numeric, 2)
    """)

    op.execute("""
        ALTER TABLE orders
        ALTER COLUMN subtotal TYPE NUMERIC(12,2)
        USING ROUND(subtotal::numeric, 2)
    """)

    op.execute("""
        ALTER TABLE orders
        ALTER COLUMN gst TYPE NUMERIC(12,2)
        USING ROUND(gst::numeric, 2)
    """)

    op.execute("""
        ALTER TABLE orders
        ALTER COLUMN delivery_fee TYPE NUMERIC(12,2)
        USING ROUND(delivery_fee::numeric, 2)
    """)

    op.execute("""
        ALTER TABLE orders
        ALTER COLUMN platform_fee TYPE NUMERIC(12,2)
        USING ROUND(platform_fee::numeric, 2)
    """)

    op.execute("""
        ALTER TABLE orders
        ALTER COLUMN total TYPE NUMERIC(12,2)
        USING ROUND(total::numeric, 2)
    """)

    op.execute("""
        ALTER TABLE order_items
        ALTER COLUMN unit_price TYPE NUMERIC(12,2)
        USING ROUND(unit_price::numeric, 2)
    """)


def downgrade():
    op.execute("""
        ALTER TABLE menu_items
        ALTER COLUMN price TYPE DOUBLE PRECISION
        USING price::double precision
    """)

    for column in (
        "subtotal",
        "gst",
        "delivery_fee",
        "platform_fee",
        "total"
    ):
        op.execute(f"""
            ALTER TABLE orders
            ALTER COLUMN {column} TYPE DOUBLE PRECISION
            USING {column}::double precision
        """)

    op.execute("""
        ALTER TABLE order_items
        ALTER COLUMN unit_price TYPE DOUBLE PRECISION
        USING unit_price::double precision
    """)