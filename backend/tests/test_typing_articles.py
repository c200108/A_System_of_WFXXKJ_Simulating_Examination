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


# ---------------- 英文篇目（2.39.0） ----------------
def _list_en(client):
    res = client.get(f"{API}/articles", params={"mode": "english"})
    assert res.status_code == 200, res.text
    return res.json()


def test_英文篇目全部导入_四个主题_按词数分档(client):
    items = json.loads(typing_texts.ARTICLES_EN_FILE.read_text(encoding="utf-8"))
    got = _list_en(client)
    assert len(got) == len(items) == 69
    assert {a["theme"] for a in got} == set(typing_texts.ARTICLE_THEMES_EN)
    assert all("content" not in a for a in got)
    # 中英文各列各的
    assert not {a["id"] for a in got} & {a["id"] for a in _list(client)}
    for a in got:
        n = a["chars"]
        assert a["difficulty"] == ("简单" if n <= 50 else "中等" if n <= 150 else "困难"), a
        assert n <= 400
    one = next(a for a in got if a["title"] == "The Eagle")
    assert one["author"] == "Alfred Tennyson (1851)" and one["difficulty"] == "简单" and one["chars"] == 39


def test_英文篇目只用键盘能直接打的字符():
    for it in json.loads(typing_texts.ARTICLES_EN_FILE.read_text(encoding="utf-8")):
        c = it["content"]
        assert all(32 <= ord(ch) < 127 for ch in c), it["title"]
        assert "  " not in c and c == c.strip(), it["title"]


def test_mode_只认中英文(client):
    assert client.get(f"{API}/articles", params={"mode": "keyboard"}).status_code == 400


def test_英文点名练一篇_原文是整篇_成绩带篇名(client):
    art = next(a for a in _list_en(client) if a["difficulty"] == "中等")
    res = start(client, {"module": "英文", "difficulty": "简单", "article_id": art["id"],
                         "student_name": "英文篇目测试", "student_class": "七(5)班"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["article"] == art["title"] and body["difficulty"] == "中等"
    with SessionLocal() as db:
        full = db.get(TypingText, art["id"]).content
        assert body["text"] == full
    rig(body["session_id"], seconds=60)
    sub = client.post(f"{API}/records", headers={"X-Device-Id": "art-test-en"},
                      json={"session_id": body["session_id"], "answer": full[:80]})
    assert sub.status_code == 200, sub.text
    with SessionLocal() as db:
        rec = db.query(TypingRecord).filter(TypingRecord.student_name == "英文篇目测试").one()
        assert rec.article == art["title"] and rec.module == "英文"


def test_中英文篇目不能串着练(client):
    zh, en = _list(client)[0], _list_en(client)[0]
    for module, aid in (("英文", zh["id"]), ("中文", en["id"])):
        res = start(client, {"module": module, "article_id": aid,
                             "student_name": "串练测试", "student_class": "七(5)班"})
        assert res.status_code == 404, res.text


def test_英文随机拼段不抽篇目():
    with SessionLocal() as db:
        titled = {c for (c,) in db.query(TypingText.content).filter(TypingText.title != "", TypingText.mode == "english")}
        for _ in range(30):
            text = typing_texts.build_passage(db, "english", "简单")
            assert text and not any(c in text for c in titled)


def test_落花生助词底改为的_指物他改为它():
    items = json.loads(typing_texts.ARTICLES_FILE.read_text(encoding="utf-8"))
    c = next(it for it in items if it["title"] == "落花生")["content"]
    assert c.count("底") == 1 and "埋在地底" in c and "买种的买种" in c
    assert "他" not in c and "买它来吃" in c and "把它们的果实" in c


def test_已入库的旧版落花生_启动时换成订正版_老师改过的不动():
    from app.models import AppMeta
    items = {it["title"]: it for it in json.loads(typing_texts.ARTICLES_FILE.read_text(encoding="utf-8"))}
    new = items["落花生"]["content"]
    old = new.replace("的", "底")      # 造一个「旧版」只为测哈希匹配：真实旧版哈希写在 _ARTICLE_FIXES
    key, title, old_hashes = typing_texts._ARTICLE_FIXES[0]
    old_hash = old_hashes[0]
    with SessionLocal() as db:
        row = db.query(TypingText).filter(TypingText.title == "落花生").one()
        keep = (row.content, row.content_hash)
        try:
            # 1. 正文还是旧版：换成新版
            row.content, row.content_hash = "旧版", old_hash
            db.query(AppMeta).filter(AppMeta.key == key).delete()
            db.flush()
            assert typing_texts._fix_articles(db) == 1
            assert row.content == new and row.content_hash == typing_texts.text_hash(new)
            # 1b. 2.39.0 那一版（只改了「底」）也换
            row.content, row.content_hash = "2.39.0 版", old_hashes[1]
            db.query(AppMeta).filter(AppMeta.key == key).delete()
            db.flush()
            assert typing_texts._fix_articles(db) == 1 and row.content == new
            # 2. 老师改过（哈希对不上）：不动
            row.content, row.content_hash = old, typing_texts.text_hash(old)
            db.query(AppMeta).filter(AppMeta.key == key).delete()
            db.flush()
            assert typing_texts._fix_articles(db) == 0 and row.content == old
            # 3. 做过一次就不再做
            row.content, row.content_hash = "旧版", old_hash
            db.flush()
            assert typing_texts._fix_articles(db) == 0
        finally:
            db.rollback()
        assert db.query(TypingText).filter(TypingText.title == "落花生").one().content_hash == keep[1]
