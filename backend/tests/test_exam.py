"""正式考试：发布 → 学生取卷 → 交卷 → 后端判分 → 成绩汇总。

最要紧的一条：**答案不能出现在给学生的任何响应里**，见 test_answers_never_reach_the_student。
"""

import pytest

XLSX_MAGIC = b"PK\x03\x04"


@pytest.fixture(scope="module")
def exam(client, auth):
    """发布一场考试。题量按题库实际存量走，断言里用 total/objective 而不是写死数字。"""
    res = client.post(
        "/api/papers/generate",
        json={
            "title": "期末测验",
            "school": "示例中学",
            "duration": "40",
            "by_sections": False,
            "counts": {"选择题": 3, "判断题": 2, "操作题": 1},
            "save": True,
        },
        headers=auth,
    )
    assert res.status_code == 200, res.text
    paper = res.json()
    assert paper["paper_id"], "组卷要先存档才能发布考试"

    objective = [q for q in paper["questions"] if q["type"] != "操作题"]
    operation = [q for q in paper["questions"] if q["type"] == "操作题"]
    assert objective and operation, "这场考试要同时有客观题和操作题才测得出两条判分路径"

    res = client.post(
        "/api/exams",
        json={"paper_id": paper["paper_id"], "show_score": True, "show_answer": False},
        headers=auth,
    )
    assert res.status_code == 200, res.text
    return {
        "exam": res.json(),
        "paper": paper,
        "total": paper["total"],
        "objective": len(objective),
    }


# ---------- 发布 ----------
def test_publish_exam(exam):
    e = exam["exam"]
    assert e["title"] == "期末测验"
    assert len(e["token"]) >= 10  # 口令要够长，防止被猜
    assert e["is_open"] is True
    assert e["submission_count"] == 0


def test_cannot_publish_unsaved_paper(client, auth):
    res = client.post("/api/exams", json={"paper_id": 999999}, headers=auth)
    assert res.status_code == 404


def test_exam_management_needs_login(client, exam):
    assert client.get("/api/exams").status_code == 401
    assert client.get(f"/api/exams/{exam['exam']['id']}/submissions").status_code == 401


# ---------- 学生取卷 ----------
def test_student_can_open_without_login(client, exam):
    """学生不需要账号，直接凭链接进。"""
    res = client.get(f"/api/take/{exam['exam']['token']}")
    assert res.status_code == 200
    body = res.json()
    assert body["title"] == "期末测验"
    assert body["school"] == "示例中学"
    assert body["total"] == exam["total"]
    assert [g["type"] for g in body["groups"]] == ["选择题", "判断题", "操作题"]


def test_answers_never_reach_the_student(client, exam):
    """核心安全断言：响应里既没有 answer 字段，也不含任何一道题的答案文本。"""
    raw = client.get(f"/api/take/{exam['exam']['token']}").text
    assert '"answer"' not in raw

    body = client.get(f"/api/take/{exam['exam']['token']}").json()
    for g in body["groups"]:
        for q in g["items"]:
            assert "answer" not in q
            assert "source" not in q
            # 白名单是刻意写死的：以后谁往学生那边多塞一个字段，这里就会挂。
            # score 是本题分值，卷面上本来就印着，不算答案线索。
            # sim 是仿真操作题的初始环境（3.0 加的），普通题是 null。
            # 它只含 id/kind/title/env，检查点在服务端，见 test_sim.py 里那条断言。
            assert set(q.keys()) <= {
                "id", "code", "type", "stem", "scope", "image_url", "score", "options", "sim",
                # 2.27.0：多选题、填空题几个空 —— 题目的形状，不是答案
                "multi", "blanks",
            }
            # 抽到的操作题带不带仿真环境，要看题库里恰好抽中了哪一道 ——
            # 所以这里不假设"没有仿真题"，而是断言**就算有，也只有能给学生的
            # 那几样**：打开时看到什么可以给，检查点（等同于答案）绝不能给。
            if q.get("sim"):
                assert set(q["sim"]) <= {"id", "kind", "title", "env"}
                assert "sim_checks" not in q


def test_bad_token_is_404(client):
    assert client.get("/api/take/definitely-not-a-real-token").status_code == 404


def test_closed_exam_rejects_students(client, auth, exam):
    eid = exam["exam"]["id"]
    token = exam["exam"]["token"]
    client.patch(f"/api/exams/{eid}", json={"is_open": False}, headers=auth)
    assert client.get(f"/api/take/{token}").status_code == 403
    assert client.post(f"/api/take/{token}/submit", json={"student_name": "甲"}).status_code == 403
    client.patch(f"/api/exams/{eid}", json={"is_open": True}, headers=auth)
    assert client.get(f"/api/take/{token}").status_code == 200


# ---------- 交卷判分 ----------
def _answer_key(client, auth, exam):
    """老师视角取回带答案的卷子，测试里用来模拟「全对」的学生。"""
    paper = client.get(f"/api/papers/{exam['paper']['paper_id']}", headers=auth).json()
    return {str(q["id"]): q for q in paper["questions"]}


def test_full_marks(client, auth, exam):
    key = _answer_key(client, auth, exam)
    answers = {}
    for qid, q in key.items():
        if q["type"] == "判断题":
            answers[qid] = "A" if q["answer"] == "正确" else "B"
        elif q["type"] == "选择题":
            answers[qid] = q["answer"]
        else:
            answers[qid] = "我的操作步骤：先打开文件，再另存为。"

    res = client.post(
        f"/api/take/{exam['exam']['token']}/submit",
        json={"student_name": "张三", "student_class": "八年级一班", "student_no": "20260101",
              "answers": answers},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    # 2.28.0 起按题型组卷也按比例给每题赋分（合计 100），操作题的分等老师批
    assert body["full_score"] == 100
    assert body["score"] == body["objective_score"] == body["objective_total"] > 0
    assert body["subjective_total"] == 100 - body["objective_total"]
    assert body["rank"] == 1 and body["rank_total"] >= 1
    assert body["right_count"] == body["objective_count"] == exam["objective"]  # 操作题不计分
    assert body["detail"] == []  # show_answer 关着，不回传对错明细


def test_zero_marks_and_blank(client, exam):
    """全部不作答：不能因为「空 == 空」被判成答对。"""
    res = client.post(
        f"/api/take/{exam['exam']['token']}/submit",
        json={"student_name": "李四", "student_class": "八年级一班", "student_no": "20260102",
              "answers": {}},
    )
    body = res.json()
    assert body["score"] == 0
    assert body["right_count"] == 0
    assert body["objective_count"] == exam["objective"]


def test_name_is_required(client, exam):
    res = client.post(f"/api/take/{exam['exam']['token']}/submit", json={"answers": {}})
    assert res.status_code == 400


def test_same_student_cannot_submit_twice(client, exam):
    res = client.post(
        f"/api/take/{exam['exam']['token']}/submit",
        json={"student_name": "张三", "student_no": "20260101", "answers": {}},
    )
    assert res.status_code == 409
    assert "交过" in res.json()["detail"]


def test_带整份考场快照的答卷交得上去(client, auth, exam):
    """一道 win 操作题交上来的终态是**整个考试文件夹的快照**，一场考试里有几道
    win 题就带几份，detail_json 里还要把学生的作答回抄一遍。实测 93 个对象的
    考场 + 11 道操作题：answers_json 90 KB、detail_json 108 KB。

    而 **MySQL 的 TEXT 只装得下 65535 字节**，超了报 1406「Data too long」，
    接口上就是 500 —— 学生那头看到的是「答卷已存到本机，但没能上传」，
    真在机房里发生过（2026-09-21）。

    **SQLite 没有长度上限**，所以这条在开发机上永远绿 —— 它真正守的是两件事：
    models.py 里那两列必须是 BIG_JSON，以及 TEST_DATABASE_URL 指向 MySQL
    跑一遍时（见 conftest 开头）能立刻暴露出来。
    """
    import json

    op = next(q for q in exam["paper"]["questions"] if q["type"] == "操作题")
    shot = {f"C:/EXAM/win操作/资料{i}/记录{i}.txt":
            {"type": "file", "size": 320, "md5": f"{i:032d}",
             "content": "学生整理的资料，" * 8} for i in range(240)}
    fat = json.dumps({"state": {"fs": shot, "recycle": {}}}, ensure_ascii=False)
    assert len(fat.encode("utf-8")) > 65535, "这份答卷得比 MySQL 的 TEXT 还大才测得出东西"

    res = client.post(
        f"/api/take/{exam['exam']['token']}/submit",
        json={"student_name": "金同学", "student_class": "八年级一班",
              "student_no": "20260199", "answers": {str(op["id"]): fat}},
    )
    assert res.status_code == 200, res.text

    eid = exam["exam"]["id"]
    rows = client.get(f"/api/exams/{eid}/submissions", headers=auth).json()
    sid = next(r["id"] for r in rows if r["student_no"] == "20260199")
    got = client.get(f"/api/exams/{eid}/submissions/{sid}", headers=auth).json()
    mine = next(d["mine"] for d in got["detail"] if d["id"] == op["id"])
    assert mine == fat, "存进去的答卷被截断了，老师看到的操作题就是残的"


def test_retake_when_allowed(client, auth, exam):
    eid = exam["exam"]["id"]
    client.patch(f"/api/exams/{eid}", json={"allow_retake": True}, headers=auth)
    res = client.post(
        f"/api/take/{exam['exam']['token']}/submit",
        json={"student_name": "张三", "student_no": "20260101", "answers": {}},
    )
    assert res.status_code == 200
    client.patch(f"/api/exams/{eid}", json={"allow_retake": False}, headers=auth)


def test_show_score_off_hides_the_number(client, auth, exam):
    eid = exam["exam"]["id"]
    client.patch(f"/api/exams/{eid}", json={"show_score": False}, headers=auth)
    body = client.post(
        f"/api/take/{exam['exam']['token']}/submit",
        json={"student_name": "王五", "student_no": "20260103", "answers": {}},
    ).json()
    assert body["submitted"] is True
    assert body["score"] is None
    assert "老师统一公布" in body["message"]
    client.patch(f"/api/exams/{eid}", json={"show_score": True}, headers=auth)


def test_show_answer_on_returns_detail(client, auth, exam):
    eid = exam["exam"]["id"]
    client.patch(f"/api/exams/{eid}", json={"show_answer": True}, headers=auth)
    body = client.post(
        f"/api/take/{exam['exam']['token']}/submit",
        json={"student_name": "赵六", "student_no": "20260104", "answers": {}},
    ).json()
    assert len(body["detail"]) == exam["total"]
    assert any(d.get("scored") for d in body["detail"])
    client.patch(f"/api/exams/{eid}", json={"show_answer": False}, headers=auth)


# ---------- 成绩汇总 ----------
def test_teacher_sees_scores(client, auth, exam):
    subs = client.get(f"/api/exams/{exam['exam']['id']}/submissions", headers=auth).json()
    assert len(subs) >= 4
    assert subs[0]["score"] >= subs[-1]["score"]  # 按分数从高到低
    top = subs[0]
    assert top["student_name"] == "张三" and top["score"] == top["objective_total"]


def test_submission_detail_carries_the_stem(client, auth, exam):
    subs = client.get(f"/api/exams/{exam['exam']['id']}/submissions", headers=auth).json()
    d = client.get(
        f"/api/exams/{exam['exam']['id']}/submissions/{subs[0]['id']}", headers=auth
    ).json()
    assert d["student_name"] == "张三"
    assert all("stem" in x for x in d["detail"])
    op = [x for x in d["detail"] if x["type"] == "操作题"]
    assert op and "我的操作步骤" in op[0]["mine"]  # 操作题原文留着给老师看


def test_question_stats(client, auth, exam):
    st = client.get(f"/api/exams/{exam['exam']['id']}/stats", headers=auth).json()
    assert st["submission_count"] >= 4
    assert st["max_score"] == max(s["score"] for s in client.get(
        f"/api/exams/{exam['exam']['id']}/submissions", headers=auth).json())
    assert 1 <= st["student_count"] <= st["submission_count"]
    assert len(st["questions"]) == exam["total"]
    graded = [q for q in st["questions"] if q["scorable"]]
    assert len(graded) == exam["objective"]
    assert all(0 <= q["accuracy"] <= 100 for q in graded)


def test_export_scores_xlsx(client, auth, exam):
    res = client.get(f"/api/exams/{exam['exam']['id']}/export.xlsx", headers=auth)
    assert res.status_code == 200
    assert res.content.startswith(XLSX_MAGIC)

    import io

    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(res.content), read_only=True)
    assert wb.sheetnames == ["成绩汇总", "题目分析", "主观题作答"]
    rows = [list(r) for r in wb["成绩汇总"].iter_rows(values_only=True)]
    # 2.28.0 起按题型组卷也按比例赋分了，表头和六大题卷子一样写"总分"
    assert rows[0][3] != "得分(百分制)"
    assert rows[0][4:] == [
        "客观题得分", "客观题满分", "操作题得分", "操作题满分",
        "待批阅", "评阅人", "答对", "客观题数", "交卷时间", "答卷用时",
    ]
    assert any(r[0] == "张三" and r[3] == r[5] for r in rows[1:])


def test_delete_exam_removes_submissions(client, auth):
    paper = client.post(
        "/api/papers/generate", json={"by_sections": False, "counts": {"选择题": 2}, "save": True}, headers=auth
    ).json()
    e = client.post("/api/exams", json={"paper_id": paper["paper_id"]}, headers=auth).json()
    client.post(
        f"/api/take/{e['token']}/submit", json={"student_name": "临时", "answers": {}}
    )
    assert client.delete(f"/api/exams/{e['id']}", headers=auth).status_code == 200
    assert client.get(f"/api/take/{e['token']}").status_code == 404
