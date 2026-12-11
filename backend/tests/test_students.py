"""学生平台与学生账号管理。

最要紧的两条：
1. 学生令牌绝不能调通任何教师接口（反过来也一样）；
2. 学生那边永远拿不到答案。
其余是账号管理的日常操作。
"""

import pytest
from tests.typing_support import legacy_submit


@pytest.fixture(scope="module")
def exam(client, auth):
    """本模块自己造题、自己发考试，单独跑这个文件也能过。"""
    # 不依赖别的测试模块先把题导进去 —— 那样单跑本文件会因为题库空而失败
    for i in range(6):
        client.post(
            "/api/questions",
            json={
                "type": "选择题" if i < 4 else "判断题",
                "stem": f"学生平台测验用题 {i}：下面哪个说法正确？",
                "answer": "A" if i < 4 else "对",
                "scope": "信息基础与信息技术",
                "options": (
                    [{"label": "A", "content": "甲"}, {"label": "B", "content": "乙"}]
                    if i < 4
                    else []
                ),
            },
            headers=auth,
        )

    res = client.post(
        "/api/papers/generate",
        json={"title": "学生平台测验", "by_sections": False, "counts": {"选择题": 3, "判断题": 2}, "save": True},
        headers=auth,
    )
    assert res.status_code == 200, res.text
    paper = res.json()
    assert paper["paper_id"], "组卷要先存档才能发布考试"

    res = client.post(
        "/api/exams",
        json={"paper_id": paper["paper_id"], "show_score": True},
        headers=auth,
    )
    assert res.status_code == 200, res.text
    return res.json()


def _class_id(client, auth, grade="七年级", name="1班"):
    """拿一个班的 id，没有就建。班级现在是一张表，学生从下拉里选。"""
    for c in client.get("/api/classes", headers=auth).json():
        if c["grade"] == grade and c["name"] == name:
            return c["id"]
    res = client.post("/api/classes", json={"grade": grade, "name": name}, headers=auth)
    assert res.status_code == 200, res.text
    return res.json()["id"]


def _mk_student(client, auth, no="20260101", name="张三", grade="七年级", cls="1班"):
    res = client.post(
        "/api/students",
        json={
            "student_no": no,
            "name": name,
            "class_id": _class_id(client, auth, grade, cls),
        },
        headers=auth,
    )
    assert res.status_code == 200, res.text
    return res.json()


def _slogin(client, no, pwd):
    return client.post("/api/student/login", params={"student_no": no, "password": pwd})


def _stoken(client, auth, no="20260101", grade="七年级", cls="1班"):
    _mk_student(client, auth, no=no, grade=grade, cls=cls)
    res = _slogin(client, no, "123456")  # 新账号初始密码 123456（2.19.2 起，原来是学号）
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


# ---------- 账号管理 ----------
def test_create_and_login_with_initial_password(client, auth):
    _mk_student(client, auth, no="20260001", name="李四")
    res = _slogin(client, "20260001", "123456")
    assert res.status_code == 200
    # 2.19.2 起新账号不再拿学号当初始密码
    assert _slogin(client, "20260001", "20260001").status_code == 400
    body = res.json()
    assert body["student"]["name"] == "李四"
    assert "password" not in str(body).lower() or "password_hash" not in str(body)


def test_duplicate_student_no_rejected(client, auth):
    _mk_student(client, auth, no="20260002")
    res = client.post(
        "/api/students",
        json={"student_no": "20260002", "name": "重名", "class_id": _class_id(client, auth)},
        headers=auth,
    )
    assert res.status_code == 400
    assert "已经有账号" in res.json()["detail"]


@pytest.mark.parametrize(
    "no, expect",
    [("", "不能为空"), ("学号一号", "字母"), ("has space", "字母")],
)
def test_bad_student_no_explains_why(client, auth, no, expect):
    res = client.post(
        "/api/students", json={"student_no": no, "name": "某某"}, headers=auth
    )
    assert res.status_code == 400
    assert expect in res.json()["detail"]


def test_batch_create(client, auth):
    text = "20260011 王五\n20260012 赵六\n\n20260013  钱 七\nbadline\n"
    res = client.post(
        "/api/students/batch",
        json={"class_id": _class_id(client, auth, "八年级", "3班"), "text": text},
        headers=auth,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["added"] == 3
    assert body["error_count"] == 1  # badline 只有一段
    # 姓名里的空格要保住
    rows = client.get("/api/students", params={"student_class": "八年级3班"}, headers=auth).json()
    assert {r["name"] for r in rows} == {"王五", "赵六", "钱 七"}


def test_batch_skips_existing(client, auth):
    _mk_student(client, auth, no="20260021")
    res = client.post(
        "/api/students/batch",
        json={"student_class": "八(1)班", "text": "20260021 已存在\n20260022 新的"},
        headers=auth,
    )
    # 粘贴名单和上传表格共用一套逻辑，所以回的字段也完全一样
    assert res.json() == {
        "added": 1, "skipped": 1, "errors": [], "error_count": 0,
        # 没有错行时 hint 是空串 —— 不该凭空给一堆"该怎么写"的说明
        "hint": "",
        "classes": [], "student_class": "",
    }


def test_bulk_reset_password(client, auth):
    s = _mk_student(client, auth, no="20260031")
    client.patch(f"/api/students/{s['id']}", json={"password": "changed-it"}, headers=auth)
    assert _slogin(client, "20260031", "changed-it").status_code == 200

    client.post(
        "/api/students/bulk", json={"ids": [s["id"]], "action": "reset_password"}, headers=auth
    )
    # 重置成初始密码 123456（2.19.1 起；原来是重置成学号，学生照提示填 123456 登不上）
    assert _slogin(client, "20260031", "123456").status_code == 200
    assert _slogin(client, "20260031", "changed-it").status_code == 400


def test_编辑里重置为123456_学号版和姓名登录都认(client, auth):
    s = _mk_student(client, auth, no="20260032", name="重置甲")
    client.patch(f"/api/students/{s['id']}", json={"password": "changed-it"}, headers=auth)
    res = client.patch(f"/api/students/{s['id']}", json={"password": "123456"}, headers=auth)
    assert res.status_code == 200
    assert _slogin(client, "20260032", "123456").status_code == 200
    got = client.post("/api/student/login-by-name",
                      params={"name": s["name"], "password": "123456"})
    assert got.status_code == 200, got.text


def test_重置后学生用123456当原密码改新密码(client, auth):
    s = _mk_student(client, auth, no="20260034")
    client.patch(f"/api/students/{s['id']}", json={"password": "changed-it"}, headers=auth)
    client.post("/api/students/bulk", json={"ids": [s["id"]], "action": "reset_password"},
                headers=auth)
    tk = _slogin(client, "20260034", "123456").json()["access_token"]
    res = client.post("/api/student/password",
                      json={"old_password": "123456", "new_password": "brand-new-1"},
                      headers={"Authorization": f"Bearer {tk}"})
    assert res.status_code == 200, res.text
    assert _slogin(client, "20260034", "brand-new-1").status_code == 200
    assert _slogin(client, "20260034", "123456").status_code == 400


def test_bulk_delete_keeps_their_results(client, auth, exam):
    """删学生账号不能连带删掉成绩 —— 那是班级资料。"""
    from app.database import SessionLocal
    from app.models import ExamSubmission

    hdr = _stoken(client, auth, no="20260041")
    client.post(f"/api/student/exams/{exam['id']}/submit", json={"answers": {}}, headers=hdr)

    sid = client.get("/api/student/me", headers=hdr).json()["id"]
    client.post("/api/students/bulk", json={"ids": [sid], "action": "delete"}, headers=auth)

    db = SessionLocal()
    try:
        subs = db.query(ExamSubmission).filter(ExamSubmission.student_no == "20260041").all()
        assert len(subs) == 1, "成绩跟着账号一起没了"
        assert subs[0].student_id is None, "外键该被置空"
        assert subs[0].student_name == "张三", "姓名班级要留档"
    finally:
        db.close()


# ---------- 两种身份互不串门 ----------
def test_student_token_cannot_reach_teacher_apis(client, auth, exam):
    hdr = _stoken(client, auth, no="20260051")
    for method, url in [
        ("get", "/api/auth/me"),
        ("get", "/api/auth/users"),
        ("get", "/api/questions"),
        ("get", "/api/exams"),
        ("get", "/api/students"),
        ("get", f"/api/exams/{exam['id']}/submissions"),
        ("get", "/api/typing/records"),
    ]:
        res = getattr(client, method)(url, headers=hdr)
        assert res.status_code == 401, f"{url} 竟然放学生进去了（{res.status_code}）"


def test_teacher_token_cannot_reach_student_apis(client, auth):
    for url in ["/api/student/me", "/api/student/exams", "/api/student/home"]:
        assert client.get(url, headers=auth).status_code == 401, f"{url} 放教师令牌进去了"


def test_disabled_student_cannot_login(client, auth):
    s = _mk_student(client, auth, no="20260061")
    client.post("/api/students/bulk", json={"ids": [s["id"]], "action": "disable"}, headers=auth)
    res = _slogin(client, "20260061", "123456")
    assert res.status_code == 403
    assert "停用" in res.json()["detail"]


# ---------- 考试 ----------
def test_student_paper_has_no_answers(client, auth, exam):
    """和公开答题页同一条底线：发给学生的卷子里不能出现答案。"""
    hdr = _stoken(client, auth, no="20260071")
    res = client.get(f"/api/student/exams/{exam['id']}/paper", headers=hdr)
    assert res.status_code == 200, res.text

    raw = res.text
    assert '"answer"' not in raw, "卷子里出现了 answer 字段"
    for g in res.json()["groups"]:
        for item in g["items"]:
            assert "answer" not in item


def test_exam_targeting_by_class(client, auth, exam):
    """老师指定了班级，别的班就不该在列表里看到这场考试。

    这里另发一场只给九(9)班的考试，**不动模块共用的那场** ——
    改共用对象再还原，一旦中途断言失败就还原不回去，后面的用例全被带崩。
    """
    paper_id = client.post(
        "/api/papers/generate",
        json={"title": "只给九九班的卷子", "by_sections": False, "counts": {"选择题": 2}, "save": True},
        headers=auth,
    ).json()["paper_id"]
    targeted = client.post(
        "/api/exams",
        json={"paper_id": paper_id, "target_class_ids": [_class_id(client, auth, "九年级", "9班")]},
        headers=auth,
    ).json()

    def sees(hdr):
        return {e["id"] for e in client.get("/api/student/exams", headers=hdr).json()}

    outsider = _stoken(client, auth, no="20260081", grade="七年级", cls="1班")
    assert targeted["id"] not in sees(outsider), "别班的学生不该看到这场考试"
    # 连取卷都进不去，不只是列表里看不到
    assert (
        client.get(f"/api/student/exams/{targeted['id']}/paper", headers=outsider).status_code
        == 404
    )

    insider = _stoken(client, auth, no="20260082", grade="九年级", cls="9班")
    assert targeted["id"] in sees(insider), "本班学生该看得到"
    assert client.get(f"/api/student/exams/{targeted['id']}/paper", headers=insider).status_code == 200



def test_add_class_after_publish(client, auth, exam):
    """考试发出去以后临时补一个班：补上的班马上看得到，原来的班不受影响。"""
    paper_id = client.post(
        "/api/papers/generate",
        json={"title": "临时加班的卷子", "by_sections": False, "counts": {"选择题": 2}, "save": True},
        headers=auth,
    ).json()["paper_id"]
    first = _class_id(client, auth, "九年级", "21班")
    exam = client.post("/api/exams", json={"paper_id": paper_id, "target_class_ids": [first]},
                       headers=auth).json()

    def sees(hdr):
        return {e["id"] for e in client.get("/api/student/exams", headers=hdr).json()}

    late = _stoken(client, auth, no="20260083", grade="九年级", cls="22班")
    assert exam["id"] not in sees(late)

    second = _class_id(client, auth, "九年级", "22班")
    got = client.patch(f"/api/exams/{exam['id']}", json={"target_class_ids": [first, second]},
                     headers=auth)
    assert got.status_code == 200, got.text
    assert set(got.json()["target_class_ids"]) == {first, second}
    assert exam["id"] in sees(late), "补上的班该看得到"
    early = _stoken(client, auth, no="20260084", grade="九年级", cls="21班")
    assert exam["id"] in sees(early), "原来的班不受影响"

def test_submit_records_identity_from_account(client, auth, exam):
    """姓名班级学号从账号来，学生改不了，成绩不会张冠李戴。"""
    hdr = _stoken(client, auth, no="20260091", grade="七年级", cls="5班")
    res = client.post(
        f"/api/student/exams/{exam['id']}/submit",
        json={"answers": {}, "student_name": "我改成别人"},  # 多塞的字段应被忽略
        headers=hdr,
    )
    assert res.status_code == 200, res.text

    rows = client.get(f"/api/exams/{exam['id']}/submissions", headers=auth).json()
    mine = [r for r in rows if r["student_no"] == "20260091"]
    assert len(mine) == 1
    assert mine[0]["student_name"] == "张三"
    assert mine[0]["student_class"] == "七年级5班"


def test_cannot_submit_twice(client, auth, exam):
    hdr = _stoken(client, auth, no="20260101")
    first = client.post(f"/api/student/exams/{exam['id']}/submit", json={"answers": {}}, headers=hdr)
    assert first.status_code == 200
    again = client.post(f"/api/student/exams/{exam['id']}/submit", json={"answers": {}}, headers=hdr)
    assert again.status_code == 409
    assert "交过" in again.json()["detail"]


def test_home_counts(client, auth, exam):
    """交一份卷，首页的"已完成"要加一。

    用增量而不是绝对值：库里还有别的模块留下的考试，写死数字会互相牵连。
    """
    hdr = _stoken(client, auth, no="20260111")
    before = client.get("/api/student/home", headers=hdr).json()
    assert before["exam_done"] == 0
    assert before["exam_total"] >= 1

    client.post(f"/api/student/exams/{exam['id']}/submit", json={"answers": {}}, headers=hdr)
    after = client.get("/api/student/home", headers=hdr).json()
    assert after["exam_done"] == 1
    assert after["exam_total"] == before["exam_total"]


def test_home_average_score(client, auth, exam):
    """首页那个平均分：折成百分制，老师改完分刷新就变。

    折百分制是因为各场卷面总分不一样（100 分的期末、50 分的小测），把两个
    原始分直接平均出来的数没人看得懂。
    """
    hdr = _stoken(client, auth, no="20260171")
    assert client.get("/api/student/home", headers=hdr).json()["exam_avg_score"] is None

    paper = client.get(f"/api/student/exams/{exam['id']}/paper", headers=hdr).json()
    ids = [q["id"] for g in paper["groups"] for q in g["items"]]
    client.post(f"/api/student/exams/{exam['id']}/submit",
                json={"answers": {str(i): "A" for i in ids}}, headers=hdr)

    got = client.get("/api/student/home", headers=hdr).json()
    assert isinstance(got["exam_avg_score"], int)
    assert 0 <= got["exam_avg_score"] <= 100


def test_paper_submitted_from_the_exe_lands_in_my_account(client, auth, exam):
    """机房 exe 走的是免登录的那个交卷接口（补传时手上没有令牌，只有 .ans）。

    交上来的学号在名单里，就要把卷子挂到那个账号名下 —— 不挂的话学生在自己的
    「我的考试」里看不见自己刚交的卷：列表还显示「开始考试」，回看也说"你还
    没交过这场考试"。
    """
    hdr = _stoken(client, auth, no="20260211")
    res = client.post(f"/api/take/{exam['token']}/submit", json={
        "student_name": "张三", "student_class": "七年级1班",
        "student_no": "20260211", "answers": {}})
    assert res.status_code == 200, res.text

    mine = next(e for e in client.get("/api/student/exams", headers=hdr).json()
                if e["id"] == exam["id"])
    assert mine["submitted"], "免登录交的卷没认领到账号上"
    assert client.get(f"/api/student/exams/{exam['id']}/review",
                      headers=hdr).status_code == 200


# ---------- 交卷后回看 ----------
def test_review_needs_a_submission(client, auth, exam):
    hdr = _stoken(client, auth, no="20260181")
    assert client.get(f"/api/student/exams/{exam['id']}/review", headers=hdr).status_code == 404


def test_review_shows_my_answers_and_results_but_not_the_answers(client, auth, exam):
    """答案没公开时：题目、我的作答、每题对错和得分都给（分数本来就给看），
    **正确答案和操作题检查项不给**（4.20.0 学生端「旧试卷」：没开看答案也能回看）。"""
    hdr = _stoken(client, auth, no="20260191")
    paper = client.get(f"/api/student/exams/{exam['id']}/paper", headers=hdr).json()
    ids = [q["id"] for g in paper["groups"] for q in g["items"]]
    client.post(f"/api/student/exams/{exam['id']}/submit",
                json={"answers": {str(ids[0]): "A"}}, headers=hdr)

    res = client.get(f"/api/student/exams/{exam['id']}/review", headers=hdr)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["show_answer"] is False and body["show_result"] is True
    assert body["score"] is not None            # 总分照给，那归 show_score 管
    rows = [q for g in body["groups"] for q in g["items"]]
    assert len(rows) == len(ids)
    mine = {q["id"]: q["mine"] for q in rows}
    assert mine[ids[0]] == "A" and mine[ids[1]] == ""
    for q in rows:
        assert "ok" in q and "earned" in q, q
        assert "answer" not in q and "checks" not in q, q
    assert '"answer"' not in res.text


def test_review_without_scores_gives_only_my_answers(client, auth, exam):
    """老师连分数都不给看：回看只有题目和自己的作答，对错、得分、答案都没有。"""
    two = client.post("/api/exams",
                      json={"paper_id": exam["paper_id"], "show_score": False, "show_answer": False},
                      headers=auth).json()
    hdr = _stoken(client, auth, no="20260192")
    paper = client.get(f"/api/student/exams/{two['id']}/paper", headers=hdr).json()
    ids = [q["id"] for g in paper["groups"] for q in g["items"]]
    client.post(f"/api/student/exams/{two['id']}/submit",
                json={"answers": {str(ids[0]): "A"}}, headers=hdr)
    body = client.get(f"/api/student/exams/{two['id']}/review", headers=hdr).json()
    assert body["show_result"] is False and body["score"] is None
    for q in [q for g in body["groups"] for q in g["items"]]:
        assert "ok" not in q and "answer" not in q and "earned" not in q, q


def test_review_tells_all_once_the_teacher_opens_it(client, auth, exam):
    """老师开了「考后可看答案」，才给每题对错、每题得分和正确答案。"""
    two = client.post("/api/exams",
                      json={"paper_id": exam["paper_id"], "show_score": True,
                            "show_answer": True}, headers=auth).json()
    hdr = _stoken(client, auth, no="20260201")
    paper = client.get(f"/api/student/exams/{two['id']}/paper", headers=hdr).json()
    ids = [q["id"] for g in paper["groups"] for q in g["items"]]
    client.post(f"/api/student/exams/{two['id']}/submit",
                json={"answers": {str(i): "A" for i in ids}}, headers=hdr)

    body = client.get(f"/api/student/exams/{two['id']}/review", headers=hdr).json()
    assert body["show_answer"] is True
    rows = [q for g in body["groups"] for q in g["items"]]
    assert all("ok" in q and "answer" in q and "earned" in q for q in rows)
    assert any(q["ok"] for q in rows), "全选 A 总该对几道"


# ---------- 改密码 ----------
def test_change_own_password(client, auth):
    hdr = _stoken(client, auth, no="20260121")
    res = client.post(
        "/api/student/password",
        json={"old_password": "123456", "new_password": "my-new-pw"},
        headers=hdr,
    )
    assert res.status_code == 200, res.text
    assert _slogin(client, "20260121", "my-new-pw").status_code == 200
    assert _slogin(client, "20260121", "123456").status_code == 400


def test_cannot_set_password_to_student_no(client, auth):
    hdr = _stoken(client, auth, no="20260131")
    res = client.post(
        "/api/student/password",
        json={"old_password": "123456", "new_password": "20260131"},
        headers=hdr,
    )
    assert res.status_code == 400
    # 同学之间互相猜得到，不许拿学号当密码
    assert "学号" in res.json()["detail"]


# ---------- 打字 ----------
def test_typing_record_links_to_account(client, auth):
    hdr = _stoken(client, auth, no="20260141", grade="七年级", cls="7班")
    res = legacy_submit(client, {
            "student_name": "冒名顶替",      # 带令牌时这两个字段应被账号覆盖
            "student_class": "冒充的班",
            "module": "中文",
            "difficulty": "简单",
            "duration": 60,
            "typed_chars": 100,
            "correct_chars": 95,
        }, headers=hdr)
    assert res.status_code == 200, res.text

    mine = client.get("/api/student/typing/records", headers=hdr).json()
    assert len(mine) == 1 and mine[0]["accuracy"] == 95

    rows = client.get("/api/typing/records", headers=auth).json()
    rec = [r for r in rows if r["student_class"] == "七年级7班"]
    assert len(rec) == 1
    assert rec[0]["student_name"] == "张三", "带令牌时姓名该以账号为准"


def test_anonymous_typing_still_works(client):
    """公开的 /dazi 那条路不能被学生平台挤掉。"""
    res = legacy_submit(client, {
            "student_name": "路人甲",
            "student_class": "六(1)班",
            "module": "英文",
            "difficulty": "简单",
            "duration": 60,
            "typed_chars": 80,
            "correct_chars": 80,
        },
    )
    assert res.status_code == 200


def test_batch_errors_do_not_repeat_the_same_advice(client, auth):
    """九行都少写了姓名时，"该怎么写"那句话只能出现一次。

    以前每行都跟一遍「要写成「学号 姓名」两部分」，九行就刷九遍，
    提示框被撑得老高，真正有用的行号反而看不见了。
    """
    text = "\n".join(f"这是第{i}行写错的内容没有空格分隔" for i in range(1, 10))
    body = client.post(
        "/api/students/batch", json={"text": text}, headers=auth).json()

    assert body["added"] == 0 and body["error_count"] == 9
    assert len(body["errors"]) == 9
    # 每行只说错在哪，不带"该怎么写"
    assert all("第 " in e for e in body["errors"])
    assert sum("20260101" in e for e in body["errors"]) == 0
    # 怎么写整体只给一次
    assert body["hint"].count("20260101 张三") == 1

    # 回显的原文要截断，否则一行三十几个字会把提示框撑爆
    assert all(len(e) < 40 for e in body["errors"]), body["errors"]



def test_early_submit_switch(client, auth, exam):
    """「允许提前交卷」：发布时能开，发布后能改，取卷接口和考试包都带上这一项。"""
    paper_id = client.post(
        "/api/papers/generate",
        json={"title": "提前交卷的卷子", "by_sections": False, "counts": {"选择题": 2}, "save": True},
        headers=auth,
    ).json()["paper_id"]
    ex = client.post("/api/exams", json={"paper_id": paper_id, "early_submit": True},
                     headers=auth).json()
    assert ex["early_submit"] is True
    assert client.get(f"/api/take/{ex['token']}").json()["early_submit"] is True

    got = client.patch(f"/api/exams/{ex['id']}", json={"early_submit": False}, headers=auth)
    assert got.status_code == 200 and got.json()["early_submit"] is False
    assert client.get(f"/api/take/{ex['token']}").json()["early_submit"] is False

    # 不填就是关：老考试照旧有门槛
    plain = client.post("/api/exams", json={"paper_id": paper_id}, headers=auth).json()
    assert plain["early_submit"] is False



def test_early_submit_switched_mid_exam_reaches_students(client, auth, exam):
    """考试**进行中**打开「允许提前交卷」：答题页每 60 秒问一次能问到，后开考的人拿到的包也是新的。"""
    import io
    import json
    import zipfile

    paper_id = client.post(
        "/api/papers/generate",
        json={"title": "中途放开交卷", "by_sections": False, "counts": {"选择题": 2}, "save": True},
        headers=auth,
    ).json()["paper_id"]
    ex = client.post("/api/exams", json={"paper_id": paper_id}, headers=auth).json()

    def manifest():
        raw = client.get(f"/api/desk/exam/{ex['token']}").content
        return json.loads(zipfile.ZipFile(io.BytesIO(raw)).read("manifest.json"))

    assert manifest()["early_submit"] is False          # 先取一次，包进了缓存
    assert client.get(f"/api/take/{ex['token']}/live").json() == {"early_submit": False, "is_open": True}

    client.patch(f"/api/exams/{ex['id']}", json={"early_submit": True}, headers=auth)
    assert client.get(f"/api/take/{ex['token']}/live").json()["early_submit"] is True
    assert manifest()["early_submit"] is True, "缓存的考试包要跟着重建，不能还发关着的那份"

    hdr = _stoken(client, auth, no="20260086", grade="七年级", cls="1班")
    assert client.get(f"/api/student/exams/{ex['id']}/live", headers=hdr).json()["early_submit"] is True
    assert client.get("/api/take/没有这个口令/live").status_code == 404


def test_exam_list_and_review_give_current_rank(client, auth, exam):
    """「旧试卷」列表和回看页给当前名次（和交卷页同一口径：全部交卷同学、每人取最高分）。"""
    hdr = _stoken(client, auth, no="20260193")
    paper = client.get(f"/api/student/exams/{exam['id']}/paper", headers=hdr).json()
    ids = [q["id"] for g in paper["groups"] for q in g["items"]]
    got = client.post(f"/api/student/exams/{exam['id']}/submit",
                      json={"answers": {str(ids[0]): "A"}}, headers=hdr).json()
    row = next(r for r in client.get("/api/student/exams", headers=hdr).json() if r["id"] == exam["id"])
    assert row["rank"] and row["rank_total"] and row["rank_total"] >= row["rank"]
    assert (row["rank"], row["rank_total"]) == (got["rank"], got["rank_total"])
    review = client.get(f"/api/student/exams/{exam['id']}/review", headers=hdr).json()
    assert (review["rank"], review["rank_total"]) == (row["rank"], row["rank_total"])
