"""v2 界面（2.35.0）：登录记录、初始密码标记、考试开考 / 截止时间

- users.last_login_at、students.last_login_at：最近一次登录成功的时间
- students.pwd_initial：还在用初始密码（空 = 还没核对，后台线程补）
- login_logs：每次登录记一条
- exams.open_at / close_at：开考、截止时间，空 = 不限

Revision ID: 0035
Revises: 0034
"""

import sqlalchemy as sa
from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as t:
        t.add_column(sa.Column("last_login_at", sa.DateTime(), nullable=True))
    with op.batch_alter_table("students") as t:
        t.add_column(sa.Column("last_login_at", sa.DateTime(), nullable=True))
        t.add_column(sa.Column("pwd_initial", sa.Boolean(), nullable=True))
        t.create_index("ix_students_last_login_at", ["last_login_at"])
    with op.batch_alter_table("exams") as t:
        t.add_column(sa.Column("open_at", sa.DateTime(), nullable=True))
        t.add_column(sa.Column("close_at", sa.DateTime(), nullable=True))
    op.create_table(
        "login_logs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("ip", sa.String(64), server_default="", nullable=False),
        sa.Column("agent", sa.String(255), server_default="", nullable=False),
        sa.Column("ok", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.create_index("ix_login_logs_who", "login_logs", ["kind", "user_id", "at"])


def downgrade() -> None:
    op.drop_index("ix_login_logs_who", table_name="login_logs")
    op.drop_table("login_logs")
    with op.batch_alter_table("exams") as t:
        t.drop_column("close_at")
        t.drop_column("open_at")
    with op.batch_alter_table("students") as t:
        t.drop_index("ix_students_last_login_at")
        t.drop_column("pwd_initial")
        t.drop_column("last_login_at")
    with op.batch_alter_table("users") as t:
        t.drop_column("last_login_at")
