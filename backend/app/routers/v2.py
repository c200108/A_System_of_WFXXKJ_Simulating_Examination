"""v2 界面（2.35.0）要的汇总接口：工作台、全局搜索、消息提醒、考试指标、班级在线人数、打字对比。

全是只读汇总，权限口径和原有接口一致：
- 考试：管理员看全部；老师看自己发的 + 管理员发的（exams._visible）；
- 学生：老师只看名下班级的（students._scope / _mine）；
- 反馈待审核、系统版本只给管理员。
v1 经典界面不调这些接口。
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, load_only

from .. import clock
from ..database import get_db
from ..deps import get_current_user
from ..models import (
    ChangelogEntry,
    ClientOnline,
    Exam,
    ExamSubmission,
    Feedback,
    Paper,
    Question,
    SchoolClass,
    Student,
    TypingRecord,
    User,
)
from ..services import logins
from ..services.checkin import ONLINE_SECONDS
from ..services.exam_rules import exam_summaries, window_state
from .exams import _visible as visible_exams
from .students import _mine, _scope

router = APIRouter(prefix="/api/v2", tags=["v2 界面汇总"])


def _day0(t: datetime) -> datetime:
    return t.replace(hour=0, minute=0, second=0, microsecond=0)


def _week0(t: datetime) -> datetime:
    """本周一 0 点。"""
    return _day0(t) - timedelta(days=t.weekday())


def _full(s: ExamSubmission) -> float:
    return (s.objective_total or 0) + (s.subjective_total or 0)


def _rate(subs) -> float | None:
    rates = [(s.score or 0) / _full(s) * 100 for s in subs if _full(s) > 0]
    return round(sum(rates) / len(rates), 1) if rates else None


def _pct(now_v: float, before: float) -> float | None:
    """较上一期变了百分之几；上一期是 0 时没法算，返回 None。"""
    if not before:
        return None
    return round((now_v - before) / before * 100)


def _exams(db: Session, me: User) -> list[Exam]:
    return list(db.scalars(visible_exams(select(Exam), me, db).order_by(Exam.id.desc())))


def _subs_since(db: Session, exam_ids: list[int], since: datetime) -> list[ExamSubmission]:
    if not exam_ids:
        return []
    # 只取统计要用的几列，作答和判分明细不搬（2.37.2）
    return list(db.scalars(select(ExamSubmission).options(load_only(*_SUB_COLS)).where(
        ExamSubmission.exam_id.in_(exam_ids), ExamSubmission.submitted_at >= since)))


_SUB_COLS = (ExamSubmission.id, ExamSubmission.exam_id, ExamSubmission.submitted_at, ExamSubmission.score,
             ExamSubmission.objective_total, ExamSubmission.subjective_total, ExamSubmission.student_id,
             ExamSubmission.student_no, ExamSubmission.student_name, ExamSubmission.student_class)


def _brief(e: Exam, summ: dict) -> dict:
    """summ：这场考试的答卷汇总（exam_summaries，数据库里聚合，2.37.2）。"""
    return {
        "id": e.id, "title": e.title, "state": window_state(e),
        "classes": e.target_classes or "", "people": summ["people"], "count": summ["count"],
        "avg": summ["avg"], "full": summ["full"],
        "open_at": e.open_at, "close_at": e.close_at, "created_at": e.created_at,
        "ungraded": summ["ungraded"],
    }


def _initial_count(db: Session, me: User) -> int:
    stmt = _mine(select(func.count()).select_from(Student), _scope(db, me)).where(
        Student.is_active.is_(True), Student.pwd_initial.is_(True))
    if db.scalar(_mine(select(func.count()).select_from(Student), _scope(db, me))
                 .where(Student.pwd_initial.is_(None))):
        logins.kick_scan()
    return db.scalar(stmt) or 0


# ================================================================ 工作台
@router.get("/dashboard", summary="工作台：指标、最近考试、待办、近 7 天交卷")
def dashboard(me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    now = clock.now()
    today, week = _day0(now), _week0(now)
    exams = _exams(db, me)
    ids = [e.id for e in exams]
    states = [window_state(e) for e in exams]

    recent = _subs_since(db, ids, today - timedelta(days=13))
    t_today = [s for s in recent if s.submitted_at >= today]
    t_yday = [s for s in recent if today - timedelta(days=1) <= s.submitted_at < today]
    w_this = [s for s in recent if s.submitted_at >= week]
    w_last = [s for s in recent if week - timedelta(days=7) <= s.submitted_at < week]
    if week - timedelta(days=7) < today - timedelta(days=13):
        w_last = _subs_since(db, ids, week - timedelta(days=7))
        w_last = [s for s in w_last if s.submitted_at < week]
    rate_this, rate_last = _rate(w_this), _rate(w_last)

    q_total = db.scalar(select(func.count()).select_from(Question).where(Question.is_deleted.is_(False))) or 0
    q_week = db.scalar(select(func.count()).select_from(Question).where(
        Question.is_deleted.is_(False), Question.created_at >= week)) or 0

    days = []
    for i in range(6, -1, -1):
        d0 = today - timedelta(days=i)
        n = sum(1 for s in recent if d0 <= s.submitted_at < d0 + timedelta(days=1))
        days.append({"date": d0.strftime("%m-%d"), "count": n, "today": i == 0})

    todos = []
    for e in exams:
        if window_state(e) == "open" and e.close_at and e.close_at - now <= timedelta(hours=48):
            todos.append({"kind": "exam", "tag": "考试", "text": f"「{e.title}」将于 {e.close_at:%m-%d %H:%M} 截止",
                          "link": "/js/exams", "action": "查看"})
    mine = [e for e in exams if e.created_by == me.id or me.role == "admin"]
    summ = exam_summaries(db, [e.id for e in mine] + [e.id for e in exams[:5]])
    ungraded = sum(summ[e.id]["ungraded"] for e in mine)
    if ungraded:
        todos.append({"kind": "grade", "tag": "阅卷", "text": f"{ungraded} 份答卷的操作题还没评阅",
                      "link": "/js/exams", "action": "去阅卷"})
    init_n = _initial_count(db, me)
    if init_n:
        todos.append({"kind": "account", "tag": "账号", "text": f"{init_n} 名学生仍在使用初始密码",
                      "link": "/js/students?filter=initial", "action": "提醒"})
    if me.role == "admin":
        fb = db.scalar(select(func.count()).select_from(Feedback).where(Feedback.status == "pending")) or 0
        if fb:
            todos.append({"kind": "feedback", "tag": "反馈", "text": f"{fb} 条反馈待审核",
                          "link": "/js/feedback?tab=pending", "action": "去处理"})

    return {
        "now": now,
        "running": states.count("open"),
        "pending": states.count("pending"),
        "today_subs": len(t_today),
        "yesterday_subs": len(t_yday),
        "today_change": _pct(len(t_today), len(t_yday)),
        "week_rate": rate_this,
        "last_week_rate": rate_last,
        "week_rate_diff": round(rate_this - rate_last, 1) if rate_this is not None and rate_last is not None else None,
        "questions": q_total,
        "questions_week": q_week,
        "recent": [_brief(e, summ[e.id]) for e in exams[:5]],
        "todos": todos,
        "days": days,
        "days_total": sum(d["count"] for d in days),
    }


# ================================================================ 考试页指标
@router.get("/exam-stats", summary="考试页指标卡：进行中、今日交卷、待复核、全部")
def exam_stats(me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    now = clock.now()
    today = _day0(now)
    exams = _exams(db, me)
    states = [window_state(e) for e in exams]
    subs = _subs_since(db, [e.id for e in exams], today - timedelta(days=1))
    t = sum(1 for s in subs if s.submitted_at >= today)
    y = len(subs) - t
    ungraded = sum(v["ungraded"] for v in exam_summaries(db, [e.id for e in exams]).values())
    return {
        "total": len(exams), "running": states.count("open"), "pending": states.count("pending"),
        "closed": states.count("closed") + states.count("ended"),
        "today_subs": t, "yesterday_subs": y, "today_change": _pct(t, y), "ungraded": ungraded,
    }


# ================================================================ 全局搜索
@router.get("/search", summary="全局搜索：学生、考试、试卷、题目")
def search(q: str = Query("", max_length=64), me: User = Depends(get_current_user),
           db: Session = Depends(get_db)):
    kw = (q or "").strip()
    if not kw:
        return {"groups": []}
    like = f"%{kw}%"
    groups = []

    stu = db.scalars(_mine(select(Student), _scope(db, me)).where(
        or_(Student.name.like(like), Student.student_no.like(like))).order_by(Student.student_no).limit(8))
    items = [{"title": s.name, "sub": f"{s.student_class or '未分班'} · {s.student_no}",
              "link": f"/js/students/{s.id}/insight"} for s in stu]
    if items:
        groups.append({"name": "学生", "items": items})

    ex = db.scalars(visible_exams(select(Exam).where(Exam.title.like(like)), me, db)
                    .order_by(Exam.id.desc()).limit(6))
    ex = list(ex)
    summ = exam_summaries(db, [e.id for e in ex])
    items = [{"title": e.title, "sub": f"{summ[e.id]['people']} 人交卷 · {e.created_at:%m-%d}",
              "link": f"/js/exams?q={e.title}"} for e in ex]
    if items:
        groups.append({"name": "考试", "items": items})

    ps = db.scalars(select(Paper).where(Paper.is_hidden.is_(False), Paper.title.like(like))
                    .order_by(Paper.id.desc()).limit(6))
    items = [{"title": p.title, "sub": f"{p.code} · {len(p.items)} 题 · {p.created_at:%m-%d}",
              "link": f"/js/paper?load={p.id}"} for p in ps]
    if items:
        groups.append({"name": "试卷", "items": items})

    qs = db.scalars(select(Question).where(
        Question.is_deleted.is_(False), or_(Question.code.like(like), Question.stem.like(like)))
        .order_by(Question.id.desc()).limit(6))
    items = [{"title": (x.stem or "").replace("\n", " ")[:40], "sub": f"{x.code or ''} · {x.type} · {x.scope}",
              "link": f"/js/bank?kw={x.code or kw}"} for x in qs]
    if items:
        groups.append({"name": "题目", "items": items})
    return {"groups": groups}


# ================================================================ 消息提醒
@router.get("/notices", summary="消息提醒：近 3 天交卷、快截止的考试、待审核反馈、系统更新")
def notices(me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """不单独建表：消息都是从现有数据现算的，已读状态记在浏览器里（按时间比）。"""
    now = clock.now()
    exams = _exams(db, me)
    by_id = {e.id: e for e in exams}
    out = []

    subs = _subs_since(db, list(by_id), now - timedelta(days=3))
    per: dict[int, list] = defaultdict(list)
    for s in subs:
        per[s.exam_id].append(s)
    for eid, ss in per.items():
        last = max(s.submitted_at for s in ss)
        out.append({"key": f"sub-{eid}-{len(ss)}", "kind": "sub", "tag": "交卷", "title": by_id[eid].title,
                    "desc": f"近 3 天新交 {len(ss)} 份答卷", "at": last, "link": "/js/exams"})

    for e in exams:
        if window_state(e) == "open" and e.close_at and e.close_at - now <= timedelta(hours=48):
            out.append({"key": f"close-{e.id}", "kind": "close", "tag": "截止", "title": e.title,
                        "desc": f"将于 {e.close_at:%m-%d %H:%M} 截止", "at": e.close_at - timedelta(hours=24),
                        "link": "/js/exams"})

    if me.role == "admin":
        fb = db.scalars(select(Feedback).where(Feedback.status == "pending").order_by(Feedback.id.desc())).all()
        if fb:
            out.append({"key": f"fb-{fb[0].id}-{len(fb)}", "kind": "feedback", "tag": "反馈", "title": "反馈待审核",
                        "desc": f"{len(fb)} 条反馈等你处理", "at": fb[0].created_at,
                        "link": "/js/feedback?tab=pending"})
        from .community import version_key

        rows = db.execute(select(ChangelogEntry.version, ChangelogEntry.released_on).distinct()).all()
        if rows:
            ver, day = max(rows, key=lambda r: (r[1], version_key(r[0])))
            at = datetime(day.year, day.month, day.day) if day else now
            out.append({"key": f"ver-{ver}", "kind": "system", "tag": "系统",
                        "title": f"系统已更新到 {ver}", "desc": "查看本次更新内容",
                        "at": at, "link": "/js/changelog"})

    out.sort(key=lambda x: x["at"] or now, reverse=True)
    return {"items": out[:20], "now": now}


# ================================================================ 班级在线人数
@router.get("/class-online", summary="各班此刻在线的学生端数量")
def class_online(me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    since = clock.now() - timedelta(seconds=max(ONLINE_SECONDS, 60))
    rows = db.execute(
        select(Student.class_id, func.count()).join(ClientOnline, ClientOnline.student_id == Student.id)
        .where(ClientOnline.last_seen >= since, Student.class_id.is_not(None)).group_by(Student.class_id)
    ).all()
    return {str(cid): n for cid, n in rows}


# ================================================================ 打字对比
@router.get("/typing-compare", summary="打字学情指标卡：本周 / 上周练习次数、最快一名、中英文平均速度")
def typing_compare(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    now = clock.now()
    week = _week0(now)
    this_n = db.scalar(select(func.count()).select_from(TypingRecord).where(TypingRecord.created_at >= week)) or 0
    last_n = db.scalar(select(func.count()).select_from(TypingRecord).where(
        TypingRecord.created_at >= week - timedelta(days=7), TypingRecord.created_at < week)) or 0
    top = db.scalars(select(TypingRecord).where(TypingRecord.speed > 0)
                     .order_by(TypingRecord.speed.desc(), TypingRecord.id).limit(1)).first()
    speeds = dict(db.execute(select(TypingRecord.module, func.avg(TypingRecord.speed))
                             .where(TypingRecord.speed > 0).group_by(TypingRecord.module)).all())
    return {
        "week": this_n, "last_week": last_n, "week_change": _pct(this_n, last_n),
        "fastest": {"speed": top.speed, "name": top.student_name, "class": top.student_class,
                    "module": top.module} if top else None,
        "zh_speed": round(speeds["中文"]) if speeds.get("中文") else None,
        "en_speed": round(speeds["英文"]) if speeds.get("英文") else None,
    }


# ================================================================ 学生名单指标
@router.get("/student-stats", summary="学生页指标卡：总数、班级数、今日 / 近 7 天登录、初始密码、停用")
def student_stats(me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    now = clock.now()
    scope = _scope(db, me)
    base = _mine(select(func.count()).select_from(Student), scope)
    cls_n = db.scalar(_mine(select(func.count(func.distinct(Student.class_id))), scope)
                      .where(Student.class_id.is_not(None))) or 0
    return {
        "total": db.scalar(base) or 0,
        "classes": cls_n,
        "today_login": db.scalar(base.where(Student.last_login_at >= _day0(now))) or 0,
        "week_login": db.scalar(base.where(Student.last_login_at >= now - timedelta(days=7))) or 0,
        "initial": _initial_count(db, me),
        "unchecked": db.scalar(base.where(Student.pwd_initial.is_(None))) or 0,
        "disabled": db.scalar(base.where(Student.is_active.is_(False))) or 0,
        "struggling": db.scalar(base.where(Student.struggling.is_(True))) or 0,
    }


# 班级卡要的「我带的班」：前端用 /api/classes 的 owner_id 自己算，不另开接口
_ = SchoolClass
