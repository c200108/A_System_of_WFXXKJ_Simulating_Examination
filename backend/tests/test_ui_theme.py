"""全站界面主题、字号（系统管理员在「数据备份与系统更新」里选）。"""


def test_默认主题和字号(client):
    ui = client.get("/api/config").json()["ui"]
    assert set(ui) == {"theme", "font", "font_zh", "font_en", "layout"}
    assert ui["layout"] == "v1"  # 默认经典版
    assert ui["font_zh"] == "system" and ui["font_en"] == "times"  # 英文默认新罗马


def test_只有系统管理员能改_改了大家都生效(client, auth, teacher_auth):
    assert client.put("/api/config/ui", json={"theme": "primer", "font": "larger"},
                      headers=teacher_auth).status_code == 403
    res = client.put("/api/config/ui", json={"theme": "primer", "font": "larger"}, headers=auth)
    assert res.status_code == 200, res.text
    assert client.get("/api/config").json()["ui"] == {
        "theme": "primer", "font": "larger", "font_zh": "system", "font_en": "times", "layout": "v1"}
    assert client.put("/api/config/ui", json={"theme": "不存在", "font": "large"}, headers=auth).status_code == 422
    client.put("/api/config/ui", json={"theme": "default", "font": "large"}, headers=auth)


def test_中英文字体分开选_老APP不传字体时不动(client, auth, teacher_auth):
    body = {"theme": "default", "font": "large", "font_zh": "noto-serif-sc", "font_en": "inter"}
    assert client.put("/api/config/ui", json=body, headers=teacher_auth).status_code == 403
    assert client.put("/api/config/ui", json=body, headers=auth).status_code == 200
    ui = client.get("/api/config").json()["ui"]
    assert (ui["font_zh"], ui["font_en"]) == ("noto-serif-sc", "inter")
    # 老版本只传主题、字号
    assert client.put("/api/config/ui", json={"theme": "ant", "font": "large"}, headers=auth).status_code == 200
    ui = client.get("/api/config").json()["ui"]
    assert (ui["theme"], ui["font_zh"], ui["font_en"]) == ("ant", "noto-serif-sc", "inter")
    assert client.put("/api/config/ui", json={**body, "font_en": "不存在"}, headers=auth).status_code == 422
    client.put("/api/config/ui", json={"theme": "default", "font": "large", "font_zh": "system", "font_en": "times"},
               headers=auth)


def test_字体列表和前端一致_文件都在():
    import re
    from pathlib import Path

    from app.routers.config import FONTS_EN, FONTS_ZH

    root = Path(__file__).resolve().parents[2] / "frontend"
    js = (root / "src" / "theme.js").read_text(encoding="utf-8")
    def ids(name):
        block = js.split(f"export const {name} = [", 1)[1].split("\n]", 1)[0]
        return tuple(re.findall(r"id: '([\w-]+)'", block))
    assert ids("ZH_FONTS") == FONTS_ZH
    assert ids("EN_FONTS") == FONTS_EN
    for fid in FONTS_ZH + FONTS_EN:
        if fid in ("system", "follow"):
            continue
        d = root / "public" / "fonts" / fid
        css = (d / "font.css").read_text(encoding="utf-8")
        assert (d / "OFL.txt").exists(), fid
        for f in re.findall(r"url\(\./([^)]+)\)", css):
            assert (d / f).exists(), (fid, f)


def test_界面版本切换_老APP不传时不动(client, auth, teacher_auth):
    base = {"theme": "default", "font": "large"}
    assert client.put("/api/config/ui", json={**base, "layout": "v2"}, headers=teacher_auth).status_code == 403
    assert client.put("/api/config/ui", json={**base, "layout": "v2"}, headers=auth).status_code == 200
    assert client.get("/api/config").json()["ui"]["layout"] == "v2"
    # 老版本只传主题、字号：界面版本保持不变
    assert client.put("/api/config/ui", json=base, headers=auth).status_code == 200
    assert client.get("/api/config").json()["ui"]["layout"] == "v2"
    assert client.put("/api/config/ui", json={**base, "layout": "v3"}, headers=auth).status_code == 422
    client.put("/api/config/ui", json={**base, "layout": "v1"}, headers=auth)
