"""教师端：发布考试、查成绩、导出。全部需要登录。

**考试是按人隔离的**，分「看得到」和「改得动」两层：

    谁          看得到                        改得动
    管理员      全部                          全部
    老师        自己发的 + 管理员发的         只有自己发的

管理员发的多半是全校统考，老师要能查自己班的成绩，但不该能动那份卷子的
开关，更不该删掉。别的老师发的考试仍然互相看不见。

三个函数管这件事：`_visible`（列表）、`_can_edit`（判权限）、`_get`（取单个）。
每个接口都得从它们拿考试对象，不要再自己 db.get(Exam, ...)。
看不到的一律回 404 而不是 403 —— 连"这个 id 存在"都不告诉；
看得到但改不动的回 403，并说清为什么。
"""

import io
import json
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Response
from openpyxl import Workbook
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import clock
from ..database import get_db
from ..deps import get_current_user
from ..models import Exam, ExamSubmission, Paper, SchoolClass, Student, User
from ..routers.classes import owned_class_ids
from ..schemas import ExamCreate, ExamOut, ExamUpdate, IdsIn, ManualGradeIn, SubmissionOut
from ..services import recycle, result_cache
from ..services.paper import num, show
from ..services.analysis import analyze
from ..services import exam as exam_svc
from ..siteconfig import site
from ..services.exam import (
    apply_manual,
    group_items,
    has_scores,
    exam_duration,
    load_items,
    new_token,
    question_stats,
    regrade_sim,
)

from ..services.exam_rules import (
    all_items, exam_summaries, fmt_seconds, items_for, people_count, window_state,
)

router = APIRouter(prefix="/api/exams", tags=["考试"])

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _to_out(exam: Exam, db: Session | None = None, summ: dict | None = None,
            class_ids: dict | None = None) -> ExamOut:
    """summ：这场考试的答卷汇总（exam_summaries，列表页一次查好传进来）；class_ids：{班级名: id}（同上）。"""
    item = ExamOut.model_validate(exam)
    if summ is None and db is not None:
        summ = exam_summaries(db, [exam.id])[exam.id]
    if summ is None:   # 没给会话：按完整答卷算，口径一样
        subs = exam.submissions
        summ = {"count": len(subs), "people": people_count(exam, subs),
                "avg": round(sum(s.score for s in subs) / len(subs), 1) if subs else None,
                "full": max((s.objective_total + s.subjective_total for s in subs), default=0),
                "ungraded": sum(1 for s in subs if exam_svc.awaiting(s))}
    item.submission_count = summ["count"]
    item.student_count = summ["people"]
    item.paper_duration = exam.paper.duration if exam.paper else ""
    item.state = window_state(exam)
    item.avg_score = summ["avg"]
    item.full_score = summ["full"]
    # 还有几份卷子的操作题没批完。graded_at 只在**全批完**时才落，
    # 所以这个数不会因为批了一半就归零（见 grade_manual）。
    item.ungraded_count = summ["ungraded"]

    # 存的是班级名（历史数据不受改名影响），界面上要回填下拉得换成 id
    names = [c.strip() for c in (exam.target_classes or "").split(",") if c.strip()]
    if names and db is not None:
        if class_ids is None:
            class_ids = {c.display: c.id for c in db.scalars(select(SchoolClass)).all()}
        item.target_class_ids = [class_ids[n] for n in names if n in class_ids]
    return item


def _naive(t):
    """带时区的时间换成系统时间（clock 口径，不带时区）；本来就不带的原样用。"""
    if t is None or t.tzinfo is None:
        return t
    from .. import clock

    return (t.astimezone().replace(tzinfo=None) + clock.offset()).replace(microsecond=0)


def _check_times(open_at, close_at) -> None:
    if open_at and close_at and close_at <= open_at:
        raise HTTPException(status_code=400, detail="截止时间要晚于开考时间")


def _resolve_targets(db: Session, user: User, class_ids: list[int]) -> str:
    """把要发的班算成一串班级名存起来。

    规则：
    - 管理员不选班 = 发给全体学生（存空串）；
    - 老师不选班 = 发给自己名下的全部班；
    - 老师选了班，必须都是自己名下的，选到别人的班直接拒绝。

    存班级名而不是 id，是为了让历史考试不受班级改名／删班的影响 ——
    这一点和成绩单里冗余存班级名是同一个道理。
    """
    owned = owned_class_ids(db, user)

    if user.role != "admin":
        if not owned:
            raise HTTPException(
                status_code=400,
                detail="你名下还没有班级，没法发考试。请管理员在「班级」页面把班分给你。",
            )
        wanted = set(class_ids) if class_ids else set(owned)
        outside = wanted - owned
        if outside:
            rows = db.scalars(select(SchoolClass).where(SchoolClass.id.in_(outside))).all()
            names = "、".join(c.display for c in rows) or "某些班"
            raise HTTPException(
                status_code=403, detail=f"「{names}」不是你带的班，只能给自己的班发考试"
            )
    else:
        if not class_ids:
            return ""  # 管理员不选 = 全体学生
        wanted = set(class_ids)

    rows = db.scalars(
        select(SchoolClass).where(SchoolClass.id.in_(wanted))
    ).all()
    if not rows:
        raise HTTPException(status_code=400, detail="选中的班级都不存在了，刷新看看")
    return ",".join(sorted(c.display for c in rows))


def _admin_ids(db: Session):
    """管理员的 user id 子查询。管理员发的考试全校老师都看得到。"""
    return select(User.id).where(User.role == "admin")


def _visible(stmt, user: User, db: Session):
    """看得到哪些考试。

    - 管理员：全部；
    - 老师：自己发的 + **管理员发的**（后者只能看成绩，改不了也删不了）。

    别人发的考试仍然互相看不到 —— 隔离的是老师之间，不是老师和管理员之间。
    """
    if user.role == "admin":
        return stmt
    return stmt.where(
        or_(Exam.created_by == user.id, Exam.created_by.in_(_admin_ids(db)))
    )


def _can_edit(db: Session, exam: Exam, user: User) -> bool:
    """能不能改这场考试。管理员都能改；老师只能改自己发的。

    管理员发的考试老师看得到，但改不了 —— 全校统考的开关不该让任课老师动。
    """
    return user.role == "admin" or exam.created_by == user.id


def _get(db: Session, exam_id: int, user: User, *, edit: bool = False) -> Exam:
    """取一场考试。

    edit=True 时要求有修改权，没有就 403 并说清为什么；
    edit=False 只要求看得到，看不到一律 404（连"这个 id 存在"都不告诉）。
    """
    exam = db.get(Exam, exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")

    if user.role != "admin":
        owner = db.get(User, exam.created_by) if exam.created_by else None
        visible = exam.created_by == user.id or (owner and owner.role == "admin")
        if not visible:
            raise HTTPException(status_code=404, detail="考试不存在")

    if edit and not _can_edit(db, exam, user):
        raise HTTPException(
            status_code=403,
            detail="这是管理员发布的考试，你可以查看成绩，但不能修改设置或删除。",
        )
    return exam


def _duration(raw) -> str:
    """考试时长：空 = 用试卷上的；要填就是 1~600 的整数分钟。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    if not text.isdigit() or not 1 <= int(text) <= 600:
        raise HTTPException(status_code=400, detail="考试时长填 1~600 的整数（分钟），留空就用试卷上的时长")
    return str(int(text))


@router.post("", response_model=ExamOut, summary="把一份存档试卷发布成考试")
def create_exam(
    body: ExamCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    paper = db.get(Paper, body.paper_id)
    if not paper:
        raise HTTPException(status_code=404, detail="试卷不存在，请先在组卷页勾选「把这套卷子存档」")
    if not paper.items:
        raise HTTPException(status_code=400, detail="这份试卷没有题目")

    body.open_at, body.close_at = _naive(body.open_at), _naive(body.close_at)
    _check_times(body.open_at, body.close_at)
    exam = Exam(
        paper_id=paper.id,
        title=body.title or paper.title,
        token=new_token(),
        is_open=body.is_open,
        allow_retake=body.allow_retake,
        show_score=body.show_score,
        show_answer=body.show_answer,
        early_submit=body.early_submit,
        duration=_duration(body.duration),
        max_attempts=body.max_attempts or 0,
        rate_window=body.rate_window or 0,
        rate_max=body.rate_max or 0,
        open_at=body.open_at,
        close_at=body.close_at,
        target_classes=_resolve_targets(db, user, body.target_class_ids),
        created_by=user.id,
    )
    db.add(exam)
    db.commit()
    db.refresh(exam)
    return _to_out(exam, db)


@router.get("", response_model=list[ExamOut], summary="考试列表")
def list_exams(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(_visible(select(Exam), user, db).order_by(Exam.id.desc())).all()

    # 老师的列表里现在混着管理员发的考试，所以两边都要标出「谁发的」，
    # 否则老师分不清哪几场是自己的、哪几场只能看
    owner_ids = {e.created_by for e in rows if e.created_by}
    owners = (
        {u.id: u for u in db.scalars(select(User).where(User.id.in_(owner_ids)))}
        if owner_ids
        else {}
    )

    # 2.37.2：答卷汇总一条 SQL 只取几列，班级名表也只查一次（原来每场考试各查一遍、还整份搬答卷）
    summ = exam_summaries(db, [e.id for e in rows])
    class_ids = {c.display: c.id for c in db.scalars(select(SchoolClass)).all()}
    out = []
    for e in rows:
        item = _to_out(e, db, summ[e.id], class_ids)
        owner = owners.get(e.created_by or 0)
        item.owner_name = (owner.name or owner.username) if owner else "未知"
        item.can_edit = _can_edit(db, e, user)
        out.append(item)
    return out


@router.get("/{exam_id}", response_model=ExamOut, summary="考试详情")
def get_exam(exam_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _to_out(_get(db, exam_id, user), db)


@router.patch("/{exam_id}", response_model=ExamOut, summary="改考试设置（开关、是否给学生看分数等）")
def update_exam(
    exam_id: int,
    body: ExamUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    exam = _get(db, exam_id, user, edit=True)
    data = body.model_dump(exclude_unset=True)

    # 改考试名（2.31.1）：只改这场考试，存档试卷的名字不动
    if "title" in data:
        title = (data["title"] or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="考试名称不能为空")
        if len(title) > 128:
            raise HTTPException(status_code=400, detail="考试名称太长（最多 128 个字）")
        data["title"] = title
    # 改发放范围要重新走一遍归属校验，别让人绕过创建时的限制
    if "target_class_ids" in data:
        exam.target_classes = _resolve_targets(db, user, data.pop("target_class_ids") or [])
    if "duration" in data:
        data["duration"] = _duration(data["duration"])
    for k in ("max_attempts", "rate_window", "rate_max"):
        if k in data and data[k] is None:
            data[k] = 0
    for k in ("open_at", "close_at"):
        if k in data:
            data[k] = _naive(data[k])
    _check_times(data.get("open_at", exam.open_at), data.get("close_at", exam.close_at))

    for k, v in data.items():
        setattr(exam, k, v)
    db.commit()
    db.refresh(exam)
    return _to_out(exam, db)


@router.delete("/{exam_id}", summary="删除考试（连同答卷）")
def delete_exam(exam_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    exam = _get(db, exam_id, user, edit=True)
    # 先进回收站（连同答卷），7 天内能还原
    recycle.trash(db, user, "exam", f"考试「{exam.title}」", Exam, [exam.id],
                  detail=f"含 {len(exam.submissions)} 份答卷")
    db.delete(exam)
    db.commit()
    return {"ok": True}


class GradeScope:
    """这位老师批得了哪些答卷：**只批自己带的班**，别的班只能看（2.12.1）。

    管理员不设限。答卷认班级两样都看：交卷的学生现在在哪个班（学生调过班也跟着走），
    和答卷上记的班级名（学生账号删了、或者是老数据没挂账号的）。
    一场考试要判断几十份答卷，班级只查一次。
    """

    def __init__(self, db: Session, user: User):
        from .classes import owned_class_ids

        self.db = db
        self.ids = owned_class_ids(db, user)
        self.names = set()
        if self.ids:
            self.names = {c.display for c in db.scalars(select(SchoolClass).where(SchoolClass.id.in_(self.ids)))}

    def allows(self, sub: ExamSubmission) -> bool:
        if self.ids is None:
            return True
        if (sub.student_class or "") in self.names:
            return True
        st = self.db.get(Student, sub.student_id) if sub.student_id else None
        return bool(st and st.class_id in self.ids)


NOT_MY_CLASS = "这份答卷是「{cls}」的，不是你带的班，只能查看；请该班老师批改"


def _sub_out(db: Session, sub: ExamSubmission, grade: "GradeScope | None" = None) -> SubmissionOut:
    item = SubmissionOut.model_validate(sub)
    item.full_score = sub.objective_total + sub.subjective_total
    detail = json.loads(sub.detail_json or "[]")
    # 没设分值的老卷子（subjective_total 为 0）操作题不计分，没什么可阅的 ——
    # 原来这里照样报「阅卷 12」，点进去保存又被拒绝（grade_manual 回 400），是条死路
    item.pending_manual = exam_svc.pending_of(sub, detail)
    if sub.graded_by:
        grader = db.get(User, sub.graded_by)
        item.graded_by_name = (grader.name or grader.username) if grader else ""
    item.can_grade = grade.allows(sub) if grade else True
    return item


@router.get("/{exam_id}/submissions", response_model=list[SubmissionOut], summary="成绩列表")
def list_submissions(
    exam_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    exam = _get(db, exam_id, user)
    rows = sorted(exam.submissions, key=lambda s: (-s.score, s.student_no))
    grade = GradeScope(db, user)
    return [_sub_out(db, s, grade) for s in rows]


@router.get("/{exam_id}/submissions/{sub_id}", summary="某个学生的答卷明细")
def submission_detail(
    exam_id: int,
    sub_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    exam = _get(db, exam_id, user)  # 先校验这场考试归不归你，再取答卷
    sub = db.get(ExamSubmission, sub_id)
    if not sub or sub.exam_id != exam_id:
        raise HTTPException(status_code=404, detail="答卷不存在")
    # 重抽过的答卷按它那一套找题干（2.28.0）
    items = {it["id"]: it for it in items_for(db, exam, sub.draw_key)[0]}
    detail = json.loads(sub.detail_json or "[]")
    for d in detail:
        it = items.get(d["id"])
        if it:
            d["stem"] = it["stem"]
            d["options"] = it["options"]
            d["scope"] = it["scope"]

    grader = db.get(User, sub.graded_by) if sub.graded_by else None
    return {
        "id": sub.id,
        "student_name": sub.student_name,
        "student_class": sub.student_class,
        "student_no": sub.student_no,
        "score": sub.score,
        "right_count": sub.right_count,
        "objective_count": sub.objective_count,
        "objective_score": sub.objective_score,
        "objective_total": sub.objective_total,
        "subjective_score": sub.subjective_score,
        "subjective_total": sub.subjective_total,
        "full_score": sub.objective_total + sub.subjective_total,
        "pending_manual": exam_svc.pending_of(sub, detail),
        "graded_by_name": (grader.name or grader.username) if grader else "",
        # 别的班的答卷：看得到，批不了（界面上打分框变只读）
        "can_grade": GradeScope(db, user).allows(sub),
        "graded_at": sub.graded_at,
        "submitted_at": sub.submitted_at,
        "detail": detail,
    }


@router.patch(
    "/{exam_id}/submissions/{sub_id}/manual",
    summary="给这份答卷的主观题赋分（操作题等）",
)
def grade_manual(
    exam_id: int,
    sub_id: int,
    body: ManualGradeIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """老师逐题给操作题打分，总分立刻重算。

    **这里只要"看得到"的权限，不要求"改得动"**：管理员发的全校统考，
    操作题得由各班任课老师自己批 —— 要求改卷权的话这活儿就只能管理员一个人干。
    改的是成绩不是试卷设置，而且每次都记下是谁批的（graded_by），有据可查。

    但**只批自己带的班**（2.12.1）：别的班的答卷看得到、批不了，免得一个老师把全年级的分都改了。
    """
    exam = _get(db, exam_id, user)
    sub = db.get(ExamSubmission, sub_id)
    if not sub or sub.exam_id != exam_id:
        raise HTTPException(status_code=404, detail="答卷不存在")
    if not GradeScope(db, user).allows(sub):
        raise HTTPException(status_code=403, detail=NOT_MY_CLASS.format(cls=sub.student_class or "未填班级"))
    if not exam_svc.can_grade(sub):
        raise HTTPException(
            status_code=400,
            detail="这份卷子没有要人工评阅的题（2.4.0 之前组的卷子不设分值，按正确率折百分制）",
        )

    detail = json.loads(sub.detail_json or "[]")
    result = apply_manual(detail, body.scores)

    sub.detail_json = json.dumps(result["detail"], ensure_ascii=False)
    sub.manual_json = json.dumps(
        {str(k): show(v) for k, v in body.scores.items()}, ensure_ascii=False
    )
    sub.subjective_score = result["subjective_score"]
    exam_svc.rescore_objective(sub, result["detail"])    # 送复核的填空题改了分，客观题那段跟着变
    sub.score = show(num(sub.objective_score) + num(sub.subjective_score))
    sub.graded_by = user.id
    # 只有全批完才算"批过了"，批一半不该让考试列表上的待阅提示消失
    sub.graded_at = clock.now() if result["pending"] == 0 else None
    db.commit()
    db.refresh(sub)

    _ = exam  # 权限校验已在 _get 里做过
    return {
        "ok": True,
        "score": sub.score,
        "objective_score": sub.objective_score,
        "subjective_score": sub.subjective_score,
        "full_score": sub.objective_total + sub.subjective_total,
        "pending_manual": result["pending"],
    }


def _delete_subs(db: Session, exam: Exam, ids: list[int], user: User | None = None) -> int:
    """删答卷。只删这场考试自己的 —— 别的考试的 id 混进来一律不认。删掉的先进回收站。"""
    rows = db.scalars(select(ExamSubmission).where(
        ExamSubmission.exam_id == exam.id, ExamSubmission.id.in_(ids))).all()
    if rows:
        recycle.trash(db, user, "submission", f"「{exam.title}」的 {len(rows)} 份答卷",
                      ExamSubmission, [r.id for r in rows],
                      detail=recycle.names(rows, "student_name"))
    for sub in rows:
        db.delete(sub)
    db.commit()
    return len(rows)


@router.delete("/{exam_id}/submissions/{sub_id}", summary="删除一份答卷")
def delete_submission(
    exam_id: int, sub_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """删成绩要**改得动**这场考试（自己发的，或者管理员）—— 管理员发的全校统考，
    任课老师能批不能删。删掉之后这个学生可以重新交卷（不允许重考的考试也一样）。"""
    exam = _get(db, exam_id, user, edit=True)
    if not _delete_subs(db, exam, [sub_id], user):
        raise HTTPException(status_code=404, detail="答卷不存在")
    return {"ok": True, "deleted": 1}


@router.post("/{exam_id}/regrade-sim", summary="按现在的判分规则重判机器判的操作题")
def regrade_sim_route(exam_id: int, apply: bool = False, user: User = Depends(get_current_user),
                      db: Session = Depends(get_db)):
    """改了操作题的判分规则后，把这场考试已交的答卷按新规则重判一遍（2.37.1）。

    只重判机器判的操作题，老师亲手打过的分不动。apply=false（默认）只算不改，
    返回会变的份数和明细，页面上先给老师看；apply=true 才写进去。要有这场考试的修改权。
    """
    exam = _get(db, exam_id, user, edit=True)
    out, touched = [], 0
    for sub in exam.submissions:
        items, _ = items_for(db, exam, sub.draw_key)
        changes = regrade_sim(sub, items)
        if not changes:
            continue
        touched += 1
        out.append({"sub_id": sub.id, "name": sub.student_name, "class": sub.student_class,
                    "score": sub.score, "changes": changes})
    if apply:
        db.commit()
    else:
        db.rollback()
    return {"applied": apply, "submissions": touched, "items": out}


@router.post("/{exam_id}/submissions/delete", summary="批量删除答卷")
def delete_submissions(
    exam_id: int, body: IdsIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    exam = _get(db, exam_id, user, edit=True)
    if not body.ids:
        raise HTTPException(status_code=400, detail="没选答卷")
    return {"ok": True, "deleted": _delete_subs(db, exam, body.ids, user)}


@router.get("/{exam_id}/paper", summary="这场考试的样卷（带答案，老师看）")
def exam_paper(exam_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """老师在成绩页一键看卷子：按大题分组，题干、选项、答案、分值、配图。
    答案只在这个教师接口里出现，学生取卷走的是 strip_answers 那条路。"""
    exam = _get(db, exam_id, user)
    groups = group_items(load_items(db, exam.paper))
    no = 0
    out = []
    for g in groups:
        items = []
        for it in g["items"]:
            no += 1
            items.append({
                "no": no, "id": it["id"], "type": it["type"], "stem": it["stem"],
                "options": it.get("options") or [], "answer": it.get("answer") or "",
                "score": show(it.get("score")), "scope": it.get("scope") or "",
                "image_url": it.get("image_url"),
                "sim_kind": (it.get("sim") or {}).get("kind") or "",
                "checks": [c.get("desc") or "" for c in (it.get("sim_checks") or [])
                           if isinstance(c, dict)],
            })
        out.append({"name": g["name"], "score": g["score"], "items": items})
    paper = exam.paper
    return {
        "title": exam.title,
        "paper_title": paper.title if paper else "",
        "school": paper.school if paper else "",
        # 这场考试的时长（单独改过的优先）和试卷上原本的时长；样卷里能改（2.28.0）
        "duration": exam_duration(exam),
        "paper_duration": paper.duration if paper else "",
        "code": paper.code if paper else "",
        "by_sections": bool(json.loads(paper.config_json or "{}").get("by_sections")) if paper else False,
        "full_score": show(sum(num(g["score"]) for g in out)),
        "groups": out,
    }


@router.get("/{exam_id}/analysis", summary="成绩分析（可视化页用）")
def exam_analysis(
    exam_id: int,
    classes: str = "",
    students: str = "",
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """classes：逗号分隔的班级名，只看这几个班；students：逗号分隔的答卷 id，几个学生对比。
    都不给就是全体参考学生。页面每隔一会儿重新拉一次 —— 老师阅完卷，图跟着变。"""
    exam = _get(db, exam_id, user)
    key = ("analysis", exam.id, classes, students, result_cache.fingerprint(db, exam))
    return result_cache.cached(key, lambda: _analysis(db, exam, classes, students))


def _analysis(db: Session, exam: Exam, classes: str, students: str) -> dict:
    items = all_items(db, exam)
    everyone = list(exam.submissions)
    want_ids = {int(x) for x in students.split(",") if x.strip().isdigit()}
    want_cls = {x.strip() for x in classes.split(",") if x.strip()}
    if want_ids:
        subs, scope = [s for s in everyone if s.id in want_ids], {"kind": "students"}
    elif want_cls:
        subs, scope = [s for s in everyone if (s.student_class or "未填班级") in want_cls],             {"kind": "classes", "classes": sorted(want_cls)}
    else:
        subs, scope = everyone, {"kind": "all"}
    result = analyze(items, subs, site.exam.pass_score, scope, all_subs=everyone,
                     scored=has_scores(items))
    result["exam"] = {"id": exam.id, "title": exam.title}
    result["pass_line"] = site.exam.pass_score
    result["options"] = {
        "classes": sorted({s.student_class or "未填班级" for s in everyone}),
        "students": [{"sub_id": s.id, "name": s.student_name, "class": s.student_class,
                      "no": s.student_no, "score": s.score}
                     for s in sorted(everyone, key=lambda x: (x.student_class or "", x.student_no or ""))],
    }
    result["updated_at"] = clock.now().isoformat(sep=" ")
    return result


@router.get("/{exam_id}/stats", summary="题目分析：每题正确率")
def exam_stats(exam_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    exam = _get(db, exam_id, user)
    key = ("stats", exam.id, result_cache.fingerprint(db, exam))
    return result_cache.cached(key, lambda: _stats(db, exam))


def _stats(db: Session, exam: Exam) -> dict:
    items = all_items(db, exam)
    subs = exam.submissions
    scores = [s.score for s in subs]
    return {
        "submission_count": len(subs),
        # 交卷人数：一个人交几次只算一个（允许重考时和交卷份数不一样）
        "student_count": people_count(exam),
        "avg_score": round(sum(scores) / len(scores), 1) if scores else None,
        "max_score": max(scores) if scores else None,
        "min_score": min(scores) if scores else None,
        "questions": question_stats(exam, items),
    }


@router.get("/{exam_id}/hardest.xlsx", summary="错得最多的题导出 Excel（完整题干和选项）")
def export_hardest(exam_id: int, limit: int = 0, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    """成绩页「错得最多的题」导出（2.29.1）：按正确率从低到高，完整题干、每个选项、正确答案，
    再加上答错的人最多选了哪个选项 —— 讲评时直接用。limit=0 是全部有人作答的客观题。"""
    exam = _get(db, exam_id, user)
    key = ("hardest", exam.id, limit, result_cache.fingerprint(db, exam))
    content = result_cache.cached(key, lambda: _hardest_xlsx(db, exam, limit))
    name = quote(f"{exam.title}_错得最多的题.xlsx")
    return Response(
        content=content,
        media_type=XLSX_MIME,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{name}"},
    )


def _hardest_xlsx(db: Session, exam: Exam, limit: int) -> bytes:
    items = all_items(db, exam)
    by_id = {it["id"]: it for it in items}
    stats = [q for q in question_stats(exam, items)
             if q["scorable"] and q["right"] + q["wrong"] + q["blank"] > 0]
    stats.sort(key=lambda q: (q["accuracy"], -(q["right"] + q["wrong"] + q["blank"])))
    if limit > 0:
        stats = stats[:limit]

    # 答错的人各选了什么（多选题按整串算，如 "AB"；填空按原文）
    wrong_picks: dict = {}
    for s in exam.submissions:
        for d in json.loads(s.detail_json or "[]"):
            if d.get("scored") and not d.get("ok") and d.get("mine"):
                tally = wrong_picks.setdefault(d["id"], {})
                tally[d["mine"]] = tally.get(d["mine"], 0) + 1

    letters = "ABCDEF"
    wb = Workbook()
    ws = wb.active
    ws.title = "错得最多的题"
    ws.append(["序号", "题型", "知识范围", "题干"] + [f"选项{x}" for x in letters]
              + ["正确答案", "作答人数", "答对", "答错", "未作答", "正确率(%)", "答错的人最多选"])
    for no, q in enumerate(stats, 1):
        it = by_id.get(q["id"], {})
        opts = {o.get("label"): o.get("content", "") for o in (it.get("options") or [])}
        if it.get("type") == "判断题" and not opts:
            opts = {"A": "正确", "B": "错误"}
        answer = q["answer"]
        if answer and all(ch in opts for ch in answer):
            answer = "；".join(f"{ch}. {opts[ch]}" for ch in answer)
        picks = sorted((wrong_picks.get(q["id"]) or {}).items(), key=lambda kv: -kv[1])
        top = "；".join(f"{k}（{v} 人）" for k, v in picks[:2])
        ws.append([no, q["type"], q["scope"], it.get("stem") or q["stem"]]
                  + [opts.get(x, "") for x in letters]
                  + [answer, q["right"] + q["wrong"] + q["blank"], q["right"], q["wrong"], q["blank"],
                     q["accuracy"], top])
    from openpyxl.styles import Alignment
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment = Alignment(wrap_text=True, vertical="top")
    for col, w in zip("ABCDEFGHIJKLMNOPQ", [6, 8, 18, 60, 22, 22, 22, 22, 14, 14, 26, 9, 7, 7, 8, 10, 20]):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = "E2"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


@router.get("/{exam_id}/export.xlsx", summary="成绩汇总导出 Excel")
def export_scores(
    exam_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    exam = _get(db, exam_id, user)
    items = all_items(db, exam)
    groups = group_items(items)
    ordered = [it for g in groups for it in g["items"]]
    no_of = {it["id"]: i + 1 for i, it in enumerate(ordered)}

    wb = Workbook()

    full = show(sum(num(it.get("score")) for it in items))

    ws = wb.active
    ws.title = "成绩汇总"
    ws.append(
        [
            "姓名", "班级", "学号",
            "总分" if full else "得分(百分制)",
            "客观题得分", "客观题满分", "操作题得分", "操作题满分",
            "待批阅", "评阅人", "答对", "客观题数", "交卷时间", "答卷用时",
        ]
    )
    for s in sorted(exam.submissions, key=lambda x: (-x.score, x.student_no)):
        pending = exam_svc.pending_of(s)
        grader = db.get(User, s.graded_by) if s.graded_by else None
        ws.append(
            [
                s.student_name,
                s.student_class,
                s.student_no,
                s.score,
                s.objective_score,
                s.objective_total,
                s.subjective_score,
                s.subjective_total,
                pending or "",
                (grader.name or grader.username) if grader else "",
                s.right_count,
                s.objective_count,
                s.submitted_at.strftime("%Y-%m-%d %H:%M:%S") if s.submitted_at else "",
                fmt_seconds(s.duration_sec),
            ]
        )
    for col, w in zip("ABCDEFGHIJKLMN", [12, 14, 14, 10, 12, 12, 12, 12, 8, 12, 8, 10, 20, 12]):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = "A2"

    # 第二张表：每题正确率，老师用来讲评
    ws2 = wb.create_sheet("题目分析")
    ws2.append(
        ["题号", "大题", "题型", "难度", "分值", "知识范围", "题干", "答案",
         "答对", "答错", "未答", "正确率%"]
    )
    for st in question_stats(exam, items):
        ws2.append(
            [
                no_of.get(st["id"], ""),
                st["section"],
                st["type"],
                st["difficulty"],
                st["score"] or "",
                st["scope"],
                st["stem"],
                st["answer"],
                st["right"],
                st["wrong"],
                st["blank"],
                st["accuracy"] if st["scorable"] else "",
            ]
        )
    for col, w in zip("ABCDEFGHIJKL", [6, 18, 8, 6, 6, 16, 50, 10, 8, 8, 8, 10]):
        ws2.column_dimensions[col].width = w
    ws2.freeze_panes = "A2"

    # 第三张表：操作题的原始作答，需要人工评阅
    ws3 = wb.create_sheet("主观题作答")
    ws3.append(["姓名", "班级", "学号", "题号", "本题满分", "已给分", "学生作答", "答案要点"])
    for s in exam.submissions:
        for d in json.loads(s.detail_json or "[]"):
            if not d.get("manual"):
                continue
            ws3.append(
                [
                    s.student_name,
                    s.student_class,
                    s.student_no,
                    no_of.get(d["id"], ""),
                    d.get("score", "") or "",
                    d.get("earned", 0) if d.get("graded") else "未评阅",
                    d.get("mine", ""),
                    d.get("answer", ""),
                ]
            )
    for col, w in zip("ABCDEFGH", [12, 14, 14, 6, 10, 10, 60, 60]):
        ws3.column_dimensions[col].width = w

    buf = io.BytesIO()
    wb.save(buf)
    name = quote(f"{exam.title}_成绩.xlsx")
    return Response(
        content=buf.getvalue(),
        media_type=XLSX_MIME,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{name}"},
    )
