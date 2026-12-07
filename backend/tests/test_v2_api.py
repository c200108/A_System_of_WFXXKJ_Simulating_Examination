"""2.35.0 v2 界面用到的接口：汇总指标、全局搜索、消息、登录记录、开考 / 截止时间、批量调班、
学生端考试卡片字段、API 列表的「对上学生」人数。"""

from datetime import timedelta

import pytest

from app import clock
from app.database import SessionLocal
from app.services.literacy import SCOPE_G8, seed_literacy


@pytest.fixture(scope="module")
def v2env(client, auth):
    client.post("/api/classes/batch", json={"grade": "界面测试", "start": 1, "end": 2, "suffix": "班"},
                headers=auth)
    cls = [c for c in client.get("/api/classes", headers=auth).json() if c["grade"] == "界面测试"]
    c1, c2 = sorted(c["id"] for c in cls)
    ids = []
    for i, n in enumerate(["界面甲", "界面乙", "界面丙"]):
        r = client.post("/api/students", json={"student_no": f"V2S{i}", "name": n, "class_id": c1}, headers=auth)
        assert r.status_code == 200, r.text
        ids.append(r.json()["id"])
    with SessionLocal() as db:
        seed_literacy(db)
        db.commit()
    paper = client.post("/api/papers/generate", json={
        "by_sections": False, "scopes": [SCOPE_G8], "counts": {"选择题": 30, "判断题": 10}, "save": True},
        headers=auth).json()

    def exam(**kw):
        r = client.post("/api/exams", json={"paper_id": paper["paper_id"], **kw}, headers=auth)
        assert r.status_code == 200, r.text
        return r.json()

    def stu(no="V2S0"):
        r = client.post("/api/student/login", params={"student_no": no, "password": "123456"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    return {"c1": c1, "c2": c2, "ids": ids, "exam": exam, "stu": stu, "paper_id": paper["paper_id"]}


def test_工作台和考试页指标(client, auth, v2env):
    v2env["exam"](title="界面测试考试")
    d = client.get("/api/v2/dashboard", headers=auth).json()
    for k in ("running", "pending", "today_subs", "today_change"):
        assert k in d
    s = client.get("/api/v2/exam-stats", headers=auth).json()
    assert s["total"] >= 1 and s["running"] >= 1
    assert set(s) >= {"pending", "closed", "today_subs", "yesterday_subs", "ungraded"}


def test_全局搜索按学生和考试分组(client, auth, v2env):
    g = client.get("/api/v2/search", params={"q": "界面"}, headers=auth).json()["groups"]
    titles = {it["title"] for grp in g for it in grp["items"]}
    assert "界面甲" in titles
    assert client.get("/api/v2/search", params={"q": ""}, headers=auth).json() == {"groups": []}


def test_消息提醒_在线人数_打字对比(client, auth, v2env):
    assert "items" in client.get("/api/v2/notices", headers=auth).json()
    assert isinstance(client.get("/api/v2/class-online", headers=auth).json(), dict)
    t = client.get("/api/v2/typing-compare", headers=auth).json()
    assert set(t) >= {"week", "last_week", "fastest", "zh_speed", "en_speed"}


def test_学生页指标_登录后计入今日登录和初始密码(client, auth, v2env):
    before = client.get("/api/v2/student-stats", headers=auth).json()
    v2env["stu"]("V2S1")
    after = client.get("/api/v2/student-stats", headers=auth).json()
    assert after["today_login"] == before["today_login"] + 1 or after["today_login"] >= 1
    assert after["initial"] >= 1, "用 123456 登录的学生算还在用初始密码"
    rows = {r["student_no"]: r for r in client.get("/api/students", headers=auth).json()}
    assert rows["V2S1"]["pwd_initial"] is True and rows["V2S1"]["last_login_at"]


def test_我的登录记录(client, auth):
    rows = client.get("/api/auth/me/logins", headers=auth).json()
    assert rows and set(rows[0]) >= {"at", "ip", "device", "ok"}


def test_批量调班(client, auth, v2env):
    ids = v2env["ids"][:2]
    r = client.post("/api/students/bulk", json={"ids": ids, "action": "move_class", "class_id": v2env["c2"]},
                    headers=auth)
    assert r.status_code == 200, r.text
    rows = {r["id"]: r for r in client.get("/api/students", headers=auth).json()}
    assert all(rows[i]["class_id"] == v2env["c2"] for i in ids)
    assert all(rows[i]["student_class"] == "界面测试2班" for i in ids)
    # 调回去，后面的用例还按 1 班算
    client.post("/api/students/bulk", json={"ids": ids, "action": "move_class", "class_id": v2env["c1"]},
                headers=auth)


def test_开考时间没到_取卷被拦_列表标未开考(client, auth, v2env):
    later = (clock.now() + timedelta(hours=2)).replace(microsecond=0).isoformat()
    ex = v2env["exam"](title="还没开考", open_at=later)
    h = v2env["stu"]()
    r = client.get(f"/api/student/exams/{ex['id']}/paper", headers=h)
    assert r.status_code == 403 and "还没到时间" in r.json()["detail"]
    mine = {e["id"]: e for e in client.get("/api/student/exams", headers=h).json()}
    assert mine[ex["id"]]["state"] == "pending"
    # 开考时间清掉就能考
    client.patch(f"/api/exams/{ex['id']}", json={"open_at": None}, headers=auth)
    assert client.get(f"/api/student/exams/{ex['id']}/paper", headers=h).status_code == 200


def test_过了截止时间_列表不再显示_取卷被拦(client, auth, v2env):
    past = (clock.now() - timedelta(hours=1)).replace(microsecond=0).isoformat()
    ex = v2env["exam"](title="已经截止")
    client.patch(f"/api/exams/{ex['id']}", json={"close_at": past}, headers=auth)
    h = v2env["stu"]()
    assert ex["id"] not in {e["id"] for e in client.get("/api/student/exams", headers=h).json()}
    r = client.get(f"/api/student/exams/{ex['id']}/paper", headers=h)
    assert r.status_code == 403 and "截止" in r.json()["detail"]


def test_截止早于开考_不让保存(client, auth, v2env):
    now = clock.now().replace(microsecond=0)
    r = client.post("/api/exams", json={
        "paper_id": v2env["paper_id"],
        "open_at": (now + timedelta(hours=2)).isoformat(), "close_at": (now + timedelta(hours=1)).isoformat()},
        headers=auth)
    assert r.status_code == 400


def test_学生端考试卡片字段(client, auth, v2env):
    ex = v2env["exam"](title="卡片字段", early_submit=True)
    h = v2env["stu"]()
    row = next(e for e in client.get("/api/student/exams", headers=h).json() if e["id"] == ex["id"])
    assert row["owner_name"] and row["early_submit"] is True and row["state"] == "open"
    assert "duration" in row and row["class_rank"] is None
    home = client.get("/api/student/home", headers=h).json()
    assert "exam_avg_score" in home and home["pwd_initial"] is True


def test_API列表带对上学生人数(client, auth, v2env):
    a = client.post("/api/data-apis", json={"name": "界面测试收数", "template": "survey"}, headers=auth).json()
    d = client.get(f"/api/data-apis/{a['id']}", headers=auth).json()
    for no in ("V2S0", "V2S0", "V2S1", "不在名单"):
        client.post(f"/api/hook/{d['key']}", json={"_token": d["write_token"], "学号": no, "x": 1})
    row = next(r for r in client.get("/api/data-apis", headers=auth).json()["items"] if r["id"] == a["id"])
    assert row["record_count"] == 4
    assert row["student_count"] == 2, "同一个学生交两次只算一人，对不上名单的不算"


def test_截止后宽限期内还能交卷(client, auth, v2env):
    ex = v2env["exam"](title="宽限交卷", early_submit=True)
    h = v2env["stu"]("V2S2")
    assert client.get(f"/api/student/exams/{ex['id']}/paper", headers=h).status_code == 200
    just = (clock.now() - timedelta(minutes=1)).replace(microsecond=0).isoformat()
    client.patch(f"/api/exams/{ex['id']}", json={"close_at": just}, headers=auth)
    r = client.post(f"/api/student/exams/{ex['id']}/submit", json={"answers": {}}, headers=h)
    assert r.status_code == 200, r.text
