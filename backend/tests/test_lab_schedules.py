"""工作台「机房使用表」（2.37.5）：新建多张、改格子、共享只读 / 可编辑、删除进回收站。"""


def _teacher(client, auth, username):
    r = client.post("/api/auth/users", json={"username": username, "password": "teacher123", "name": username,
                                             "role": "teacher"}, headers=auth)
    assert r.status_code == 200, r.text
    r = client.post("/api/auth/login", data={"username": username, "password": "teacher123"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_新建多张并改格子(client, auth):
    a = client.post("/api/lab-schedules", json={"name": "一号机房"}, headers=auth).json()
    b = client.post("/api/lab-schedules", json={"name": "二号机房"}, headers=auth).json()
    assert len(a["rows"]) == 7 and all(len(r["cells"]) == 5 for r in a["rows"])
    rows = a["rows"]
    rows[0]["time"] = "08:00-08:45"
    rows[0]["cells"][0] = "  七(1)班 信息课  "
    rows.append({"name": "第8节", "time": "", "cells": ["x"] * 9})   # 多给的格子丢掉
    r = client.put(f"/api/lab-schedules/{a['id']}", json={"rows": rows, "note": "周三下午检修"}, headers=auth)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["rows"][0]["cells"][0] == "七(1)班 信息课"
    assert d["rows"][0]["time"] == "08:00-08:45"
    assert len(d["rows"]) == 8 and len(d["rows"][7]["cells"]) == 5
    assert d["note"] == "周三下午检修"
    names = [t["name"] for t in client.get("/api/lab-schedules", headers=auth).json()]
    assert "一号机房" in names and "二号机房" in names
    # 照着一张建：节次带过来，格子留空
    c = client.post("/api/lab-schedules", json={"name": "三号机房", "copy_from": a["id"]}, headers=auth).json()
    assert len(c["rows"]) == 8 and c["rows"][0]["time"] == "08:00-08:45"
    assert c["rows"][0]["cells"] == [""] * 5
    for t in (b, c):
        client.delete(f"/api/lab-schedules/{t['id']}", headers=auth)


def test_共享只读和删除进回收站(client, auth):
    t1 = _teacher(client, auth, "labt1")
    t2 = _teacher(client, auth, "labt2")
    t = client.post("/api/lab-schedules", json={"name": "甲老师的表"}, headers=t1).json()
    assert t["mine"] and t["editable"]
    # 没共享：别人看不到
    assert all(x["id"] != t["id"] for x in client.get("/api/lab-schedules", headers=t2).json())
    client.put(f"/api/lab-schedules/{t['id']}", json={"share": "view"}, headers=t1)
    seen = [x for x in client.get("/api/lab-schedules", headers=t2).json() if x["id"] == t["id"]]
    assert seen and not seen[0]["editable"] and seen[0]["owner_name"] == "labt1"
    assert client.put(f"/api/lab-schedules/{t['id']}", json={"name": "改名"}, headers=t2).status_code == 403
    assert client.put(f"/api/lab-schedules/{t['id']}/cell", json={"row": 0, "day": 0, "value": "x"},
                      headers=t2).status_code == 403
    assert client.put(f"/api/lab-schedules/{t['id']}", json={"share": "all"}, headers=t1).status_code == 400
    assert client.delete(f"/api/lab-schedules/{t['id']}", headers=t2).status_code == 403
    # 管理员能改
    assert client.put(f"/api/lab-schedules/{t['id']}", json={"name": "管理员改名"}, headers=auth).status_code == 200
    assert client.delete(f"/api/lab-schedules/{t['id']}", headers=t1).json() == {"ok": True}
    assert all(x["id"] != t["id"] for x in client.get("/api/lab-schedules", headers=t1).json())
    items = client.get("/api/recycle", headers=auth).json()
    items = items.get("items", items) if isinstance(items, dict) else items
    assert any("管理员改名" in i["title"] for i in items)


def test_共享可编辑_按格子保存不互相覆盖(client, auth):
    t1 = _teacher(client, auth, "labe1")
    t2 = _teacher(client, auth, "labe2")
    t = client.post("/api/lab-schedules", json={"name": "公用机房"}, headers=t1).json()
    client.put(f"/api/lab-schedules/{t['id']}", json={"share": "edit"}, headers=t1)
    seen = [x for x in client.get("/api/lab-schedules", headers=t2).json() if x["id"] == t["id"]][0]
    assert seen["editable"] and not seen["manage"]
    # 两人各改一格：后写的不冲掉先写的
    r1 = client.put(f"/api/lab-schedules/{t['id']}/cell", json={"row": 0, "day": 0, "value": "甲：七(1)班"}, headers=t1)
    r2 = client.put(f"/api/lab-schedules/{t['id']}/cell", json={"row": 1, "day": 3, "value": " 乙：八(2)班 "}, headers=t2)
    assert r1.status_code == 200 and r2.status_code == 200, r2.text
    d = r2.json()
    assert d["rows"][0]["cells"][0] == "甲：七(1)班" and d["rows"][1]["cells"][3] == "乙：八(2)班"
    assert d["updated_by_name"] == "labe2"
    # 节次名称、时间
    d = client.put(f"/api/lab-schedules/{t['id']}/cell", json={"row": 0, "day": -2, "value": "08:00-08:45"}, headers=t2).json()
    assert d["rows"][0]["time"] == "08:00-08:45"
    # 可编辑的老师能增删节次、改备注，但不能改名、改共享方式、删表
    rows = d["rows"] + [{"name": "第8节", "time": "", "cells": []}]
    assert client.put(f"/api/lab-schedules/{t['id']}", json={"rows": rows, "note": "x"}, headers=t2).status_code == 200
    assert client.put(f"/api/lab-schedules/{t['id']}", json={"name": "改名"}, headers=t2).status_code == 403
    assert client.put(f"/api/lab-schedules/{t['id']}", json={"share": ""}, headers=t2).status_code == 403
    assert client.delete(f"/api/lab-schedules/{t['id']}", headers=t2).status_code == 403
    # 节次已被删掉的行：提示刷新
    assert client.put(f"/api/lab-schedules/{t['id']}/cell", json={"row": 30, "day": 0, "value": "x"},
                      headers=t2).status_code == 409
    client.delete(f"/api/lab-schedules/{t['id']}", headers=t1)
