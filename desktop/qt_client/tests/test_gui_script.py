# -*- coding: utf-8 -*-
"""界面端到端：命令行起 StudentClient.exe（-platform offscreen，不开窗口、不动鼠标），
用 exe 内置的 --script 走完登录 → 答完全部题型 → 交卷，再去服务器阅卷页逐题核对判分。

    backend\\.venv\\Scripts\\python.exe -m pytest desktop/qt_client/tests/test_gui_script.py -q

后端用 dev_server.py 单独起（带补充题库，拖拽题要用），随机端口、临时库，跑完就关。
64 位、32 位的 exe 哪个编出来了测哪个；截图（QWidget::grab 出的 PNG）和步骤日志留在 tmp 目录里。
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
QT = HERE.parent
BUILD = QT / "build"
PY = sys.executable

# (构建目录, 全题型考试用的学号, 姓名登录用的姓名 / 学号)
BUILDS = {
    "x64": ("Release", "26070101", ("测试丁", "26070104")),
    "x86": ("Release-x86", "26070102", ("测试戊", "26070105")),
}
NAME_BUILDS = {"x64": "Release-name", "x86": "Release-name-x86"}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def dev(tmp_path_factory):
    """起一个带「全题型演示」考试的后端：{"base", "token"}。"""
    work = tmp_path_factory.mktemp("guidev")
    port = free_port()
    env = dict(os.environ, QT_DEV_TOKEN=str(work / "token"), PYTHONIOENCODING="utf-8")
    proc = subprocess.Popen([PY, "-u", str(HERE / "dev_server.py"), str(port)], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    lines: list[str] = []
    threading.Thread(target=lambda: [lines.append(x.decode("utf-8", "replace")) for x in proc.stdout],
                     daemon=True).start()
    end = time.time() + 180
    while not (work / "token").exists():
        if proc.poll() is not None or time.time() > end:
            proc.kill()
            pytest.fail("后端没起来：\n" + "".join(lines[-30:]))
        time.sleep(0.2)
    subprocess.run([PY, str(HERE / "dev_exam_all_types.py"), str(port)], env=env, check=True, timeout=180)
    try:
        yield {"base": f"http://127.0.0.1:{port}", "token": (work / "token").read_text(encoding="utf-8").strip()}
    finally:
        proc.kill()


def get(dev, path, token=None):
    req = urllib.request.Request(dev["base"] + path)
    req.add_header("Authorization", "Bearer " + (token or dev["token"]))
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())


def exe_of(folder: str) -> Path:
    exe = BUILD / folder / "StudentClient.exe"
    if not exe.exists():
        pytest.skip(f"没编 {folder}")
    return exe


def run_script(exe: Path, tmp: Path, name: str, server: str | None, subs: dict, timeout=200):
    """把 tests/gui/<name>.json 里的 {占位} 换掉，交给 exe 跑；返回截图目录。

    server 为 None 就不带 --server（看 exe 自己的地址：地址槽、文件名、本机记住的）。
    本机设置（记住的地址、班级、校名）放到 tmp 里一份单独的，不碰这台电脑真正的设置。
    """
    text = (HERE / "gui" / f"{name}.json").read_text(encoding="utf-8")
    for k, v in subs.items():
        text = text.replace("{" + k + "}", v)
    script = tmp / f"{name}.json"
    script.write_text(text, encoding="utf-8")
    shots = tmp / f"shots-{name}"
    root, out, appdata = tmp / "EXAM", tmp / "out", tmp / "appdata"
    for d in (root, out, appdata):
        d.mkdir(exist_ok=True)
    args = [str(exe), "-platform", "offscreen"]
    if server is not None:
        args += ["--server", server]
    args += ["--root", str(root), "--out", str(out), "--script", str(script), "--shot-dir", str(shots)]
    env = dict(os.environ, LOCALAPPDATA=str(appdata), APPDATA=str(appdata))
    got = subprocess.run(args, timeout=timeout, env=env)
    log = (shots / "script.log").read_text(encoding="utf-8") if (shots / "script.log").exists() else "(没有日志)"
    assert got.returncode == 0, f"脚本没走完（退出码 {got.returncode}）：\n{log[-3000:]}"
    return shots


def do_file_tasks(root: Path):
    """考场文件一铺好，就像考生一样把 Windows、网页两道操作题做掉（WPS 那道故意不做）。"""
    end = time.time() + 120
    while time.time() < end and not (root / "win演示").is_dir():
        time.sleep(0.1)
    time.sleep(0.3)
    (root / "win演示" / "上交").mkdir(exist_ok=True)
    (root / "网页" / "index.html").write_text(
        "<html><head><title>校园网</title></head><body></body></html>", encoding="utf-8")


def marked(dev, no):
    ex = next(e for e in get(dev, "/api/exams") if e.get("title") == "全题型演示")
    sub = next(s for s in get(dev, f"/api/exams/{ex['id']}/submissions") if s["student_no"] == no)
    return get(dev, f"/api/exams/{ex['id']}/submissions/{sub['id']}")


def checks_of(detail, stem_part):
    q = next(q for q in detail["detail"] if stem_part in (q.get("stem") or ""))
    return {c["desc"]: c.get("ok", c.get("passed")) for c in (q.get("checks") or [])}


@pytest.mark.parametrize("arch", list(BUILDS))
def test_shot_login(arch, tmp_path, dev):
    """--shot：起来就把登录页渲染成 PNG 退出。"""
    exe = exe_of(BUILDS[arch][0])
    got = subprocess.run([str(exe), "-platform", "offscreen", "--server", dev["base"], "--shot", "login",
                          "--shot-dir", str(tmp_path)], timeout=60)
    assert got.returncode == 0
    png = tmp_path / "login.png"
    assert png.exists() and png.stat().st_size > 20_000


@pytest.mark.parametrize("arch", list(BUILDS))
def test_full_exam(arch, tmp_path, dev):
    folder, no, _ = BUILDS[arch]
    exe = exe_of(folder)
    threading.Thread(target=do_file_tasks, args=(tmp_path / "EXAM",), daemon=True).start()
    shots = run_script(exe, tmp_path, "full_exam", dev["base"], {"NO": no})
    assert (shots / "31-done.png").exists()
    done = (shots / "done.txt").read_text(encoding="utf-8")
    # 交卷页：分数、答对题数、名次、鼓励语；给老师看的细节都收进了「?」
    assert "本次得分" in done and "答对 5 / " in done and "当前第" in done, done
    assert "评阅" not in done and "本机备份" not in done, done
    help_ = (shots / "done-help.txt").read_text(encoding="utf-8")
    assert "已上传到教师端" in help_ and "直接关机" not in help_, help_
    for w in ("评阅", "待阅", "未批", "操作题待"):  # 「有 N 道题等老师批阅」是该有的小字
        assert w not in done and w not in help_, w
    # 交卷确认框列出的没答的题：本机没作答区的那题 + 三道真实系统操作题（只动了文件，没点「打开」）
    assert "还有 4 题没有作答" in (shots / "confirm.txt").read_text(encoding="utf-8")

    d = marked(dev, no)
    assert d["right_count"] == d["objective_count"] == 5          # 单选、多选、判断、两道填空全对
    assert d["objective_score"] == d["objective_total"]
    for stem in ("智能家居系统", "学校网络结构图", "按通话时长计费", "判断发烧程度"):
        got = checks_of(d, stem)
        assert got and all(got.values()), (stem, got)              # 四种拖拽题每个检查点都对
    assert all(checks_of(d, "win演示").values())                   # 交卷时收的考场快照里有「上交」
    assert all(checks_of(d, "index.html").values())                # 网页标题改了
    assert not any(checks_of(d, "职业教育大有可为").values())       # WPS 没做
    ai = checks_of(d, "AI工具")
    assert any(ai.values()), ai                                     # 提问记录跟着答卷交上去了
    assert d["pending_manual"] >= 1                                # 没有作答区的那道留给老师


@pytest.mark.parametrize("arch", list(NAME_BUILDS))
def test_name_login(arch, tmp_path, dev):
    exe = exe_of(NAME_BUILDS[arch])
    name, no = BUILDS[arch][2]
    shots = run_script(exe, tmp_path, "name_login", dev["base"], {"NAME": name, "NO": no})
    assert (shots / "02-home.png").exists()


@pytest.mark.parametrize("arch", list(BUILDS))
def test_offline_start(arch, tmp_path, dev):
    """连不上教师端：用本地考试包开考，交卷存本机、提示补传。"""
    exe = exe_of(BUILDS[arch][0])
    ex = next(e for e in get(dev, "/api/exams") if e.get("title") == "全题型演示")
    ekb = tmp_path / "pack.ekb"
    tok = ex.get("token") or ex.get("desk_token")
    with urllib.request.urlopen(f"{dev['base']}/api/desk/exam/{tok}?server={dev['base']}", timeout=60) as r:
        ekb.write_bytes(r.read())
    shots = run_script(exe, tmp_path, "offline", "127.0.0.1:1", {"NO": "26070103", "EKB": ekb.as_posix()})
    assert (shots / "03-saved-not-uploaded.png").exists()
    assert list((tmp_path / "out").glob("26070103-*.ans")), "本机没留答卷"


@pytest.mark.parametrize("arch,no,seat", [("x64", "26070103", "#1"), ("x86", "26070105", "#1")])
def test_checkin(arch, no, seat, tmp_path, dev):
    """老师发起签到 → 学生一登录就弹签到框（关不掉）→ 选座号签到 → 老师那边看到已签。"""
    exe = exe_of(BUILDS[arch][0])
    req = urllib.request.Request(dev["base"] + "/api/classes")
    req.add_header("Authorization", "Bearer " + dev["token"])
    cid = json.loads(urllib.request.urlopen(req, timeout=30).read())[0]["id"]
    # 一次签到里一台电脑只能签一个人：每个用例先把上一场结束，再新开一场
    def post(path, body=None):
        req = urllib.request.Request(dev["base"] + path, data=json.dumps(body or {}).encode(), method="POST")
        req.add_header("Authorization", "Bearer " + dev["token"])
        req.add_header("Content-Type", "application/json")
        return json.loads(urllib.request.urlopen(req, timeout=30).read() or b"{}")
    cur = get(dev, f"/api/classes/{cid}/checkins/current")["checkin"]
    if cur and cur.get("active"):
        post(f"/api/classes/{cid}/checkins/{cur['id']}/stop")
    post(f"/api/classes/{cid}/checkins", {"minutes": 5})
    shots = run_script(exe, tmp_path, "checkin", dev["base"], {"NO": no, "SEAT": seat})
    assert (shots / "03-signed.png").exists()
    cur = get(dev, f"/api/classes/{cid}/checkins/current")["checkin"]
    assert no in json.dumps(cur.get("signed"), ensure_ascii=False), cur.get("signed")


def test_done_page_variants(tmp_path):
    """交卷完成页的各种情况（{"demoDone": ...} 直接摆出来，不用真考）：前三名奖牌、中间名次、
    低分、不给看分数、时间到自动交卷、上传失败、离线、「?」详情。"""
    exe = exe_of(BUILDS["x64"][0])
    shots = run_script(exe, tmp_path, "done_variants", None, {})
    for name in ("11-rank1", "14-middle", "15-low", "16-no-score", "18-upload-failed", "19-upload-failed-help",
                 "20-offline", "21-help-not-clean", "22-help-ok"):
        assert (shots / f"{name}.png").exists(), name


def test_old_list_layout(tmp_path):
    """「旧试卷」列表的排版（{"demoExams": ...} 直接摆出来）：前三名奖牌、中间名次、旧服务端没名次、
    没开看分数、待批阅小字、超长考试名；宽窗口名次在分数旁边，窄窗口折到分数下面。"""
    exe = exe_of(BUILDS["x64"][0])
    shots = run_script(exe, tmp_path, "old_list_layout", None, {})
    for name in ("50-old-list-wide", "51-old-list-narrow"):
        assert (shots / f"{name}.png").exists(), name
    txt = (shots / "old-wide.txt").read_text(encoding="utf-8")
    assert "查看答卷" in txt and "再考一次" in txt and "待评阅" not in txt


def _baked_copy(src: Path, dst: Path, addr: str) -> Path:
    sys.path.insert(0, str(QT.parents[1] / "backend"))
    from app.services import client_exe
    dst.write_bytes(client_exe.write_slot(src.read_bytes(), addr))
    return dst


def test_login_states(tmp_path, dev):
    """登录页：地址烤在 exe 里（不显示地址框，齿轮里能看能改）/ 空白版（自动打开齿轮）/ 连不上（一行红字）。"""
    exe = exe_of(BUILDS["x64"][0])
    baked = _baked_copy(exe, tmp_path / "StudentClient-baked.exe", dev["base"].replace("http://", ""))
    (tmp_path / "a").mkdir()
    run_script(baked, tmp_path / "a", "login_baked", None, {})
    (tmp_path / "b").mkdir()
    run_script(exe, tmp_path / "b", "login_blank", None, {})
    (tmp_path / "c").mkdir()
    run_script(exe, tmp_path / "c", "login_unreachable", "127.0.0.1:1", {})


def _post(dev, path, body=None, method="POST", token=None):
    req = urllib.request.Request(dev["base"] + path, data=json.dumps(body or {}).encode(), method=method)
    req.add_header("Authorization", "Bearer " + (token or dev["token"]))
    req.add_header("Content-Type", "application/json")
    return json.loads(urllib.request.urlopen(req, timeout=30).read() or b"{}")


@pytest.mark.parametrize("opened", [False, True])
def test_old_papers(opened, tmp_path, dev):
    """交过的卷子都进「旧试卷」（可重考的同时有「再考一次」），点进去看题目和自己的作答。
    老师没开「交卷后看答案」：显示每题对错，不显示正确答案；开了：连正确答案一起显示。"""
    exe = exe_of(BUILDS["x64"][0])
    # 前面签到用例开着的签到会在登录后弹框挡住考试页：先结束掉
    for c in get(dev, "/api/classes"):
        cur = get(dev, f"/api/classes/{c['id']}/checkins/current").get("checkin")
        if cur and cur.get("active"):
            _post(dev, f"/api/classes/{c['id']}/checkins/{cur['id']}/stop")
    ex = next(e for e in get(dev, "/api/exams") if e.get("title") == "全题型演示")
    _post(dev, f"/api/exams/{ex['id']}", {"show_answer": opened, "allow_retake": True}, method="PATCH")
    try:
        no = "26070103"
        req = urllib.request.Request(f"{dev['base']}/api/student/login?student_no={no}&password=123456",
                                     data=b"{}", method="POST")
        req.add_header("Content-Type", "application/json")
        tok = json.loads(urllib.request.urlopen(req, timeout=30).read())["access_token"]
        rows = get(dev, "/api/student/exams", token=tok)
        mine = next(r for r in rows if r["id"] == ex["id"])
        if not mine["submitted"]:
            paper = get(dev, f"/api/student/exams/{ex['id']}/paper", token=tok)
            ids = [q["id"] for g in paper["groups"] for q in g["items"]]
            _post(dev, f"/api/student/exams/{ex['id']}/submit", {"answers": {str(ids[0]): "A"}}, token=tok)
        tag = "opened" if opened else "hidden"
        shots = run_script(exe, tmp_path, "old_papers", dev["base"],
                           {"NO": no, "EXPECT": "正确答案" if opened else "答案未公开", "TAG": tag})
        lst = (shots / "list.txt").read_text(encoding="utf-8")
        assert "旧试卷" in lst and "再考一次" in lst and "查看答卷" in lst, lst
        assert "当前第" in lst, "新服务端给名次，旧试卷每行有名次标签"
        review = (shots / "review.txt").read_text(encoding="utf-8")
        for w in ("评阅", "待阅", "未批", "操作题待"):  # 「有 N 道题等老师批阅」是该有的小字
            assert w not in review and w not in lst, w
        assert "我的作答" in review and ("错误" in review or "正确" in review), review
        assert "当前第" in review, review
        if opened:
            assert "正确答案：" in review
        else:
            assert "正确答案：" not in review and "答案未公开" in review, review
    finally:
        _post(dev, f"/api/exams/{ex['id']}", {"show_answer": False, "allow_retake": False}, method="PATCH")
