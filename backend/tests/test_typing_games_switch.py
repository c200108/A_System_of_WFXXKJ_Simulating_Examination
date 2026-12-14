"""趣味打字游戏总开关（2.37.3）：系统管理员在「系统设置」里开关，默认关，打字页配置里带出来。"""


def test_默认关_只有系统管理员能开(client, auth, teacher_auth):
    assert client.get("/api/typing/config").json()["games_enabled"] is False
    assert client.get("/api/typing/games-switch").status_code == 401
    assert client.get("/api/typing/games-switch", headers=teacher_auth).json() == {"enabled": False}
    assert client.put("/api/typing/games-switch", json={"enabled": True}, headers=teacher_auth).status_code == 403

    res = client.put("/api/typing/games-switch", json={"enabled": True}, headers=auth)
    assert res.status_code == 200 and res.json() == {"enabled": True}
    assert client.get("/api/typing/config").json()["games_enabled"] is True
    assert client.get("/api/typing/games-switch", headers=teacher_auth).json() == {"enabled": True}

    client.put("/api/typing/games-switch", json={"enabled": False}, headers=auth)
    assert client.get("/api/typing/config").json()["games_enabled"] is False
