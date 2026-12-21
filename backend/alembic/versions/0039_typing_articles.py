"""打字练习篇目（2.38.0）

- typing_texts：title（篇名）、author（作者 / 朝代）、origin（底本出处）。有标题的是整篇文章，学生可点名练。
- typing_sessions、typing_records：article，记下这次练的是哪一篇（随机拼段为空）。

篇目内容在服务启动时导入（app/services/typing_articles.json，见 seed_typing_articles），不放迁移里。

Revision ID: 0039
Revises: 0038
"""

import sqlalchemy as sa
from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None

COLS = {
    "typing_texts": [("title", 64), ("author", 128), ("origin", 512)],
    "typing_sessions": [("article", 64)],
    "typing_records": [("article", 64)],
}


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    for table, cols in COLS.items():
        have = {c["name"] for c in insp.get_columns(table)}
        for name, size in cols:
            if name not in have:
                with op.batch_alter_table(table) as t:
                    t.add_column(sa.Column(name, sa.String(size), nullable=False, server_default=""))


def downgrade() -> None:
    for table, cols in COLS.items():
        with op.batch_alter_table(table) as t:
            for name, _ in cols:
                t.drop_column(name)
