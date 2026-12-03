"""个人云盘里在线编辑 Word / Excel / PPT（2.33.0）：接开源的 OnlyOffice 文档服务器（社区版）。

可选功能：docker-compose.yml 里的 onlyoffice 服务挂在 profile「office」下，默认不启动（它要 2～4 GB 内存）。
在 .env 里写 COMPOSE_PROFILES=office 再 up -d 才会起来；后端发现它在（/healthcheck 通），
就往 OpenList 的「iframe 预览」里加一项「在线编辑」，云盘里点 docx / xlsx / pptx 就能直接编辑。

一次编辑的来回：

    1. 云盘页面（OpenList）的预览框里打开 /api/cloud/office/edit?src=<文件的下载链接>
       —— 这个页面从 localStorage 拿老师的 OpenList 令牌，问后端要编辑器配置（/api/cloud/office/config）
    2. 后端确认令牌是谁、文件在不在他自己的云盘里，签一份 OnlyOffice 配置：
         document.url   = http://backend:8000/api/cloud/office/file?t=…   OnlyOffice 从这里取文件（容器之间直连）
         callbackUrl    = http://backend:8000/api/cloud/office/callback?t=…  改完了 OnlyOffice 回调这里
    3. 页面加载 /office/web-apps/apps/api/documents/api.js（nginx 转给 onlyoffice 容器），打开编辑器
    4. 老师按 Ctrl+S（forcesave）或者关掉页面（大家都关了几秒后），OnlyOffice 回调，后端把新文件
       下载下来，**先查额度**，再直接写回云盘目录原位置（OpenList 的本机存储实时读目录，马上就能看到）

文件直接按路径读写云盘目录（后端容器里也挂着它），不经过 OpenList —— 少一道转发，也不用替老师登录。
签名：OnlyOffice 要求的 JWT 用 JWT_SECRET 推出来的密钥（compose 里 onlyoffice 容器用同一个算法），
取文件、回调的链接另用平台的密钥签，带有效期，别人拿不到也伪造不了。
"""

import hashlib
import json
import os
import time
import urllib.parse
import urllib.request
from typing import Optional

import jwt

from ..config import settings

# 能编辑的格式；老格式（doc / xls / ppt）OnlyOffice 只能看，要编辑得先另存成新格式
EDITABLE = {
    "docx": "word", "docm": "word", "dotx": "word", "odt": "word", "rtf": "word", "txt": "word",
    "xlsx": "cell", "xlsm": "cell", "xltx": "cell", "ods": "cell", "csv": "cell",
    "pptx": "slide", "pptm": "slide", "potx": "slide", "odp": "slide",
}
VIEW_ONLY = {"doc": "word", "wps": "word", "xls": "cell", "et": "cell", "ppt": "slide", "dps": "slide", "pdf": "word"}
EXTS = sorted(set(EDITABLE) | set(VIEW_ONLY))

LINK_TTL = 24 * 3600           # 取文件、回调链接的有效期：一次编辑开一整天也够
_avail = {"at": 0.0, "ok": False}


def enabled() -> bool:
    return bool(settings.onlyoffice_url.strip())


def available(fresh: bool = False) -> bool:
    """onlyoffice 容器在不在（/healthcheck 回 true）。结果记 30 秒，免得每次都去问。"""
    if not enabled():
        return False
    now = time.time()
    if not fresh and now - _avail["at"] < 30:
        return _avail["ok"]
    ok = False
    try:
        with urllib.request.urlopen(settings.onlyoffice_url.rstrip("/") + "/healthcheck", timeout=3) as r:
            ok = r.read().strip().lower() == b"true"
    except Exception:                         # noqa: BLE001
        ok = False
    _avail.update(at=now, ok=ok)
    return ok


def ds_secret() -> str:
    """OnlyOffice 的 JWT 密钥。docker-compose.yml 里 onlyoffice 容器启动时用同一个算法算出来。"""
    if settings.onlyoffice_jwt_secret:
        return settings.onlyoffice_jwt_secret
    return hashlib.sha256(f"wfxx-onlyoffice:{settings.jwt_secret}".encode()).hexdigest()[:32]


def _link_secret() -> str:
    return "wfxx-office-link:" + settings.jwt_secret


def sign_link(path: str, user_id: int, kind: str) -> str:
    return jwt.encode({"p": path, "u": user_id, "k": kind, "exp": int(time.time()) + LINK_TTL},
                      _link_secret(), algorithm="HS256")


def read_link(token: str, kind: str) -> Optional[dict]:
    try:
        data = jwt.decode(token, _link_secret(), algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    return data if data.get("k") == kind else None


def path_from_src(src: str) -> str:
    """OpenList 预览框传来的下载链接 …/cloud/d/<文件在云盘里的完整路径>?sign=… → 完整路径（解码后）。"""
    u = urllib.parse.urlsplit(src or "")
    p = u.path
    marker = "/cloud/d/"
    i = p.find(marker)
    if i < 0:
        return ""
    return "/" + urllib.parse.unquote(p[i + len(marker):])


def disk_path(path: str) -> Optional[str]:
    """云盘里的路径 → 云盘目录里的真实文件。带 .. 之类想跳出目录的一律不认。"""
    parts = [x for x in path.split("/") if x]
    if not parts or any(x in (".", "..") or "\\" in x or ":" in x for x in parts):
        return None
    root = os.path.realpath(settings.cloud_storage_dir)
    real = os.path.realpath(os.path.join(root, *parts))
    if not real.startswith(root + os.sep):
        return None
    return real


def ext_of(path: str) -> str:
    name = path.rsplit("/", 1)[-1]
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def doc_key(real: str, path: str) -> str:
    """同一个文件的同一个版本 key 相同，几位老师打开就是协同编辑；存过一次（时间、大小变了）就换新 key。"""
    st = os.stat(real)
    raw = f"{path}|{st.st_mtime_ns}|{st.st_size}"
    return hashlib.sha1(raw.encode()).hexdigest()[:20]


def editor_config(path: str, real: str, user_id: int, login: str, display_name: str, lang: str = "zh-CN") -> dict:
    ext = ext_of(path)
    editable = ext in EDITABLE
    base = settings.office_backend_url.rstrip("/")
    cfg = {
        "document": {
            "fileType": ext,
            "key": doc_key(real, path),
            "title": path.rsplit("/", 1)[-1],
            "url": f"{base}/api/cloud/office/file?t={sign_link(path, user_id, 'file')}",
            "permissions": {"edit": editable, "download": True, "print": True, "comment": editable,
                            "review": editable},
        },
        "documentType": EDITABLE.get(ext) or VIEW_ONLY.get(ext) or "word",
        "editorConfig": {
            "mode": "edit" if editable else "view",
            "lang": lang,
            "region": "zh-CN",
            "user": {"id": login, "name": display_name or login},
            "customization": {
                "forcesave": True,          # Ctrl+S 立刻存回云盘，不用等关掉页面
                "autosave": True,
                "compactHeader": False,
                "help": False,
                "feedback": False,
                "goback": False,
            },
        },
        "type": "desktop",
        "height": "100%",
        "width": "100%",
    }
    if editable:
        cfg["editorConfig"]["callbackUrl"] = f"{base}/api/cloud/office/callback?t={sign_link(path, user_id, 'save')}"
    cfg["token"] = jwt.encode(cfg, ds_secret(), algorithm="HS256")
    return cfg


def verify_callback(body: dict, auth_header: str) -> Optional[dict]:
    """OnlyOffice 的回调带 JWT（请求体里的 token，或者 Authorization 头）。验过了返回回调内容。"""
    token = body.get("token") or ""
    if not token and auth_header.lower().startswith("bearer "):
        token = auth_header[7:]
    if not token:
        return None
    try:
        data = jwt.decode(token, ds_secret(), algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    return data.get("payload", data) if isinstance(data, dict) else None


def internal_url(url: str) -> str:
    """OnlyOffice 回调里给的「改好的文件」地址是按浏览器看到的地址拼的（https://域名/office/cache/…），
    后端容器里不一定连得上外网域名 —— 换成容器之间直连的 http://onlyoffice/cache/…。"""
    u = urllib.parse.urlsplit(url)
    path = u.path
    prefix = settings.onlyoffice_public_path.rstrip("/")
    if prefix and path.startswith(prefix + "/"):
        path = path[len(prefix):]
    return settings.onlyoffice_url.rstrip("/") + path + (("?" + u.query) if u.query else "")


def download(url: str, limit: int) -> bytes:
    req = urllib.request.Request(internal_url(url), headers={"User-Agent": "wfxx-office"})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read(limit + 1)
    if len(data) > limit:
        raise ValueError("文件太大")
    return data


def write_back(real: str, data: bytes) -> None:
    """先写临时文件再换名：写到一半断电、磁盘满，原文件也不会坏。"""
    tmp = real + ".wfxx-saving"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, real)


def preview_entry() -> dict:
    """塞进 OpenList 设置 iframe_previews 的那一项：这些格式的预览方式里多一个「在线编辑」。"""
    return {",".join(EXTS): {"在线编辑（OnlyOffice）": "/api/cloud/office/edit?src=$e_durl"}}


def dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, indent="\t")
