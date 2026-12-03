"""云盘里在线编辑 Office（2.33.0）：配置、取文件、保存回调。OnlyOffice 本身不起，下载改好的文件用假的顶替。"""

import jwt
import pytest

from app.config import settings
from app.models import CloudAccount
from app.services import cloud, office


@pytest.fixture()
def env(client, auth, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "openlist_url", "http://openlist:5244/cloud")
    monkeypatch.setattr(settings, "onlyoffice_url", "http://onlyoffice")
    monkeypatch.setattr(settings, "cloud_storage_dir", str(tmp_path))
    monkeypatch.setattr(office, "available", lambda fresh=False: True)
    client.post("/api/auth/users", json={"username": "off_t1", "password": "teacher123", "name": "赵老师",
                                          "role": "teacher"}, headers=auth)
    uid = next(u["id"] for u in client.get("/api/auth/users", headers=auth).json() if u["username"] == "off_t1")
    from app.database import SessionLocal

    with SessionLocal() as db:
        db.add(CloudAccount(user_id=uid, quota_mb=1, folder="off_t1", login="off_t1", password_enc=""))
        db.commit()
    (tmp_path / "off_t1" / "课件").mkdir(parents=True)
    (tmp_path / "off_t1" / "课件" / "教案.docx").write_bytes(b"old-docx")
    (tmp_path / "other").mkdir()
    (tmp_path / "other" / "x.docx").write_bytes(b"x")
    monkeypatch.setattr(cloud, "whoami", lambda tok: {"tok-t1": "off_t1"}.get(tok, ""))
    yield {"uid": uid, "root": tmp_path}
    with SessionLocal() as db:
        db.query(CloudAccount).filter(CloudAccount.user_id == uid).delete()
        db.commit()


SRC = "https://exam.example.edu.cn/cloud/d/off_t1/%E8%AF%BE%E4%BB%B6/%E6%95%99%E6%A1%88.docx?sign=abc&openlist_ts=1"


def test_路径和越界():
    assert office.path_from_src(SRC) == "/off_t1/课件/教案.docx"
    assert office.path_from_src("https://x/other/path") == ""
    assert office.disk_path("/a/../../etc/passwd") is None
    assert office.disk_path("/a/..\\x") is None


def test_编辑器配置_取文件_保存回调(client, env, monkeypatch):
    r = client.get("/api/cloud/office/config", params={"src": SRC}, headers={"Authorization": "tok-t1"})
    assert r.status_code == 200, r.text
    cfg = r.json()["config"]
    assert cfg["documentType"] == "word" and cfg["editorConfig"]["mode"] == "edit"
    assert cfg["editorConfig"]["user"]["name"] == "赵老师" and cfg["editorConfig"]["lang"] == "zh-CN"
    # 给 OnlyOffice 的配置要用它的密钥签名
    signed = jwt.decode(cfg["token"], office.ds_secret(), algorithms=["HS256"])
    assert signed["document"]["key"] == cfg["document"]["key"]
    assert r.json()["api_js"] == "/office/web-apps/apps/api/documents/api.js"

    # OnlyOffice 拿签过名的链接取文件
    file_url = cfg["document"]["url"]
    assert file_url.startswith("http://backend:8000/api/cloud/office/file?t=")
    r = client.get(file_url.replace("http://backend:8000", ""))
    assert r.status_code == 200 and r.content == b"old-docx"
    assert client.get("/api/cloud/office/file", params={"t": "forged"}).status_code == 403

    # 保存回调：Ctrl+S（status 6），带 OnlyOffice 签的 JWT
    cb = cfg["editorConfig"]["callbackUrl"].replace("http://backend:8000", "")
    got = {}

    def fake_download(url, limit):
        got["url"] = office.internal_url(url)
        return b"new-docx-content"

    monkeypatch.setattr(office, "download", fake_download)
    payload = {"key": cfg["document"]["key"], "status": 6,
               "url": "https://exam.example.edu.cn/office/cache/files/data/abc/output.docx?md5=1"}
    body = {**payload, "token": jwt.encode(payload, office.ds_secret(), algorithm="HS256")}
    assert client.post(cb, json=body).json() == {"error": 0}
    assert (env["root"] / "off_t1" / "课件" / "教案.docx").read_bytes() == b"new-docx-content"
    assert got["url"] == "http://onlyoffice/cache/files/data/abc/output.docx?md5=1"

    # 没签名 / 签错的回调不认
    assert client.post(cb, json=payload).json() == {"error": 1}
    bad = {**payload, "token": jwt.encode(payload, "wrong", algorithm="HS256")}
    assert client.post(cb, json=bad).json() == {"error": 1}
    # 正在编辑（status 1）什么都不做
    p1 = {"key": "k", "status": 1}
    assert client.post(cb, json={**p1, "token": jwt.encode(p1, office.ds_secret(), algorithm="HS256")}).json() == {"error": 0}


def test_超过额度不存(client, env, monkeypatch):
    cfg = client.get("/api/cloud/office/config", params={"src": SRC}, headers={"Authorization": "tok-t1"}).json()["config"]
    cb = cfg["editorConfig"]["callbackUrl"].replace("http://backend:8000", "")

    def big(url, limit):
        raise ValueError("文件太大")      # office.download 超过 limit 时就是这样

    monkeypatch.setattr(office, "download", big)
    payload = {"key": "k", "status": 2, "url": "http://x/office/cache/a.docx"}
    body = {**payload, "token": jwt.encode(payload, office.ds_secret(), algorithm="HS256")}
    assert client.post(cb, json=body).json() == {"error": 1}
    assert (env["root"] / "off_t1" / "课件" / "教案.docx").read_bytes() == b"old-docx"


def test_只能编辑自己云盘里的文件(client, env):
    r = client.get("/api/cloud/office/config", params={"src": "https://h/cloud/d/other/x.docx?sign=1"},
                   headers={"Authorization": "tok-t1"})
    assert r.status_code == 403
    r = client.get("/api/cloud/office/config", params={"src": SRC}, headers={"Authorization": "bad"})
    assert r.status_code == 401


def test_老格式只能看(client, env):
    (env["root"] / "off_t1" / "旧.xls").write_bytes(b"x")
    r = client.get("/api/cloud/office/config", params={"src": "https://h/cloud/d/off_t1/%E6%97%A7.xls?sign=1"},
                   headers={"Authorization": "tok-t1"})
    cfg = r.json()["config"]
    assert cfg["editorConfig"]["mode"] == "view" and "callbackUrl" not in cfg["editorConfig"]
    assert cfg["documentType"] == "cell" and r.json()["note"]


def test_没开OnlyOffice时(client, monkeypatch):
    monkeypatch.setattr(settings, "onlyoffice_url", "")
    r = client.get("/api/cloud/office/config", params={"src": SRC}, headers={"Authorization": "tok-t1"})
    assert r.status_code == 503
    assert "在线编辑" in client.get("/api/cloud/office/edit").text


def test_预览方式里有在线编辑(monkeypatch):
    import json

    monkeypatch.setattr(office, "available", lambda fresh=False: True)
    prev = json.loads(cloud._iframe_previews())
    key = next(k for k in prev if "docx" in k.split(","))
    assert "/api/cloud/office/edit?src=$e_durl" in prev[key].values()
    assert all("officeapps" not in v and "google" not in v for d in prev.values() for v in d.values())
    monkeypatch.setattr(office, "available", lambda fresh=False: False)
    assert not any("docx" in k for k in json.loads(cloud._iframe_previews()))


def test_compose里密钥算法和后端一致(monkeypatch):
    import hashlib
    from pathlib import Path

    monkeypatch.setattr(settings, "onlyoffice_jwt_secret", "")
    assert office.ds_secret() == hashlib.sha256(f"wfxx-onlyoffice:{settings.jwt_secret}".encode()).hexdigest()[:32]
    compose = (Path(__file__).resolve().parents[2] / "docker-compose.yml").read_text(encoding="utf-8")
    assert "printf 'wfxx-onlyoffice:%s'" in compose and 'profiles: ["office"]' in compose
