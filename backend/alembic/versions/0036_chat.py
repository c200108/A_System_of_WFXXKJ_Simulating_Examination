"""实时通讯（2.36.0）：教师之间的私聊、群聊、只读频道、文件

- users.avatar、users.bio：头像、个人简介
- chat_conversations / chat_members / chat_messages / chat_hidden：会话、成员、消息、「只对自己删除」
- chat_blobs / chat_uploads：按内容去重的文件、分片上传进度
- chat_events：实时推送的事件流水（几个工作进程之间互通）

Revision ID: 0036
Revises: 0035
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import LONGTEXT

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None

LONG = sa.Text().with_variant(LONGTEXT, "mysql")


def upgrade() -> None:
    with op.batch_alter_table("users") as t:
        t.add_column(sa.Column("avatar", sa.String(128), server_default="", nullable=False))
        t.add_column(sa.Column("bio", sa.String(255), server_default="", nullable=False))

    op.create_table(
        "chat_conversations",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("direct_key", sa.String(32), nullable=True, unique=True),
        sa.Column("last_msg_id", sa.Integer(), server_default="0", nullable=False),
        sa.Column("last_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_chat_conversations_last_at", "chat_conversations", ["last_at"])

    op.create_table(
        "chat_members",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("conv_id", sa.Integer(), sa.ForeignKey("chat_conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("role", sa.String(8), nullable=False),
        sa.Column("pinned", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("muted", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("last_read_id", sa.Integer(), server_default="0", nullable=False),
        sa.Column("joined_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("conv_id", "user_id", name="uq_chat_member"),
    )
    op.create_index("ix_chat_members_conv_id", "chat_members", ["conv_id"])
    op.create_index("ix_chat_members_user_id", "chat_members", ["user_id"])

    op.create_table(
        "chat_blobs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("sha256", sa.String(64), nullable=False, unique=True),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("uploader_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_chat_blobs_uploader_id", "chat_blobs", ["uploader_id"])
    op.create_index("ix_chat_blobs_created_at", "chat_blobs", ["created_at"])

    op.create_table(
        "chat_messages",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("conv_id", sa.Integer(), sa.ForeignKey("chat_conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("sender_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("content", LONG, nullable=False),
        sa.Column("blob_id", sa.Integer(), sa.ForeignKey("chat_blobs.id", ondelete="SET NULL"), nullable=True),
        sa.Column("file_name", sa.String(255), nullable=False),
        sa.Column("reply_to_id", sa.Integer(), nullable=True),
        sa.Column("forward_from", sa.String(64), nullable=False),
        sa.Column("mentions", sa.String(512), nullable=False),
        sa.Column("edited_at", sa.DateTime(), nullable=True),
        sa.Column("recalled", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_chat_msg_conv", "chat_messages", ["conv_id", "id"])
    op.create_index("ix_chat_messages_sender_id", "chat_messages", ["sender_id"])
    op.create_index("ix_chat_messages_blob_id", "chat_messages", ["blob_id"])
    op.create_index("ix_chat_messages_created_at", "chat_messages", ["created_at"])

    op.create_table(
        "chat_hidden",
        sa.Column("message_id", sa.Integer(), sa.ForeignKey("chat_messages.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    )

    op.create_table(
        "chat_uploads",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("chunk_size", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_chat_uploads_user_id", "chat_uploads", ["user_id"])
    op.create_index("ix_chat_uploads_sha256", "chat_uploads", ["sha256"])

    op.create_table(
        "chat_events",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("conv_id", sa.Integer(), nullable=True),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("type", sa.String(16), nullable=False),
        sa.Column("payload", LONG, nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_chat_events_created_at", "chat_events", ["created_at"])


def downgrade() -> None:
    for name in ("chat_events", "chat_uploads", "chat_hidden", "chat_messages", "chat_blobs",
                 "chat_members", "chat_conversations"):
        op.drop_table(name)
    with op.batch_alter_table("users") as t:
        t.drop_column("bio")
        t.drop_column("avatar")
