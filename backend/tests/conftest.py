"""测试用的隔离环境：临时目录 + 临时 SQLite，不碰 data/app.db 里的真实题库。

环境变量必须在 import app.* 之前设好，因为 app.config 在导入时就把配置读死了。
"""

import os
import pathlib
import tempfile

TMP = pathlib.Path(tempfile.mkdtemp(prefix="exam_test_"))

# 默认跑在临时 SQLite 上：快、不用起服务、随手就能跑。
# 想验证 MySQL 方言有没有问题，指定一个**专用的空库**再跑：
#   set TEST_DATABASE_URL=mysql+pymysql://exam:密码@127.0.0.1:3306/exam_test?charset=utf8mb4
#   pytest -q
# 注意：测试开始时会把该库的表全部删掉重建，绝不要指向正式库。
os.environ["DATABASE_URL"] = os.environ.get(
    "TEST_DATABASE_URL", "sqlite:///" + (TMP / "test.db").as_posix()
)
os.environ["UPLOAD_DIR"] = str(TMP / "uploads")
os.environ["JWT_SECRET"] = "test-secret-not-used-in-production"
os.environ["ADMIN_USERNAME"] = "admin"
os.environ["ADMIN_PASSWORD"] = "admin123"
os.environ["PWD_SCAN"] = "0"  # 初始密码标记的后台核对线程不起，测试里用 scan_unknown 同步跑

import pytest  # noqa: E402


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient

    from app.database import engine
    from app.main import app
    from app.models import Base
    from app.seed import seed

    # 指向 MySQL 时表会留在库里，先清干净再建，保证每次都是同样的起点
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    seed(supplement=False)  # 补充题会挤进组卷，测试从空题库起步（补充题另有 test_supplement）
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def auth(client):
    res = client.post("/api/auth/login", data={"username": "admin", "password": "admin123"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _make_teacher(client, admin_auth, username: str, name: str, grade: str, cls: str):
    """建一个普通教师账号、分一个班、登录，返回它的请求头。

    **必须带班**：老师只能给自己名下的班发考试，名下没班的话连考试都发不出去。
    这里造的是一位配置完整的老师，和实际用起来的状态一致。
    """
    res = client.post(
        "/api/auth/users",
        json={"username": username, "password": "teacher123", "name": name, "role": "teacher"},
        headers=admin_auth,
    )
    uid = res.json()["id"]

    cid = client.post(
        "/api/classes", json={"grade": grade, "name": cls}, headers=admin_auth
    ).json()["id"]
    client.patch(f"/api/auth/users/{uid}", json={"class_ids": [cid]}, headers=admin_auth)

    res = client.post("/api/auth/login", data={"username": username, "password": "teacher123"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


@pytest.fixture(scope="session")
def teacher_auth(client, auth):
    return _make_teacher(client, auth, "teacher_a", "甲老师", "七年级", "1班")


@pytest.fixture(scope="session")
def teacher2_auth(client, auth):
    return _make_teacher(client, auth, "teacher_b", "乙老师", "七年级", "2班")


@pytest.fixture(autouse=True)
def _typing_limits_off(monkeypatch):
    """打字防刷（2.11.0）默认关掉：别的测试一分钟里要交好几次成绩、取好几次文本，
    也不关心交的时候打没打完一半。专门测这几条的在 test_typing_limits.py 里自己打开。"""
    from app.siteconfig import site

    for key in ("min_done_ratio", "submit_interval_sec", "passage_per_minute"):
        monkeypatch.setattr(site.typing, key, 0)
    # 免登录页的名单比对（2.12.0）也默认关：别的测试随手编的班级姓名不在名单里
    monkeypatch.setattr(site.typing, "require_roster", False)
