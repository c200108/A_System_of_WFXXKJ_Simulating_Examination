"""答卷用时（2.31.1）：按 .ans 里记的开考、交卷时刻算，交卷时报给教师端。"""

from client import api, package


def test_答卷用时按开考和交卷时刻算():
    ok = {"started": "2026-11-30 08:00:00", "submitted": "2026-11-30 08:12:34"}
    assert package.answer_seconds(ok) == 754
    assert package.answer_seconds({"started": "", "submitted": "2026-11-30 08:00:00"}) is None
    assert package.answer_seconds({"started": "2026-11-30 09:00:00", "submitted": "2026-11-30 08:00:00"}) is None


def test_交卷带上用时(monkeypatch):
    sent = {}

    def fake(url, body, timeout=0, method="POST"):
        sent.update(body)
        return {"message": "ok"}

    monkeypatch.setattr(api, "_json", fake)
    api.submit("http://127.0.0.1:1", "tok", {"no": "1"}, {}, elapsed=90)
    assert sent["elapsed"] == 90
    sent.clear()
    api.submit("http://127.0.0.1:1", "tok", {"no": "1"}, {})
    assert "elapsed" not in sent
