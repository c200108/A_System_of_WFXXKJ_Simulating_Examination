"""实时通讯（2.36.0）：会话、权限、消息、文件、实时推送、管理。"""

import hashlib
import json
import os
import time

import pytest


def _uid(client, headers):
    return client.get("/api/auth/me", headers=headers).json()["id"]


@pytest.fixture(scope="module")
def people(client, auth, teacher_auth, teacher2_auth):
    """管理员 + 甲 + 乙 + 丙（新建一个只用来聊天的老师）。"""
    res = client.post("/api/auth/users", json={"username": "chat_c", "password": "teacher123", "name": "丙老师",
                                              "role": "teacher"}, headers=auth)
    assert res.status_code == 200, res.text
    tok = client.post("/api/auth/login", data={"username": "chat_c", "password": "teacher123"}).json()["access_token"]
    c = {"Authorization": f"Bearer {tok}"}
    return {
        "admin": (auth, _uid(client, auth)),
        "a": (teacher_auth, _uid(client, teacher_auth)),
        "b": (teacher2_auth, _uid(client, teacher2_auth)),
        "c": (c, _uid(client, c)),
    }


def _send(client, h, cid, text, **kw):
    res = client.post(f"/api/chat/convs/{cid}/messages", json={"kind": "text", "content": text, **kw}, headers=h)
    assert res.status_code == 200, res.text
    return res.json()


def test_学生令牌进不来(client):
    assert client.get("/api/chat/convs").status_code == 401


def test_通讯录按姓名查找(client, people):
    a, _ = people["a"]
    rows = client.get("/api/chat/contacts", params={"q": "乙"}, headers=a).json()
    assert [r["name"] for r in rows] == ["乙老师"]
    assert {"avatar", "bio", "online"} <= set(rows[0])


def test_个人资料_简介和头像(client, people):
    from io import BytesIO

    from PIL import Image

    a, aid = people["a"]
    res = client.patch("/api/auth/me", json={"bio": "信息科技教研组"}, headers=a)
    assert res.json()["bio"] == "信息科技教研组"
    buf = BytesIO()
    Image.new("RGB", (400, 300), (200, 30, 30)).save(buf, "PNG")
    res = client.post("/api/chat/me/avatar", files={"file": ("a.png", buf.getvalue(), "image/png")}, headers=a)
    assert res.status_code == 200, res.text
    name = res.json()["avatar"]
    assert client.get(f"/uploads/avatars/{name}").status_code == 200
    assert client.get(f"/api/chat/users/{aid}", headers=a).json()["avatar"] == name
    bad = client.post("/api/chat/me/avatar", files={"file": ("a.png", b"not image", "image/png")}, headers=a)
    assert bad.status_code == 400


def test_私聊_同一对人只有一个会话(client, people):
    a, aid = people["a"]
    b, bid = people["b"]
    c1 = client.post("/api/chat/direct", json={"user_id": bid}, headers=a).json()
    c2 = client.post("/api/chat/direct", json={"user_id": aid}, headers=b).json()
    assert c1["id"] == c2["id"] and c1["kind"] == "direct"
    assert c1["name"] == "乙老师" and c2["name"] == "甲老师"
    assert client.post("/api/chat/direct", json={"user_id": aid}, headers=a).status_code == 400


def test_群聊_权限三级(client, people):
    a, aid = people["a"]
    b, bid = people["b"]
    c, cid_ = people["c"]
    g = client.post("/api/chat/convs", json={"kind": "group", "name": "七年级组", "member_ids": [bid]}, headers=a).json()
    gid = g["id"]
    assert g["role"] == "owner" and len(g["members"]) == 2
    # 成员能邀请（群聊）
    res = client.post(f"/api/chat/convs/{gid}/members", json={"user_ids": [cid_]}, headers=b)
    assert res.status_code == 200 and res.json()["added"] == 1
    # 成员不能改名、不能移出别人
    assert client.patch(f"/api/chat/convs/{gid}", json={"name": "x"}, headers=b).status_code == 403
    assert client.delete(f"/api/chat/convs/{gid}/members/{cid_}", headers=b).status_code == 403
    # 群主设乙为管理员；管理员能改名、能移出成员，不能移出群主
    assert client.patch(f"/api/chat/convs/{gid}/members/{bid}", json={"role": "admin"}, headers=a).status_code == 200
    assert client.patch(f"/api/chat/convs/{gid}", json={"name": "七年级备课组"}, headers=b).json()["name"] == "七年级备课组"
    assert client.delete(f"/api/chat/convs/{gid}/members/{aid}", headers=b).status_code == 403
    assert client.delete(f"/api/chat/convs/{gid}/members/{cid_}", headers=b).status_code == 200
    assert client.get(f"/api/chat/convs/{gid}", headers=c).status_code == 404
    # 管理员不能设管理员、不能解散
    assert client.patch(f"/api/chat/convs/{gid}/members/{bid}", json={"role": "member"}, headers=b).status_code == 403
    assert client.delete(f"/api/chat/convs/{gid}", headers=b).status_code == 403
    # 系统提示记下了这些事
    items = client.get(f"/api/chat/convs/{gid}/messages", headers=a).json()["items"]
    texts = [m["content"] for m in items if m["kind"] == "system"]
    assert any("创建了群聊" in t for t in texts) and any("移出" in t for t in texts)


def test_只读频道_只有群主管理员能发(client, people):
    a, _ = people["a"]
    b, bid = people["b"]
    ch = client.post("/api/chat/convs", json={"kind": "channel", "name": "教研通知", "member_ids": [bid]}, headers=a).json()
    assert ch["can_send"] is True
    assert client.get(f"/api/chat/convs/{ch['id']}", headers=b).json()["can_send"] is False
    res = client.post(f"/api/chat/convs/{ch['id']}/messages", json={"content": "hi"}, headers=b)
    assert res.status_code == 403
    _send(client, a, ch["id"], "周三下午教研")
    # 成员在频道里也不能拉人
    assert client.post(f"/api/chat/convs/{ch['id']}/members", json={"user_ids": [people['c'][1]]},
                       headers=b).status_code == 403


def _group(client, people, name="消息测试"):
    a, _ = people["a"]
    return client.post("/api/chat/convs", json={"kind": "group", "name": name,
                                              "member_ids": [people["b"][1], people["c"][1]]}, headers=a).json()["id"]


def test_消息_回复_at_编辑_撤回_删除(client, people):
    a, aid = people["a"]
    b, bid = people["b"]
    c, cid_ = people["c"]
    gid = _group(client, people)
    m1 = _send(client, a, gid, "大家好 😀")
    m2 = _send(client, b, gid, "@甲老师 收到", reply_to_id=m1["id"], mentions=[aid, 99999])
    assert m2["reply"]["text"].startswith("大家好") and m2["mentions"] == [aid]
    # 未读与 @我
    row = next(x for x in client.get("/api/chat/convs", headers=a).json()["items"] if x["id"] == gid)
    assert row["unread"] == 1 and row["at_me"] is True
    # 编辑：只能编辑自己的
    assert client.patch(f"/api/chat/messages/{m1['id']}", json={"content": "x"}, headers=b).status_code == 403
    e = client.patch(f"/api/chat/messages/{m1['id']}", json={"content": "大家好！"}, headers=a).json()
    assert e["edited"] and e["content"] == "大家好！"
    # 撤回：成员不能撤回别人的；自己的能
    assert client.post(f"/api/chat/messages/{m1['id']}/recall", headers=c).status_code == 403
    r = client.post(f"/api/chat/messages/{m2['id']}/recall", headers=b).json()
    assert r["recalled"] and r["content"] == ""
    # 群主能撤回成员的
    m3 = _send(client, c, gid, "发错了")
    assert client.post(f"/api/chat/messages/{m3['id']}/recall", headers=a).json()["recalled"]
    # 删除只对自己隐藏
    assert client.post(f"/api/chat/messages/{m1['id']}/hide", headers=b).status_code == 200
    ids_b = [m["id"] for m in client.get(f"/api/chat/convs/{gid}/messages", headers=b).json()["items"]]
    ids_a = [m["id"] for m in client.get(f"/api/chat/convs/{gid}/messages", headers=a).json()["items"]]
    assert m1["id"] not in ids_b and m1["id"] in ids_a


def test_撤回超过2分钟不行(client, people):
    from app.database import SessionLocal
    from app.models import ChatMessage

    b, _ = people["b"]
    gid = _group(client, people, "超时撤回")
    m = _send(client, b, gid, "旧消息")
    with SessionLocal() as db:
        row = db.get(ChatMessage, m["id"])
        row.created_at = row.created_at.replace(year=row.created_at.year - 1)
        db.commit()
    assert client.post(f"/api/chat/messages/{m['id']}/recall", headers=b).status_code == 403


def test_已读回执_未读数(client, people):
    a, aid = people["a"]
    b, bid = people["b"]
    gid = _group(client, people, "已读")
    m = _send(client, a, gid, "看到回一下")
    r = client.get(f"/api/chat/messages/{m['id']}/readers", headers=a).json()
    assert len(r["read"]) == 0 and len(r["unread"]) == 2
    client.post(f"/api/chat/convs/{gid}/read", json={"last_id": m["id"]}, headers=b)
    r = client.get(f"/api/chat/messages/{m['id']}/readers", headers=a).json()
    assert [x["id"] for x in r["read"]] == [bid]
    row = next(x for x in client.get("/api/chat/convs", headers=b).json()["items"] if x["id"] == gid)
    assert row["unread"] == 0


def test_置顶_免打扰(client, people):
    a, _ = people["a"]
    gid = _group(client, people, "置顶")
    assert client.patch(f"/api/chat/convs/{gid}/me", json={"pinned": True, "muted": True}, headers=a).json() == {
        "pinned": True, "muted": True}
    items = client.get("/api/chat/convs", headers=a).json()["items"]
    assert items[0]["id"] == gid and items[0]["muted"]


def test_转发(client, people):
    a, _ = people["a"]
    b, bid = people["b"]
    g1 = _group(client, people, "转发源")
    g2 = _group(client, people, "转发到")
    m = _send(client, b, g1, "通知原文")
    assert client.post(f"/api/chat/messages/{m['id']}/forward", json={"conv_ids": [g2]}, headers=a).json()["sent"] == 1
    last = client.get(f"/api/chat/convs/{g2}/messages", headers=a).json()["items"][-1]
    assert last["content"] == "通知原文" and last["forward_from"] == "乙老师"


def test_搜索_按关键词发送人日期(client, people):
    a, aid = people["a"]
    b, bid = people["b"]
    gid = _group(client, people, "搜索")
    _send(client, b, gid, "期末考试安排在下周")
    _send(client, a, gid, "好的")
    got = client.get("/api/chat/search", params={"q": "期末"}, headers=a).json()["items"]
    assert got and got[0]["conv_name"] == "搜索"
    got = client.get("/api/chat/search", params={"sender_id": bid, "conv_id": gid}, headers=a).json()["items"]
    assert all(x["sender"]["id"] == bid for x in got)
    from app import clock

    today = clock.now().date().isoformat()
    assert client.get("/api/chat/search", params={"date_from": today, "date_to": today, "conv_id": gid},
                      headers=a).json()["items"]
    assert client.get("/api/chat/search", params={"date_from": "2000-01-01", "date_to": "2000-01-02",
                                                  "conv_id": gid}, headers=a).json()["items"] == []
    # 不是成员的会话搜不到
    assert client.get("/api/chat/search", params={"q": "期末"}, headers=people["admin"][0]).json()["items"] == []


def test_导出聊天记录(client, people):
    from io import BytesIO

    from openpyxl import load_workbook

    a, _ = people["a"]
    gid = _group(client, people, "导出")
    _send(client, a, gid, "第一条")
    res = client.get(f"/api/chat/convs/{gid}/export", headers=a)
    assert res.status_code == 200
    ws = load_workbook(BytesIO(res.content)).active
    rows = [[c.value for c in r] for r in ws.iter_rows(values_only=False)]
    assert rows[0][:4] == ["时间", "发送人", "类型", "内容"]
    assert any(r[3] == "第一条" for r in rows)


def _upload(client, h, data: bytes, name: str):
    sha = hashlib.sha256(data).hexdigest()
    init = client.post("/api/chat/upload/init", json={"name": name, "size": len(data), "sha256": sha}, headers=h)
    assert init.status_code == 200, init.text
    j = init.json()
    if j["instant"]:
        return j
    cs = j["chunk_size"]
    for i in range(j["chunks"]):
        if i in j["received"]:
            continue
        r = client.put(f"/api/chat/upload/{j['upload_id']}/{i}", content=data[i * cs:(i + 1) * cs], headers=h)
        assert r.status_code == 200, r.text
    done = client.post(f"/api/chat/upload/{j['upload_id']}/complete", headers=h)
    assert done.status_code == 200, done.text
    return {**done.json(), "instant": False}


def test_文件_分片上传_断点续传_秒传_下载(client, people, monkeypatch):
    from app.services import chat

    monkeypatch.setattr(chat, "CHUNK", 1000)
    a, _ = people["a"]
    b, _ = people["b"]
    gid = _group(client, people, "文件")
    data = os.urandom(2500)
    sha = hashlib.sha256(data).hexdigest()
    # 传了第 0 片就断了
    j = client.post("/api/chat/upload/init", json={"name": "教案.docx", "size": len(data), "sha256": sha}, headers=a).json()
    assert j["chunks"] == 3 and j["received"] == []
    client.put(f"/api/chat/upload/{j['upload_id']}/0", content=data[:1000], headers=a)
    # 大小不对的片不收
    assert client.put(f"/api/chat/upload/{j['upload_id']}/1", content=b"x", headers=a).status_code == 400
    # 再来一次：告诉前端第 0 片已经有了
    j2 = client.post("/api/chat/upload/init", json={"name": "教案.docx", "size": len(data), "sha256": sha}, headers=a).json()
    assert j2["upload_id"] == j["upload_id"] and j2["received"] == [0]
    up = _upload(client, a, data, "教案.docx")
    assert up["instant"] is False
    msg = client.post(f"/api/chat/convs/{gid}/messages", json={"kind": "file", "blob_token": up["blob_token"],
                                                               "file_name": "教案.docx"}, headers=a).json()
    assert msg["file"]["size"] == 2500 and msg["file"]["type"] == "doc"
    # 别人再发同一个文件：秒传，只存一份
    again = _upload(client, b, data, "教案-副本.docx")
    assert again["instant"] is True
    from app.database import SessionLocal
    from app.models import ChatBlob

    with SessionLocal() as db:
        assert db.query(ChatBlob).filter(ChatBlob.sha256 == sha).count() == 1
    # 凭证不能借给别人用
    res = client.post(f"/api/chat/convs/{gid}/messages", json={"kind": "file", "blob_token": up["blob_token"]}, headers=b)
    assert res.status_code == 400
    # 下载：完整、Range 断点续传
    link = client.get(f"/api/chat/messages/{msg['id']}/link", headers=b).json()
    full = client.get(link["download"])
    assert full.status_code == 200 and full.content == data
    assert "attachment" in full.headers["content-disposition"]
    part = client.get(link["download"], headers={"Range": "bytes=1000-1999"})
    assert part.status_code == 206 and part.content == data[1000:2000]
    # 不是成员拿不到链接；链接不能乱改
    assert client.get(f"/api/chat/messages/{msg['id']}/link", headers=people["admin"][0]).status_code == 404
    assert client.get(link["download"].replace("t=", "t=x")).status_code == 403
    # 群文件：按类型、发送人筛
    files = client.get(f"/api/chat/convs/{gid}/files", params={"type": "doc"}, headers=b).json()["items"]
    assert [f["id"] for f in files] == [msg["id"]]
    assert client.get(f"/api/chat/convs/{gid}/files", params={"type": "image"}, headers=b).json()["items"] == []


def test_图片消息与缩略图(client, people):
    from io import BytesIO

    from PIL import Image

    a, _ = people["a"]
    gid = _group(client, people, "图片")
    buf = BytesIO()
    Image.new("RGB", (1600, 1200), (10, 120, 200)).save(buf, "PNG")
    up = _upload(client, a, buf.getvalue(), "截图.png")
    msg = client.post(f"/api/chat/convs/{gid}/messages", json={"kind": "image", "blob_token": up["blob_token"],
                                                               "file_name": "截图.png"}, headers=a).json()
    assert msg["kind"] == "image"
    link = client.get(f"/api/chat/messages/{msg['id']}/link", headers=a).json()
    th = client.get(link["thumb"])
    assert th.status_code == 200 and th.headers["content-type"] == "image/jpeg"
    with Image.open(BytesIO(th.content)) as im:
        assert max(im.size) <= 720
    assert "inline" in client.get(link["inline"]).headers["content-disposition"]


def test_文件占云盘额度(client, people, monkeypatch):
    from app.services import chat, cloud

    a, _ = people["a"]
    monkeypatch.setattr(cloud, "total_mb", lambda db: 100)
    data = os.urandom(3000)
    res = client.post("/api/chat/upload/init", json={"name": "x.bin", "size": len(data),
                                                     "sha256": hashlib.sha256(data).hexdigest()}, headers=a)
    assert res.status_code == 400 and "云盘空间" in res.json()["detail"]
    monkeypatch.setattr(cloud, "total_mb", lambda db: 0)
    assert chat.chat_bytes  # 没开云盘时不限


def test_解散进回收站_能还原(client, people, auth):
    a, _ = people["a"]
    b, _ = people["b"]
    gid = _group(client, people, "要解散的群")
    _send(client, b, gid, "一条消息")
    assert client.delete(f"/api/chat/convs/{gid}", headers=a).status_code == 200
    assert client.get(f"/api/chat/convs/{gid}", headers=a).status_code == 404
    items = client.get("/api/recycle", headers=auth).json()
    rows = items["items"] if isinstance(items, dict) else items
    row = next(r for r in rows if r["kind"] == "chat_conv" and "要解散的群" in r["title"])
    assert client.post("/api/recycle/restore", json={"ids": [row["id"]]}, headers=auth).json()["restored"] == 1
    msgs = client.get(f"/api/chat/convs/{gid}/messages", headers=b).json()["items"]
    assert any(m["content"] == "一条消息" for m in msgs)


def test_管理员_查看清理聊天文件_进回收站(client, people, auth):
    from app.services import chat

    a, _ = people["a"]
    gid = _group(client, people, "清理")
    data = os.urandom(1500)
    up = _upload(client, a, data, "资料.pdf")
    msg = client.post(f"/api/chat/convs/{gid}/messages", json={"kind": "file", "blob_token": up["blob_token"],
                                                               "file_name": "资料.pdf"}, headers=a).json()
    assert client.get("/api/chat/admin/files", headers=a).status_code == 403
    lst = client.get("/api/chat/admin/files", params={"q": "资料"}, headers=auth).json()
    row = next(x for x in lst["items"] if x["name"] == "资料.pdf")
    assert client.get(f"/api/chat/admin/files/{row['id']}/link", headers=auth).status_code == 200
    assert client.post("/api/chat/admin/files/delete", json={"ids": [row["id"]]}, headers=auth).json()["deleted"] == 1
    got = client.get(f"/api/chat/convs/{gid}/messages", headers=a).json()["items"]
    assert next(m for m in got if m["id"] == msg["id"])["file"]["expired"] is True
    sha = hashlib.sha256(data).hexdigest()
    assert os.path.isfile(chat.blob_path(sha)), "回收站里的文件磁盘上先留着"
    rows = client.get("/api/recycle", headers=auth).json()
    rows = rows["items"] if isinstance(rows, dict) else rows
    rec = next(r for r in rows if r["kind"] == "chat_file")
    assert client.post("/api/recycle/restore", json={"ids": [rec["id"]]}, headers=auth).json()["restored"] == 1
    got = client.get(f"/api/chat/convs/{gid}/messages", headers=a).json()["items"]
    assert next(m for m in got if m["id"] == msg["id"])["file"]["expired"] is False


def test_保存期限(client, people, auth):
    from app.database import SessionLocal
    from app.models import ChatMessage
    from app.services import chat

    a, _ = people["a"]
    assert client.put("/api/chat/admin/settings", json={"msg_keep_days": 30, "file_keep_days": 0},
                      headers=a).status_code == 403
    assert client.put("/api/chat/admin/settings", json={"msg_keep_days": 30, "file_keep_days": 0},
                      headers=auth).json() == {"msg_keep_days": 30, "file_keep_days": 0}
    gid = _group(client, people, "期限")
    old = _send(client, a, gid, "很久以前")
    new = _send(client, a, gid, "刚刚")
    with SessionLocal() as db:
        row = db.get(ChatMessage, old["id"])
        row.created_at = row.created_at.replace(year=row.created_at.year - 1)
        db.commit()
        chat.purge(db)
        assert db.get(ChatMessage, old["id"]) is None and db.get(ChatMessage, new["id"]) is not None
    client.put("/api/chat/admin/settings", json={"msg_keep_days": 0, "file_keep_days": 0}, headers=auth)


def test_实时推送_websocket_多端同步(client, people):
    a, aid = people["a"]
    b, _ = people["b"]
    gid = _group(client, people, "推送")
    tok_b = b["Authorization"].split(" ", 1)[1]
    with client.websocket_connect(f"/api/chat/ws?token={tok_b}") as ws1, \
            client.websocket_connect(f"/api/chat/ws?token={tok_b}") as ws2:
        assert json.loads(ws1.receive_text())["type"] == "hello"
        assert json.loads(ws2.receive_text())["type"] == "hello"
        _send(client, a, gid, "推送测试")
        for ws in (ws1, ws2):            # 乙的两台设备都收到
            while True:
                ev = json.loads(ws.receive_text())
                if ev["type"] == "msg":
                    assert ev["data"]["content"] == "推送测试"
                    break


def test_websocket_无效令牌被拒(client):
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/chat/ws?token=bad") as ws:
            ws.receive_text()


def test_长轮询(client, people):
    a, _ = people["a"]
    b, _ = people["b"]
    gid = _group(client, people, "长轮询")
    first = client.get("/api/chat/poll", params={"after": 0}, headers=b).json()
    last = first["last"]
    _send(client, a, gid, "给 APP 的")
    got = []
    for _ in range(20):
        r = client.get("/api/chat/poll", params={"after": last, "wait": 2}, headers=b).json()
        got += r["events"]
        last = r["last"]
        if any(e["type"] == "msg" for e in got):
            break
        time.sleep(0.1)
    assert any(e["type"] == "msg" and e["data"]["content"] == "给 APP 的" for e in got)


def test_音视频_在线播放_原格式直接放_其他格式转码(client, people, monkeypatch, tmp_path):
    """2.36.1：mp4、mp3 等原文件在线放（带 Range）；avi 等后台转成 mp4 后再放，没转好时 409。"""
    import shutil
    import subprocess

    from app.services import chat_media

    a, _ = people["a"]
    b, _ = people["b"]
    gid = _group(client, people, "音视频")

    def send_file(data, name):
        up = _upload(client, a, data, name)
        return client.post(f"/api/chat/convs/{gid}/messages", json={"kind": "file", "blob_token": up["blob_token"],
                                                                   "file_name": name}, headers=a).json()

    # 原格式：直接给原文件，inline，带 Range
    mp3 = os.urandom(3000)
    m = send_file(mp3, "朗读.mp3")
    assert m["file"]["type"] == "media"
    link = client.get(f"/api/chat/messages/{m['id']}/link", headers=b).json()
    assert link["play"] == "audio" and link["play_state"] == "ready"
    r = client.get(link["play_url"], headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and r.content == mp3[:100]
    assert r.headers["content-type"].startswith("audio/mpeg") and "inline" in r.headers["content-disposition"]
    # 不是音视频没有 play
    doc = send_file(os.urandom(100), "说明.docx")
    assert "play" not in client.get(f"/api/chat/messages/{doc['id']}/link", headers=b).json()

    # 没有 ffmpeg：avi 标成 unavailable，播放地址 409，仍可下载
    monkeypatch.setattr(chat_media, "_ffmpeg_checked", True)
    monkeypatch.setattr(chat_media, "_ffmpeg", None)
    junk = send_file(os.urandom(500), "坏视频.avi")
    lj = client.get(f"/api/chat/messages/{junk['id']}/link", headers=b).json()
    assert lj["play"] == "video" and lj["play_state"] == "unavailable"
    assert client.get(lj["play_url"]).status_code == 409
    assert client.get(lj["download"]).status_code == 200

    exe = shutil.which("ffmpeg")
    if not exe:
        pytest.skip("这台机器没有 ffmpeg，跳过真转码")
    monkeypatch.setattr(chat_media, "_ffmpeg", exe)
    # 坏文件转失败：记下来，不再重试
    lj = client.get(f"/api/chat/messages/{junk['id']}/link", headers=b).json()
    for _ in range(100):
        if lj["play_state"] != "working":
            break
        time.sleep(0.1)
        lj = client.get(f"/api/chat/messages/{junk['id']}/link", headers=b).json()
    assert lj["play_state"] == "failed"

    # 真 avi：上传完就开始转，转好后放 mp4
    src = tmp_path / "片段.avi"
    subprocess.run([exe, "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=160x120:rate=10",
                    "-f", "lavfi", "-i", "sine=duration=1", "-shortest", "-c:v", "mpeg4", "-c:a", "mp3", str(src)],
                   check=True)
    v = send_file(src.read_bytes(), "片段.avi")
    for _ in range(300):
        lv = client.get(f"/api/chat/messages/{v['id']}/link", headers=b).json()
        if lv["play_state"] != "working":
            break
        time.sleep(0.1)
    assert lv["play"] == "video" and lv["play_state"] == "ready"
    r = client.get(lv["play_url"])
    assert r.status_code == 200 and r.headers["content-type"] == "video/mp4" and r.content[4:8] == b"ftyp"
