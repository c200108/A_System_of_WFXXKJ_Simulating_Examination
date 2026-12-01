"""答卷用时（2.31.1）：学生从开考到交卷用了多少秒

exam_submissions 加 duration_sec（可空）。以前交的答卷没有记录，成绩表上显示「—」。

Revision ID: 0034
Revises: 0033
"""

import sqlalchemy as sa
from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("exam_submissions") as t:
        t.add_column(sa.Column("duration_sec", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("exam_submissions") as t:
        t.drop_column("duration_sec")
