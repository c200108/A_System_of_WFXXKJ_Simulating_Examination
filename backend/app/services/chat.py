"""实时通讯（2.36.0）：教师之间的私聊、群聊、只读频道，可以互传文件。

## 会话与权限

    direct   私聊：两个人，没有群主；同一对人只有一个私聊会话（direct_key = 「小 id:大 id」）
    group    群聊：人人能发；群主、管理员能改群名、邀请、移出成员；成员也能邀请
    channel  只读频道：只有群主、管理员能发（教研组通知），邀请、移出也只有他们能做

    群主（owner）：改群名、解散、设 / 取消管理员、移出任何人
    管理员（admin）：改群名、邀请、移出普通成员、撤回成员的消息
    成员（member）：发消息（频道里不能发）、群聊里邀请

## 实时推送

每做一件需要别人马上看到的事（新消息、编辑、撤回、已读、改群名、进出群），往 chat_events 写一行。
后端几个工作进程各有一个 ChatHub（services/chat_hub.py），每 0.5 秒读一次新事件，
推给连在自己身上的人：网页走 WebSocket（/api/chat/ws），安卓 APP 走长轮询（/api/chat/poll）。
同一个进程里写的事件会立刻叫醒本进程的 Hub，不用等那 0.5 秒。

离线的人什么都不会丢：消息永久存在 chat_messages（除非管理员设了保存期限），重新连上时
前端重新拉会话列表和当前会话的消息就补齐了。

## 文件

聊天里的文件放在云盘目录下的 .wfxx-chat/（老师在云盘里看不到这个目录），没有云盘目录（局域网版）
就放在 uploads/chat-files/。按内容（sha256）只存一份：同一个文件谁再发都是秒传。
占的是第一个上传它的人的云盘空间：云盘用量 = 云盘文件夹 + 自己上传的聊天文件（services/cloud.py 的 usage）。
全站没开云盘（总容量 0）时不限额度，只限单个文件大小。

大文件分片上传：前端先算好 sha256，init 时服务器有这个文件就直接秒传；没有就按 4 MB 一片传，
每片单独存一个文件，断了再 init 会告诉前端哪几片已经收到，只传剩下的。下载由 FileResponse 发，支持 Range（断点续传）。

## 保存期限、清理、回收站

管理员可以设消息、文件的保存天数（0 = 永久，默认永久），后台每小时清一次过期的。
解散群聊、管理员清理聊天文件都先进数据回收站，7 天内能原样还原；文件在回收站过期时才从磁盘删掉。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import threading
import time
from datetime import datetime, timedelta
from typing import Iterable, Optional

import jwt
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import clock
from ..config import settings
from . import chat_media
from ..models import (
    AppMeta,
    ChatBlob,
    ChatConversation,
    ChatEvent,
    ChatHidden,
    ChatMember,
    ChatMessage,
    ChatUpload,
    CloudAccount,
    RecycleItem,
    User,
)

log = logging.getLogger("chat")

KINDS = ("direct", "group", "channel")
ROLES = ("owner", "admin", "member")
KIND_NAMES = {"direct": "私聊", "group": "群聊", "channel": "频道"}

TEXT_MAX = 5000
NAME_MAX = 64
MAX_MEMBERS = 500
RECALL_SECONDS = 120                     # 自己发的消息 2 分钟内能撤回；群主、管理员随时能撤回成员的
CHUNK = 4 * 1024 * 1024                  # 分片大小
FILE_MAX = 4 * 1024 * 1024 * 1024        # 单个文件最大 4 GB
LINK_TTL = 3600                          # 下载链接有效期
BLOB_TOKEN_TTL = 24 * 3600               # 上传完拿到的「这个文件可以发」凭证
EVENT_KEEP = timedelta(days=1)
UPLOAD_KEEP = timedelta(days=3)
THUMB_PX = 360

IMAGE_EXTS = {"jpg", "jpeg", "png", "gif", "bmp", "webp"}
TYPE_EXTS = {
    "image": IMAGE_EXTS,
    "doc": {"doc", "docx", "wps", "odt", "rtf", "txt", "md"},
    "sheet": {"xls", "xlsx", "et", "csv", "ods"},
    "slide": {"ppt", "pptx", "dps", "odp"},
    "pdf": {"pdf"},
    "zip": {"zip", "rar", "7z", "tar", "gz"},
    "media": set(chat_media.ALL_EXTS),
}
TYPE_NAMES = {"image": "图片", "doc": "文档", "sheet": "表格", "slide": "演示", "pdf": "PDF",
              "zip": "压缩包", "media": "音视频", "other": "其他"}


class ChatError(Exception):
    def __init__(self, msg: str, status: int = 400):
        super().__init__(msg)
        self.status = status


# ================================================================ 小工具
def ext_of(name: str) -> str:
    name = (name or "").rsplit("/", 1)[-1]
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def type_of(name: str) -> str:
    ext = ext_of(name)
    for k, exts in TYPE_EXTS.items():
        if ext in exts:
            return k
    return "other"


def clean_name(name: str) -> str:
    """文件名只留最后一段，去掉控制字符和路径符号。"""
    name = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r'[\x00-\x1f<>:"|?*]', "_", name).strip().strip(".")
    return (name or "未命名文件")[:255]


def display(user: Optional[User]) -> str:
    if user is None:
        return "已删除的账号"
    return user.name or user.username


def iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat(timespec="seconds") if dt else None


def parse_mentions(raw: str) -> list[int]:
    return [int(x) for x in (raw or "").split(",") if x.strip().isdigit()]


def _meta(db: Session, key: str, default: str = "") -> str:
    row = db.get(AppMeta, key)
    return row.value if row else default


def _set_meta(db: Session, key: str, value: str) -> None:
    row = db.get(AppMeta, key)
    if row:
        row.value = value
    else:
        db.add(AppMeta(key=key, value=value))


# ================================================================ 设置（管理员）
def get_settings(db: Session) -> dict:
    def num(key):
        v = _meta(db, key, "0")
        return int(v) if v.isdigit() else 0

    return {"msg_keep_days": num("chat_msg_keep_days"), "file_keep_days": num("chat_file_keep_days")}


def save_settings(db: Session, msg_keep_days: int, file_keep_days: int) -> dict:
    for key, v in (("chat_msg_keep_days", msg_keep_days), ("chat_file_keep_days", file_keep_days)):
        if v < 0 or v > 36500:
            raise ChatError("保存天数填 0（永久）到 36500 之间的整数")
        _set_meta(db, key, str(int(v)))
    db.commit()
    return get_settings(db)


# ================================================================ 存储位置
def store_dir() -> str:
    """聊天文件放哪：有云盘目录就放它下面的 .wfxx-chat（占云盘那块盘），否则放 uploads/chat-files。"""
    cloud_root = settings.cloud_storage_dir
    if cloud_root and os.path.isdir(cloud_root):
        return os.path.join(cloud_root, ".wfxx-chat")
    return os.path.join(settings.upload_dir, "chat-files")


def blob_path(sha: str) -> str:
    return os.path.join(store_dir(), sha[:2], sha)


def thumb_path(sha: str) -> str:
    return os.path.join(store_dir(), ".thumbs", sha + ".jpg")


def upload_dir_of(upload_id: str) -> str:
    return os.path.join(store_dir(), ".uploads", upload_id)


def avatar_dir() -> str:
    return os.path.join(settings.upload_dir, "avatars")


def chat_bytes(db: Session, user_id: int) -> int:
    """这位老师上传的聊天文件一共多大（算进他的云盘用量）。"""
    return int(db.scalar(select(func.coalesce(func.sum(ChatBlob.size), 0))
                         .where(ChatBlob.uploader_id == user_id)) or 0)


def check_quota(db: Session, user: User, size: int) -> None:
    """发这个文件够不够空间。全站没开云盘（总容量 0）就不限。"""
    from . import cloud

    if size > FILE_MAX:
        raise ChatError(f"单个文件不能超过 {FILE_MAX // 1024 // 1024 // 1024} GB")
    total = cloud.total_mb(db)
    if total <= 0:
        return
    acc = db.get(CloudAccount, user.id)
    if acc is None or acc.quota_mb <= 0:
        raise ChatError("聊天文件占个人云盘空间，你还没有分配云盘空间，请联系管理员在「账号」页分配")
    used = cloud.usage(db, acc)
    if used + size > acc.quota_mb * cloud.MB:
        left = max(0, acc.quota_mb * cloud.MB - used)
        raise ChatError(f"个人云盘空间不够：还剩 {left / cloud.MB:.1f} MB，这个文件 {size / cloud.MB:.1f} MB。"
                        "可以先在云盘里删掉一些文件")
    everyone = sum(a.used_bytes for a in db.scalars(select(CloudAccount)))
    if everyone + size > total * cloud.MB:
        raise ChatError("全校云盘总容量已满，请联系管理员")


# ================================================================ 签名链接
def _secret() -> str:
    return "wfxx-chat:" + settings.jwt_secret


def sign(data: dict, ttl: int) -> str:
    return jwt.encode({**data, "exp": int(time.time()) + ttl}, _secret(), algorithm="HS256")


def unsign(token: str, kind: str) -> Optional[dict]:
    try:
        data = jwt.decode(token or "", _secret(), algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    return data if data.get("k") == kind else None


# ================================================================ 事件
_wake = []          # ChatHub 在启动时登记一个「叫醒我」的回调


def on_event(cb) -> None:
    _wake.append(cb)


def emit(db: Session, type_: str, payload: dict, *, conv_id: int | None = None,
         user_id: int | None = None) -> None:
    """记一条要推送的事件。和业务改动同一个事务提交；提交后调 kick() 叫醒本进程的推送。"""
    db.add(ChatEvent(conv_id=conv_id, user_id=user_id, type=type_,
                     payload=json.dumps(payload, ensure_ascii=False)))


def kick() -> None:
    for cb in list(_wake):
        try:
            cb()
        except Exception:                  # noqa: BLE001
            pass


# ================================================================ 会话与成员
def member(db: Session, conv_id: int, user_id: int) -> Optional[ChatMember]:
    return db.scalar(select(ChatMember).where(ChatMember.conv_id == conv_id, ChatMember.user_id == user_id))


def need_member(db: Session, conv_id: int, user: User) -> tuple[ChatConversation, ChatMember]:
    conv = db.get(ChatConversation, conv_id)
    m = member(db, conv_id, user.id) if conv else None
    if conv is None or m is None:
        raise ChatError("会话不存在，或者你已经不在这个会话里了", 404)
    return conv, m


def members_of(db: Session, conv_id: int) -> list[ChatMember]:
    return list(db.scalars(select(ChatMember).where(ChatMember.conv_id == conv_id).order_by(ChatMember.id)))


def _users(db: Session, ids: Iterable[int]) -> dict[int, User]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))}


def user_brief(u: Optional[User]) -> dict:
    if u is None:
        return {"id": None, "name": "已删除的账号", "avatar": "", "username": ""}
    return {"id": u.id, "name": display(u), "username": u.username, "avatar": u.avatar or ""}


def contact_out(u: User) -> dict:
    return {**user_brief(u), "role": u.role, "bio": u.bio or "", "grade_class": u.grade_class or "",
            "contact": u.contact or "", "active": bool(u.is_active)}


def _active_teachers(db: Session, ids: Iterable[int]) -> list[User]:
    ids = sorted({int(i) for i in ids})
    if not ids:
        return []
    got = list(db.scalars(select(User).where(User.id.in_(ids), User.is_active.is_(True))))
    if len(got) != len(ids):
        raise ChatError("选的人里有不存在或已停用的账号")
    return got


def conv_title(conv: ChatConversation, me_id: int, users: dict[int, User], mems: list[ChatMember]) -> str:
    if conv.kind != "direct":
        return conv.name
    other = next((m.user_id for m in mems if m.user_id != me_id), me_id)
    return display(users.get(other))


def _system(db: Session, conv: ChatConversation, text: str, actor: Optional[User] = None) -> ChatMessage:
    msg = ChatMessage(conv_id=conv.id, sender_id=actor.id if actor else None, kind="system", content=text)
    db.add(msg)
    db.flush()
    conv.last_msg_id = msg.id
    conv.last_at = msg.created_at or clock.now()
    return msg


def create_group(db: Session, user: User, kind: str, name: str, member_ids: list[int]) -> ChatConversation:
    if kind not in ("group", "channel"):
        raise ChatError("会话类型只能是群聊或频道")
    name = (name or "").strip()
    if not name:
        raise ChatError("请填写名称")
    if len(name) > NAME_MAX:
        raise ChatError(f"名称不能超过 {NAME_MAX} 个字")
    others = [u for u in _active_teachers(db, member_ids) if u.id != user.id]
    if len(others) + 1 > MAX_MEMBERS:
        raise ChatError(f"一个会话最多 {MAX_MEMBERS} 人")
    conv = ChatConversation(kind=kind, name=name, owner_id=user.id, last_at=clock.now())
    db.add(conv)
    db.flush()
    db.add(ChatMember(conv_id=conv.id, user_id=user.id, role="owner", last_read_id=0))
    for u in others:
        db.add(ChatMember(conv_id=conv.id, user_id=u.id, role="member"))
    db.flush()
    msg = _system(db, conv, f"{display(user)} 创建了{KIND_NAMES[kind]}「{name}」", user)
    for m in members_of(db, conv.id):
        if m.user_id == user.id:
            m.last_read_id = msg.id
    emit(db, "conv", {"conv_id": conv.id, "what": "create"}, conv_id=conv.id)
    emit(db, "msg", message_out(db, msg), conv_id=conv.id)
    db.commit()
    kick()
    return conv


def open_direct(db: Session, user: User, other_id: int) -> ChatConversation:
    if other_id == user.id:
        raise ChatError("不能和自己私聊")
    other = _active_teachers(db, [other_id])[0]
    a, b = sorted((user.id, other.id))
    key = f"{a}:{b}"
    conv = db.scalar(select(ChatConversation).where(ChatConversation.direct_key == key))
    if conv:
        return conv
    conv = ChatConversation(kind="direct", name="", direct_key=key, last_at=clock.now())
    db.add(conv)
    try:
        db.flush()
    except IntegrityError:                 # 两边同时点开：另一边已经建好了
        db.rollback()
        return db.scalar(select(ChatConversation).where(ChatConversation.direct_key == key))
    db.add(ChatMember(conv_id=conv.id, user_id=user.id, role="member"))
    db.add(ChatMember(conv_id=conv.id, user_id=other.id, role="member"))
    emit(db, "conv", {"conv_id": conv.id, "what": "create"}, conv_id=conv.id)
    db.commit()
    kick()
    return conv


def _need_role(m: ChatMember, roles: tuple, what: str) -> None:
    if m.role not in roles:
        raise ChatError(f"只有{'群主' if roles == ('owner',) else '群主和管理员'}能{what}", 403)


def rename(db: Session, user: User, conv_id: int, name: str) -> None:
    conv, m = need_member(db, conv_id, user)
    if conv.kind == "direct":
        raise ChatError("私聊不能改名")
    _need_role(m, ("owner", "admin"), "改名称")
    name = (name or "").strip()
    if not name or len(name) > NAME_MAX:
        raise ChatError(f"名称 1～{NAME_MAX} 个字")
    if name == conv.name:
        return
    conv.name = name
    msg = _system(db, conv, f"{display(user)} 把名称改成了「{name}」", user)
    emit(db, "conv", {"conv_id": conv.id, "what": "rename"}, conv_id=conv.id)
    emit(db, "msg", message_out(db, msg), conv_id=conv.id)
    db.commit()
    kick()


def invite(db: Session, user: User, conv_id: int, ids: list[int]) -> int:
    conv, m = need_member(db, conv_id, user)
    if conv.kind == "direct":
        raise ChatError("私聊不能拉人，可以新建一个群聊")
    if conv.kind == "channel":
        _need_role(m, ("owner", "admin"), "邀请成员")
    have = {x.user_id for x in members_of(db, conv.id)}
    new = [u for u in _active_teachers(db, ids) if u.id not in have]
    if not new:
        return 0
    if len(have) + len(new) > MAX_MEMBERS:
        raise ChatError(f"一个会话最多 {MAX_MEMBERS} 人")
    for u in new:
        db.add(ChatMember(conv_id=conv.id, user_id=u.id, role="member", last_read_id=conv.last_msg_id))
    db.flush()
    names = "、".join(display(u) for u in new[:10]) + (f" 等 {len(new)} 人" if len(new) > 10 else "")
    msg = _system(db, conv, f"{display(user)} 邀请 {names} 加入", user)
    emit(db, "conv", {"conv_id": conv.id, "what": "members"}, conv_id=conv.id)
    emit(db, "msg", message_out(db, msg), conv_id=conv.id)
    db.commit()
    kick()
    return len(new)


def remove_member(db: Session, user: User, conv_id: int, uid: int) -> None:
    conv, m = need_member(db, conv_id, user)
    if conv.kind == "direct":
        raise ChatError("私聊不能移出成员")
    target = member(db, conv.id, uid)
    if target is None:
        raise ChatError("这个人已经不在会话里了", 404)
    if uid == user.id:
        raise ChatError("不能移出自己")
    if target.role == "owner":
        raise ChatError("不能移出群主", 403)
    if m.role == "owner" or (m.role == "admin" and target.role == "member"):
        pass
    else:
        raise ChatError("只有群主能移出管理员，群主和管理员能移出成员", 403)
    who = db.get(User, uid)
    db.delete(target)
    db.flush()
    msg = _system(db, conv, f"{display(user)} 把 {display(who)} 移出了{KIND_NAMES[conv.kind]}", user)
    emit(db, "conv", {"conv_id": conv.id, "what": "members"}, conv_id=conv.id)
    emit(db, "conv", {"conv_id": conv.id, "what": "gone"}, user_id=uid)
    emit(db, "msg", message_out(db, msg), conv_id=conv.id)
    db.commit()
    kick()


def set_role(db: Session, user: User, conv_id: int, uid: int, role: str) -> None:
    conv, m = need_member(db, conv_id, user)
    if conv.kind == "direct":
        raise ChatError("私聊没有管理员")
    _need_role(m, ("owner",), "设置管理员")
    if role not in ("admin", "member"):
        raise ChatError("角色只能是管理员或成员")
    target = member(db, conv.id, uid)
    if target is None or target.role == "owner":
        raise ChatError("这个人不在会话里，或者是群主")
    if target.role == role:
        return
    target.role = role
    who = db.get(User, uid)
    text = f"{display(user)} 把 {display(who)} " + ("设为管理员" if role == "admin" else "取消了管理员")
    msg = _system(db, conv, text, user)
    emit(db, "conv", {"conv_id": conv.id, "what": "members"}, conv_id=conv.id)
    emit(db, "msg", message_out(db, msg), conv_id=conv.id)
    db.commit()
    kick()


def dissolve(db: Session, user: User, conv_id: int) -> None:
    """解散：先拍进回收站（连同成员、消息），7 天内管理员能还原。文件本身不动。"""
    from . import recycle

    conv, m = need_member(db, conv_id, user)
    if conv.kind == "direct":
        raise ChatError("私聊不能解散")
    _need_role(m, ("owner",), "解散")
    ids = [x.user_id for x in members_of(db, conv.id)]
    recycle.trash(db, user, "chat_conv", f"{KIND_NAMES[conv.kind]}：{conv.name}", ChatConversation, [conv.id],
                  detail=f"{len(ids)} 人")
    db.execute(delete(ChatConversation).where(ChatConversation.id == conv.id))
    for uid in ids:
        emit(db, "conv", {"conv_id": conv_id, "what": "gone", "dissolved": True}, user_id=uid)
    db.commit()
    kick()


def set_mine(db: Session, user: User, conv_id: int, pinned: Optional[bool], muted: Optional[bool]) -> dict:
    _conv, m = need_member(db, conv_id, user)
    if pinned is not None:
        m.pinned = bool(pinned)
    if muted is not None:
        m.muted = bool(muted)
    emit(db, "me", {"conv_id": conv_id, "pinned": m.pinned, "muted": m.muted}, user_id=user.id)
    db.commit()
    kick()
    return {"pinned": m.pinned, "muted": m.muted}


def mark_read(db: Session, user: User, conv_id: int, last_id: int) -> int:
    conv, m = need_member(db, conv_id, user)
    last_id = min(int(last_id or 0), conv.last_msg_id)
    if last_id <= m.last_read_id:
        return m.last_read_id
    m.last_read_id = last_id
    emit(db, "read", {"conv_id": conv_id, "user_id": user.id, "last_read_id": last_id}, conv_id=conv_id)
    db.commit()
    kick()
    return last_id


# ================================================================ 会话列表
def conv_list(db: Session, user: User) -> list[dict]:
    mine = list(db.scalars(select(ChatMember).where(ChatMember.user_id == user.id)))
    if not mine:
        return []
    by_conv = {m.conv_id: m for m in mine}
    convs = list(db.scalars(select(ChatConversation).where(ChatConversation.id.in_(list(by_conv)))))
    # 未读数、有没有人 @ 我：一条 SQL 按会话分组算
    hidden = select(ChatHidden.message_id).where(ChatHidden.user_id == user.id)
    base = (select(ChatMessage.conv_id, func.count(ChatMessage.id))
            .join(ChatMember, (ChatMember.conv_id == ChatMessage.conv_id) & (ChatMember.user_id == user.id))
            .where(ChatMessage.id > ChatMember.last_read_id, ChatMessage.kind != "system",
                   or_(ChatMessage.sender_id.is_(None), ChatMessage.sender_id != user.id),
                   ChatMessage.recalled.is_(False), ChatMessage.id.notin_(hidden))
            .group_by(ChatMessage.conv_id))
    unread = dict(db.execute(base).all())
    at_me = dict(db.execute(base.where(ChatMessage.mentions.like(f"%,{user.id},%"))).all())
    last_ids = [c.last_msg_id for c in convs if c.last_msg_id]
    lasts = {m.id: m for m in db.scalars(select(ChatMessage).where(ChatMessage.id.in_(last_ids)))} if last_ids else {}
    # 私聊对方是谁
    direct_ids = [c.id for c in convs if c.kind == "direct"]
    pairs = list(db.scalars(select(ChatMember).where(ChatMember.conv_id.in_(direct_ids)))) if direct_ids else []
    counts = dict(db.execute(select(ChatMember.conv_id, func.count(ChatMember.id))
                             .where(ChatMember.conv_id.in_(list(by_conv))).group_by(ChatMember.conv_id)).all())
    users = _users(db, [p.user_id for p in pairs] + [m.sender_id for m in lasts.values()])
    out = []
    for c in convs:
        m = by_conv[c.id]
        peer = None
        if c.kind == "direct":
            other = next((p.user_id for p in pairs if p.conv_id == c.id and p.user_id != user.id), None)
            peer = user_brief(users.get(other)) if other else None
        last = lasts.get(c.last_msg_id)
        out.append({
            "id": c.id, "kind": c.kind,
            "name": (peer or {}).get("name", "") if c.kind == "direct" else c.name,
            "peer": peer, "role": m.role, "pinned": m.pinned, "muted": m.muted,
            "last_read_id": m.last_read_id, "unread": int(unread.get(c.id, 0)), "at_me": bool(at_me.get(c.id)),
            "members": int(counts.get(c.id, 0)),
            "last": _preview(last, users) if last else None,
            "last_at": iso(c.last_at), "last_msg_id": c.last_msg_id,
        })
    out.sort(key=lambda x: (not x["pinned"], -(x["last_msg_id"] or 0), -x["id"]))
    return out


def _preview(msg: ChatMessage, users: dict[int, User]) -> dict:
    who = display(users.get(msg.sender_id)) if msg.sender_id else ""
    if msg.recalled:
        text = f"{who} 撤回了一条消息"
    elif msg.kind == "image":
        text = "[图片]"
    elif msg.kind == "file":
        text = f"[文件] {msg.file_name}"
    else:
        text = (msg.content or "").replace("\n", " ")[:80]
    return {"id": msg.id, "kind": msg.kind, "sender_id": msg.sender_id, "sender_name": who, "text": text,
            "at": iso(msg.created_at)}


def conv_detail(db: Session, user: User, conv_id: int) -> dict:
    conv, m = need_member(db, conv_id, user)
    mems = members_of(db, conv.id)
    users = _users(db, [x.user_id for x in mems])
    order = {"owner": 0, "admin": 1, "member": 2}
    rows = sorted(mems, key=lambda x: (order.get(x.role, 3), x.id))
    return {
        "id": conv.id, "kind": conv.kind, "name": conv_title(conv, user.id, users, mems),
        "role": m.role, "pinned": m.pinned, "muted": m.muted, "last_read_id": m.last_read_id,
        "owner_id": conv.owner_id, "created_at": iso(conv.created_at), "last_msg_id": conv.last_msg_id,
        "can_send": conv.kind != "channel" or m.role in ("owner", "admin"),
        "members": [{**user_brief(users.get(x.user_id)), "id": x.user_id, "role": x.role,
                     "last_read_id": x.last_read_id, "bio": (users.get(x.user_id).bio if users.get(x.user_id) else "")}
                    for x in rows],
    }


# ================================================================ 消息
def message_out(db: Session, msg: ChatMessage, users: dict[int, User] | None = None,
                blobs: dict[int, ChatBlob] | None = None, replies: dict[int, ChatMessage] | None = None) -> dict:
    users = users if users is not None else _users(db, [msg.sender_id])
    sender = users.get(msg.sender_id) if msg.sender_id else None
    out = {
        "id": msg.id, "conv_id": msg.conv_id, "kind": msg.kind,
        "sender": user_brief(sender) if msg.sender_id else None,
        "content": "" if msg.recalled else msg.content,
        "forward_from": msg.forward_from, "mentions": parse_mentions(msg.mentions),
        "edited": msg.edited_at is not None, "recalled": msg.recalled,
        "created_at": iso(msg.created_at), "file": None, "reply": None,
    }
    if msg.kind in ("image", "file") and not msg.recalled:
        blob = (blobs or {}).get(msg.blob_id) if blobs is not None else (db.get(ChatBlob, msg.blob_id) if msg.blob_id else None)
        out["file"] = {"name": msg.file_name, "ext": ext_of(msg.file_name), "type": type_of(msg.file_name),
                       "size": blob.size if blob else 0, "expired": blob is None}
    if msg.reply_to_id and not msg.recalled:
        r = (replies or {}).get(msg.reply_to_id) if replies is not None else db.get(ChatMessage, msg.reply_to_id)
        if r is not None and r.conv_id == msg.conv_id:
            ru = users.get(r.sender_id) if r.sender_id in users else db.get(User, r.sender_id) if r.sender_id else None
            out["reply"] = {"id": r.id, "sender_name": display(ru) if r.sender_id else "",
                            "text": _preview(r, {r.sender_id: ru} if ru else {})["text"]}
        else:
            out["reply"] = {"id": msg.reply_to_id, "sender_name": "", "text": "原消息已删除"}
    return out


def messages_out(db: Session, msgs: list[ChatMessage]) -> list[dict]:
    reply_ids = [m.reply_to_id for m in msgs if m.reply_to_id]
    replies = {r.id: r for r in db.scalars(select(ChatMessage).where(ChatMessage.id.in_(reply_ids)))} if reply_ids else {}
    users = _users(db, [m.sender_id for m in msgs] + [r.sender_id for r in replies.values()])
    blob_ids = [m.blob_id for m in msgs if m.blob_id]
    blobs = {b.id: b for b in db.scalars(select(ChatBlob).where(ChatBlob.id.in_(blob_ids)))} if blob_ids else {}
    return [message_out(db, m, users, blobs, replies) for m in msgs]


def list_messages(db: Session, user: User, conv_id: int, before: int = 0, after: int = 0,
                  around: int = 0, limit: int = 50) -> dict:
    need_member(db, conv_id, user)
    limit = max(1, min(int(limit or 50), 200))
    hidden = select(ChatHidden.message_id).where(ChatHidden.user_id == user.id)
    q = select(ChatMessage).where(ChatMessage.conv_id == conv_id, ChatMessage.id.notin_(hidden))
    if around:
        older = list(db.scalars(q.where(ChatMessage.id <= around).order_by(ChatMessage.id.desc()).limit(limit // 2 + 1)))
        newer = list(db.scalars(q.where(ChatMessage.id > around).order_by(ChatMessage.id).limit(limit // 2)))
        rows = list(reversed(older)) + newer
        return {"items": messages_out(db, rows), "has_more": len(older) > limit // 2,
                "has_newer": len(newer) >= limit // 2}
    if after:
        rows = list(db.scalars(q.where(ChatMessage.id > after).order_by(ChatMessage.id).limit(limit + 1)))
        more = len(rows) > limit
        return {"items": messages_out(db, rows[:limit]), "has_more": False, "has_newer": more}
    if before:
        q = q.where(ChatMessage.id < before)
    rows = list(db.scalars(q.order_by(ChatMessage.id.desc()).limit(limit + 1)))
    more = len(rows) > limit
    rows = list(reversed(rows[:limit]))
    return {"items": messages_out(db, rows), "has_more": more, "has_newer": False}


def _can_send(conv: ChatConversation, m: ChatMember) -> None:
    if conv.kind == "channel" and m.role not in ("owner", "admin"):
        raise ChatError("这是只读频道，只有群主和管理员能发消息", 403)


def _mentions(db: Session, conv_id: int, ids: Iterable[int]) -> str:
    have = {x.user_id for x in members_of(db, conv_id)}
    ok = sorted({int(i) for i in ids or [] if int(i) in have})
    return ("," + ",".join(str(i) for i in ok) + ",") if ok else ""


def send(db: Session, user: User, conv_id: int, *, kind: str = "text", content: str = "",
         blob_token: str = "", file_name: str = "", reply_to_id: int | None = None,
         mentions: list[int] | None = None) -> dict:
    conv, m = need_member(db, conv_id, user)
    _can_send(conv, m)
    msg = ChatMessage(conv_id=conv.id, sender_id=user.id, kind=kind)
    if kind == "text":
        content = (content or "").rstrip()
        if not content.strip():
            raise ChatError("消息不能为空")
        if len(content) > TEXT_MAX:
            raise ChatError(f"一条消息最多 {TEXT_MAX} 个字")
        msg.content = content
        msg.mentions = _mentions(db, conv.id, mentions or [])
    elif kind in ("image", "file"):
        data = unsign(blob_token, "blob")
        if not data or data.get("u") != user.id:
            raise ChatError("文件凭证无效或已过期，请重新上传")
        blob = db.get(ChatBlob, data["b"])
        if blob is None:
            raise ChatError("文件已经被清理了，请重新上传")
        name = clean_name(file_name or data.get("n") or "")
        if kind == "image" and ext_of(name) not in IMAGE_EXTS:
            kind = "file"
        msg.kind, msg.blob_id, msg.file_name = kind, blob.id, name
    else:
        raise ChatError("不支持的消息类型")
    if reply_to_id:
        r = db.get(ChatMessage, reply_to_id)
        if r is None or r.conv_id != conv.id:
            raise ChatError("要回复的消息不存在")
        msg.reply_to_id = r.id
    db.add(msg)
    db.flush()
    conv.last_msg_id = msg.id
    conv.last_at = msg.created_at or clock.now()
    m.last_read_id = msg.id
    out = message_out(db, msg)
    emit(db, "msg", out, conv_id=conv.id)
    emit(db, "read", {"conv_id": conv.id, "user_id": user.id, "last_read_id": msg.id}, conv_id=conv.id)
    db.commit()
    kick()
    return out


def _own_msg(db: Session, user: User, msg_id: int) -> tuple[ChatMessage, ChatConversation, ChatMember]:
    msg = db.get(ChatMessage, msg_id)
    if msg is None:
        raise ChatError("消息不存在", 404)
    conv, m = need_member(db, msg.conv_id, user)
    return msg, conv, m


def edit(db: Session, user: User, msg_id: int, content: str) -> dict:
    msg, conv, _m = _own_msg(db, user, msg_id)
    if msg.sender_id != user.id or msg.kind != "text":
        raise ChatError("只能编辑自己发的文字消息", 403)
    if msg.recalled:
        raise ChatError("消息已撤回")
    content = (content or "").rstrip()
    if not content.strip() or len(content) > TEXT_MAX:
        raise ChatError(f"消息 1～{TEXT_MAX} 个字")
    if content == msg.content:
        return message_out(db, msg)
    msg.content = content
    msg.edited_at = clock.now()
    out = message_out(db, msg)
    emit(db, "msg_upd", out, conv_id=conv.id)
    db.commit()
    kick()
    return out


def recall(db: Session, user: User, msg_id: int) -> dict:
    msg, conv, m = _own_msg(db, user, msg_id)
    if msg.kind == "system":
        raise ChatError("系统提示不能撤回")
    if msg.recalled:
        return message_out(db, msg)
    if msg.sender_id == user.id:
        age = (clock.now() - (msg.created_at or clock.now())).total_seconds()
        if age > RECALL_SECONDS and m.role not in ("owner", "admin"):
            raise ChatError(f"只能撤回 {RECALL_SECONDS // 60} 分钟内发的消息", 403)
    else:
        sender_m = member(db, conv.id, msg.sender_id) if msg.sender_id else None
        allowed = conv.kind != "direct" and (
            m.role == "owner" or (m.role == "admin" and (sender_m is None or sender_m.role == "member")))
        if not allowed:
            raise ChatError("只能撤回自己的消息；群主、管理员能撤回成员的消息", 403)
    msg.recalled = True
    out = message_out(db, msg)
    out["recalled_by"] = display(user)
    emit(db, "msg_upd", out, conv_id=conv.id)
    db.commit()
    kick()
    return out


def hide(db: Session, user: User, msg_id: int) -> None:
    msg, _conv, _m = _own_msg(db, user, msg_id)
    if db.get(ChatHidden, (msg.id, user.id)) is None:
        db.add(ChatHidden(message_id=msg.id, user_id=user.id))
    emit(db, "me", {"conv_id": msg.conv_id, "hide": msg.id}, user_id=user.id)
    db.commit()
    kick()


def forward(db: Session, user: User, msg_id: int, conv_ids: list[int]) -> int:
    src, _conv, _m = _own_msg(db, user, msg_id)
    if src.recalled or src.kind == "system":
        raise ChatError("这条消息不能转发")
    if src.kind in ("image", "file") and (src.blob_id is None or db.get(ChatBlob, src.blob_id) is None):
        raise ChatError("文件已经被清理了，不能转发")
    origin = src.forward_from or display(db.get(User, src.sender_id) if src.sender_id else None)
    n = 0
    for cid in dict.fromkeys(int(c) for c in conv_ids or []):
        conv, m = need_member(db, cid, user)
        _can_send(conv, m)
        msg = ChatMessage(conv_id=conv.id, sender_id=user.id, kind=src.kind, content=src.content,
                          blob_id=src.blob_id, file_name=src.file_name, forward_from=origin[:64])
        db.add(msg)
        db.flush()
        conv.last_msg_id = msg.id
        conv.last_at = msg.created_at or clock.now()
        m.last_read_id = msg.id
        emit(db, "msg", message_out(db, msg), conv_id=conv.id)
        emit(db, "read", {"conv_id": conv.id, "user_id": user.id, "last_read_id": msg.id}, conv_id=conv.id)
        n += 1
    if not n:
        raise ChatError("请选择要转发到的会话")
    db.commit()
    kick()
    return n


def readers(db: Session, user: User, msg_id: int) -> dict:
    msg, conv, _m = _own_msg(db, user, msg_id)
    mems = [x for x in members_of(db, conv.id) if x.user_id != msg.sender_id]
    users = _users(db, [x.user_id for x in mems])
    read = [user_brief(users.get(x.user_id)) for x in mems if x.last_read_id >= msg.id]
    unread = [user_brief(users.get(x.user_id)) for x in mems if x.last_read_id < msg.id]
    return {"read": read, "unread": unread}


# ================================================================ 搜索、导出、群文件
def _my_conv_ids(db: Session, user: User) -> list[int]:
    return list(db.scalars(select(ChatMember.conv_id).where(ChatMember.user_id == user.id)))


def search(db: Session, user: User, q: str = "", sender_id: int | None = None, date_from: str = "",
           date_to: str = "", conv_id: int | None = None, limit: int = 100) -> list[dict]:
    ids = _my_conv_ids(db, user)
    if conv_id:
        if conv_id not in ids:
            raise ChatError("会话不存在", 404)
        ids = [conv_id]
    if not ids:
        return []
    q = (q or "").strip()
    if not q and not sender_id and not date_from and not date_to:
        raise ChatError("请输入关键词，或选择发送人、日期")
    hidden = select(ChatHidden.message_id).where(ChatHidden.user_id == user.id)
    stmt = select(ChatMessage).where(ChatMessage.conv_id.in_(ids), ChatMessage.kind != "system",
                                     ChatMessage.recalled.is_(False), ChatMessage.id.notin_(hidden))
    if q:
        like = f"%{q.replace('%', '').replace('_', '')}%"
        stmt = stmt.where(or_(ChatMessage.content.like(like), ChatMessage.file_name.like(like)))
    if sender_id:
        stmt = stmt.where(ChatMessage.sender_id == sender_id)
    stmt = _date_range(stmt, date_from, date_to)
    rows = list(db.scalars(stmt.order_by(ChatMessage.id.desc()).limit(max(1, min(limit, 300)))))
    items = messages_out(db, rows)
    convs = {c.id: c for c in db.scalars(select(ChatConversation).where(ChatConversation.id.in_({r.conv_id for r in rows})))}
    names = {}
    for cid, c in convs.items():
        if c.kind == "direct":
            mems = members_of(db, cid)
            names[cid] = conv_title(c, user.id, _users(db, [x.user_id for x in mems]), mems)
        else:
            names[cid] = c.name
    for it in items:
        it["conv_name"] = names.get(it["conv_id"], "")
        it["conv_kind"] = convs[it["conv_id"]].kind if it["conv_id"] in convs else ""
    return items


def _date_range(stmt, date_from: str, date_to: str):
    try:
        if date_from:
            stmt = stmt.where(ChatMessage.created_at >= datetime.fromisoformat(date_from[:10]))
        if date_to:
            stmt = stmt.where(ChatMessage.created_at < datetime.fromisoformat(date_to[:10]) + timedelta(days=1))
    except ValueError as e:
        raise ChatError("日期格式不对，用 2026-12-08 这样的写法") from e
    return stmt


def files(db: Session, user: User, conv_id: int, sender_id: int | None = None, type_: str = "",
          q: str = "") -> list[dict]:
    need_member(db, conv_id, user)
    hidden = select(ChatHidden.message_id).where(ChatHidden.user_id == user.id)
    stmt = select(ChatMessage).where(ChatMessage.conv_id == conv_id, ChatMessage.kind.in_(("image", "file")),
                                     ChatMessage.recalled.is_(False), ChatMessage.id.notin_(hidden))
    if sender_id:
        stmt = stmt.where(ChatMessage.sender_id == sender_id)
    if q.strip():
        stmt = stmt.where(ChatMessage.file_name.like(f"%{q.strip()}%"))
    rows = list(db.scalars(stmt.order_by(ChatMessage.id.desc()).limit(2000)))
    if type_:
        rows = [r for r in rows if type_of(r.file_name) == type_]
    return messages_out(db, rows)


def export_xlsx(db: Session, user: User, conv_id: int, date_from: str = "", date_to: str = "") -> tuple[bytes, str]:
    from io import BytesIO

    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font

    conv, _m = need_member(db, conv_id, user)
    mems = members_of(db, conv.id)
    title = conv_title(conv, user.id, _users(db, [x.user_id for x in mems]), mems)
    hidden = select(ChatHidden.message_id).where(ChatHidden.user_id == user.id)
    stmt = _date_range(select(ChatMessage).where(ChatMessage.conv_id == conv.id, ChatMessage.id.notin_(hidden)),
                       date_from, date_to)
    wb = Workbook()
    ws = wb.active
    ws.title = "聊天记录"
    ws.append(["时间", "发送人", "类型", "内容", "文件名", "备注"])
    for c in ws[1]:
        c.font = Font(bold=True)
    kind_cn = {"text": "文字", "image": "图片", "file": "文件", "system": "系统提示"}
    last = 0
    while True:
        rows = list(db.scalars(stmt.where(ChatMessage.id > last).order_by(ChatMessage.id).limit(1000)))
        if not rows:
            break
        users = _users(db, [r.sender_id for r in rows])
        for r in rows:
            note = []
            if r.recalled:
                note.append("已撤回")
            if r.edited_at:
                note.append("已编辑")
            if r.forward_from:
                note.append(f"转发自 {r.forward_from}")
            ws.append([r.created_at.strftime("%Y-%m-%d %H:%M:%S") if r.created_at else "",
                       display(users.get(r.sender_id)) if r.sender_id else "",
                       kind_cn.get(r.kind, r.kind), "" if r.recalled else (r.content or ""),
                       r.file_name or "", "，".join(note)])
        last = rows[-1].id
    for col, w in zip("ABCDEF", (20, 14, 9, 60, 30, 18)):
        ws.column_dimensions[col].width = w
    for row in ws.iter_rows(min_row=2, min_col=4, max_col=4):
        for c in row:
            c.alignment = Alignment(wrap_text=True, vertical="top")
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue(), f"聊天记录-{clean_name(title)}-{clock.now():%Y%m%d}.xlsx"


# ================================================================ 文件上传与下载
def blob_token(blob: ChatBlob, user: User, name: str) -> str:
    return sign({"k": "blob", "b": blob.id, "u": user.id, "n": clean_name(name)[:120]}, BLOB_TOKEN_TTL)


def upload_init(db: Session, user: User, name: str, size: int, sha: str) -> dict:
    sha = (sha or "").lower()
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise ChatError("文件校验值不对")
    if size <= 0:
        raise ChatError("不能发送空文件")
    name = clean_name(name)
    blob = db.scalar(select(ChatBlob).where(ChatBlob.sha256 == sha))
    if blob is not None and blob.size == size and os.path.isfile(blob_path(sha)):
        return {"instant": True, "blob_token": blob_token(blob, user, name), "name": name, "size": size}
    check_quota(db, user, size)
    up = db.scalar(select(ChatUpload).where(ChatUpload.user_id == user.id, ChatUpload.sha256 == sha,
                                            ChatUpload.size == size))
    if up is None:
        up = ChatUpload(id=secrets.token_hex(16), user_id=user.id, sha256=sha, size=size, chunk_size=CHUNK, name=name)
        db.add(up)
        db.commit()
    os.makedirs(upload_dir_of(up.id), exist_ok=True)
    return {"instant": False, "upload_id": up.id, "chunk_size": up.chunk_size,
            "chunks": _chunk_count(up), "received": _received(up), "name": name, "size": size}


def _chunk_count(up: ChatUpload) -> int:
    return (up.size + up.chunk_size - 1) // up.chunk_size


def _received(up: ChatUpload) -> list[int]:
    d = upload_dir_of(up.id)
    out = []
    if os.path.isdir(d):
        for name in os.listdir(d):
            if name.isdigit():
                i = int(name)
                if os.path.getsize(os.path.join(d, name)) == _chunk_len(up, i):
                    out.append(i)
    return sorted(out)


def _chunk_len(up: ChatUpload, i: int) -> int:
    n = _chunk_count(up)
    if i < n - 1:
        return up.chunk_size
    return up.size - up.chunk_size * (n - 1)


def get_upload(db: Session, user: User, upload_id: str) -> ChatUpload:
    up = db.get(ChatUpload, upload_id)
    if up is None or up.user_id != user.id:
        raise ChatError("上传任务不存在或已过期，请重新发送", 404)
    return up


def save_chunk(up: ChatUpload, index: int, data: bytes) -> None:
    if index < 0 or index >= _chunk_count(up):
        raise ChatError("分片序号不对")
    if len(data) != _chunk_len(up, index):
        raise ChatError("分片大小不对，请重试")
    d = upload_dir_of(up.id)
    os.makedirs(d, exist_ok=True)
    tmp = os.path.join(d, f"{index}.part")
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, os.path.join(d, str(index)))


def upload_complete(db: Session, user: User, upload_id: str) -> dict:
    up = get_upload(db, user, upload_id)
    n = _chunk_count(up)
    got = set(_received(up))
    missing = [i for i in range(n) if i not in got]
    if missing:
        raise ChatError(f"还有 {len(missing)} 个分片没传完")
    existing = db.scalar(select(ChatBlob).where(ChatBlob.sha256 == up.sha256))
    d = upload_dir_of(up.id)
    if existing is None or not os.path.isfile(blob_path(up.sha256)):
        check_quota(db, user, up.size)
        target = blob_path(up.sha256)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        tmp = target + f".{up.id}.joining"
        h = hashlib.sha256()
        with open(tmp, "wb") as out:
            for i in range(n):
                with open(os.path.join(d, str(i)), "rb") as f:
                    while True:
                        buf = f.read(1 << 20)
                        if not buf:
                            break
                        h.update(buf)
                        out.write(buf)
        if h.hexdigest() != up.sha256:
            os.remove(tmp)
            shutil.rmtree(d, ignore_errors=True)
            db.delete(up)
            db.commit()
            raise ChatError("文件校验没通过（传输中出错），请重新发送")
        os.replace(tmp, target)
        if existing is None:
            existing = ChatBlob(sha256=up.sha256, size=up.size, uploader_id=user.id)
            db.add(existing)
            try:
                db.flush()
            except IntegrityError:
                db.rollback()
                existing = db.scalar(select(ChatBlob).where(ChatBlob.sha256 == up.sha256))
                up = db.get(ChatUpload, upload_id)
    name = up.name
    shutil.rmtree(d, ignore_errors=True)
    db.delete(up)
    db.commit()
    _touch_cloud_usage(db, user.id)
    # 浏览器放不了的音视频趁现在转码，等别人点开时多半已经转好
    chat_media.start(store_dir(), blob_path(existing.sha256), existing.sha256, ext_of(name))
    return {"blob_token": blob_token(existing, user, name), "name": name, "size": existing.size}


def _touch_cloud_usage(db: Session, user_id: int) -> None:
    """传完一个文件，云盘用量马上算上它（不等后台 5 分钟一次的扫描）。"""
    from . import cloud

    acc = db.get(CloudAccount, user_id)
    if acc is not None and acc.quota_mb > 0:
        try:
            acc.used_bytes = cloud.usage(db, acc)
            acc.checked_at = datetime.now()
            db.commit()
        except Exception:                  # noqa: BLE001
            db.rollback()


def msg_blob(db: Session, user: User, msg_id: int, admin: bool = False) -> tuple[ChatMessage, ChatBlob]:
    msg = db.get(ChatMessage, msg_id)
    if msg is None or msg.kind not in ("image", "file") or msg.recalled:
        raise ChatError("文件不存在", 404)
    if not admin:
        need_member(db, msg.conv_id, user)
    blob = db.get(ChatBlob, msg.blob_id) if msg.blob_id else None
    if blob is None or not os.path.isfile(blob_path(blob.sha256)):
        raise ChatError("文件已过期被清理", 410)
    return msg, blob


def links(db: Session, user: User, msg_id: int, admin: bool = False) -> dict:
    from . import office

    msg, blob = msg_blob(db, user, msg_id, admin)
    tok = sign({"k": "dl", "m": msg.id, "b": blob.id}, LINK_TTL)
    base = f"/api/chat/blob/{msg.id}?t={tok}"
    ext = ext_of(msg.file_name)
    out = {"download": base, "inline": base + "&inline=1", "thumb": "", "office": "", "name": msg.file_name,
           "size": blob.size, "type": type_of(msg.file_name)}
    if ext in IMAGE_EXTS:
        out["thumb"] = base + "&thumb=1"
    # 音视频在线播放（2.36.1）：play = video / audio；play_state 见 chat_media.state
    play = chat_media.kind_of(ext)
    if play:
        st = chat_media.state(store_dir(), blob.sha256, ext)
        if st in ("working", "unavailable"):
            chat_media.start(store_dir(), blob_path(blob.sha256), blob.sha256, ext)
            st = chat_media.state(store_dir(), blob.sha256, ext)
        out.update(play=play, play_state=st, play_url=base + "&play=1")
    if ext in office.EXTS and office.enabled() and office.available():
        otok = sign({"k": "office", "m": msg.id, "b": blob.id, "u": user.id}, office.LINK_TTL)
        out["office"] = f"/api/chat/office/view?t={otok}"
    return out


def make_thumb(blob: ChatBlob) -> Optional[str]:
    path = thumb_path(blob.sha256)
    if os.path.isfile(path):
        return path
    try:
        from PIL import Image, ImageOps

        with Image.open(blob_path(blob.sha256)) as im:
            im = ImageOps.exif_transpose(im)
            im.thumbnail((THUMB_PX * 2, THUMB_PX * 2))
            if im.mode not in ("RGB", "L"):
                bg = Image.new("RGB", im.size, (255, 255, 255))
                im = im.convert("RGBA")
                bg.paste(im, mask=im.split()[-1])
                im = bg
            os.makedirs(os.path.dirname(path), exist_ok=True)
            im.save(path + ".tmp", "JPEG", quality=82)
            os.replace(path + ".tmp", path)
        return path
    except Exception:                      # noqa: BLE001  不是图、坏图：直接给原图
        return None


def save_avatar(db: Session, user: User, data: bytes) -> str:
    from io import BytesIO

    from PIL import Image, ImageOps

    if len(data) > 8 * 1024 * 1024:
        raise ChatError("头像图片不能超过 8 MB")
    try:
        with Image.open(BytesIO(data)) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            side = min(im.size)
            left, top = (im.width - side) // 2, (im.height - side) // 2
            im = im.crop((left, top, left + side, top + side)).resize((256, 256))
            os.makedirs(avatar_dir(), exist_ok=True)
            name = f"u{user.id}-{secrets.token_hex(4)}.jpg"
            im.save(os.path.join(avatar_dir(), name), "JPEG", quality=88)
    except ChatError:
        raise
    except Exception as e:                 # noqa: BLE001
        raise ChatError("不是能识别的图片") from e
    old = user.avatar
    user.avatar = name
    db.commit()
    if old and old != name:
        try:
            os.remove(os.path.join(avatar_dir(), os.path.basename(old)))
        except OSError:
            pass
    return name


# ================================================================ 管理员：聊天文件
def admin_files(db: Session, q: str = "", uploader_id: int | None = None, page: int = 1, size: int = 50) -> dict:
    stmt = select(ChatBlob)
    if uploader_id:
        stmt = stmt.where(ChatBlob.uploader_id == uploader_id)
    if q.strip():
        sub = select(ChatMessage.blob_id).where(ChatMessage.file_name.like(f"%{q.strip()}%"))
        stmt = stmt.where(ChatBlob.id.in_(sub))
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    total_bytes = db.scalar(select(func.coalesce(func.sum(ChatBlob.size), 0))) or 0
    count_all = db.scalar(select(func.count(ChatBlob.id))) or 0
    size = max(1, min(size, 200))
    rows = list(db.scalars(stmt.order_by(ChatBlob.id.desc()).offset((max(page, 1) - 1) * size).limit(size)))
    ids = [b.id for b in rows]
    msgs = list(db.scalars(select(ChatMessage).where(ChatMessage.blob_id.in_(ids)).order_by(ChatMessage.id))) if ids else []
    convs = {c.id: c for c in db.scalars(select(ChatConversation).where(ChatConversation.id.in_({m.conv_id for m in msgs})))} if msgs else {}
    users = _users(db, [b.uploader_id for b in rows])
    items = []
    for b in rows:
        mine = [m for m in msgs if m.blob_id == b.id]
        first = mine[0] if mine else None
        where = sorted({(KIND_NAMES.get(convs[m.conv_id].kind, "") + ("：" + convs[m.conv_id].name if convs[m.conv_id].name else ""))
                        for m in mine if m.conv_id in convs})
        items.append({"id": b.id, "name": first.file_name if first else "（没有消息引用）",
                      "type": type_of(first.file_name) if first else "other", "size": b.size,
                      "uploader": user_brief(users.get(b.uploader_id)) if b.uploader_id else None,
                      "created_at": iso(b.created_at), "refs": len(mine), "where": where[:5],
                      "msg_id": first.id if first else None})
    return {"items": items, "total": total, "count_all": count_all, "total_bytes": int(total_bytes),
            "store": store_dir()}


def admin_delete_files(db: Session, admin: User, ids: list[int]) -> int:
    """清理聊天文件：先进回收站（7 天内能还原），过期时才从磁盘删掉。消息还在，显示「文件已被清理」。"""
    from . import recycle

    rows = list(db.scalars(select(ChatBlob).where(ChatBlob.id.in_(ids or []))))
    if not rows:
        return 0
    names = []
    for b in rows[:5]:
        m = db.scalar(select(ChatMessage).where(ChatMessage.blob_id == b.id).limit(1))
        names.append(m.file_name if m else b.sha256[:8])
    title = "聊天文件：" + "、".join(names) + (f" 等 {len(rows)} 个" if len(rows) > 5 else "")
    total = sum(b.size for b in rows)
    recycle.trash(db, admin, "chat_file", title, ChatBlob, [b.id for b in rows],
                  detail=f"{total / 1024 / 1024:.1f} MB")
    affected = list(db.scalars(select(ChatMessage).where(ChatMessage.blob_id.in_([b.id for b in rows]))))
    db.execute(update(ChatMessage).where(ChatMessage.blob_id.in_([b.id for b in rows])).values(blob_id=None))
    db.execute(delete(ChatBlob).where(ChatBlob.id.in_([b.id for b in rows])))
    for msg in affected:
        msg.blob_id = None
        emit(db, "msg_upd", message_out(db, msg), conv_id=msg.conv_id)
    db.commit()
    kick()
    return len(rows)


def drop_blob_files(shas: Iterable[str]) -> None:
    """磁盘上真删（回收站过期、保存期限到了）。库里还有同 sha 的 blob（又有人重新传了）就不删。"""
    from ..database import SessionLocal

    shas = [s for s in shas if s and re.fullmatch(r"[0-9a-f]{64}", s)]
    if not shas:
        return
    with SessionLocal() as db:
        alive = set(db.scalars(select(ChatBlob.sha256).where(ChatBlob.sha256.in_(shas))))
    for sha in shas:
        if sha in alive:
            continue
        for p in (blob_path(sha), thumb_path(sha)):
            try:
                os.remove(p)
            except OSError:
                pass
        chat_media.drop(store_dir(), sha)


# ================================================================ 后台：保存期限、清理
PURGE_EVERY = 3600


def _recycled_blob_ids(db: Session) -> set[int]:
    """回收站里还没过期的会话、文件引用着的 blob：这些不能当没人用的清掉，否则还原后文件没了。"""
    out = set()
    for item in db.scalars(select(RecycleItem).where(RecycleItem.kind.in_(("chat_conv", "chat_file")))):
        try:
            rows = (json.loads(item.payload or "{}").get("rows") or {})
        except ValueError:
            continue
        out.update(int(r["blob_id"]) for r in rows.get("chat_messages") or [] if r.get("blob_id"))
        out.update(int(r["id"]) for r in rows.get("chat_blobs") or [])
    return out


def purge(db: Session) -> dict:
    now = clock.now()
    cfg = get_settings(db)
    got = {"messages": 0, "files": 0, "orphans": 0, "uploads": 0, "events": 0}
    if cfg["msg_keep_days"] > 0:
        cut = now - timedelta(days=cfg["msg_keep_days"])
        while True:
            ids = list(db.scalars(select(ChatMessage.id).where(ChatMessage.created_at < cut).limit(500)))
            if not ids:
                break
            db.execute(delete(ChatHidden).where(ChatHidden.message_id.in_(ids)))
            db.execute(delete(ChatMessage).where(ChatMessage.id.in_(ids)))
            db.commit()
            got["messages"] += len(ids)
    drop = []
    if cfg["file_keep_days"] > 0:
        cut = now - timedelta(days=cfg["file_keep_days"])
        rows = list(db.scalars(select(ChatBlob).where(ChatBlob.created_at < cut).limit(2000)))
        if rows:
            ids = [b.id for b in rows]
            db.execute(update(ChatMessage).where(ChatMessage.blob_id.in_(ids)).values(blob_id=None))
            db.execute(delete(ChatBlob).where(ChatBlob.id.in_(ids)))
            db.commit()
            drop += [b.sha256 for b in rows]
            got["files"] = len(rows)
    # 没有任何消息引用、也不在回收站里的文件（上传了没发出去、消息过期删了）：放一天再删
    keep = _recycled_blob_ids(db)
    used = select(ChatMessage.blob_id).where(ChatMessage.blob_id.is_not(None))
    orphans = [b for b in db.scalars(select(ChatBlob).where(ChatBlob.id.notin_(used),
                                                           ChatBlob.created_at < now - timedelta(days=1)).limit(2000))
               if b.id not in keep]
    if orphans:
        db.execute(delete(ChatBlob).where(ChatBlob.id.in_([b.id for b in orphans])))
        db.commit()
        drop += [b.sha256 for b in orphans]
        got["orphans"] = len(orphans)
    drop_blob_files(drop)
    for up in db.scalars(select(ChatUpload).where(ChatUpload.created_at < now - UPLOAD_KEEP)):
        shutil.rmtree(upload_dir_of(up.id), ignore_errors=True)
        db.delete(up)
        got["uploads"] += 1
    got["events"] = db.execute(delete(ChatEvent).where(ChatEvent.created_at < now - EVENT_KEEP)).rowcount or 0
    db.commit()
    return got


def start_background() -> None:
    from ..database import SessionLocal

    def loop():
        time.sleep(30)
        while True:
            try:
                with SessionLocal() as db:
                    # 几个工作进程各有一个线程，靠 app_meta 里的时间戳错开
                    last = _meta(db, "chat_purge_at", "0")
                    last = float(last) if last.replace(".", "", 1).isdigit() else 0
                    if time.time() - last >= PURGE_EVERY - 60:
                        _set_meta(db, "chat_purge_at", str(time.time()))
                        db.commit()
                        purge(db)
            except Exception as e:            # noqa: BLE001
                log.warning("聊天记录清理没成功：%s", e)
            time.sleep(PURGE_EVERY)

    threading.Thread(target=loop, name="chat-purge", daemon=True).start()
