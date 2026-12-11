# -*- coding: utf-8 -*-
"""往 dev_server.py 起的后端里加一场「全题型」考试：单选、多选、判断、一个空 / 两个空的填空、
Windows / WPS / 网页 / AI 操作题、流程图 / 热区 / 归类 / 程序填空拖拽题、本机 IP 题、没有作答区的操作题。

    backend\\.venv\\Scripts\\python.exe desktop/qt_client/tests/dev_exam_all_types.py [端口]
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from pathlib import Path

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18080
BASE = f"http://127.0.0.1:{PORT}"
TK = Path(os.environ.get("QT_DEV_TOKEN") or Path(__file__).parent / "dev_server.token").read_text(encoding="utf-8").strip()
SCOPE = "计算机硬件"
SCOPES = ["计算机硬件", "Windows系统操作", "WPS文字操作", "人工智能", "物联网", "Python编程基础", "计算机网络基础"]
ROOT = "C:/EXAM"


def call(method, path, body=None):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if data:
        req.add_header("Content-Type", "application/json; charset=utf-8")
    req.add_header("Authorization", "Bearer " + TK)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"{method} {path} → {exc.code} {exc.read().decode('utf-8', 'replace')}")


def opts(*texts):
    return [{"label": "ABCD"[i], "content": t} for i, t in enumerate(texts)]


def main():
    cid = next(c["id"] for c in call("GET", "/api/classes") if c["name"] == "1班")
    win = call("POST", "/api/sims", {
        "kind": "win", "title": "演示·文件操作",
        "env": {"fs": {f"{ROOT}/win演示": {"type": "dir"},
                       f"{ROOT}/win演示/素材": {"type": "dir"},
                       f"{ROOT}/win演示/素材/说明.txt": {"type": "file", "content": "冬奥会"}},
                "recycle": {}},
        "checks": [{"desc": "新建「上交」文件夹", "score": 5,
                    "assert": {"op": "exists", "path": f"{ROOT}/win演示/上交", "is": "dir"}}]})
    wps = call("POST", "/api/sims", {
        "kind": "wps", "title": "演示·文字排版",
        "env": {"name": "职业教育大有可为.wps", "paras": [
            {"text": "让青春在不懈奋斗中绽放绚丽之花"}, {"text": "qingchun由磨砺而出彩。"}]},
        "checks": [{"desc": "把「qingchun」替换成「青春」", "score": 5,
                    "assert": {"op": "text", "absent": "qingchun", "present": "青春由磨砺"}}]})
    ai = call("POST", "/api/sims", {"kind": "ai", "title": "演示·AI 工具", "env": {}, "checks": []})
    web = call("POST", "/api/sims", {
        "kind": "html", "title": "演示·网页",
        "env": {"files": {"index.html": "<html><head><title></title></head><body></body></html>",
                          "style.css": "/* 在这里写样式 */"}},
        "checks": [{"desc": "网页标题改成「校园网」", "score": 5, "assert": {"op": "title", "equals": "校园网"}}]})

    qs = [
        {"type": "选择题", "stem": "计算机中用来长期保存数据的部件是（　　）", "answer": "C",
         "options": opts("CPU", "内存", "硬盘", "显卡")},
        {"type": "选择题", "stem": "下列属于输入设备的有（　　）（多选）", "answer": "AB",
         "options": opts("键盘", "鼠标", "显示器", "打印机")},
        {"type": "判断题", "stem": "关机前应该先保存正在编辑的文件。", "answer": "A",
         "options": opts("正确", "错误")},
        {"type": "填空题", "stem": "1 字节等于____位。", "answer": "8"},
        {"type": "填空题", "stem": "Python 用____函数输出，用____函数读入键盘输入。", "answer": "print；input"},
        {"type": "操作题", "scope": "Windows系统操作", "stem": "打开 win演示：新建「上交」文件夹。", "sim_task_id": win["id"]},
        {"type": "操作题", "scope": "WPS文字操作", "stem": "打开「职业教育大有可为.docx」：把正文里的「qingchun」全部替换为「青春」。",
         "sim_task_id": wps["id"]},
        {"type": "操作题", "scope": "物联网", "stem": "打开「网页」文件夹里的 index.html：将网页标题修改为“校园网”。",
         "sim_task_id": web["id"]},
        {"type": "操作题", "scope": "人工智能", "stem": "请使用给定的AI工具完成以下操作：请对「树树皆秋色，山山唯落晖。」这句诗，生成一段鉴赏文本。",
         "sim_task_id": ai["id"]},
        {"type": "操作题", "scope": "Python编程基础", "stem": "某运营商按通话时长计费：0.2元/分钟……请补全流程图。"},
        {"type": "操作题", "scope": "计算机网络基础", "stem": "学校核心交换机部署在学校科技楼，教学楼距离科技楼约300米，请把设备拖到网络结构图中。"},
        {"type": "操作题", "scope": "物联网", "stem": "请将符合智能家居的设备拖拽到指定区域。"},
        {"type": "操作题", "scope": "Python编程基础", "stem": "体温计测量腋窝温度，判断是否低烧，请补全代码。"},
        {"type": "操作题", "scope": "计算机网络基础", "stem": "进入Windows仿真系统，查询本机IP地址并填写。"},
        {"type": "操作题", "stem": "整理一份实验记录（这道题本机没有作答区）。"},
    ]
    made = []
    for q in qs:
        made.append(call("POST", "/api/questions", {"answer": "略", "options": [], "scope": SCOPE,
                                                     "is_pinned": True, **q}))
    counts = {}
    for q in qs:
        counts[q["type"]] = counts.get(q["type"], 0) + 1
    paper = call("POST", "/api/papers/generate", {
        "title": "全题型演示", "by_sections": False, "counts": counts, "scopes": SCOPES,
        "use_pinned": True, "save": True, "shuffle_objective": False, "duration": "40分钟"})
    for q in made:
        call("PUT", f"/api/questions/{q['id']}", {"is_pinned": False})
    ex = call("POST", "/api/exams", {"paper_id": paper["paper_id"], "target_class_ids": [cid],
                                     "show_score": True, "early_submit": True, "title": "全题型演示"})
    print("OK", ex.get("id"), [q["type"] for q in paper["questions"]])


if __name__ == "__main__":
    main()
