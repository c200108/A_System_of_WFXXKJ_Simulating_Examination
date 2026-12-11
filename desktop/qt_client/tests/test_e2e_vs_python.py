# -*- coding: utf-8 -*-
"""连真后端，两个客户端各考一遍，**服务器判出来的分数和每条检查点的说法必须一样**。

客户端不判分，判分一致 = 交上去的东西一致。这里走的是完整链路：
取考试包（C++ 走 WinHTTP）→ 铺考场 → 学生做题（同一套动作）→ 收终态 → 拼 payload →
交卷 → 老师阅卷页上看判分明细。Python 版用 desktop/tests/test_three_kinds.py 的 sit()，
C++ 版用 qt_core_cli.exe 把同样几步走一遍。

另外把学生账号那一组接口（登录、班级、首页、我的考试、回看、打字配置、签到心跳……）
两边各调一次，返回的内容和报错的那句话都要一样。
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

import test_three_kinds as tk3                      # noqa: E402  （desktop/tests 已在 sys.path 里）
from client import api, package, snapshot, states
from desk_conftest import call, teacher_token

exam3 = tk3.exam3                                   # 借用那边出好的三类操作题考试

QT = Path(__file__).resolve().parent.parent
# 测 32 位：先 set QT_CORE_CLI=build/Release-x86/qt_core_cli.exe 的完整路径再跑
CLI = Path(os.environ.get("QT_CORE_CLI") or QT / "build" / "Release" / "qt_core_cli.exe")


def cpp(tmp: Path, cmd: str, *args):
    out = tmp / "cli-out.json"
    subprocess.run([str(CLI), cmd, *[str(a) for a in args], "--out", str(out)], check=True, timeout=180)
    return json.loads(out.read_text(encoding="utf-8"))


def ok(got):
    assert got["ok"], got
    return got["result"]


def sit_cpp(server, exam3, lab, no, name, work, tmp):
    """C++ 版从取卷做到交卷。work 和 Python 版用的是同一个函数。"""
    ekb = ok(cpp(tmp, "fetch_exam", server, exam3["exam"]["token"], lab["out"] / "卷-qt.ekb"))
    pack = package.ExamPackage(ekb)              # 只给 work() 找题用，铺考场、收终态都走 C++
    ok(cpp(tmp, "clear_root", lab["root"], "force"))
    ok(cpp(tmp, "mark_root", lab["root"]))
    ok(cpp(tmp, "deploy_files", ekb, lab["root"]))
    chats: dict = {}
    work(lab["root"], chats, pack)
    paper_f, chats_f = tmp / "paper.json", tmp / "chats.json"
    paper_f.write_text(json.dumps(pack.paper, ensure_ascii=False), encoding="utf-8")
    chats_f.write_text(json.dumps(chats, ensure_ascii=False), encoding="utf-8")
    got = ok(cpp(tmp, "collect", paper_f, lab["root"], pack.logical_root, chats_f))
    st_f, ans_f = tmp / "states.json", tmp / "answers.json"
    st_f.write_text(json.dumps(got, ensure_ascii=False), encoding="utf-8")
    ans_f.write_text("{}", encoding="utf-8")
    pay = ok(cpp(tmp, "payload", ans_f, st_f))
    body = tmp / "submit.json"
    body.write_text(json.dumps({"student": {"no": no, "name": name, "cls": "九年级1班"},
                                "answers": pay}, ensure_ascii=False), encoding="utf-8")
    res = ok(cpp(tmp, "submit", server, pack.token, body))
    assert res["ok"], res["msg"]
    return pack, got


def view(item: dict) -> dict:
    """阅卷页上一道题的判分明细里，两个客户端必须一样的那部分。"""
    return {"auto": item["auto"], "earned": item["earned"], "check_passed": item["check_passed"],
            "check_total": item["check_total"],
            "checks": [(c["desc"], c["ok"], c.get("why")) for c in item["checks"]]}


def sloppy(root: Path, chats: dict, pack):
    from app.services import docx_io, sim
    (root / "lab三类" / "上交").mkdir(parents=True, exist_ok=True)
    doc = next(q for q in pack.paper if (q.get("sim") or {}).get("kind") == "wps")
    (root / doc["sim"]["open"]).write_bytes(docx_io.build_docx({"paras": [
        {**sim.blank_para(), "text": "让青春在不懈奋斗中绽放绚丽之花"},
        {**sim.blank_para(), "text": "qingchun由磨砺而出彩。"},
    ]}))
    q = next(x for x in pack.paper if (x.get("sim") or {}).get("kind") == "ai")
    chats[str(q["id"])] = [{"role": "user", "text": "你好"}]


def half(root: Path, chats: dict, pack):
    """做对一部分：文件做了一半、文档只改了格式、网页的标题写错了。"""
    from app.services import docx_io, sim
    import shutil
    (root / "lab三类" / "上交").mkdir(parents=True, exist_ok=True)
    shutil.copy2(root / "lab三类" / "素材" / "说明.txt", root / "lab三类" / "上交" / "说明.txt")
    doc = next(q for q in pack.paper if (q.get("sim") or {}).get("kind") == "wps")
    (root / doc["sim"]["open"]).write_bytes(docx_io.build_docx({"paras": [
        {**sim.blank_para(), "text": "让青春在不懈奋斗中绽放绚丽之花", "font": "黑体", "size": "二号",
         "align": "center"},
        {**sim.blank_para(), "text": "qingchun由磨砺而出彩，人生因奋斗而升华。"},
    ]}))
    web = next(x for x in pack.paper if (x.get("sim") or {}).get("kind") == "html")
    (root / web["sim"]["open"] / "index.html").write_text(
        "<html><head><title>校园</title></head><body></body></html>", encoding="gbk")


CASES = [
    ("全做对", tk3.do_everything, ("26090111", "机房11"), ("26090112", "机房12")),
    ("做了一部分", half, ("26090113", "机房13"), ("26090114", "机房14")),
    ("做得很敷衍", sloppy, ("26090115", "机房15"), ("26090116", "机房16")),
    ("什么都没做", lambda root, chats, pack: None, ("26090117", "机房17"), ("26090118", "机房18")),
]


@pytest.mark.parametrize("label,work,py_student,qt_student", CASES, ids=[c[0] for c in CASES])
def test_same_marks_as_python(server, exam3, lab, tmp_path, label, work, py_student, qt_student):
    tk3.sit(server, exam3, lab, *py_student, work)
    py_marks = tk3.marked(server, exam3, py_student[0])
    lab2 = {"root": tmp_path / "EXAM-qt", "out": tmp_path / "答案包-qt"}
    sit_cpp(server, exam3, lab2, *qt_student, work, tmp_path)
    qt_marks = tk3.marked(server, exam3, qt_student[0])
    assert set(py_marks) == set(qt_marks)
    for scope in py_marks:
        assert view(py_marks[scope]) == view(qt_marks[scope]), (label, scope)


def test_duplicate_submit_says_the_same(server, exam3, lab, tmp_path):
    """同一个学号交第二次：两边拿到的是同一句话（服务器写好的中文）。"""
    student = {"no": "26090121", "name": "机房21", "cls": "九年级1班"}
    api.submit(server, exam3["exam"]["token"], student, {})            # 先交一次
    ok_py, msg_py, _ = api.submit(server, exam3["exam"]["token"], student, {})
    body = tmp_path / "s.json"
    body.write_text(json.dumps({"student": student, "answers": {}}, ensure_ascii=False), encoding="utf-8")
    got = ok(cpp(tmp_path, "submit", server, exam3["exam"]["token"], body))
    assert (ok_py, msg_py) == (got["ok"], got["msg"])


def test_fetch_exam_etag_and_same_bytes(server, exam3, tmp_path):
    """取卷：C++ 下的和 Python 下的是同一个包；第二次带 ETag 问，回 304 不重下。"""
    a = api.fetch_exam(server, exam3["exam"]["token"], tmp_path / "py.ekb")
    b = Path(ok(cpp(tmp_path, "fetch_exam", server, exam3["exam"]["token"], tmp_path / "qt.ekb")))
    pa, pb = package.ExamPackage(a), package.ExamPackage(b)
    assert pa.manifest == pb.manifest and pa.paper == pb.paper
    assert (tmp_path / "qt.ekb.etag").read_text(encoding="utf-8").strip()
    before = b.stat().st_mtime_ns
    ok(cpp(tmp_path, "fetch_exam", server, exam3["exam"]["token"], b))
    assert b.stat().st_mtime_ns == before, "ETag 没变还重新下了"


def strip_tokens(x):
    if isinstance(x, dict):
        return {k: strip_tokens(v) for k, v in x.items() if k not in ("access_token", "at", "now", "server_time")}
    if isinstance(x, list):
        return [strip_tokens(v) for v in x]
    return x


def both(tmp, py_call, *cpp_args):
    """Python 调一次、C++ 调一次，结果（或报错的那句话）比一比。"""
    try:
        py = {"ok": True, "result": py_call()}
    except api.ApiError as exc:
        py = {"ok": False, "error": str(exc), "status": exc.status}
    cc = cpp(tmp, *cpp_args)
    if not cc["ok"]:
        cc = {"ok": False, "error": cc["error"], "status": cc.get("status", 0)}
    return strip_tokens(py), strip_tokens(cc)


def test_student_endpoints_same(server, exam3, tmp_path):
    a, b = both(tmp_path, lambda: api.ping(server), "ping", server)
    assert a == b and a["result"] is True
    assert both(tmp_path, lambda: api.ping("127.0.0.1:1"), "ping", "127.0.0.1:1") == \
        ({"ok": True, "result": False}, {"ok": True, "result": False})
    a, b = both(tmp_path, lambda: api.login_classes(server), "login_classes", server)
    assert a == b and a["result"], a
    cid = a["result"][0]["id"]
    # 登录：对的、错的密码各一次，错的那句话也要一样
    for pwd in ("123456", "错的密码"):
        a, b = both(tmp_path, lambda: api.login_by_name(server, "机房19", pwd, cid),
                    "login_by_name", server, "机房19", pwd, cid)
        assert a == b, (pwd, a, b)
    for no, pwd in (("26090119", "26090119"), ("26090119", "123456"), ("99999999", "x")):
        a, b = both(tmp_path, lambda: api.login(server, no, pwd), "login", server, no, pwd)
        assert a == b, (no, pwd, a, b)
    got = api.login_by_name(server, "机房19", "123456", cid)
    token = got["access_token"]
    for name, py_call, args in (
        ("me", lambda: api.me(server, token), ("me", server, token)),
        ("home", lambda: api.home(server, token), ("home", server, token)),
        ("my_exams", lambda: api.my_exams(server, token), ("my_exams", server, token)),
        ("review", lambda: api.review(server, token, exam3["exam"]["id"]),
         ("review", server, token, exam3["exam"]["id"])),
        ("signin", lambda: api.signin(server, "26090119", "机房19"), ("signin", server, "26090119", "机房19")),
        ("exam_live", lambda: api.exam_live(server, exam3["exam"]["token"]),
         ("exam_live", server, exam3["exam"]["token"])),
        ("typing_config", lambda: api.typing_config(server), ("typing_config", server)),
        ("checkin_status", lambda: api.checkin_status(server, token), ("checkin_status", server, token)),
        ("坏令牌", lambda: api.me(server, "bad-token"), ("me", server, "bad-token")),
        ("lan_ip", lambda: api.lan_ip(server), ("lan_ip", server)),
        ("base", lambda: api.base(server), ("base", server)),
    ):
        a, b = both(tmp_path, py_call, *args)
        assert a == b, (name, a, b)


def test_connection_refused_message_shape(tmp_path):
    """连不上：两边都是 NetError、都以「连不上教师端」开头（括号里系统给的原因各说各的）。"""
    with pytest.raises(api.ApiError) as exc:
        api.signin("127.0.0.1:1", "1")
    got = cpp(tmp_path, "signin", "127.0.0.1:1", "1")
    assert not got["ok"] and got["net"]
    assert str(exc.value).startswith("连不上教师端（") and got["error"].startswith("连不上教师端（")
