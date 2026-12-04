"""成绩分析、题目分析、「错得最多的题」导出的短时结果缓存（2.34.0）。

成绩分析页每隔一会儿自动刷新，几个老师同时开着同一场考试的分析页时，每次都要把
几百份答卷重新算一遍。这里把算好的结果在**本进程内存里**留一小会儿：

- 键 = (哪个接口, 考试 id, 筛选条件, 答卷指纹)。答卷指纹是这场考试答卷的份数、最大 id、
  总分合计、最近交卷 / 阅卷时间、阅卷给分表的总长度 —— 有人交卷、老师阅卷、删答卷、
  清成绩，指纹就变，
  马上重算，不用等过期；
- 改题目、改试卷不改变指纹，最多 TTL 秒（默认 20 秒）后自动跟上；
- 同一个键同时来好几个请求，只算一次，其余的等它算完直接拿结果（按键加锁）；
- 最多留 MAX_ENTRIES 份，多了丢最久没用的。

后端开了多个 worker 进程时每个进程各有一份缓存，互不影响，最多各算一次。
"""

from __future__ import annotations

import threading
import time
from collections import OrderedDict

from sqlalchemy import func, select

from ..models import Exam, ExamSubmission

TTL = 20.0
MAX_ENTRIES = 64

_lock = threading.Lock()
_store: OrderedDict = OrderedDict()          # key -> (到期时间, 结果)
_key_locks: dict = {}


def fingerprint(db, exam: Exam) -> tuple:
    """这场考试答卷的指纹：一条聚合查询，不读答卷内容。"""
    row = db.execute(
        select(func.count(ExamSubmission.id), func.max(ExamSubmission.id), func.sum(ExamSubmission.score),
               func.max(ExamSubmission.graded_at), func.max(ExamSubmission.submitted_at),
               # 阅卷给了 0 分时总分不变，但给分表（manual_json）变长了，待阅数要跟着变
               func.sum(func.length(ExamSubmission.manual_json)))
        .where(ExamSubmission.exam_id == exam.id)
    ).one()
    total = round(float(row[2] or 0), 4)
    return (exam.paper_id, exam.title, row[0], row[1], total, str(row[3] or ""), str(row[4] or ""),
            int(row[5] or 0))


def cached(key: tuple, compute):
    """有没过期的就直接给，没有就算一次存起来。compute 抛异常时什么都不存。"""
    now = time.monotonic()
    with _lock:
        hit = _store.get(key)
        if hit and hit[0] > now:
            _store.move_to_end(key)
            return hit[1]
        klock = _key_locks.setdefault(key, threading.Lock())
    with klock:
        # 排队期间别人可能已经算好了
        with _lock:
            hit = _store.get(key)
            if hit and hit[0] > time.monotonic():
                _store.move_to_end(key)
                return hit[1]
        value = compute()
        with _lock:
            _store[key] = (time.monotonic() + TTL, value)
            _store.move_to_end(key)
            while len(_store) > MAX_ENTRIES:
                old, _ = _store.popitem(last=False)
                _key_locks.pop(old, None)
        return value


def clear() -> None:
    with _lock:
        _store.clear()
        _key_locks.clear()
