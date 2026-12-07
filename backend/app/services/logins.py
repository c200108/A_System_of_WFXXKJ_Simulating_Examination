"""登录记录与「还在用初始密码」标记（2.35.0，v2 界面用）。

- 每次登录（教师、学生网页、学生端 exe）记一条 LoginLog，更新 last_login_at；
- students.pwd_initial：还在用初始密码。登录、改密时明文在手，当场就能定；
  升级前的老账号和导入的新账号是空（没核对），由 kick_scan() 起的后台线程慢慢补 ——
  bcrypt 核对一次要几百毫秒，几千个学生不能放在列表接口里现算。
"""

from __future__ import annotations

import threading
from datetime import timedelta

from fastapi import Request
from sqlalchemy import delete, event, inspect, select
from sqlalchemy.orm import Session

from ..models import LoginLog, Student, now_local
from ..security import verify_password

KEEP_PER_USER = 50          # 每人留最近这么多条
NAME_LOGIN_PASSWORD = "123456"


def _ip(request: Request | None) -> str:
    if request is None:
        return ""
    ip = (request.headers.get("x-real-ip") or "").strip()
    if not ip and request.client:
        ip = request.client.host or ""
    return ip[:64]


def _agent(request: Request | None) -> str:
    if request is None:
        return ""
    return (request.headers.get("user-agent") or "")[:255]


def record(db: Session, kind: str, row, request: Request | None, ok: bool = True) -> None:
    """记一次登录。row 是 User 或 Student。成功的才更新 last_login_at。调用方负责 commit。"""
    at = now_local()
    db.add(LoginLog(kind=kind, user_id=row.id, at=at, ip=_ip(request), agent=_agent(request), ok=ok))
    if ok:
        row.last_login_at = at
    # 只留最近 KEEP_PER_USER 条，表不会越长越大
    old = db.scalars(
        select(LoginLog.id).where(LoginLog.kind == kind, LoginLog.user_id == row.id)
        .order_by(LoginLog.at.desc(), LoginLog.id.desc()).offset(KEEP_PER_USER)
    ).all()
    if old:
        db.execute(delete(LoginLog).where(LoginLog.id.in_(old)))


def recent(db: Session, kind: str, user_id: int, limit: int = 10) -> list[LoginLog]:
    return list(db.scalars(
        select(LoginLog).where(LoginLog.kind == kind, LoginLog.user_id == user_id)
        .order_by(LoginLog.at.desc(), LoginLog.id.desc()).limit(limit)
    ))


def device_of(agent: str) -> str:
    """把 User-Agent 收成「Windows · Chrome 69」这样一句。认不出就原样截短。"""
    ua = agent or ""
    if not ua:
        return "—"
    osn = ("Windows" if "Windows" in ua else "Android" if "Android" in ua
           else "iOS" if ("iPhone" in ua or "iPad" in ua) else "macOS" if "Mac OS" in ua
           else "Linux" if "Linux" in ua else "")
    br = ""
    import re

    for pat, name in ((r"Edg/(\d+)", "Edge"), (r"OPR/(\d+)", "Opera"), (r"Firefox/(\d+)", "Firefox"),
                      (r"Chrome/(\d+)", "Chrome"), (r"Version/(\d+).*Safari", "Safari")):
        m = re.search(pat, ua)
        if m:
            br = f"{name} {m.group(1)}"
            break
    if "python" in ua.lower() or "WFXX" in ua:
        br = br or "学生端程序"
    out = " · ".join(x for x in (osn, br) if x)
    return out or ua[:40]


# ------------------------------------------------------------ 初始密码标记
def initial_by_plain(row: Student, plain: str) -> bool:
    """明文在手时判断：是不是初始密码（123456，或老账号的学号初始密码）。"""
    from ..routers.students import legacy_initial_password

    return plain in (NAME_LOGIN_PASSWORD, legacy_initial_password(row.student_no))


def check_initial(row: Student) -> bool:
    """只有哈希时的核对（慢，两次 bcrypt）。"""
    from ..routers.students import still_initial

    return still_initial(row)


@event.listens_for(Student.password_hash, "set")
def _hash_changed(target: Student, value, old, initiator):
    """改了密码哈希（重置、批量重置、老师改密……）就把标记清掉，等核对；
    知道明文的地方紧接着会自己把标记写对。新建的对象不动（构造时字段顺序不定）。"""
    try:
        persistent = inspect(target).persistent
    except Exception:  # noqa: BLE001
        persistent = False
    if persistent and value != old:
        target.pwd_initial = None


_scan_lock = threading.Lock()
_scanning = False


def scan_unknown(db: Session, limit: int = 200) -> int:
    """把 pwd_initial 为空的学生核对一批。返回核对了几个。"""
    rows = db.scalars(select(Student).where(Student.pwd_initial.is_(None)).limit(limit)).all()
    for r in rows:
        r.pwd_initial = check_initial(r)
    if rows:
        db.commit()
    return len(rows)


def kick_scan() -> None:
    """有没核对的就起一个后台线程补，已经在跑就不再起。测试里关掉（PWD_SCAN=0）。"""
    global _scanning
    import os

    if os.environ.get("PWD_SCAN") == "0":
        return
    with _scan_lock:
        if _scanning:
            return
        _scanning = True

    def run():
        global _scanning
        from ..database import SessionLocal

        try:
            while True:
                db = SessionLocal()
                try:
                    n = scan_unknown(db, limit=50)
                finally:
                    db.close()
                if not n:
                    break
        except Exception:  # noqa: BLE001  后台补标记失败不影响任何功能，下次再补
            pass
        finally:
            with _scan_lock:
                _scanning = False

    threading.Thread(target=run, name="pwd-initial-scan", daemon=True).start()


def since(days: int):
    return now_local() - timedelta(days=days)
