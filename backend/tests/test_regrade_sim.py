"""2.37.1：改了操作题判分规则后，已交答卷按新规则重判（只动机器判的，老师打过的分不动）。

用「风中的一棵树」：学生把大树图片改成紧密型、拖到第 3 段右边（锚点没动）。旧规则判这一问不过，
这里把答卷明细改回旧规则的结果，再走重判接口。
"""

import json

from sqlalchemy import select

from app.database import SessionLocal
from app.models import Exam, ExamSubmission, Paper, PaperItem, Question, User
from app.services.importer import stem_hash

from tests.test_wps_bank import _tree_state

NEAR = "大树图片移到「我们很小的时候……」一段旁边"


def _stem():
    d = json.load(open("tests/fixtures/wps_stems.json", encoding="utf-8"))
    return d["C0459"]


def test_重判操作题_旧规则判错的改对_老师打过的不动(client, auth):
    state, r = _tree_state(pos="<wp:posOffset>3960000</wp:posOffset>")
    assert r[NEAR]
    state["files"] = ["风中的一棵树.docx"]
    db = SessionLocal()
    try:
        admin = db.scalar(select(User).where(User.role == "admin"))
        q = Question(type="操作题", stem=_stem(), stem_hash=stem_hash(_stem()), answer="",
                     scope="WPS文字", source="测试")
        db.add(q)
        db.flush()
        paper = Paper(title="重判测试", school="测试中学", duration="40", created_by=admin.id)
        paper.items = [PaperItem(question_id=q.id, order_no=0, section="操作题", score=16)]
        db.add(paper)
        db.flush()
        exam = Exam(paper_id=paper.id, title="重判测试", token="regrade-token-01", created_by=admin.id,
                    allow_retake=True)
        db.add(exam)
        db.commit()
        exam_id, qid = exam.id, q.id
    finally:
        db.close()

    for no in ("RG01", "RG02"):
        res = client.post("/api/take/regrade-token-01/submit", json={
            "student_name": no, "student_class": "测试班", "student_no": no,
            "answers": {str(qid): json.dumps(state, ensure_ascii=False)}})
        assert res.status_code == 200, res.text

    # 把两份答卷改回旧规则的结果：这一问不过、少 2 分（16 分卷面里按比例）；RG02 再由老师手工给分
    db = SessionLocal()
    try:
        subs = {s.student_no: s for s in db.scalars(select(ExamSubmission).where(ExamSubmission.exam_id == exam_id))}
        new_score = subs["RG01"].score
        for no, s in subs.items():
            detail = json.loads(s.detail_json)
            d = detail[0]
            for c in d["checks"]:
                if c["desc"] == NEAR:
                    c["ok"] = False
            d["check_passed"] -= 1
            d["earned"] = d["earned"] - 2
            if no == "RG02":
                d.update(graded=True, auto_graded=False, earned=5)
            s.detail_json = json.dumps(detail, ensure_ascii=False)
            s.subjective_score = d["earned"]
            s.score = d["earned"]
        db.commit()
        old = {no: s.score for no, s in subs.items()}
    finally:
        db.close()

    dry = client.post(f"/api/exams/{exam_id}/regrade-sim", headers=auth).json()
    assert dry["applied"] is False and dry["submissions"] == 1
    assert dry["items"][0]["changes"] == [{"id": qid, "before": old["RG01"], "after": new_score}]
    db = SessionLocal()
    try:
        assert db.scalar(select(ExamSubmission).where(ExamSubmission.student_no == "RG01")).score == old["RG01"], \
            "只算不改"
    finally:
        db.close()

    done = client.post(f"/api/exams/{exam_id}/regrade-sim", params={"apply": True}, headers=auth).json()
    assert done["applied"] is True and done["submissions"] == 1
    db = SessionLocal()
    try:
        s1 = db.scalar(select(ExamSubmission).where(ExamSubmission.student_no == "RG01"))
        s2 = db.scalar(select(ExamSubmission).where(ExamSubmission.student_no == "RG02"))
        assert s1.score == new_score
        d1 = json.loads(s1.detail_json)[0]
        assert next(c for c in d1["checks"] if c["desc"] == NEAR)["ok"]
        assert json.loads(s1.manual_json)[str(qid)] == new_score
        assert s2.score == 5, "老师亲手打的分不动"
    finally:
        db.close()
    again = client.post(f"/api/exams/{exam_id}/regrade-sim", params={"apply": True}, headers=auth).json()
    assert again["submissions"] == 0, "再重判一次没有变化"
