# -*- coding: utf-8 -*-
"""「检查更新」端到端：4.19.9 的测试版 exe → 本机更新源 → 下载对应变体 → 换上 4.20.0。

先编两份测试版（更新源烤成本机 18095 端口）：

    set ARCH=x86& set BUILD_SUFFIX=-updtest& build.bat Release "-DCLIENT_VERSION=4.19.9" "-DUPDATE_URL=http://127.0.0.1:18095/update.json"
    set ARCH=& set BUILD_SUFFIX=-updtest-name& build.bat Release "-DNAME_LOGIN=ON" "-DCLIENT_VERSION=4.19.9" "-DUPDATE_URL=http://127.0.0.1:18095/update.json"

再编正式的四个（build_all.ps1，放进「发布」）。没编的就跳过。
两种更新源格式都测：自家清单（assets 按变体名）和 GitHub Release 列表（按附件文件名认）。
更新源里四个变体全放着，断言 exe 只下了**自己那一个**；换上后自检报 4.20.0、位数对、网站写进去的地址还在。
"""

from __future__ import annotations

import functools
import hashlib
import http.server
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
QT = HERE.parent
REL = QT / "发布"
VER = "4.20.0"
NAMES = {"x64": f"StudentClient-{VER}-x64.exe", "x86": f"StudentClient-{VER}-x86.exe",
         "namelogin-x64": f"StudentClient-{VER}-NameLogin-x64.exe",
         "namelogin-x86": f"StudentClient-{VER}-NameLogin-x86.exe"}
# (测试版构建目录, 它该下的变体, 自检里的位数)
CASES = {"x86": ("Release-updtest-x86", "x86", "32 位"), "namelogin-x64": ("Release-updtest-name", "namelogin-x64", "64 位")}
ADDR = "203.0.113.10:8080"

sys.path.insert(0, str(QT.parents[1] / "backend"))


class Quiet(http.server.SimpleHTTPRequestHandler):
    hits: list = []

    def log_message(self, fmt, *args):
        Quiet.hits.append(self.path)


@pytest.fixture(scope="module")
def source(tmp_path_factory):
    missing = [n for n in NAMES.values() if not (REL / n).exists()]
    if missing:
        pytest.skip(f"发布里还没有 {missing}")
    root = tmp_path_factory.mktemp("updsrc")
    for n in NAMES.values():
        (root / n).write_bytes((REL / n).read_bytes())
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 18095), functools.partial(Quiet, directory=str(root)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield root
    srv.shutdown()


def meta(root, n):
    b = (root / n).read_bytes()
    return len(b), hashlib.sha256(b).hexdigest()


def write_manifest(root, style):
    if style == "own":
        data = {"version": VER, "notes": "自家清单：Qt 版 4.20.0", "assets": {
            k: {"url": n, "size": meta(root, n)[0], "sha256": meta(root, n)[1]} for k, n in NAMES.items()}}
    else:
        data = [{"tag_name": f"v{VER}", "body": "GitHub 格式：Qt 版 4.20.0", "html_url": "http://127.0.0.1:18095/",
                 "draft": False, "prerelease": False,
                 "assets": [{"name": n, "browser_download_url": f"http://127.0.0.1:18095/{n}",
                             "size": meta(root, n)[0], "digest": "sha256:" + meta(root, n)[1]}
                            for n in NAMES.values()]}]
    (root / "update.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def selftest(exe: Path, out: Path) -> str:
    env = dict(os.environ, PATH=r"C:\Windows\System32;C:\Windows")
    assert subprocess.run([str(exe), "--selftest", str(out)], env=env, timeout=120).returncode == 0
    raw = out.read_bytes()
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("gbk")


def kill_under(folder: Path):
    """升级完 exe 会用新版重新打开自己（真窗口，不带测试参数），测完关掉。"""
    ps = ("Get-Process | Where-Object { $_.Path -like '%s\\*' } | Stop-Process -Force" % str(folder))
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], timeout=60)


@pytest.mark.parametrize("style", ["own", "github"])
@pytest.mark.parametrize("case", list(CASES))
def test_update(case, style, source, tmp_path):
    folder, want, bits = CASES[case]
    src = QT / "build" / folder / "StudentClient.exe"
    if not src.exists():
        pytest.skip(f"没编 {folder}")
    from app.services import client_exe
    write_manifest(source, style)
    run = tmp_path / "run"
    run.mkdir()
    exe = run / f"StudentClient-4.19.9-{'NameLogin-' if 'name' in case else ''}{'x86' if '86' in case else 'x64'}.exe"
    exe.write_bytes(client_exe.write_slot(src.read_bytes(), ADDR))       # 当成从网站导出的、带地址的旧版
    script = tmp_path / "upd.json"
    script.write_text(json.dumps({"delay": 150, "timeout": 150, "steps": [
        {"wait": 1500}, {"click": "检查更新"}, {"waitText": "发现新版本", "timeout": 20}, {"dump": "found.txt"},
        {"click": "升级"}, {"waitText": "已升级到", "timeout": 90}, {"shot": "upgraded"}, {"click": "确定"},
        {"wait": 2000}, {"quit": 0}]}, ensure_ascii=False), encoding="utf-8")
    Quiet.hits.clear()
    try:
        got = subprocess.run([str(exe), "-platform", "offscreen", "--server", "127.0.0.1:1", "--script", str(script),
                              "--shot-dir", str(tmp_path / "shots")], cwd=run, timeout=200)
        time.sleep(2)
    finally:
        kill_under(run)
    log = (tmp_path / "shots" / "script.log").read_text(encoding="utf-8")
    assert got.returncode == 0, log[-2000:]
    assert "4.19.9" in (tmp_path / "shots" / "found.txt").read_text(encoding="utf-8")
    exes = [h for h in Quiet.hits if h.endswith(".exe")]
    assert exes == ["/" + NAMES[want]], exes                      # 只下了自己那个变体
    assert (run / (exe.name + ".old")).exists()                     # 旧版留成 .old，下次启动清掉
    text = selftest(exe, tmp_path / "after.txt")                    # 文件名不变，内容已是新版
    assert f"版本：{VER}" in text and bits in text, text
    assert f"网站写入 {ADDR}" in text, text                          # 地址槽跟着搬到新版
