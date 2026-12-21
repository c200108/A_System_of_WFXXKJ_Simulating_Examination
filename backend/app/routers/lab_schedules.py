"""工作台「机房使用表」（2.37.5）：老师自己建、可以建多张，每张是周一至周五 × 节次的格子表。

- 共享方式 share：''（只有自己）/ view（其他老师能看）/ edit（其他老师也能改格子和节次）；
- 列表：自己的 + 别人共享的；
- 改格子、增删节次：建表的人、管理员，以及 share=edit 时的所有老师；
- 改名、改共享方式、删除：只有建表的人和管理员；删除进回收站，7 天内可还原；
- 一行一节课，格子跟着行走，调整节次时不会错位；
- 改一个格子走 /cell 接口只动这一格，几位老师同时改不同格子不会互相覆盖。
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import get_current_user
from ..models import LabSchedule, User
from ..services import recycle

router = APIRouter(prefix="/api/lab-schedules", tags=["工作台：机房使用表"])

DAYS = 5            # 周一至周五
MAX_TABLES = 50     # 每人最多建几张
MAX_ROWS = 20       # 一张表最多几节
CELL_LEN = 100      # 一格最多几个字

# 新建时的默认节次：上午 4 节、下午 3 节，时间留空由老师自己填
DEFAULT_ROWS = [f"第{i}节" for i in range(1, 8)]


class RowIn(BaseModel):
    name: str = Field("", max_length=32)
    time: str = Field("", max_length=32)
    cells: list[str] = Field(default_factory=list)


class CreateIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    copy_from: int | None = None   # 照着已有的一张建（复制节次，格子留空）


SHARES = ("", "view", "edit")


class UpdateIn(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=64)
    note: str | None = Field(None, max_length=255)
    share: str | None = None
    rows: list[RowIn] | None = None


class CellIn(BaseModel):
    row: int = Field(..., ge=0)
    day: int = Field(..., ge=-2, lt=DAYS)   # 0~4 周一至周五；-1 节次名称；-2 时间
    value: str = Field("", max_length=CELL_LEN)


def _blank(names: list[str], times: list[str] | None = None) -> list[dict]:
    times = times or [""] * len(names)
    return [{"name": n, "time": t, "cells": [""] * DAYS} for n, t in zip(names, times)]


def _clean_rows(rows: list[RowIn]) -> list[dict]:
    if len(rows) > MAX_ROWS:
        raise HTTPException(status_code=400, detail=f"一张表最多 {MAX_ROWS} 节")
    out = []
    for r in rows:
        cells = [(c or "").strip()[:CELL_LEN] for c in r.cells[:DAYS]]
        cells += [""] * (DAYS - len(cells))
        out.append({"name": r.name.strip(), "time": r.time.strip(), "cells": cells})
    return out


def _load_rows(t: LabSchedule) -> list[dict]:
    try:
        rows = json.loads(t.rows or "[]")
    except ValueError:
        rows = []
    return rows if isinstance(rows, list) else []


def _can_manage(t: LabSchedule, me: User) -> bool:
    """改名、改共享方式、删除。"""
    return me.role == "admin" or t.owner_id == me.id


def _can_edit(t: LabSchedule, me: User) -> bool:
    """改格子、增删节次、备注。"""
    return _can_manage(t, me) or t.share == "edit"


def _out(t: LabSchedule, me: User, owners: dict[int, str]) -> dict:
    return {
        "id": t.id,
        "name": t.name,
        "note": t.note or "",
        "share": t.share or "",
        "rows": _load_rows(t),
        "mine": t.owner_id == me.id,
        "editable": _can_edit(t, me),
        "manage": _can_manage(t, me),
        "owner_name": owners.get(t.owner_id, "") if t.owner_id else "",
        "updated_by_name": t.updated_by_name or "",
        "updated_at": t.updated_at,
    }


def _owners(db: Session, ts: list[LabSchedule]) -> dict[int, str]:
    ids = {t.owner_id for t in ts if t.owner_id}
    if not ids:
        return {}
    return {u.id: (u.name or u.username) for u in db.scalars(select(User).where(User.id.in_(ids)))}


def _get(db: Session, tid: int, me: User, *, edit: bool = False, manage: bool = False) -> LabSchedule:
    t = db.get(LabSchedule, tid)
    if not t or not (t.owner_id == me.id or t.share or me.role == "admin"):
        raise HTTPException(status_code=404, detail="这张机房使用表不存在")
    if edit and not _can_edit(t, me):
        raise HTTPException(status_code=403, detail="这是别的老师共享的表，只能查看")
    if manage and not _can_manage(t, me):
        raise HTTPException(status_code=403, detail="只有建表的老师和管理员能改表名、共享方式或删除")
    return t


def _touch(t: LabSchedule, me: User) -> None:
    t.updated_by_name = (me.name or me.username or "")[:64]


@router.get("", summary="机房使用表：自己的 + 别人共享的")
def list_tables(me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ts = list(db.scalars(
        select(LabSchedule)
        .where(or_(LabSchedule.owner_id == me.id, LabSchedule.share != ""))
        .order_by(LabSchedule.sort_order, LabSchedule.id)
    ))
    owners = _owners(db, ts)
    # 自己的排前面，别人共享的跟在后面
    ts.sort(key=lambda t: 0 if t.owner_id == me.id else 1)
    return [_out(t, me, owners) for t in ts]


@router.post("", summary="新建机房使用表")
def create_table(body: CreateIn, me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    mine = db.scalars(select(LabSchedule.id).where(LabSchedule.owner_id == me.id)).all()
    if len(mine) >= MAX_TABLES:
        raise HTTPException(status_code=400, detail=f"每人最多建 {MAX_TABLES} 张机房使用表")
    rows = _blank(DEFAULT_ROWS)
    if body.copy_from:
        src = _get(db, body.copy_from, me)
        old = _load_rows(src)
        rows = _blank([r.get("name", "") for r in old], [r.get("time", "") for r in old])
    t = LabSchedule(owner_id=me.id, name=body.name.strip(), rows=json.dumps(rows, ensure_ascii=False),
                    sort_order=len(mine), updated_by_name=(me.name or me.username or "")[:64])
    db.add(t)
    db.commit()
    db.refresh(t)
    return _out(t, me, {me.id: me.name or me.username})


@router.put("/{tid}", summary="修改机房使用表：名称、备注、共享方式、节次和格子")
def update_table(tid: int, body: UpdateIn, me: User = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    manage = body.name is not None or body.share is not None
    t = _get(db, tid, me, edit=True, manage=manage)
    if body.name is not None:
        t.name = body.name.strip() or t.name
    if body.note is not None:
        t.note = body.note.strip()
    if body.share is not None:
        if body.share not in SHARES:
            raise HTTPException(status_code=400, detail="共享方式只能是不共享、只读或可编辑")
        t.share = body.share
    if body.rows is not None:
        t.rows = json.dumps(_clean_rows(body.rows), ensure_ascii=False)
    _touch(t, me)
    db.commit()
    db.refresh(t)
    return _out(t, me, _owners(db, [t]))


@router.put("/{tid}/cell", summary="只改一个格子（或一节的名称 / 时间），不动其他格子")
def update_cell(tid: int, body: CellIn, me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = _get(db, tid, me, edit=True)
    # 读出整张表、改一格、写回之间加行锁（MySQL），两位老师同时改不同格子时后写的不会冲掉先写的
    db.refresh(t, with_for_update=True)
    rows = _load_rows(t)
    if body.row >= len(rows):
        raise HTTPException(status_code=409, detail="这一节已被其他老师删除，请刷新后再改")
    row = rows[body.row]
    v = body.value.strip()
    if body.day == -1:
        row["name"] = v[:32]
    elif body.day == -2:
        row["time"] = v[:32]
    else:
        cells = list(row.get("cells") or [])
        cells += [""] * (DAYS - len(cells))
        cells[body.day] = v
        row["cells"] = cells[:DAYS]
    t.rows = json.dumps(rows, ensure_ascii=False)
    _touch(t, me)
    db.commit()
    db.refresh(t)
    return _out(t, me, _owners(db, [t]))


@router.delete("/{tid}", summary="删除机房使用表（进回收站，7 天内可还原）")
def delete_table(tid: int, me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = _get(db, tid, me, manage=True)
    recycle.trash(db, me, "lab_schedule", f"机房使用表「{t.name}」", LabSchedule, [t.id])
    db.delete(t)
    db.commit()
    return {"ok": True}
