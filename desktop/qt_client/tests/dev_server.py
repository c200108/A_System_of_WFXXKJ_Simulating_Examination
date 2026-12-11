# -*- coding: utf-8 -*-
"""手工点界面用的本机后端：临时 SQLite 库 + 完整题库 + 一个班 + 一场发布好的考试。

    backend\\.venv\\Scripts\\python.exe desktop/qt_client/tests/dev_server.py [端口]

起来后一直跑，Ctrl+C 停。学号 26070101~05（姓名 测试甲~戊，九年级1班），密码 123456。
一场考试允许提前交卷（点完就能交），另一场按常规门槛；另有一个班级签到可开。
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "backend"))
WORK = Path(tempfile.mkdtemp(prefix="qtdev-"))
os.environ["DATABASE_URL"] = f"sqlite:///{(WORK / 'dev.db').as_posix()}"
os.environ["UPLOAD_DIR"] = str(WORK / "uploads")
os.environ["JWT_SECRET"] = "qt-dev-only"
os.environ["ADMIN_USERNAME"] = "admin"
os.environ["ADMIN_PASSWORD"] = "qt-dev-pwd"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18080
BASE = f"http://127.0.0.1:{PORT}"


def call(method, path, body=None, token=None):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if data:
        req.add_header("Content-Type", "application/json; charset=utf-8")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"{method} {path} → {exc.code} {exc.read().decode('utf-8', 'replace')}")


def main():
    import uvicorn
    from alembic import command
    from alembic.config import Config

    cfg = Config(str(ROOT / "backend" / "alembic.ini"))
    cfg.set_main_option("script_location", str(ROOT / "backend" / "alembic"))
    cfg.set_main_option("sqlalchemy.url", os.environ["DATABASE_URL"])
    command.upgrade(cfg, "head")
    from app.seed import seed
    seed(supplement=True)
    from app.main import app
    slow = int(os.environ.get("QT_DEV_SLOW_MS") or 0)
    if slow:
        # 模拟服务器慢：学生端发的每个请求都先等一会儿（量学生端在慢服务器上会不会卡界面）
        import asyncio

        @app.middleware("http")
        async def _slow(request, call_next):
            if request.headers.get("x-device-id"):
                await asyncio.sleep(slow / 1000)
            return await call_next(request)
    srv =uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning"))
    threading.Thread(target=srv.run, daemon=True).start()
    for _ in range(200):
        try:
            urllib.request.urlopen(BASE + "/api/desk/ping", timeout=1)
            break
        except Exception:  # noqa: BLE001
            time.sleep(0.1)

    body = urllib.parse.urlencode({"username": "admin", "password": "qt-dev-pwd"}).encode()
    req = urllib.request.Request(BASE + "/api/auth/login", data=body, method="POST")
    req.add_header("Content-Type", "application/x-www-form-urlencoded")
    tk = json.loads(urllib.request.urlopen(req).read().decode())["access_token"]

    cid = call("POST", "/api/classes", {"grade": "九年级", "name": "1班"}, tk)["id"]
    for i, name in enumerate(["测试甲", "测试乙", "测试丙", "测试丁", "测试戊"], start=1):
        call("POST", "/api/students", {"student_no": f"260701{i:02d}", "name": name, "class_id": cid}, tk)

    paper = call("POST", "/api/papers/generate", {"title": "期末模拟（全题型）", "by_sections": True,
                                                  "save": True, "shuffle_objective": True}, tk)
    kinds = {}
    for q in paper["questions"]:
        kinds[q["type"]] = kinds.get(q["type"], 0) + 1
    call("POST", "/api/exams", {"paper_id": paper["paper_id"], "target_class_ids": [cid],
                                "show_score": True, "early_submit": True,
                                "title": "期末模拟（允许提前交卷）"}, tk)
    paper2 = call("POST", "/api/papers/generate", {"title": "随堂测验", "by_sections": True, "save": True}, tk)
    call("POST", "/api/exams", {"paper_id": paper2["paper_id"], "target_class_ids": [cid],
                                "show_score": True, "title": "随堂测验（常规交卷门槛）"}, tk)
    print("READY", BASE, "题型", kinds, "库", WORK, flush=True)
    Path(os.environ.get("QT_DEV_TOKEN") or Path(__file__).parent / "dev_server.token").write_text(tk, encoding="utf-8")
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        srv.should_exit = True


if __name__ == "__main__":
    main()
