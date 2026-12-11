"""两道 WPS 文字题的题干写明标题名称（2.37.1）

题干只说「文档标题」「文章的标题」，学生分不清标题和第一段。改成直接写出标题文字：

- 人工智能教育.docx：「将文档标题字体格式设置为…」→「将文档标题“人工智能教育”字体格式设置为…」
- 孔子对中华文明的贡献：「将文章的标题设置为“标题”样式」→「将文章的标题“孔子对中华文明的贡献”设置为“标题”样式」

只改题干里的这一句，判分规则不变（wps_bank 按题干里的文件名认题，文件名没变）。
已发布的考试读的是题库里的题干，跟着一起变。已经改过的不重复改。

Revision ID: 0037
Revises: 0036
"""

import hashlib
import re

import sqlalchemy as sa
from alembic import op

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None

# (认题的文件名, 原句, 新句)
FIXES = [
    ("人工智能教育.docx", "将文档标题字体格式设置为", "将文档标题“人工智能教育”字体格式设置为"),
    ("孔子对中华文明的贡献", "将文章的标题设置为“标题”样式", "将文章的标题“孔子对中华文明的贡献”设置为“标题”样式"),
]


def _hash(stem: str) -> str:
    """和 app.services.importer.stem_hash 一样（题干去空白后取哈希，查重用）。迁移里不引 app 代码。"""
    return hashlib.sha256(re.sub(r"\s+", "", stem).encode("utf-8")).hexdigest()


def _apply(pairs) -> None:
    conn = op.get_bind()
    q = sa.table("questions", sa.column("id", sa.Integer), sa.column("stem", sa.Text),
                 sa.column("stem_hash", sa.String))
    for key, old, new in pairs:
        rows = conn.execute(sa.select(q.c.id, q.c.stem).where(q.c.stem.contains(key))).fetchall()
        for qid, stem in rows:
            if not stem or old not in stem or new in stem:
                continue
            fixed = stem.replace(old, new)
            h = _hash(fixed)
            # 题库里已经有一道改好的同题（老师手工改过再导入过）：不动这一道，免得撞查重
            if conn.execute(sa.select(q.c.id).where(q.c.stem_hash == h, q.c.id != qid)).first():
                continue
            conn.execute(q.update().where(q.c.id == qid).values(stem=fixed, stem_hash=h))


def upgrade() -> None:
    _apply(FIXES)


def downgrade() -> None:
    _apply([(key, new, old) for key, old, new in FIXES])
