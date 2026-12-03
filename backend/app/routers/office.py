"""云盘里在线编辑 Office 的接口（2.33.0）。怎么串起来的见 services/office.py 开头。"""

import os

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import CloudAccount, User
from ..services import cloud, office

router = APIRouter(prefix="/api/cloud/office", tags=["个人云盘"])

EDIT_HTML = r"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>在线编辑</title>
<style>
  html, body { margin: 0; height: 100%; font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  #editor { width: 100%; height: 100%; }
  .msg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; flex-direction: column;
         color: #555; font-size: 15px; line-height: 1.9; text-align: center; padding: 20px; }
  .msg b { color: #222; font-size: 17px; }
</style></head>
<body>
<div id="editor"></div>
<div class="msg" id="msg">正在打开编辑器…</div>
<script>
(function () {
  var msg = document.getElementById('msg');
  function fail(title, text) { msg.innerHTML = '<b>' + title + '</b><div>' + (text || '') + '</div>'; }
  var src = new URLSearchParams(location.search).get('src') || '';
  // 云盘页面头上的脚本把 OpenList 的令牌存成 wfxxcloud:token（见 services/cloud.py 的 HEAD_SCRIPT）
  var tok = '';
  try { tok = localStorage.getItem('wfxxcloud:token') || ''; } catch (e) {}
  if (!tok) { fail('还没登录个人云盘', '先从教学平台点「个人云盘」进去，再打开这个文件。'); return; }
  fetch('/api/cloud/office/config?src=' + encodeURIComponent(src), { headers: { Authorization: tok } })
    .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.detail || ('HTTP ' + r.status)); return d; }); })
    .then(function (cfg) {
      var s = document.createElement('script');
      s.src = cfg.api_js;
      s.onload = function () {
        msg.style.display = 'none';
        new DocsAPI.DocEditor('editor', cfg.config);
      };
      s.onerror = function () { fail('在线编辑服务没有启动', '请联系系统管理员：服务器上要开启 OnlyOffice（见部署指南「在线编辑」）。'); };
      document.head.appendChild(s);
    })
    .catch(function (e) { fail('打不开这个文件', e.message); });
})();
</script>
</body></html>"""


@router.get("/edit", include_in_schema=False)
def edit_page():
    """云盘预览框里嵌的编辑页（OpenList 设置 iframe_previews 指过来）。"""
    return HTMLResponse(EDIT_HTML, headers={"Cache-Control": "no-cache"})


def _owner(db: Session, token: str) -> tuple:
    login = cloud.whoami(token)
    if not login:
        raise HTTPException(status_code=401, detail="云盘登录已失效，刷新云盘页面重新登录")
    acc = db.scalar(select(CloudAccount).where(CloudAccount.login == login))
    user = db.get(User, acc.user_id) if acc else None
    if acc is None or user is None or acc.quota_mb <= 0 or not user.is_active:
        raise HTTPException(status_code=403, detail="你还没有分配个人云盘空间")
    return acc, user


@router.get("/config", summary="在线编辑器的配置（云盘页面里调，带 OpenList 令牌）")
def editor_config(src: str = Query(...), authorization: str = Header(default=""), db: Session = Depends(get_db)):
    if not office.enabled() or not office.available():
        raise HTTPException(status_code=503, detail="在线编辑服务没有启动，请联系系统管理员")
    try:
        acc, user = _owner(db, authorization)
    except cloud.CloudError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e
    path = office.path_from_src(src)
    # 只能编辑自己云盘里的文件：别人共享出来的要先下载或另存到自己云盘
    if not path.startswith("/" + acc.folder + "/"):
        raise HTTPException(status_code=403, detail="只能在线编辑自己云盘里的文件。别人共享的，先下载或复制到自己的云盘再编辑")
    ext = office.ext_of(path)
    if ext not in office.EXTS:
        raise HTTPException(status_code=400, detail=f"不支持在线编辑 .{ext} 文件")
    real = office.disk_path(path)
    if not real or not os.path.isfile(real):
        raise HTTPException(status_code=404, detail="文件不存在，可能已经被移动或删除")
    cfg = office.editor_config(path, real, user.id, acc.login, user.name or user.username)
    note = "" if ext in office.EDITABLE else f".{ext} 是老格式，只能查看。要编辑请用 WPS / Office 另存为新格式（如 docx、xlsx、pptx）"
    return {"config": cfg, "api_js": office.settings.onlyoffice_public_path.rstrip("/")
            + "/web-apps/apps/api/documents/api.js", "note": note}


@router.get("/file", include_in_schema=False)
def editor_file(t: str = Query(...)):
    """OnlyOffice 来取文件（容器之间直连）。链接是后端签的，有效期一天。"""
    data = office.read_link(t, "file")
    if not data:
        raise HTTPException(status_code=403, detail="链接无效或已过期")
    real = office.disk_path(data["p"])
    if not real or not os.path.isfile(real):
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(real)


@router.post("/callback", include_in_schema=False)
async def editor_callback(request: Request, t: str = Query(...), db: Session = Depends(get_db)):
    """OnlyOffice 的保存回调。按它的约定，处理成功回 {"error": 0}，否则编辑器会提示保存失败。"""
    link = office.read_link(t, "save")
    try:
        body = await request.json()
    except ValueError:
        body = {}
    info = office.verify_callback(body, request.headers.get("authorization", ""))
    if not link or info is None:
        return {"error": 1}
    status = int(info.get("status") or 0)
    if status not in (2, 6):              # 2 = 都关掉了，可以存；6 = Ctrl+S 强制保存。其余（正在编辑、没改动）不用管
        return {"error": 0}
    real = office.disk_path(link["p"])
    acc = db.get(CloudAccount, link["u"])
    if not real or not os.path.isfile(real) or acc is None or acc.quota_mb <= 0:
        return {"error": 1}
    old = os.path.getsize(real)
    room = acc.quota_mb * cloud.MB - cloud.measure(cloud.folder_path(acc)) + old   # 换掉旧文件后最多能有多大
    try:
        data = office.download(info.get("url") or "", max(room, 0))
    except Exception:                     # noqa: BLE001  太大、下载不了
        return {"error": 1}
    total = cloud.total_mb(db)
    if total:
        everyone = sum(a.used_bytes for a in db.scalars(select(CloudAccount)))
        if everyone - old + len(data) > total * cloud.MB:
            return {"error": 1}
    office.write_back(real, data)
    acc.used_bytes = cloud.measure(cloud.folder_path(acc))
    db.commit()
    return {"error": 0}
