"""打字篇目（2.38.0）：古诗词等四个主题下的整篇文章，学生在中文打字页点名练某一篇。"""

import json

import pytest

from app.database import SessionLocal
from app.models import TypingRecord, TypingSession, TypingText
from app.services import typing_texts
from app.siteconfig import site
from tests.typing_support import rig, start

API = "/api/typing"


@pytest.fixture(autouse=True)
def _rules(monkeypatch):
    monkeypatch.setattr(site.typing, "require_roster", False)
    monkeypatch.setattr(site.typing, "submit_interval_sec", 0)
    monkeypatch.setattr(site.typing, "min_done_ratio", 0)
    monkeypatch.setattr(site.typing, "burst_chars", 10000)


def _list(client):
    res = client.get(f"{API}/articles")
    assert res.status_code == 200, res.text
    return res.json()


def test_篇目全部导入_四个主题_不带正文(client):
    items = json.loads(typing_texts.ARTICLES_FILE.read_text(encoding="utf-8"))
    got = _list(client)
    assert len(got) == len(items) == 108
    assert {a["theme"] for a in got} == set(typing_texts.ARTICLE_THEMES)
    assert all("content" not in a for a in got)
    one = next(a for a in got if a["title"] == "长歌行")
    assert one["author"] == "汉·汉乐府" and one["difficulty"] == "简单" and one["chars"] == 50


def test_导入只做一次_重复执行不重复插入(client):
    with SessionLocal() as db:
        before = db.query(TypingText).count()
        assert typing_texts.seed_articles(db) == 0
        db.commit()
        assert db.query(TypingText).count() == before


def test_随机拼段不抽篇目():
    with SessionLocal() as db:
        titled = {c for (c,) in db.query(TypingText.content).filter(TypingText.title != "")}
        for _ in range(30):
            text = typing_texts.build_passage(db, "chinese", "简单")
            assert text and not any(c in text for c in titled)


def test_点名练一篇_原文是整篇_难度以篇目为准_成绩带篇名(client):
    art = next(a for a in _list(client) if a["difficulty"] == "困难")
    res = start(client, {"module": "中文", "difficulty": "简单", "article_id": art["id"],
                         "student_name": "篇目测试", "student_class": "七(5)班"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["article"] == art["title"] and body["difficulty"] == "困难"
    with SessionLocal() as db:
        full = db.get(TypingText, art["id"]).content
        assert body["text"] == full
        s = db.get(TypingSession, body["session_id"])
        assert s.article == art["title"] and s.difficulty == "困难"
    rig(body["session_id"], seconds=60)   # 一分钟敲 40 个字，过得了防粘贴检查
    sub = client.post(f"{API}/records", headers={"X-Device-Id": "art-test"},
                      json={"session_id": body["session_id"], "answer": full[:40]})
    assert sub.status_code == 200, sub.text
    with SessionLocal() as db:
        rec = db.query(TypingRecord).filter(TypingRecord.student_name == "篇目测试").one()
        assert rec.article == art["title"] and rec.difficulty == "困难"


def test_停用的篇目不列出_也不能点名练(client, auth):
    art = _list(client)[0]
    client.put(f"{API}/texts/{art['id']}", headers=auth, json={"is_active": False})
    try:
        assert art["id"] not in {a["id"] for a in _list(client)}
        res = start(client, {"module": "中文", "article_id": art["id"],
                             "student_name": "篇目测试二", "student_class": "七(5)班"})
        assert res.status_code == 404 and "停用" in res.json()["detail"]
    finally:
        client.put(f"{API}/texts/{art['id']}", headers=auth, json={"is_active": True})
