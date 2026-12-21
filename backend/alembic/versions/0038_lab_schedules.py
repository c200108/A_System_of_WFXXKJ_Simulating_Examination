"""工作台「机房使用表」（2.37.5）

- lab_schedules：老师自己建的机房使用表，周一至周五 × 节次，一行一节课（rows JSON）；
  share 为空只有自己、view 其他老师可看、edit 其他老师可改

Revision ID: 0038
Revises: 0037
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import LONGTEXT

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None

LONG = sa.Text().with_variant(LONGTEXT, "mysql")


def upgrade() -> None:
    op.create_table(
        "lab_schedules",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column("note", sa.String(255), server_default="", nullable=False),
        sa.Column("rows", LONG, nullable=False),
        sa.Column("share", sa.String(8), server_default="", nullable=False),
        sa.Column("updated_by_name", sa.String(64), server_default="", nullable=False),
        sa.Column("sort_order", sa.Integer(), server_default="0", nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_lab_schedules_owner_id", "lab_schedules", ["owner_id"])


def downgrade() -> None:
    op.drop_index("ix_lab_schedules_owner_id", table_name="lab_schedules")
    op.drop_table("lab_schedules")
