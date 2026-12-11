"""2.37.2 卡顿修复：考试汇总改在数据库里聚合、答卷作答延迟读取、校徽小图。

- exam_summaries（数据库聚合）和按完整答卷逐份算的结果一样：份数、人数（重考算一个人）、均分、满分、待批阅；
- 送复核的填空题算待批阅，批完就不算；指纹变了缓存跟着变；
- 读考试列表不再把答卷的作答内容（answers_json）搬出来；
- 校徽大图在公开配置里换成 256 像素小图，小图只生成一次。
"""

import json
import os
from pathlib import Path

from sqlalchemy import event

from app import clock
from app.database import SessionLocal, engine
from app.models import Exam, ExamSubmission, Paper
from app.services import exam as exam_svc
from app.services.exam_rules import (
    exam_summaries,
    light_subs,
    light_summary,
    people_count,
)


def _old(exam):
    subs = exam.submissions
    return {
        "count": len(subs), "people": people_count(exam, subs),
        "avg": round(sum(s.score for s in subs) / len(subs), 1) if subs else None,
        "full": max((s.objective_total + s.subjective_total for s in subs), default=0),
        "ungraded": sum(1 for s in subs if exam_svc.awaiting(s)),
    }


def _exam():
    with SessionLocal() as db:
        p = Paper(title="汇总口径")
        db.add(p)
        db.flush()
        e = Exam(paper_id=p.id, title="汇总口径", token=os.urandom(6).hex())
        db.add(e)
        db.commit()
        return e.id


def test_数据库聚合和逐份算一样(client):
    eid = _exam()
    review = json.dumps([{"id": 1, "review": True}], ensure_ascii=False)
    with SessionLocal() as db:
        rows = [
            dict(student_id=None, student_no="A1", student_name="甲", score=60, objective_total=100),
            dict(student_id=None, student_no="A1", student_name="甲", score=72.5, objective_total=100),   # 重考
            dict(student_id=None, student_no="", student_class="7.1", student_name="乙", score=40,
                 objective_total=80, subjective_total=20),                                                 # 操作题待批
            dict(student_id=None, student_no="B2", student_name="丙", score=55, objective_total=100,
                 detail_json=review),                                                                     # 填空送复核
        ]
        for r in rows:
            db.add(ExamSubmission(exam_id=eid, **r))
        db.commit()
    with SessionLocal() as db:
        old = _old(db.get(Exam, eid))
        new = exam_summaries(db, [eid])[eid]
        rows_ = light_subs(db, [eid])[eid]
    assert new == old == light_summary(rows_)
    assert new["people"] == 3 and new["count"] == 4 and new["ungraded"] == 2

    # 批完送复核那份：待批阅跟着少一份（指纹变了，不吃缓存）
    with SessionLocal() as db:
        s = db.query(ExamSubmission).filter_by(exam_id=eid, student_no="B2").one()
        s.graded_at = clock.now()
        db.commit()
    with SessionLocal() as db:
        assert exam_summaries(db, [eid])[eid]["ungraded"] == 1
        assert exam_summaries(db, [999999])[999999]["count"] == 0


def test_考试列表不搬作答内容(client, auth):
    seen = []

    def grab(conn, cursor, statement, *_):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", grab)
    try:
        assert client.get("/api/exams", headers=auth).status_code == 200
        assert client.get("/api/v2/dashboard", headers=auth).status_code == 200
        assert client.get("/api/v2/exam-stats", headers=auth).status_code == 200
    finally:
        event.remove(engine, "before_cursor_execute", grab)
    assert not [s for s in seen if "answers_json" in s]


def test_校徽大图给小图(client, auth, monkeypatch):
    from PIL import Image

    from app.config import settings
    from app.siteconfig import site

    up = Path(settings.upload_dir)
    up.mkdir(parents=True, exist_ok=True)
    big = up / "校徽.png"
    Image.effect_noise((1600, 1600), 90).convert("RGB").save(big)
    assert big.stat().st_size > 200 * 1024
    monkeypatch.setattr(site.site, "favicon", "/uploads/校徽.png")
    got = client.get("/api/config").json()["site"]
    assert got["favicon"].startswith("/uploads/_thumb/")
    thumb = client.get(got["favicon"])
    assert thumb.status_code == 200 and len(thumb.content) < 200 * 1024
    with Image.open(next((up / "_thumb").glob("*.png"))) as im:
        assert max(im.size) == 256
    assert client.get("/api/config").json()["site"]["favicon"] == got["favicon"]

    # 小图、外链原样
    monkeypatch.setattr(site.site, "favicon", "https://example.com/logo.png")
    assert client.get("/api/config").json()["site"]["favicon"] == "https://example.com/logo.png"
