"""前端容器里 nginx 的转发规则。

真出过：配图在题库、组卷、网页答题里全裂，只有 exe 正常。原因是「按扩展名缓存静态
文件」那条正则 location（\.(png|jpg|…)$）优先级比普通前缀 location 高，
/uploads/images/x.jpg 先被它截走、去前端的 html 目录里找，找不到就 404。
转给后端的前缀 location 必须带 ^~，前缀匹配上了就不再看正则。
"""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

FRONT = Path(__file__).resolve().parents[2] / "frontend"
NGINX = FRONT / "nginx"
# 规则拆在 frontend/nginx/ 下几个文件里，http（nginx.conf）和 https（nginx/https.conf）共用
CONF_FILES = [NGINX / "static.conf", NGINX / "backend.conf"]


def _text():
    return "\n".join(p.read_text(encoding="utf-8") for p in CONF_FILES)


def _locations():
    return re.findall(r"^\s*location\s+(\S+)(?:\s+(\S+))?\s*\{", _text(), re.M)


def test_有按扩展名的正则时_转给后端的前缀都带脱字符():
    locs = _locations()
    has_regex = any(mod in ("~", "~*") for mod, _ in locs)
    assert has_regex, "正则 location 没了的话这条测试就该改写"
    for prefix in ("/uploads/", "/api/"):
        mods = [mod for mod, path in locs if path == prefix or mod == prefix]
        assert ("^~",) == tuple(mods), f"{prefix} 必须写成 location ^~ {prefix}，现在是 {mods}"


def test_配图转给后端():
    text = _text()
    block = text.split("location ^~ /uploads/", 1)[1].split("}", 1)[0]
    assert "proxy_pass $backend_upstream;" in block


# ---------------------------------------------------------------- 可选的 HTTPS

def _includes(path):
    return re.findall(r"^\s*include\s+/etc/nginx/exam/(\S+);", path.read_text(encoding="utf-8"), re.M)


def test_默认配置只开80_规则全都引进来():
    text = (FRONT / "nginx.conf").read_text(encoding="utf-8")
    assert re.search(r"^\s*listen 80;", text, re.M)
    assert "443" not in re.sub(r"#.*", "", text), "没配证书的学校不该碰 443"
    assert _includes(FRONT / "nginx.conf") == ["base.conf", "static.conf", "backend.conf", "cloud.conf"]


def test_https配置_80上只跳网页_接口和配图照旧服务():
    """学生端 exe 用 http.client，不跟随跳转：填着 http 地址的 exe 不能因为开了 https 就挂掉。"""
    text = (NGINX / "https.conf").read_text(encoding="utf-8")
    plain, tls = text.split("listen 443", 1)
    assert "listen 80;" in plain
    assert "include /etc/nginx/exam/backend.conf;" in plain
    assert "include /etc/nginx/exam/static.conf;" not in plain
    assert re.search(r"location / \{\s*return 301 __HTTPS_ORIGIN__\$request_uri;", plain)
    for inc in ("base.conf", "static.conf", "backend.conf", "cloud.conf"):
        assert f"include /etc/nginx/exam/{inc};" in tls
    # 云盘是网页，80 上跟着跳 https，不单独服务
    assert "cloud.conf" not in plain
    assert "/etc/nginx/ssl/fullchain.pem" in tls and "/etc/nginx/ssl/key.pem" in tls


def test_dockerfile把规则和切换脚本都拷进镜像():
    text = (FRONT / "Dockerfile").read_text(encoding="utf-8")
    for name in ("base.conf", "static.conf", "backend.conf", "cloud.conf", "https.conf"):
        assert f"nginx/{name}" in text
    assert "/etc/nginx/exam/http.conf" in text
    assert "/docker-entrypoint.d/40-exam-https.sh" in text


@pytest.mark.skipif(not shutil.which("sh"), reason="没有 sh")
def test_切换脚本语法():
    subprocess.run(["sh", "-n", str(NGINX / "40-exam-https.sh")], check=True)


def test_切换脚本是LF换行():
    """CRLF 的话容器里报 bad interpreter，前端整个起不来。"""
    assert b"\r\n" not in (NGINX / "40-exam-https.sh").read_bytes()


# ---------------------------------------------------------------- 个人云盘（2.25.0）
CLOUD = NGINX / "cloud.conf"


def _cloud():
    return re.sub(r"#.*", "", CLOUD.read_text(encoding="utf-8"))


def test_云盘前缀带脱字符_openlist的静态文件不被按扩展名的正则截走():
    assert re.search(r"location \^~ /cloud/ \{", _cloud())


def test_openlist不写死在proxy_pass里_它没起来前端照样能启动():
    """写死 http://openlist:5244 的话 nginx 启动时就要解析，openlist 容器不在整个网站都起不来。"""
    text = _cloud()
    assert "proxy_pass http://openlist" not in text
    assert "set $openlist_upstream http://openlist:5244;" in text
    # resolver 在 base.conf 里（每个 server 都 include，一个 server 里只能写一次）
    assert "resolver 127.0.0.11" not in text
    assert "resolver 127.0.0.11" in re.sub(r"#.*", "", (NGINX / "base.conf").read_text(encoding="utf-8"))
    assert text.count("proxy_pass $openlist_upstream;") == 3


def test_上传先问后端额度_绕得过额度的接口一律挡掉():
    text = _cloud()
    put = text.split("location ~ ^/cloud/api/fs/(put|form)$", 1)[1].split("}", 1)[0]
    assert "auth_request /_cloud_gate;" in put
    gate = text.split("location = /_cloud_gate {", 1)[1].split("}", 1)[0]
    assert "internal;" in gate
    assert "set $backend_gate http://backend:8000/api/cloud/gate;" in gate and "proxy_pass $backend_gate;" in gate
    assert "proxy_pass_request_body off;" in gate and "X-Upload-Length $http_content_length" in gate
    groups = re.findall(r"location ~ \^/cloud/api/fs/\(([^)]*)\)", text)
    blocked = next(g for g in groups if "multipart/" in g).split("|")
    for name in ("multipart/", "add_offline_download", "torrent/", "seed/"):
        assert name in blocked
    assert "location = /cloud/api/me/update" in text


def test_云盘的提示是合法json():
    import json

    for body in re.findall(r"return 200 '(\{.*?\})';", CLOUD.read_text(encoding="utf-8")):
        data = json.loads(body)
        assert data["code"] in (401, 403) and data["message"]


def test_花括号配对():
    text = _cloud()
    # 去掉引号里的内容再数（JSON 里有花括号）
    bare = re.sub(r"'[^']*'", "''", text)
    assert bare.count("{") == bare.count("}")


def test_问额度的子请求不受全站30m上限():
    """子请求和上传共用请求头（Content-Length 是整个文件），不放开的话 >30MB 的上传被判 413 → 500（2.25.1）。"""
    text = _cloud()
    for loc in ("location = /_cloud_gate {", "location = /_cloud_gate_other {"):
        block = text.split(loc, 1)[1].split("}", 1)[0]
        assert "client_max_body_size 0;" in block, loc


def test_在线编辑office_转给onlyoffice_它不在也不影响前端启动():
    """onlyoffice 默认不启动（compose profile office），所以同样放进变量现查；WebSocket 要能升级。"""
    text = _cloud()
    assert "proxy_pass http://onlyoffice" not in text
    assert "set $onlyoffice_upstream http://onlyoffice:80;" in text
    block = text.split("location ^~ /office/ {", 1)[1].split("location @office_down", 1)[0]
    assert "proxy_pass $onlyoffice_upstream;" in block and "rewrite ^/office(/.*)$ $1 break;" in block
    assert "proxy_set_header Upgrade $http_upgrade;" in block
    assert "X-Forwarded-Host $http_host/office" in block


# ---------------------------------------------------------------- 后端地址运行时解析（2.33.4）
def _bare(path):
    return re.sub(r"#.*", "", path.read_text(encoding="utf-8"))


def test_后端不写死在proxy_pass里_后端容器重建换了IP也不用重启前端():
    """真出过：一键更新把后端容器重建了、前端镜像没变没被重建，nginx 还连着旧 IP，所有 /api/ 都 502。
    写死的 http://backend:8000 只在 nginx 启动时解析一次；放进变量，由 docker 内置 DNS 现查。"""
    for p in sorted(NGINX.glob("*.conf")):
        for line in _bare(p).splitlines():
            m = re.search(r"proxy_pass\s+http://backend\b", line)
            assert not m, f"{p.name} 里还有写死的后端地址：{line.strip()}"


def test_后端地址变量和resolver在每个server都include的base_conf里():
    base = _bare(NGINX / "base.conf")
    assert re.search(r"^resolver 127\.0\.0?\.11 ipv6=off valid=\d+s;", base, re.M)
    assert "set $backend_upstream http://backend:8000;" in base
    # 一个 server 里 resolver 只能写一次：除了 base.conf，别的文件不能再写
    for p in NGINX.glob("*.conf"):
        if p.name != "base.conf":
            assert "resolver " not in _bare(p), f"{p.name} 不要再写 resolver（base.conf 里已经有了）"
    # 80 和 443 两个 server 都要 include base.conf，变量才在
    https = (NGINX / "https.conf").read_text(encoding="utf-8")
    assert https.count("include /etc/nginx/exam/base.conf;") == 2
    assert (FRONT / "nginx.conf").read_text(encoding="utf-8").count("include /etc/nginx/exam/base.conf;") == 1


def test_转给后端的地方都用变量():
    text = _text()
    # /api/system/、/api/chat/ws、/api/chat/、/api/、/uploads/、/docs
    assert text.count("proxy_pass $backend_upstream;") == 6
    assert "proxy_pass $backend_upstream;" in text.split("location ^~ /uploads/", 1)[1].split("}", 1)[0]


def test_实时通讯的websocket带升级头_前缀带脱字符():
    text = _text()
    block = text.split("location ^~ /api/chat/ws", 1)[1].split("}", 1)[0]
    assert "proxy_set_header Upgrade $http_upgrade;" in block
    assert 'proxy_set_header Connection "upgrade";' in block
    assert "proxy_http_version 1.1;" in block
    # 要排在 /api/chat/ 前面也无所谓（都是 ^~ 前缀，取最长的那条），但两条都得有
    assert "location ^~ /api/chat/ {" in text
