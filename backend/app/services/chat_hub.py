"""实时通讯的推送中心（2.36.0）：每个工作进程一个。

    写事件：services/chat.py 的 emit() 往 chat_events 写一行，提交后 kick() 叫醒本进程的 Hub
    读事件：Hub 每 0.5 秒（或被叫醒时）读 id 比上次大的事件，算出该推给谁，
            放进连在本进程上的每个连接的队列（网页 WebSocket），并留在最近事件缓冲里（APP 长轮询）

几个工作进程互不通信，全靠数据库里这张表 —— 不用另起 Redis。局域网版只有一个进程，同样适用。
"""

from __future__ import annotations

import asyncio
import collections
import json
import logging
import threading
from typing import Optional

from sqlalchemy import func, select

from ..models import ChatEvent, ChatMember

log = logging.getLogger("chat")

POLL_SECONDS = 0.5
BUFFER = 5000            # 长轮询用的最近事件缓冲


class Conn:
    """一个网页连接（WebSocket）。"""

    def __init__(self, user_id: int):
        self.user_id = user_id
        self.queue: asyncio.Queue = asyncio.Queue(maxsize=2000)


class ChatHub:
    def __init__(self):
        self.conns: dict[int, set[Conn]] = collections.defaultdict(set)
        self.last_id = 0
        self.recent: collections.deque = collections.deque(maxlen=BUFFER)   # (id, 收件人集合, 事件)
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self.wake: Optional[asyncio.Event] = None
        self.changed: Optional[asyncio.Condition] = None
        self.task: Optional[asyncio.Task] = None
        self._lock = threading.Lock()

    # ------------------------------------------------------------ 启动
    async def start(self) -> None:
        if self.task is not None and not self.task.done():
            return
        from . import chat

        self.loop = asyncio.get_running_loop()
        self.wake = asyncio.Event()
        self.changed = asyncio.Condition()
        self.last_id = await self.loop.run_in_executor(None, self._max_id)
        chat.on_event(self.kick)
        self.task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self.task:
            self.task.cancel()
            self.task = None

    def kick(self) -> None:
        """别的线程（同步接口在线程池里跑）调：叫醒读事件的循环。"""
        loop, wake = self.loop, self.wake
        if loop is None or wake is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(wake.set)
        except RuntimeError:
            pass

    # ------------------------------------------------------------ 读事件
    @staticmethod
    def _max_id() -> int:
        from ..database import SessionLocal

        with SessionLocal() as db:
            return int(db.scalar(select(func.coalesce(func.max(ChatEvent.id), 0))) or 0)

    def _fetch(self, after: int) -> list[tuple[int, set, dict]]:
        from ..database import SessionLocal

        with SessionLocal() as db:
            rows = list(db.scalars(select(ChatEvent).where(ChatEvent.id > after).order_by(ChatEvent.id).limit(500)))
            if not rows:
                return []
            conv_ids = {r.conv_id for r in rows if r.conv_id}
            members: dict[int, set] = collections.defaultdict(set)
            if conv_ids:
                for cid, uid in db.execute(select(ChatMember.conv_id, ChatMember.user_id)
                                           .where(ChatMember.conv_id.in_(conv_ids))):
                    members[cid].add(uid)
            out = []
            for r in rows:
                to = set()
                if r.conv_id:
                    to |= members.get(r.conv_id, set())
                if r.user_id:
                    to.add(r.user_id)
                try:
                    payload = json.loads(r.payload or "{}")
                except ValueError:
                    payload = {}
                out.append((r.id, to, {"id": r.id, "type": r.type, "data": payload}))
            return out

    async def _run(self) -> None:
        while True:
            try:
                try:
                    await asyncio.wait_for(self.wake.wait(), POLL_SECONDS)
                except asyncio.TimeoutError:
                    pass
                self.wake.clear()
                while True:
                    got = await self.loop.run_in_executor(None, self._fetch, self.last_id)   # 不用 to_thread：局域网版是 Python 3.8
                    if not got:
                        break
                    for eid, to, ev in got:
                        self.last_id = max(self.last_id, eid)
                        self.recent.append((eid, to, ev))
                        for uid in to:
                            for c in list(self.conns.get(uid, ())):
                                try:
                                    c.queue.put_nowait(ev)
                                except asyncio.QueueFull:
                                    pass
                    async with self.changed:
                        self.changed.notify_all()
                    if len(got) < 500:
                        break
            except asyncio.CancelledError:
                raise
            except Exception as e:             # noqa: BLE001  数据库一时连不上：下一轮再来
                log.warning("聊天推送读事件失败：%s", e)
                await asyncio.sleep(2)

    # ------------------------------------------------------------ 网页连接
    def add(self, conn: Conn) -> None:
        self.conns[conn.user_id].add(conn)

    def remove(self, conn: Conn) -> None:
        s = self.conns.get(conn.user_id)
        if s:
            s.discard(conn)
            if not s:
                self.conns.pop(conn.user_id, None)

    def online(self) -> set:
        return set(self.conns)

    # ------------------------------------------------------------ 长轮询（APP）
    def _since(self, user_id: int, after: int) -> tuple[list, bool]:
        """缓冲里 id > after、该给这个人的事件；after 比缓冲里最老的还老（中间可能漏了）就要求重新同步。"""
        if self.recent and after < self.recent[0][0] - 1:
            return [], True
        return [ev for eid, to, ev in self.recent if eid > after and user_id in to], False

    async def wait(self, user_id: int, after: int, timeout: float) -> dict:
        if after <= 0:
            return {"events": [], "last": self.last_id, "resync": False}
        if after > self.last_id:
            # 两个进程各读各的，上一次可能是另一个进程答的、它读得快一点：只要库里确实有这么多事件就照常等；
            # 比库里最大的还大（数据库换过）才要求重新同步
            if after > await asyncio.get_running_loop().run_in_executor(None, self._max_id):
                return {"events": [], "last": self.last_id, "resync": True}
            self.kick()
        evs, resync = self._since(user_id, after)
        if evs or resync:
            return {"events": evs, "last": self.last_id, "resync": resync}
        end = asyncio.get_running_loop().time() + timeout
        async with self.changed:
            while True:
                left = end - asyncio.get_running_loop().time()
                if left <= 0:
                    break
                try:
                    await asyncio.wait_for(self.changed.wait(), left)
                except asyncio.TimeoutError:
                    break
                evs, resync = self._since(user_id, after)
                if evs or resync:
                    break
        return {"events": evs, "last": self.last_id, "resync": resync}


hub = ChatHub()
