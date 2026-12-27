from alembic import op
import sqlalchemy as sa

revision = "20261227_02"
down_revision = "20261224_01"
branch_labels = None
depends_on = None


def upgrade():
    # Coordinates saved with a customer's address
    op.add_column(
        "user_addresses",
        sa.Column("latitude", sa.Float(), nullable=True)
    )
    op.add_column(
        "user_addresses",
        sa.Column("longitude", sa.Float(), nullable=True)
    )

    # Destination snapshot saved with each order
    op.add_column(
        "orders",
        sa.Column("delivery_latitude", sa.Float(), nullable=True)
    )
    op.add_column(
        "orders",
        sa.Column("delivery_longitude", sa.Float(), nullable=True)
    )


def downgrade():
    op.drop_column("orders", "delivery_longitude")
    op.drop_column("orders", "delivery_latitude")
    op.drop_column("user_addresses", "longitude")
    op.drop_column("user_addresses", "latitude")