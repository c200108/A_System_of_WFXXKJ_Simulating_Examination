"""待批阅规则（2.36.3）：能自动判的题不进待批阅，只有机器说不准的才等老师。

- 选择、判断：有答案就自动判；
- 操作题：给了采分点的按采分点判（部分通过按比例给分，直接算评完）；
- 填空题：答对的空自动给分；**填了内容但没对上答案的空**送老师复核（标准答案常写不全同义说法），
  空着没填的空直接 0 分，不送复核。
"""
import json

from app.models import ExamSubmission
from app.services.exam import (apply_manual, awaiting, grade, pending_in, pending_of,
                               rescore_objective)


def _items():
    return [
        {"id": 1, "type": "选择题", "answer": "A", "score": 10},
        {"id": 2, "type": "填空题", "answer": "中央处理器；内存", "score": 10},
    ]


def test_fill_all_right_needs_no_review():
    r = grade(_items(), {"1": "A", "2": json.dumps(["中央处理器", "内存"])})
    assert r["score"] == 20 and r["pending_manual"] == 0


def test_fill_blank_left_empty_is_just_zero():
    r = grade(_items(), {"1": "A", "2": json.dumps(["中央处理器", ""])})
    assert r["score"] == 15 and r["pending_manual"] == 0
    d = next(x for x in r["detail"] if x["id"] == 2)
    assert not d.get("review") and not d.get("manual")


def test_fill_wrong_filled_blank_goes_to_teacher():
    r = grade(_items(), {"1": "A", "2": json.dumps(["CPU", "内存"])})
    # 先按答对的空预填 5 分，算在当前总分里；这道题等老师复核
    assert r["score"] == 15 and r["pending_manual"] == 1
    d = next(x for x in r["detail"] if x["id"] == 2)
    assert d["review"] and d["manual"] and not d["graded"] and d["earned"] == 5
    assert r["auto_manual"] == {"2": 5}
    assert r["subjective_total"] == 0, "填空题的分还算在客观题那段，不挪到操作题里"


def test_teacher_fixes_fill_score_and_total_follows():
    r = grade(_items(), {"1": "A", "2": json.dumps(["CPU", "内存"])})
    sub = ExamSubmission(detail_json=json.dumps(r["detail"], ensure_ascii=False), score=r["score"],
                         objective_score=r["objective_score"], objective_total=r["objective_total"],
                         subjective_score=0, subjective_total=0, right_count=r["right_count"], graded_at=None)
    assert awaiting(sub) and pending_of(sub) == 1
    # 老师保存时没动这题：保留预填分，仍待批
    got = apply_manual(r["detail"], {})
    assert got["pending"] == 1 and pending_in(r["detail"]) == 1
    # 老师认了「CPU」，给满分
    got = apply_manual(r["detail"], {"2": 10})
    assert got["pending"] == 0 and got["subjective_score"] == 0
    rescore_objective(sub, got["detail"])
    assert sub.objective_score == 20 and sub.right_count == 2


def test_old_paper_without_scores_never_reviews():
    items = [{"id": 1, "type": "填空题", "answer": "中央处理器"}]
    r = grade(items, {"1": "CPU"})
    assert r["pending_manual"] == 0


def test_old_submissions_are_not_flagged():
    """老答卷的明细里没有 review 标记，不会因为这次改规则一下子全变成待批阅。"""
    detail = [{"id": 2, "type": "填空题", "scored": True, "manual": False, "score": 10,
               "earned": 5, "ok": False, "mine": '["CPU", "内存"]', "answer": "…"}]
    sub = ExamSubmission(detail_json=json.dumps(detail), subjective_total=0, graded_at=None)
    assert not awaiting(sub) and pending_of(sub) == 0
