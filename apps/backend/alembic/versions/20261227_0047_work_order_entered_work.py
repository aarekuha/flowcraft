"""Remember the first transfer of an order to work"""

import sqlalchemy as sa

from alembic import op

revision = "20261227_0047"
down_revision = "20261113_0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "work_orders",
        sa.Column(
            "has_entered_work", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )
    # Разделение заказа возможно только после передачи в работу
    op.execute(
        """
        UPDATE work_orders
        SET has_entered_work = TRUE
        WHERE production_stage = 'in_work'
           OR sewing_started_at IS NOT NULL
           OR quality_control_at IS NOT NULL
           OR completed_at IS NOT NULL
           OR part_number IS NOT NULL
        """
    )


def downgrade() -> None:
    with op.batch_alter_table("work_orders") as batch:
        batch.drop_column("has_entered_work")
