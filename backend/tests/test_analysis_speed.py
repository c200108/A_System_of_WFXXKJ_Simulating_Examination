"""2.34.0 成绩分析提速：批量取题 + 同题只还原一次 + 短时结果缓存。

- 新的 all_items 和旧实现（逐题 db.get、每份卷子全部还原）结果逐字段一样；
- SQL 条数和重抽卷份数无关；
- 卷子里的题被彻底删掉（库里没有这个 id）时跳过，不报错；
- 结果缓存：有人交卷 / 删答卷后马上重算，没变化时直接给缓存。
"""

import json
from types import SimpleNamespace

import pytest
from sqlalchemy import event, select

import app.routers.take as take_router
from app.database import SessionLocal, engine
from app.models import Exam, ExamDraw, ExamSubmission, Question
from app.services import exam as exam_svc, result_cache
from app.services.exam_rules import all_items
from app.services.literacy import SCOPE_G8, seed_literacy
from app.services.paper import even_scores


# ---------------------------------------------------------------- 旧实现（2.33.x 原样），只用来对照
def _old_load_items(db, paper):
    out = []
    for it in paper.items:
        q = db.get(Question, it.question_id)
        if q:
            out.append(exam_svc._item_from_row(it, q))
    even_scores(out, force=exam_svc._json(paper.config_json, {}).get("by_sections") is False)
    return exam_svc.separate_workdirs(out)


def _old_load_draw_items(db, rows):
    out = []
    for qid, section, score in rows:
        q = db.get(Question, qid)
        if q:
            out.append(exam_svc._item_from_row(SimpleNamespace(snapshot_json=None, section=section, score=score), q))
    even_scores(out, force=True)
    return exam_svc.separate_workdirs(out)


def _old_all_items(db, exam):
    out = _old_load_items(db, exam.paper)
    seen = {it["id"] for it in out}
    keys = {s.draw_key for s in exam.submissions if s.draw_key}
    for draw in db.scalars(select(ExamDraw).where(ExamDraw.exam_id == exam.id, ExamDraw.key.in_(keys))) \
            if keys else []:
        for it in _old_load_draw_items(db, json.loads(draw.items_json or "[]")):
            if it["id"] not in seen:
                seen.add(it["id"])
                out.append(it)
    return out


def _dump(items):
    return json.dumps(items, ensure_ascii=False, sort_keys=True)


@pytest.fixture(scope="module")
def big_exam(client, auth, monkeypatch_module):
    """一场开了乱序的考试：40 份重抽卷、每份一张答卷。"""
    monkeypatch_module.setattr(take_router, "TAKE_PER_MIN", 10 ** 6)
    with SessionLocal() as db:
        seed_literacy(db)
        db.commit()
    paper = client.post("/api/papers/generate", json={
        "by_sections": False, "scopes": [SCOPE_G8], "counts": {"选择题": 30, "判断题": 10},
        "save": True, "shuffle_objective": True}, headers=auth).json()
    ex = client.post("/api/exams", json={"paper_id": paper["paper_id"], "early_submit": True},
                     headers=auth).json()
    keys = [client.get(f"/api/take/{ex['token']}").json()["draw"] for _ in range(40)]
    assert all(keys) and len(set(keys)) == 40
    with SessionLocal() as db:
        for i, k in enumerate(keys):
            db.add(ExamSubmission(exam_id=ex["id"], student_name=f"提速{i}", student_class=f"{i % 4 + 1}班",
                                  student_no=f"TS{i}", draw_key=k, detail_json="[]", score=50 + i))
        db.commit()
    return ex


@pytest.fixture(scope="module")
def monkeypatch_module():
    mp = pytest.MonkeyPatch()
    yield mp
    mp.undo()


def test_新旧结果逐字段一样(big_exam):
    with SessionLocal() as db:
        exam = db.get(Exam, big_exam["id"])
        old = _old_all_items(db, exam)
    with SessionLocal() as db:
        new = all_items(db, db.get(Exam, big_exam["id"]))
    assert len(new) > 40, "重抽卷里的题要并进来"
    assert _dump(new) == _dump(old)


def test_每份重抽卷单独取也和旧实现一样(big_exam):
    with SessionLocal() as db:
        for draw in db.scalars(select(ExamDraw).where(ExamDraw.exam_id == big_exam["id"])).all()[:10]:
            rows = json.loads(draw.items_json)
            exam = db.get(Exam, big_exam["id"])
            assert _dump(exam_svc.load_draw_items(db, exam, rows)) == _dump(_old_load_draw_items(db, rows))
            cache = exam_svc.ItemCache()
            qmap = exam_svc.load_questions(db, [r[0] for r in rows])
            a = exam_svc.load_draw_items(db, exam, rows, qmap, cache)
            b = exam_svc.load_draw_items(db, exam, rows, qmap, cache)
            assert _dump(a) == _dump(b) == _dump(_old_load_draw_items(db, rows))
            a[0]["stem"] = "改坏"
            assert b[0]["stem"] != "改坏", "缓存给出去的是拷贝，不能两份卷子共用一个对象"


def test_SQL条数和卷子份数无关(big_exam):
    n = [0]

    def count(*_):
        n[0] += 1

    event.listen(engine, "before_cursor_execute", count)
    try:
        with SessionLocal() as db:
            exam = db.get(Exam, big_exam["id"])
            list(exam.submissions)
            n[0] = 0
            all_items(db, exam)
    finally:
        event.remove(engine, "before_cursor_execute", count)
    assert n[0] <= 10, f"取题用了 {n[0]} 条 SQL"


def test_题被彻底删掉时跳过不报错(big_exam):
    with SessionLocal() as db:
        exam = db.get(Exam, big_exam["id"])
        draw = db.scalars(select(ExamDraw).where(ExamDraw.exam_id == exam.id)).first()
        rows = json.loads(draw.items_json)
        rows2 = rows + [[10 ** 8, "选择题", 2]]
        got = exam_svc.load_draw_items(db, exam, rows2)
        assert 10 ** 8 not in {it["id"] for it in got}
        assert _dump(got) == _dump(_old_load_draw_items(db, rows2))
        draw.items_json = json.dumps(rows2)
        db.flush()
        assert _dump(all_items(db, exam)) == _dump(_old_all_items(db, exam))
        db.rollback()


def test_结果缓存_交卷删卷马上重算(client, auth, big_exam):
    result_cache.clear()
    url = f"/api/exams/{big_exam['id']}/analysis"
    a = client.get(url, headers=auth).json()
    b = client.get(url, headers=auth).json()
    assert a == b, "没变化：直接给缓存（updated_at 也一样）"

    with SessionLocal() as db:
        db.add(ExamSubmission(exam_id=big_exam["id"], student_name="新交卷", student_class="1班",
                              student_no="TSX", detail_json="[]", score=88))
        db.commit()
        sid = db.scalar(select(ExamSubmission.id).where(ExamSubmission.student_no == "TSX"))
    c = client.get(url, headers=auth).json()
    assert len(c["options"]["students"]) == len(a["options"]["students"]) + 1, "有人交卷，马上重算"

    client.delete(f"/api/exams/{big_exam['id']}/submissions/{sid}", headers=auth)
    d = client.get(url, headers=auth).json()
    assert len(d["options"]["students"]) == len(a["options"]["students"]), "删了答卷，马上重算"

    st1 = client.get(f"/api/exams/{big_exam['id']}/stats", headers=auth).json()
    assert st1["submission_count"] == len(a["options"]["students"])


def test_缓存过期和容量(monkeypatch):
    result_cache.clear()
    calls = []
    assert result_cache.cached(("t", 1), lambda: calls.append(1) or "x") == "x"
    assert result_cache.cached(("t", 1), lambda: calls.append(1) or "y") == "x"
    assert len(calls) == 1
    monkeypatch.setattr(result_cache, "TTL", -1)
    result_cache.clear()
    result_cache.cached(("t", 2), lambda: "a")
    assert result_cache.cached(("t", 2), lambda: "b") == "b", "过期了重算"
    for i in range(result_cache.MAX_ENTRIES + 10):
        result_cache.cached(("cap", i), lambda: i)
    assert len(result_cache._store) <= result_cache.MAX_ENTRIES
    result_cache.clear()
