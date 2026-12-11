"""考试的几条规矩（2.28.0）：每次取卷重抽、重考次数、交卷频率、交卷后的排名。

三个交卷入口（网页链接 /take、学生平台、学生端 exe —— exe 走的也是 /take）共用这里，口径一致。

## 每次取卷重抽（make_draw）

只在**网页链接**、而且试卷开了「选择判断题乱序」时做：
- 按题型组卷的卷子：选择、判断、填空题从原卷同题型、同知识范围（原卷里这种题出现过的范围）的题里
  按原数量重抽，操作题不动；测评卷的范围只有本年级测评题，所以只在本年级里抽。题库不够的位置用原题补。
- 六大题的卷子：每个大题的题有各自的限定（范围、长题干、仿真类别），不重抽，只靠答题页重新打乱顺序。
重抽的这一套记成一份 ExamDraw（key 随机），交卷带着 key 按这一套判分。

## 重考次数、交卷频率（check_submit）

- 不允许重考：一个人只能交 1 次；允许重考：最多 max_attempts 次（0 = 不限）。
- 交卷频率：rate_window 分钟内一个人最多交 rate_max 次（任一为 0 = 不限）。超了回 429，
  说清还要等多久，答题页不刷新、不清空。
「一个人」：学生账号 → 学号 → 班级 + 姓名，按能认出来的最准的那个算。
"""

from __future__ import annotations

import json
import math
import random
import secrets
import threading
from datetime import timedelta

from fastapi import HTTPException

from sqlalchemy import String, case, cast, delete, distinct, func, literal, or_, select
from sqlalchemy.orm import object_session

from .. import clock
from ..models import Exam, ExamDraw, ExamSubmission
from .exam import ItemCache, load_draw_items, load_items, load_questions, wants_shuffle

REDRAW_TYPES = ("选择题", "判断题", "填空题")
# 到了截止时间还在答的，交卷再宽限这么久（网络慢、最后一秒点交卷）
CLOSE_GRACE = timedelta(minutes=5)


# ---------------------------------------------------------------- 开考 / 截止（2.35.0）
def window_state(exam: Exam, now=None) -> str:
    """closed 关着 / pending 未到开考时间 / ended 过了截止时间 / open 进行中。"""
    if not exam.is_open:
        return "closed"
    now = now or clock.now()
    if exam.open_at and now < exam.open_at:
        return "pending"
    if exam.close_at and now >= exam.close_at:
        return "ended"
    return "open"


def _hm(t) -> str:
    return t.strftime("%m-%d %H:%M")


def check_window(exam: Exam, submitting: bool = False) -> None:
    """不在开考时间里就拦下（取卷、交卷都查）。交卷在截止后宽限 CLOSE_GRACE。"""
    st = window_state(exam)
    if st == "closed":
        raise HTTPException(status_code=403, detail="这场考试已经关闭")
    if st == "pending":
        raise HTTPException(status_code=403, detail=f"这场考试 {_hm(exam.open_at)} 开考，还没到时间")
    if st == "ended":
        if submitting and clock.now() < exam.close_at + CLOSE_GRACE:
            return
        raise HTTPException(status_code=403, detail=f"这场考试已于 {_hm(exam.close_at)} 截止")
DRAW_KEEP = timedelta(days=14)


# ---------------------------------------------------------------- 重抽
def make_draw(db, exam: Exam) -> ExamDraw | None:
    """开了乱序的按题型卷子：重抽一套，存下来返回；不该重抽的返回 None。不提交。"""
    from .paper import type_pool

    paper = exam.paper
    if paper is None or not wants_shuffle(paper):
        return None
    conf = json.loads(paper.config_json or "{}")
    if conf.get("by_sections"):
        return None
    base = load_items(db, paper)
    rnd = random.SystemRandom()
    rows = [[it["id"], it.get("section") or it["type"], it.get("score") or 0] for it in base]
    taken = {it["id"] for it in base if it["type"] not in REDRAW_TYPES}
    for qtype in REDRAW_TYPES:
        pos = [i for i, it in enumerate(base) if it["type"] == qtype]
        if not pos:
            continue
        scopes = sorted({base[i]["scope"] for i in pos if base[i].get("scope")})
        pool = [q for q in type_pool(db, qtype, scopes or None, require_answer=True) if q.id not in taken]
        picked = rnd.sample(pool, min(len(pos), len(pool)))
        # 题库不够：缺的位置用原卷的题补（原题没被抽中过的优先）
        rest = [base[i]["id"] for i in pos if base[i]["id"] not in {q.id for q in picked}]
        ids = [q.id for q in picked] + rest[: len(pos) - len(picked)]
        rnd.shuffle(ids)
        for i, qid in zip(pos, ids):
            rows[i][0] = qid
            taken.add(qid)
    draw = ExamDraw(exam_id=exam.id, key=secrets.token_urlsafe(12)[:16], items_json=json.dumps(rows))
    db.add(draw)
    # 顺手清掉两周前、没人交过的老抽卷，表不会越攒越大
    used = select(ExamSubmission.draw_key).where(ExamSubmission.exam_id == exam.id)
    db.execute(delete(ExamDraw).where(ExamDraw.exam_id == exam.id,
                                      ExamDraw.created_at < clock.now() - DRAW_KEEP,
                                      ExamDraw.key.not_in(used)))
    return draw


def find_draw(db, exam: Exam, key: str | None) -> ExamDraw | None:
    key = (key or "").strip()
    if not key:
        return None
    return db.scalar(select(ExamDraw).where(ExamDraw.exam_id == exam.id, ExamDraw.key == key))


def items_for(db, exam: Exam, draw_key: str | None) -> tuple[list[dict], str]:
    """交卷 / 回看用：这份答卷答的是哪一套题。返回 (题目, 认下的 draw key)。"""
    draw = find_draw(db, exam, draw_key)
    if draw is not None:
        return load_draw_items(db, exam, json.loads(draw.items_json or "[]")), draw.key
    return load_items(db, exam.paper), ""


def all_items(db, exam: Exam) -> list[dict]:
    """成绩页、分析、导出用：原卷的题 + 这场考试里交过的各份重抽卷用到的题（按 id 去重）。

    同一道题在好几份卷子里都有时，认**最先出现**的那一份（原卷 → 各份重抽卷按存的先后）。

    2.34.0 提速（结果和以前逐字段一样）：
    - 所有卷子用到的题一次批量取回（load_questions），SQL 条数和卷子份数无关；
    - 一份重抽卷里的题如果前面全都出现过，这份卷子对结果没有任何影响，直接跳过；
    - 要处理的卷子里，同一道题同一分值只还原一次（ItemCache）。
    """
    keys = {s.draw_key for s in exam.submissions if s.draw_key}
    draws = []
    if keys:
        for draw in db.scalars(select(ExamDraw).where(ExamDraw.exam_id == exam.id, ExamDraw.key.in_(keys))):
            draws.append(json.loads(draw.items_json or "[]"))
    paper_ids = [it.question_id for it in exam.paper.items] if exam.paper else []
    qmap = load_questions(db, paper_ids + [r[0] for rows in draws for r in rows])

    out = load_items(db, exam.paper, qmap)
    seen = {it["id"] for it in out}
    cache = ItemCache()
    for rows in draws:
        # 只有这份卷子里有前面没出现过的题，才会往结果里加东西；没有就整份跳过
        if all(r[0] in seen or r[0] not in qmap for r in rows):
            continue
        for it in load_draw_items(db, exam, rows, qmap, cache):
            if it["id"] not in seen:
                seen.add(it["id"])
                out.append(it)
    return out


# ---------------------------------------------------------------- 重考次数、交卷频率
def _mine(stmt, *, student_id=None, student_no="", name="", cls=""):
    if student_id:
        return stmt.where(ExamSubmission.student_id == student_id)
    if student_no:
        return stmt.where(ExamSubmission.student_no == student_no)
    return stmt.where(ExamSubmission.student_name == name, ExamSubmission.student_class == cls)


def _span(seconds: int) -> str:
    m, s = divmod(max(1, int(seconds)), 60)
    return (f"{m} 分 {s} 秒" if s else f"{m} 分钟") if m else f"{s} 秒"


def check_submit(db, exam: Exam, *, student_id=None, student_no="", name="", cls="") -> None:
    """交卷前查：交满次数了 409，交得太勤了 429（说清还要等多久）。"""
    base = select(ExamSubmission.submitted_at).where(ExamSubmission.exam_id == exam.id)
    mine = list(db.scalars(_mine(base, student_id=student_id, student_no=student_no,
                                 name=name, cls=cls).order_by(ExamSubmission.submitted_at)))
    limit = 1 if not exam.allow_retake else int(exam.max_attempts or 0)
    if limit and len(mine) >= limit:
        raise HTTPException(
            status_code=409,
            detail=("这场考试你已经交过卷了，如需重考请联系老师" if limit == 1
                    else f"这场考试一个人最多交 {limit} 次，你已经交过卷 {limit} 次了，如需再考请联系老师"),
        )
    window, most = int(exam.rate_window or 0), int(exam.rate_max or 0)
    if window > 0 and most > 0:
        now = clock.now()
        recent = [t for t in mine if t > now - timedelta(minutes=window)]
        if len(recent) >= most:
            wait = math.ceil((recent[-most] + timedelta(minutes=window) - now).total_seconds())
            raise HTTPException(
                status_code=429,
                detail=f"提交次数过多：每 {window} 分钟最多交 {most} 次。请等 {_span(wait)}后再交卷，作答内容都还在。",
                headers={"Retry-After": str(max(1, wait))},
            )


# ---------------------------------------------------------------- 排名
def _who(s: ExamSubmission) -> str:
    if s.student_id:
        return f"id:{s.student_id}"
    if s.student_no:
        return f"no:{s.student_no}"
    return f"nm:{s.student_class}/{s.student_name}"


def rank_of(exam: Exam, sub: ExamSubmission, rows=None) -> tuple[int, int]:
    """这份答卷的分在全部交卷同学里排第几（每人取最高分）。返回 (名次, 人数)。并列算同一名。

    rows：这场考试的答卷（light_subs 取的轻量行即可）；不给就自己取（_rows_of）。"""
    best: dict[str, int] = {}
    for s in (_rows_of(exam) if rows is None else rows):
        k = _who(s)
        best[k] = max(best.get(k, s.score), s.score)
    me = max(best.get(_who(sub), sub.score), sub.score)
    best[_who(sub)] = me
    return 1 + sum(1 for v in best.values() if v > me), len(best)


def people_count(exam: Exam, rows=None) -> int:
    """交过卷的人数（一个人交几次只算一个）。rows 同 rank_of。"""
    return len({_who(s) for s in (_rows_of(exam) if rows is None else rows)})


def _rows_of(exam: Exam) -> list:
    """这场考试的答卷：已经加载过就直接用，否则只取轻量几列（不搬作答和判分明细）。"""
    if "submissions" in exam.__dict__:
        return exam.submissions
    db = object_session(exam)
    if db is None:
        return exam.submissions
    return light_subs(db, [exam.id])[exam.id]


# ---------------------------------------------------------------- 轻量答卷行（2.37.2）
_LIGHT_COLS = (
    ExamSubmission.id, ExamSubmission.exam_id, ExamSubmission.student_id, ExamSubmission.student_no,
    ExamSubmission.student_name, ExamSubmission.student_class, ExamSubmission.score,
    ExamSubmission.objective_total, ExamSubmission.subjective_total, ExamSubmission.graded_at,
    ExamSubmission.submitted_at, ExamSubmission.draw_key,
)


def light_subs(db, exam_ids) -> dict[int, list]:
    """几场考试的答卷，只取汇总、排名要用的几列，一条 SQL。返回 {考试 id: [行]}，没交卷的考试给空列表。

    行可以像答卷对象一样用 .score、.student_id 等取值；review 一列 = 有送复核的填空题
    （和 exam.has_review 同一口径，在数据库里判断，判分明细不用搬出来）。
    """
    ids = list(dict.fromkeys(int(i) for i in exam_ids))
    out: dict[int, list] = {i: [] for i in ids}
    if not ids:
        return out
    review = ExamSubmission.detail_json.like('%"review": true%').label("review")
    for r in db.execute(select(*_LIGHT_COLS, review).where(ExamSubmission.exam_id.in_(ids))):
        out[r.exam_id].append(r)
    return out


def light_awaiting(r) -> bool:
    """轻量行版的 exam.awaiting：还等着老师批。"""
    return r.graded_at is None and ((r.subjective_total or 0) > 0 or bool(r.review))


def light_summary(rows) -> dict:
    """考试列表、工作台要的汇总：份数、人数、均分、满分、待批阅份数（按轻量行在内存里算）。"""
    n = len(rows)
    return {
        "count": n,
        "people": people_count(None, rows),
        "avg": round(sum(r.score or 0 for r in rows) / n, 1) if n else None,
        "full": max(((r.objective_total or 0) + (r.subjective_total or 0) for r in rows), default=0),
        "ungraded": sum(1 for r in rows if light_awaiting(r)),
    }


_EMPTY_SUMMARY = {"count": 0, "people": 0, "avg": None, "full": 0, "ungraded": 0}
_ungraded_cache: dict = {}          # (考试 id, 指纹) -> 待批阅份数；本进程内，指纹变了自然失效
_ungraded_lock = threading.Lock()


def exam_summaries(db, exam_ids) -> dict[int, dict]:
    """几场考试的汇总（同 light_summary 的口径），在数据库里聚合，一行答卷都不搬回来。

    考试列表、工作台、指标卡用。「待批阅」要在判分明细里找送复核的填空题，这一步要扫明细，
    结果按答卷指纹（份数、最大 id、已批份数、最近批阅时间）缓存在本进程，有人交卷、阅卷、删卷就重算。
    """
    ids = list(dict.fromkeys(int(i) for i in exam_ids))
    out = {i: dict(_EMPTY_SUMMARY) for i in ids}
    if not ids:
        return out
    S = ExamSubmission
    who = case(
        (S.student_id.isnot(None), literal("id:") + cast(S.student_id, String)),
        (S.student_no != "", literal("no:") + S.student_no),
        else_=literal("nm:") + S.student_class + literal("/") + S.student_name,
    )
    rows = db.execute(
        select(S.exam_id, func.count(S.id), func.count(distinct(who)), func.sum(S.score),
               func.max(S.objective_total + S.subjective_total), func.max(S.id),
               func.count(S.graded_at), func.max(S.graded_at))
        .where(S.exam_id.in_(ids)).group_by(S.exam_id)
    ).all()
    stale = []
    for eid, n, people, total, full, max_id, n_graded, last_graded in rows:
        fp = (eid, n, max_id, n_graded, str(last_graded))
        out[eid] = {"count": n, "people": people,
                    "avg": round(float(total or 0) / n, 1) if n else None,
                    "full": round(float(full), 2) if full is not None else 0, "ungraded": 0, "_fp": fp}
        with _ungraded_lock:
            hit = _ungraded_cache.get(fp)
        if hit is None:
            stale.append(eid)
        else:
            out[eid]["ungraded"] = hit
    if stale:
        review = S.detail_json.like('%"review": true%')
        got = dict(db.execute(
            select(S.exam_id, func.count(S.id))
            .where(S.exam_id.in_(stale), S.graded_at.is_(None), or_(S.subjective_total > 0, review))
            .group_by(S.exam_id)
        ).all())
        with _ungraded_lock:
            if len(_ungraded_cache) > 2000:
                _ungraded_cache.clear()
            for eid in stale:
                out[eid]["ungraded"] = int(got.get(eid, 0))
                _ungraded_cache[out[eid]["_fp"]] = out[eid]["ungraded"]
    for v in out.values():
        v.pop("_fp", None)
        # 和按行算的口径一致：分数是整数时给整数（Points 列存的是 show() 过的值）
        if isinstance(v["full"], float) and v["full"].is_integer():
            v["full"] = int(v["full"])
    return out


# ---------------------------------------------------------------- 答卷用时（2.31.1）
MAX_ANSWER_SECONDS = 24 * 3600


def answer_seconds(db, exam: Exam, raw, draw_key: str = "") -> int | None:
    """交卷时报上来的「从开考到交卷用了多少秒」→ 存进答卷的值。

    时间是答题页 / exe 自己计的（开考时间记在本机，刷新、断网都接着算）。
    不合理的（负数、超过一天、不是数）当没报。开了乱序重抽的卷子，服务端知道这套题
    是什么时候取的，报上来的比它还长就按服务端的算。
    """
    try:
        sec = int(raw)
    except (TypeError, ValueError):
        return None
    if sec < 0 or sec > MAX_ANSWER_SECONDS:
        return None
    draw = find_draw(db, exam, draw_key) if draw_key else None
    if draw is not None and draw.created_at:
        bound = int((clock.now() - draw.created_at).total_seconds()) + 60
        if bound >= 0:
            sec = min(sec, bound)
    return sec


def fmt_seconds(sec: int | None) -> str:
    """答卷用时给人看：「12分05秒」，不到一分钟「45秒」，没记录是空串。"""
    if sec is None:
        return ""
    m, s = divmod(int(sec), 60)
    return f"{m}分{s:02d}秒" if m else f"{s}秒"
