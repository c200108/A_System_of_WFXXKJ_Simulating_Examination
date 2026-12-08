"""实时通讯的接口（2.36.0）。怎么串起来的见 services/chat.py 开头。

只给教师账号用（学生令牌进不来）。实时推送两条路：
    网页    WebSocket  /api/chat/ws?token=<教师令牌>
    安卓    长轮询      GET /api/chat/poll?after=<上次的事件号>
"""

import asyncio
import json
import os
from contextlib import contextmanager
from typing import List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, WebSocket
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, HTMLResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.websockets import WebSocketDisconnect

from ..database import SessionLocal, get_db
from ..deps import get_current_user, require_admin
from ..models import ChatBlob, ChatMessage, User
from ..security import TOKEN_TEACHER, decode_token
from ..services import chat, chat_media, office
from ..services.chat_hub import Conn, hub

router = APIRouter(prefix="/api/chat", tags=["聊天"])


@contextmanager
def _errors():
    try:
        yield
    except chat.ChatError as e:
        raise HTTPException(status_code=e.status, detail=str(e)) from e


# ================================================================ 入参
class GroupIn(BaseModel):
    kind: str = "group"                      # group / channel
    name: str = Field(..., max_length=64)
    member_ids: List[int] = []


class DirectIn(BaseModel):
    user_id: int


class RenameIn(BaseModel):
    name: str = Field(..., max_length=64)


class IdsIn(BaseModel):
    user_ids: List[int]


class RoleIn(BaseModel):
    role: str


class MineIn(BaseModel):
    pinned: Optional[bool] = None
    muted: Optional[bool] = None


class ReadIn(BaseModel):
    last_id: int


class SendIn(BaseModel):
    kind: str = "text"                       # text / image / file
    content: str = ""
    blob_token: str = ""
    file_name: str = ""
    reply_to_id: Optional[int] = None
    mentions: List[int] = []


class EditIn(BaseModel):
    content: str


class ForwardIn(BaseModel):
    conv_ids: List[int]


class UploadInitIn(BaseModel):
    name: str
    size: int
    sha256: str


class SettingsIn(BaseModel):
    msg_keep_days: int = 0
    file_keep_days: int = 0


class BlobIdsIn(BaseModel):
    ids: List[int]


# ================================================================ 通讯录与个人资料
@router.get("/contacts", summary="教师通讯录（按姓名、用户名查找）")
def contacts(q: str = "", user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    stmt = select(User).where(User.is_active.is_(True))
    q = q.strip()
    if q:
        like = f"%{q}%"
        stmt = stmt.where((User.name.like(like)) | (User.username.like(like)))
    rows = list(db.scalars(stmt.order_by(User.name, User.username)))
    online = hub.online()
    return [{**chat.contact_out(u), "me": u.id == user.id, "online": u.id in online} for u in rows]


@router.get("/users/{uid}", summary="某位老师的资料")
def profile(uid: int, _: User = Depends(get_current_user), db: Session = Depends(get_db)):
    u = db.get(User, uid)
    if u is None:
        raise HTTPException(status_code=404, detail="账号不存在")
    return {**chat.contact_out(u), "online": u.id in hub.online()}


@router.post("/me/avatar", summary="换头像")
def upload_avatar(file: UploadFile = File(...), user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)):
    with _errors():
        name = chat.save_avatar(db, user, file.file.read(8 * 1024 * 1024 + 1))
    return {"avatar": name}


@router.delete("/me/avatar", summary="去掉头像（改回姓名首字）")
def clear_avatar(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    old = user.avatar
    user.avatar = ""
    db.commit()
    if old:
        try:
            os.remove(os.path.join(chat.avatar_dir(), os.path.basename(old)))
        except OSError:
            pass
    return {"avatar": ""}


# ================================================================ 会话
@router.get("/convs", summary="我的会话列表（置顶在前，带未读数）")
def conv_list(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": chat.conv_list(db, user), "last_event": hub.last_id}


@router.post("/convs", summary="建群聊或只读频道")
def create_group(body: GroupIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        conv = chat.create_group(db, user, body.kind, body.name, body.member_ids)
    return chat.conv_detail(db, user, conv.id)


@router.post("/direct", summary="打开和某人的私聊（没有就建）")
def open_direct(body: DirectIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        conv = chat.open_direct(db, user, body.user_id)
        return chat.conv_detail(db, user, conv.id)


@router.get("/convs/{cid}", summary="会话详情（成员、角色、各人读到哪）")
def conv_detail(cid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.conv_detail(db, user, cid)


@router.patch("/convs/{cid}", summary="改群名")
def rename(cid: int, body: RenameIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        chat.rename(db, user, cid, body.name)
        return chat.conv_detail(db, user, cid)


@router.delete("/convs/{cid}", summary="解散（群主；先进回收站）")
def dissolve(cid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        chat.dissolve(db, user, cid)
    return {"ok": True}


@router.post("/convs/{cid}/members", summary="邀请入群")
def invite(cid: int, body: IdsIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        n = chat.invite(db, user, cid, body.user_ids)
        return {"added": n, **chat.conv_detail(db, user, cid)}


@router.delete("/convs/{cid}/members/{uid}", summary="移出群")
def remove_member(cid: int, uid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        chat.remove_member(db, user, cid, uid)
        return chat.conv_detail(db, user, cid)


@router.patch("/convs/{cid}/members/{uid}", summary="设 / 取消管理员（群主）")
def set_role(cid: int, uid: int, body: RoleIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        chat.set_role(db, user, cid, uid, body.role)
        return chat.conv_detail(db, user, cid)


@router.patch("/convs/{cid}/me", summary="我对这个会话的设置：置顶、免打扰")
def set_mine(cid: int, body: MineIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.set_mine(db, user, cid, body.pinned, body.muted)


@router.post("/convs/{cid}/read", summary="读到了哪一条（已读回执、未读数）")
def mark_read(cid: int, body: ReadIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return {"last_read_id": chat.mark_read(db, user, cid, body.last_id)}


# ================================================================ 消息
@router.get("/convs/{cid}/messages", summary="消息（before 往前翻、after 补拉新的、around 跳到某条附近）")
def messages(cid: int, before: int = 0, after: int = 0, around: int = 0, limit: int = 50,
             user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.list_messages(db, user, cid, before, after, around, limit)


@router.post("/convs/{cid}/messages", summary="发消息")
def send(cid: int, body: SendIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.send(db, user, cid, kind=body.kind, content=body.content, blob_token=body.blob_token,
                         file_name=body.file_name, reply_to_id=body.reply_to_id, mentions=body.mentions)


@router.patch("/messages/{mid}", summary="编辑自己发的文字消息")
def edit(mid: int, body: EditIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.edit(db, user, mid, body.content)


@router.post("/messages/{mid}/recall", summary="撤回")
def recall(mid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.recall(db, user, mid)


@router.post("/messages/{mid}/hide", summary="删除（只对自己隐藏）")
def hide(mid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        chat.hide(db, user, mid)
    return {"ok": True}


@router.post("/messages/{mid}/forward", summary="转发到别的会话")
def forward(mid: int, body: ForwardIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return {"sent": chat.forward(db, user, mid, body.conv_ids)}


@router.get("/messages/{mid}/readers", summary="谁读了、谁没读")
def readers(mid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.readers(db, user, mid)


@router.get("/search", summary="搜索聊天记录（关键词、发送人、日期）")
def search(q: str = "", sender_id: Optional[int] = None, date_from: str = "", date_to: str = "",
           conv_id: Optional[int] = None, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return {"items": chat.search(db, user, q, sender_id, date_from, date_to, conv_id)}


@router.get("/convs/{cid}/export", summary="导出聊天记录（Excel）")
def export(cid: int, date_from: str = "", date_to: str = "", user: User = Depends(get_current_user),
           db: Session = Depends(get_db)):
    with _errors():
        data, name = chat.export_xlsx(db, user, cid, date_from, date_to)
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


@router.get("/convs/{cid}/files", summary="群文件（按发送人、类型筛选）")
def conv_files(cid: int, sender_id: Optional[int] = None, type: str = "", q: str = "",
               user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return {"items": chat.files(db, user, cid, sender_id, type, q), "types": chat.TYPE_NAMES}


# ================================================================ 文件
@router.post("/upload/init", summary="开始上传：服务器已有同一个文件就秒传，否则返回已收到的分片（断点续传）")
def upload_init(body: UploadInitIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.upload_init(db, user, body.name, body.size, body.sha256)


@router.put("/upload/{upload_id}/{index}", summary="传一个分片（请求体就是这一片的原始字节）")
async def upload_chunk(upload_id: str, index: int, request: Request, user: User = Depends(get_current_user),
                       db: Session = Depends(get_db)):
    with _errors():
        up = chat.get_upload(db, user, upload_id)
        data = bytearray()
        async for part in request.stream():
            data.extend(part)
            if len(data) > up.chunk_size:
                raise chat.ChatError("分片太大")
        await run_in_threadpool(chat.save_chunk, up, index, bytes(data))
    return {"ok": True}


@router.post("/upload/{upload_id}/complete", summary="分片传完，合并校验")
def upload_complete(upload_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.upload_complete(db, user, upload_id)


@router.get("/messages/{mid}/link", summary="文件的下载、预览链接（有效期 1 小时）")
def file_link(mid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    with _errors():
        return chat.links(db, user, mid)


@router.get("/blob/{mid}", include_in_schema=False)
def blob(mid: int, t: str = Query(...), inline: int = 0, thumb: int = 0, play: int = 0,
         db: Session = Depends(get_db)):
    """下载 / 预览。凭 /link 签的链接，不用带令牌（浏览器直接打开、<img> 直接引用）。支持 Range。"""
    data = chat.unsign(t, "dl")
    if not data or data.get("m") != mid:
        raise HTTPException(status_code=403, detail="链接无效或已过期，请回到聊天里重新打开")
    msg = db.get(ChatMessage, mid)
    b = db.get(ChatBlob, data.get("b"))
    if msg is None or b is None or msg.blob_id != b.id or msg.recalled:
        raise HTTPException(status_code=410, detail="文件已过期被清理")
    path = chat.blob_path(b.sha256)
    if not os.path.isfile(path):
        raise HTTPException(status_code=410, detail="文件已过期被清理")
    headers = {"Cache-Control": "private, max-age=3600"}
    if thumb:
        tp = chat.make_thumb(b)
        if tp:
            return FileResponse(tp, media_type="image/jpeg", headers=headers)
    ext = chat.ext_of(msg.file_name)
    if play and chat_media.kind_of(ext):
        # 在线播放（2.36.1）：原格式能放就给原文件，否则给转好的 mp4 / m4a；都带 Range，可以拖进度
        if chat_media.needs_convert(ext):
            out = chat_media.out_path(chat.store_dir(), b.sha256, ext)
            if not os.path.isfile(out):
                raise HTTPException(status_code=409, detail="这个文件还在转码，稍后再播放")
            mt = "video/mp4" if chat_media.kind_of(ext) == "video" else "audio/mp4"
            name = msg.file_name.rsplit(".", 1)[0] + (".mp4" if mt == "video/mp4" else ".m4a")
            return FileResponse(out, media_type=mt, filename=name, headers=headers, content_disposition_type="inline")
        return FileResponse(path, media_type=chat_media.MIME.get(ext, "application/octet-stream"), headers=headers,
                            filename=msg.file_name, content_disposition_type="inline")
    media = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "gif": "image/gif", "bmp": "image/bmp",
             "webp": "image/webp", "pdf": "application/pdf", "txt": "text/plain; charset=utf-8",
             **chat_media.MIME}.get(ext, "application/octet-stream")
    # 只有图片、PDF、文本、音视频在浏览器里直接打开；别的一律下载，免得 html 之类在本站域名下被执行
    show = bool(inline) and media != "application/octet-stream"
    return FileResponse(path, media_type=media, filename=msg.file_name, headers=headers,
                        content_disposition_type="inline" if show else "attachment")


# ================================================================ Office 在线预览（OnlyOffice，只读）
VIEW_HTML = r"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
  html, body { margin: 0; height: 100%; font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  #editor { width: 100%; height: 100%; }
  .msg { position: absolute; top: 0; left: 0; right: 0; bottom: 0; display: flex; align-items: center; justify-content: center;
         flex-direction: column; color: #555; font-size: 15px; line-height: 1.9; text-align: center; padding: 20px; }
  .msg b { color: #222; font-size: 17px; }
</style></head>
<body>
<div id="editor"></div>
<div class="msg" id="msg">正在打开…</div>
<script>
(function () {
  var cfg = __CONFIG__;
  var msg = document.getElementById('msg');
  var s = document.createElement('script');
  s.src = __APIJS__;
  s.onload = function () { msg.style.display = 'none'; new DocsAPI.DocEditor('editor', cfg); };
  s.onerror = function () { msg.innerHTML = '<b>在线预览服务没有启动</b><div>请下载后用 WPS / Office 打开。</div>'; };
  document.head.appendChild(s);
})();
</script>
</body></html>"""


@router.get("/office/view", include_in_schema=False)
def office_view(t: str = Query(...), db: Session = Depends(get_db)):
    data = chat.unsign(t, "office")
    if not data:
        raise HTTPException(status_code=403, detail="链接无效或已过期，请回到聊天里重新打开")
    msg = db.get(ChatMessage, data.get("m"))
    b = db.get(ChatBlob, data.get("b"))
    user = db.get(User, data.get("u"))
    if msg is None or b is None or msg.blob_id != b.id or user is None:
        raise HTTPException(status_code=410, detail="文件已过期被清理")
    ext = chat.ext_of(msg.file_name)
    ftok = chat.sign({"k": "ofile", "b": b.id}, office.LINK_TTL)
    cfg = {
        "document": {"fileType": ext, "key": "chat-" + b.sha256[:20], "title": msg.file_name,
                     "url": f"{office.settings.office_backend_url.rstrip('/')}/api/chat/office/file?t={ftok}",
                     "permissions": {"edit": False, "download": True, "print": True, "comment": False}},
        "documentType": office.EDITABLE.get(ext) or office.VIEW_ONLY.get(ext) or "word",
        "editorConfig": {"mode": "view", "lang": "zh-CN", "region": "zh-CN",
                         "user": {"id": user.username, "name": chat.display(user)},
                         "customization": {"help": False, "feedback": False, "goback": False}},
        "type": "desktop", "height": "100%", "width": "100%",
    }
    import jwt as _jwt

    cfg["token"] = _jwt.encode(cfg, office.ds_secret(), algorithm="HS256")
    api_js = office.settings.onlyoffice_public_path.rstrip("/") + "/web-apps/apps/api/documents/api.js"
    html = (VIEW_HTML.replace("__TITLE__", msg.file_name.replace("<", "&lt;"))
            .replace("__CONFIG__", json.dumps(cfg, ensure_ascii=False).replace("</", "<\\/"))
            .replace("__APIJS__", json.dumps(api_js)))
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})


@router.get("/office/file", include_in_schema=False)
def office_file(t: str = Query(...), db: Session = Depends(get_db)):
    """OnlyOffice 来取文件（容器之间直连）。"""
    data = chat.unsign(t, "ofile")
    b = db.get(ChatBlob, data.get("b")) if data else None
    if b is None or not os.path.isfile(chat.blob_path(b.sha256)):
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(chat.blob_path(b.sha256))


# ================================================================ 管理员
@router.get("/admin/settings", summary="消息和文件的保存期限（管理员）")
def admin_settings(_: User = Depends(require_admin), db: Session = Depends(get_db)):
    return chat.get_settings(db)


@router.put("/admin/settings", summary="改保存期限（管理员；0 = 永久）")
def save_settings(body: SettingsIn, _: User = Depends(require_admin), db: Session = Depends(get_db)):
    with _errors():
        return chat.save_settings(db, body.msg_keep_days, body.file_keep_days)


@router.get("/admin/files", summary="全部聊天文件（管理员）")
def admin_files(q: str = "", uploader_id: Optional[int] = None, page: int = 1, size: int = 50,
                _: User = Depends(require_admin), db: Session = Depends(get_db)):
    return chat.admin_files(db, q, uploader_id, page, size)


@router.post("/admin/files/delete", summary="清理聊天文件（管理员；先进回收站）")
def admin_delete(body: BlobIdsIn, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    return {"deleted": chat.admin_delete_files(db, admin, body.ids)}


@router.get("/admin/files/{blob_id}/link", summary="管理员查看某个聊天文件")
def admin_link(blob_id: int, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    msg = db.scalar(select(ChatMessage).where(ChatMessage.blob_id == blob_id).order_by(ChatMessage.id).limit(1))
    if msg is None:
        raise HTTPException(status_code=404, detail="这个文件已经没有消息引用了")
    with _errors():
        return chat.links(db, admin, msg.id, admin=True)


# ================================================================ 实时推送
def _user_from_token(token: str) -> Optional[User]:
    try:
        payload = decode_token(token)
        if payload.get("typ") != TOKEN_TEACHER:
            return None
        uid = int(payload.get("sub", 0))
    except Exception:                          # noqa: BLE001
        return None
    with SessionLocal() as db:
        u = db.get(User, uid)
        if u is None or not u.is_active:
            return None
        db.expunge(u)
        return u


@router.get("/poll", summary="长轮询拿新事件（安卓 APP 用；网页用 WebSocket）")
async def poll(after: int = 0, wait: int = 25, user: User = Depends(get_current_user)):
    await hub.start()
    return await hub.wait(user.id, after, max(0, min(wait, 30)))


@router.websocket("/ws")
async def ws(websocket: WebSocket, token: str = ""):
    user = await run_in_threadpool(_user_from_token, token)
    if user is None:
        await websocket.close(code=4401)
        return
    await hub.start()
    await websocket.accept()
    conn = Conn(user.id)
    hub.add(conn)
    await websocket.send_text(json.dumps({"type": "hello", "last": hub.last_id, "user_id": user.id}))

    async def reader():
        while True:
            text = await websocket.receive_text()
            if text == "ping":
                await conn.queue.put({"type": "pong"})

    task = asyncio.ensure_future(reader())
    try:
        while True:
            getter = asyncio.ensure_future(conn.queue.get())
            done, _ = await asyncio.wait({getter, task}, return_when=asyncio.FIRST_COMPLETED)
            if task in done:
                getter.cancel()
                break
            await websocket.send_text(json.dumps(getter.result(), ensure_ascii=False))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        task.cancel()
        hub.remove(conn)
