"""打字训练。

学生端（开练、同步进度、交成绩）**不需要登录**——和考试的 /api/take 一样，
免登录页学生只填班级姓名；学生平台和 exe 带着令牌来，成绩挂到账号上。
教师端（成绩、统计、导出、删除）需要登录。

评分全在后端（2.23.1 起连原始量也不收了）：开练时服务端出文本、记时间，
练习中客户端隔一两秒同步一次输入内容，交成绩只交会话 id 和最终内容，
正确字数、用时、速度、星级都由服务端算。见下面「计分会话」一节。
"""

import io
import json
import math
import re
import secrets
from datetime import date, datetime, time, timedelta
from types import SimpleNamespace
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile
from openpyxl import Workbook
from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from .. import clock
from ..database import get_db
from ..deps import get_current_user, get_optional_student, require_delete_permission, require_admin
from ..models import (
    AppMeta, SchoolClass, Student, TypingRecord, TypingSession, TypingText, TypingTheme, User,
)
from ..schemas import (
    IdsIn,
    TypingRecordPage,
    TypingConfigOut,
    TypingTextBulkIn,
    TypingTextIn,
    TypingTextOut,
    TypingTextUpdate,
    TypingThemeIn,
    TypingThemeOut,
    TypingThemeUpdate,
    TypingProgressIn,
    TypingRecordIn,
    TypingSessionIn,
    TypingSessionOut,
    TypingRecordOut,
    TypingResultOut,
    TypingStatsOut,
)
from ..services import keyboard_lessons, recycle, throttle, typing_analysis
from ..services.typing_texts import (
    add_texts,
    build_passage,
    default_theme_id,
    ensure_default_theme,
    get_article,
    list_articles,
    parse_txt,
    text_hash,
)
from ..siteconfig import site

router = APIRouter(prefix="/api/typing", tags=["打字训练"])

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MODULES = ("键盘", "英文", "中文")


def _enabled() -> None:
    if not site.typing.enabled:
        raise HTTPException(status_code=404, detail="打字训练未启用")


def _stars(accuracy: int, speed: int, difficulty: str) -> int:
    """与原页面同一套规则：正确率达标给两星，再高一档且速度够快给三星。"""
    conf = site.typing
    base = getattr(conf.star_thresholds, difficulty, 80)
    if accuracy >= base + 12 and (difficulty == "简单" or speed >= conf.three_star_min_speed):
        return 3
    if accuracy >= base:
        return 2
    if accuracy >= base - 15:
        return 1
    return 0


# ---------------------------------------------------------------- 学生端（公开）
# ---------------------------------------------------------------- 趣味打字游戏总开关（2.37.3）
# 教师端「系统设置」里开关，存在 app_meta。默认关：关着时打字页只有专注模式，不下载游戏的代码和素材，
# 学生点「专注模式」想关掉会提示老师没开。
GAMES_KEY = "typing_games"


def games_on(db: Session) -> bool:
    row = db.get(AppMeta, GAMES_KEY)
    return bool(row and row.value == "1")


class _GamesIn(BaseModel):
    enabled: bool


@router.get("/games-switch", summary="趣味打字游戏开没开（要登录）")
def get_games_switch(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"enabled": games_on(db)}


@router.put("/games-switch", summary="开关趣味打字游戏（管理员）")
def set_games_switch(body: _GamesIn, _: User = Depends(require_admin), db: Session = Depends(get_db)):
    row = db.get(AppMeta, GAMES_KEY)
    value = "1" if body.enabled else "0"
    if row:
        row.value = value
    else:
        db.add(AppMeta(key=GAMES_KEY, value=value))
    db.commit()
    return {"enabled": body.enabled}


@router.get("/config", response_model=TypingConfigOut, summary="取练习配置与文本（公开）")
def get_config(db: Session = Depends(get_db)):
    _enabled()
    c = site.typing
    return TypingConfigOut(
        school=site.school.name,
        difficulties=c.difficulties,
        time_limits=c.time_limits,
        default_difficulty=c.default_difficulty,
        default_limit=c.default_limit,
        default_limits=c.default_limits,
        min_done_ratio=c.min_done_ratio,
        submit_interval_sec=c.submit_interval_sec,
        passage_per_minute=c.passage_per_minute,
        sync_interval_sec=SYNC_INTERVAL,
        games_enabled=games_on(db),
    )


def _norm_class(name: str) -> str:
    """班级名比对前统一一下：去空格、全角括号换半角 —— 「七（3）班」和「七(3)班」是同一个班。"""
    return re.sub(r"\s+", "", name or "").replace("（", "(").replace("）", ")")


def _on_roster(db: Session, student_class: str, student_name: str) -> Student | None:
    """免登录页手填的班级 + 姓名，在学生名单里找这个人。找不到返回 None。

    班级两样都认：学生记录上存的班级名，和他所在班级的当前名字（班级改过名也对得上）。
    """
    name = (student_name or "").strip()
    want = _norm_class(student_class)
    if not name or not want:
        return None
    for st in db.scalars(select(Student).where(Student.name == name, Student.is_active.is_(True))):
        names = {_norm_class(st.student_class)}
        if st.class_id:
            cls = db.get(SchoolClass, st.class_id)
            if cls:
                names.add(_norm_class(cls.display))
        if want in names:
            return st
    return None


def _roster_tip(student_class: str, student_name: str) -> str:
    return (f"学生名单里没有「{student_class.strip()} {student_name.strip()}」："
            "请按老师给的名单选班级、填姓名（姓名不要带空格）；确实不在名单里的请找老师添加")


def _not_done(body) -> str:
    """中文英文没打完「一半」（min_done_ratio）就不收，返回原因；够了返回空串。

    **限时练习过了一半时间也算够**：拼出来的文本有 7～9 段，英文简单难度一篇就四五百个字母，
    1 分钟限时的练习谁也敲不完一半，只认字数的话限时练习就永远交不上了。
    exe 不限时（time_limit=0），只认字数。键盘模块不管这一条。
    """
    ratio = site.typing.min_done_ratio
    if body.module == "键盘" or ratio <= 0:
        return ""
    if body.target_chars <= 0:
        return "学生端版本太旧，交不了成绩：网页刷新一下页面，exe 请老师换成新版"
    need = math.ceil(body.target_chars * ratio)
    if body.typed_chars >= need:
        return ""
    limit = body.time_limit if body.time_limit in site.typing.time_limits else 0
    if limit and body.duration >= limit * 60 * ratio:
        return ""
    pct = round(ratio * 100)
    tip = f"要打完 {pct}% 才能交成绩：这段 {body.target_chars} 字，你敲了 {body.typed_chars} 字，至少要 {need} 字"
    if limit:
        tip += f"（或者练满 {math.ceil(limit * ratio * 10) / 10:g} 分钟）"
    return tip


def _cheated(body) -> str:
    """速度快得不可能、或者字比按键多出一大截（粘贴进来的），返回原因；正常返回空串（2.22.1）。

    速度按「正确字数 ÷ 用时」算，和成绩里的速度同一个口径；用时不足 1 秒按 1 秒算。
    键盘模块看的是每分钟按键数。上限在 config.yaml 的 typing.max_speed_* 里改，填 0 不限。
    按键数只有网页端报（keystrokes），exe 和旧网页不带就不查这一条。
    """
    c = site.typing
    secs = max(1.0, float(body.duration))
    per_min = 60.0 / secs
    if body.module == "键盘":
        if c.max_keys_per_min and body.typed_chars * per_min > c.max_keys_per_min:
            return (f"按键速度异常（每分钟 {round(body.typed_chars * per_min)} 键，上限 {c.max_keys_per_min}），"
                    "这次不记成绩")
        return ""
    correct = max(0, min(body.correct_chars, body.typed_chars))
    cap = c.max_speed_chinese if body.module == "中文" else c.max_speed_english
    if cap and correct * per_min > cap:
        return (f"打字速度异常（每分钟 {round(correct * per_min)} 字，超过上限 {cap}），"
                "像是粘贴进来的，这次不记成绩。请自己一个字一个字地打")
    ratio = c.min_keys_per_char_chinese if body.module == "中文" else c.min_keys_per_char_english
    if body.keystrokes is not None and ratio > 0 and body.typed_chars >= 10:
        if body.keystrokes < body.typed_chars * ratio:
            return (f"输入了 {body.typed_chars} 个字却只按了 {body.keystrokes} 次键，像是粘贴进来的，"
                    "这次不记成绩。请自己一个字一个字地打")
    return ""


@router.get("/passage", summary="按难度随机取一篇练习文本（公开）")
def get_passage(
    request: Request,
    mode: str = Query(..., pattern="^(english|chinese)$"),
    difficulty: str = Query(...),
    db: Session = Depends(get_db),
):
    """文本来自数据库，老师可在「打字」页增删改或上传 txt 批量导入。

    同一台电脑每分钟最多取 passage_per_minute 次 —— 不限的话有人一直点「换一段」挑短的。
    """
    _enabled()
    who = throttle.device_of(request)
    n = site.typing.passage_per_minute
    throttle.check(db, "passage", who, n, 60, f"换文本太频繁了，同一台电脑每分钟最多换 {n} 次")
    text = build_passage(db, mode, difficulty)
    if not text:
        raise HTTPException(
            status_code=404,
            detail=f"启用的主题里，「{difficulty}」难度下还没有{'英文' if mode == 'english' else '中文'}文本，"
            "请老师在「题库 → 练习文本」添加文本或启用主题",
        )
    throttle.hit(db, "passage", who)
    db.commit()
    return {"text": text}


@router.get("/articles", summary="打字可点名练的篇目（公开，不带正文）")
def articles(mode: str = "chinese", db: Session = Depends(get_db)):
    """中文：古诗词、古文启蒙、中小学课文、美文词句（2.38.0）；mode=english：诗歌、寓言故事、经典名篇、名言美句（2.39.0）。
    启用的主题下启用的篇目，只给标题、作者、难度、篇幅（中文字数 / 英文词数），
    正文开练时由 /sessions 发 —— 和随机文本一样，原文不提前给。"""
    _enabled()
    if mode not in ("chinese", "english"):
        raise HTTPException(status_code=400, detail="mode 只能是 chinese 或 english")
    return list_articles(db, mode)


@router.get("/roster-classes", response_model=list[str], summary="名单里的班级，供免登录页下拉（公开）")
def roster_classes(db: Session = Depends(get_db)):
    """免登录打字页的班级下拉：只有班级名，不带任何学生信息。"""
    _enabled()
    names = {c.display for c in db.scalars(select(SchoolClass).where(SchoolClass.is_active.is_(True)))}
    names |= {r[0] for r in db.execute(
        select(Student.student_class).where(Student.is_active.is_(True)).distinct()) if r[0]}
    return sorted(names)


@router.get("/check-student", summary="手填的班级姓名在不在名单里（公开）")
def check_student(
    request: Request,
    student_class: str = Query("", max_length=64),
    student_name: str = Query("", max_length=64),
    db: Session = Depends(get_db),
):
    """免登录页点「开始」前先问一声，别等练完了才告诉学生交不上。

    对上了顺带回名单里的性别（「男」/「女」/ 空），小游戏按它定角色形象；对不上只回对不对和提示，
    不带任何学生信息。
    """
    _enabled()
    # 一分钟最多问 30 次：防的是拿名字一个个去试
    throttle.check(db, "roster", throttle.device_of(request), 30, 60, "查询太频繁了")
    throttle.hit(db, "roster", throttle.device_of(request))
    db.commit()
    st = _on_roster(db, student_class, student_name)
    gender = st.gender if st is not None and st.gender in ("男", "女") else ""
    if not site.typing.require_roster:
        return {"ok": True, "tip": "", "gender": gender}
    if st is None:
        return {"ok": False, "tip": _roster_tip(student_class, student_name)}
    return {"ok": True, "tip": "", "gender": gender}


# ---------------------------------------------------------------- 计分会话（2.23.1）
# 原来交成绩只报「敲了多少、对了多少、用了多久」三个数，一个 POST 就能造出任意成绩。
# 现在：
#   1. POST /sessions 开练：服务端出文本、记下开始时间，回一个随机会话 id（凭据，不进网址）；
#   2. POST /sessions/progress 练习中每 1.5 秒同步一次输入框内容，服务端按时间窗算平均速度，
#      快得不像人敲的直接作废这次练习。同步失败（断网）不要紧，下次同步或交成绩时一口气补上；
#   3. POST /records 交成绩：只带会话 id 和最终内容，正确字数拿服务端存的原文比，
#      用时按服务端的钟算（限时练习按「时限 + 宽限」封顶），一个会话只能交一次。
# 免登录页的班级姓名仍然只能信学生自己填的；能写程序按节奏模拟敲键的也挡不住 ——
# 这一层堵的是「改个数字就交上去」和「整段粘贴」。
SESSION_TTL = timedelta(hours=2)        # 领了会话两小时内要交，过了作废
SESSION_KEEP = timedelta(hours=3)       # 三小时以前的会话随手清掉（成绩在 typing_records，不受影响）
SYNC_INTERVAL = 1.5                     # 客户端多久同步一次（秒），配置接口带给客户端
FIRST_SYNC_ALLOWANCE = 3.0              # 不限时（exe）从第一次同步往前倒推这么多秒算开始
MAX_CHECKS = 80                         # 每个会话最多留多少个同步打点
OLD_CLIENT = "学生端版本太旧，交不了成绩：请刷新网页或更新学生端后重新练习"


def _score(module: str, target: str, answer: str) -> tuple[int, int]:
    """(敲了多少, 对了多少)。键盘模块的 answer 是按过的键依次排成的串，按对了才往下走一格。"""
    if module == "键盘":
        pos = correct = 0
        for ch in answer:
            if pos < len(target) and ch.lower() == target[pos]:
                correct += 1
                pos += 1
        return len(answer), correct
    return len(answer), sum(1 for a, b in zip(answer, target) if a == b)


def _cap_per_min(module: str) -> int:
    c = site.typing
    if module == "键盘":
        return c.max_keys_per_min
    return c.max_speed_chinese if module == "中文" else c.max_speed_english


def _measure(module: str, typed: int, correct: int) -> int:
    """限速看的量：键盘看按键数，中文英文看正确字数（和成绩里的速度一个口径）。"""
    return typed if module == "键盘" else correct


def _high_water(checks: list, m: int) -> int:
    """限速按「到目前为止最多对过几个字」算，不按眼下对了几个（2.33.5）。

    正确字数是逐位对照的：光标不小心点到前面多打了一个字，后面整串错位，正确字数一下掉到很少；
    删掉那个字又一下全对回来。按眼下的数算，这一下「多出」几百个字，会被当成粘贴作废。
    改成记最高水位：掉下去不记，涨回原来的水平也不算多出来，只有超过以前最高的部分才算新打的。
    同步打点里存的就是水位，所以取最后一个打点（打点只增不减）和这次比。"""
    return max(m, checks[-1][1] if checks else 0)


def _checks(s: TypingSession) -> list:
    try:
        got = json.loads(s.checks or "[]")
    except ValueError:
        got = []
    return got if isinstance(got, list) and got else [[0.0, 0]]


def _too_fast(s: TypingSession, checks: list, t: float, m: int) -> str:
    """按时间窗看平均速度：从之前任何一个同步打点到现在，多出来的量都不能超过
    「上限 × 这段时间 + 宽限字数」。

    宽限字数（burst_chars）是给输入法一次上屏一整句、断网后一口气补传留的；
    时间窗越长，宽限占的比例越小，所以长时间的平均速度还是卡在上限上。"""
    cap = _cap_per_min(s.module)
    if not cap:
        return ""
    burst = site.typing.burst_chars
    for t0, m0 in checks:
        if m - m0 > cap / 60.0 * max(0.0, t - t0) + burst:
            what = "按键" if s.module == "键盘" else "字"
            return (f"输入速度异常（{max(0.0, t - t0):.0f} 秒里多出 {m - m0} 个{what}），"
                    "像是粘贴或者程序填进来的，这次练习作废、不记成绩。请自己一个字一个字地打")
    return ""


def _add_check(checks: list, t: float, m: int) -> list:
    """记一个同步打点。离上一个不到 1 秒的不记；太多了丢掉中间旧的，起点 [0, 0] 一直留着。"""
    if t - checks[-1][0] >= 1:
        checks.append([round(t, 2), m])
    if len(checks) > MAX_CHECKS:
        checks = checks[:1] + checks[-(MAX_CHECKS - 1):]
    return checks


def _elapsed(s: TypingSession, now: datetime) -> float:
    return max(0.0, (now - s.started_at).total_seconds())


def _deadline(s: TypingSession) -> float:
    """限时练习最晚认到第几秒：时限 + 宽限。不限时的返回 0。"""
    return s.time_limit * 60 + site.typing.submit_grace_sec if s.time_limit else 0


def _void(db: Session, s: TypingSession, why: str) -> None:
    """判成作弊：作废这个会话（以后同步、交成绩都回这句话），提交后抛 400。"""
    s.void_reason = why[:200]
    db.commit()
    raise HTTPException(status_code=400, detail=why)


def _live_session(db: Session, session_id: str, me: Student | None) -> TypingSession:
    """取会话并锁住这一行（MySQL；SQLite 本来就整库串行）。不能用的直接抛错。"""
    s = db.scalar(select(TypingSession).where(TypingSession.id == session_id).with_for_update()) \
        if session_id else None
    if not s or clock.now() - s.created_at > SESSION_TTL:
        raise HTTPException(status_code=410, detail="这次练习已经失效（可能超过了 2 小时），请重新开始")
    if me and s.student_id is not None and s.student_id != me.id:
        raise HTTPException(status_code=403, detail="这次练习不是你的账号开始的，请重新开始")
    if s.used:
        raise HTTPException(status_code=409, detail="这次练习的成绩已经交过了，请重新开始")
    if s.void_reason:
        raise HTTPException(status_code=400, detail=s.void_reason)
    return s


@router.post("/sessions", response_model=TypingSessionOut, summary="开始一次计分练习（公开）")
def start_session(
    body: TypingSessionIn,
    request: Request,
    me: Student | None = Depends(get_optional_student),
    db: Session = Depends(get_db),
):
    """领文本、开始计时。学生平台和 exe 带令牌，班级姓名以账号为准；
    免登录页手填班级姓名，开了名单校验的要对得上名单（和原来交成绩时一样的规矩，只是提前到开始时）。"""
    _enabled()
    if body.module not in MODULES:
        raise HTTPException(status_code=400, detail=f"模块只能是 {'/'.join(MODULES)}")
    art = None
    if body.article_id and body.module in ("中文", "英文"):
        # 点名练某一篇（中文 2.38.0，英文 2.39.0）：难度以这一篇为准
        art = get_article(db, body.article_id, "chinese" if body.module == "中文" else "english")
        if art is None:
            raise HTTPException(status_code=404, detail="这篇文章老师已经停用了，换一篇或选「随机」")
        body.difficulty = art.difficulty
    if body.module != "键盘" and body.difficulty not in site.typing.difficulties:
        raise HTTPException(status_code=400, detail=f"难度只能是 {'/'.join(site.typing.difficulties)}")
    if body.time_limit and body.time_limit not in site.typing.time_limits:
        raise HTTPException(status_code=400, detail="没有这个限时档位，刷新一下页面再选")

    name, cls = body.student_name.strip(), body.student_class.strip()
    practice = body.module == "键盘"
    if practice and not me and not (name and cls):
        name, cls = "入门练习", "-"      # 打字入门不交给老师（2.25.4），不填班级姓名也能练
    if not me and name and cls and not practice:
        # 对得上名单就挂到那个账号上（令牌过期的 exe 也靠这个认领；2.23.1 起不再认学号，
        # 只报个学号就能把成绩挂到别人名下）。开了名单校验的，对不上就不让练
        me = _on_roster(db, cls, name)
        if not me and site.typing.require_roster:
            raise HTTPException(status_code=400, detail=_roster_tip(cls, name))
    if me:
        name, cls = me.name, me.student_class
    if not name or not cls:
        raise HTTPException(status_code=400, detail="请填写班级和姓名")

    # 按出口 IP 限（设备号是客户端自己报的，脚本随手换）；机房共用一个出口 IP，所以给得宽
    ip = throttle.ip_of(request)
    throttle.check(db, "typing_session", ip, site.typing.sessions_per_ip_per_minute, 60,
                   "这个网络里开始练习的次数太多了")
    who = throttle.device_of(request)
    units: list = []
    if body.module == "键盘":
        # 打字入门（2.25.3）：一课一课练指法，原文由服务端按课出；课名记在 difficulty 上
        text, units, body.difficulty = keyboard_lessons.build(body.lesson)
    else:
        n = site.typing.passage_per_minute
        throttle.check(db, "passage", who, n, 60, f"换文本太频繁了，同一台电脑每分钟最多换 {n} 次")
        mode = "chinese" if body.module == "中文" else "english"
        text = art.content if art is not None else build_passage(db, mode, body.difficulty)
        if not text:
            raise HTTPException(
                status_code=404,
                detail=f"启用的主题里，「{body.difficulty}」难度下还没有{body.module}文本，"
                "请老师在「题库 → 练习文本」添加文本或启用主题",
            )

    now = clock.now()
    db.execute(delete(TypingSession).where(TypingSession.created_at < now - SESSION_KEEP))
    s = TypingSession(
        id=secrets.token_urlsafe(32), student_id=me.id if me else None,
        student_name=name[:64], student_class=cls[:64], module=body.module,
        difficulty=body.difficulty, target=text, time_limit=body.time_limit,
        article=art.title if art is not None else "",
        created_at=now, started_at=now, progress="", checks=json.dumps([[0.0, 0]]),
    )
    db.add(s)
    throttle.hit(db, "typing_session", ip)
    if body.module != "键盘":
        throttle.hit(db, "passage", who)
    db.commit()
    return TypingSessionOut(session_id=s.id, text=text, time_limit=s.time_limit,
                            sync_interval_sec=SYNC_INTERVAL, units=units,
                            lesson=body.difficulty if body.module == "键盘" else "",
                            difficulty=body.difficulty, article=s.article)


@router.get("/keyboard-lessons", summary="打字入门有哪几课（公开）")
def keyboard_lesson_list():
    _enabled()
    return keyboard_lessons.listing()


@router.post("/sessions/progress", summary="练习中同步输入内容（公开）")
def session_progress(
    body: TypingProgressIn,
    me: Student | None = Depends(get_optional_student),
    db: Session = Depends(get_db),
):
    """客户端每 1.5 秒同步一次。回 200 就接着练；回 4xx 说明这次练习不能用了（作废 / 过期 / 交过了），
    客户端停下来把 detail 告诉学生。网络错误、5xx、429 客户端不用管，下次再同步。"""
    _enabled()
    s = _live_session(db, body.session_id, me)
    if s.finished_at:
        return {"ok": True}
    now = clock.now()
    t = _elapsed(s, now)
    if s.time_limit and t > _deadline(s):
        return {"ok": False, "late": True}     # 到点了，内容停在到点前最后一次同步上
    if s.last_progress_at and (now - s.last_progress_at).total_seconds() < 0.5:
        return {"ok": True}
    answer = body.answer if s.module == "键盘" else body.answer[:len(s.target)]
    if answer == s.progress:
        return {"ok": True}
    checks = _checks(s)
    if not s.time_limit and len(checks) == 1 and checks[0][1] == 0 and answer:
        # 不限时（exe）：从开始敲才算时间，看文本的时间不算
        s.started_at = max(s.created_at, now - timedelta(seconds=FIRST_SYNC_ALLOWANCE))
        t = _elapsed(s, now)
    typed, correct = _score(s.module, s.target, answer)
    m = _high_water(checks, _measure(s.module, typed, correct))
    why = "" if s.module == "键盘" else _too_fast(s, checks, t, m)   # 打字入门只是练习，不查
    if why:
        _void(db, s, why)
    s.progress = answer
    s.checks = json.dumps(_add_check(checks, t, m))
    s.last_progress_at = now
    db.commit()
    return {"ok": True}


@router.post("/records", response_model=TypingResultOut, summary="学生交成绩（公开）")
def submit_record(
    body: TypingRecordIn,
    request: Request,
    me: Student | None = Depends(get_optional_student),
    db: Session = Depends(get_db),
):
    """只认会话：班级姓名、模块难度、原文、用时都是开练时服务端记下的，请求里带什么都不算数。"""
    _enabled()
    if not body.session_id.strip():
        raise HTTPException(status_code=400, detail=OLD_CLIENT)
    s = _live_session(db, body.session_id.strip(), me)
    # 打字入门（2.25.4）：只给学生自己看结果，不交给老师 —— 不入库、不限交的次数、不查快慢，随时再练
    practice = s.module == "键盘"

    if not s.finished_at:
        # 第一次交：核对、算好用时，把「交的是什么、到第几秒」定下来存住。
        # 下面被「每分钟只能交一次」挡回来的，客户端倒数完再交，直接用存住的这份
        now = clock.now()
        t = _elapsed(s, now)
        answer = body.answer
        if s.time_limit and t > _deadline(s):
            # 到点后很久才交上来（断网之类）：只认到点前最后一次同步上来的内容
            answer, t = s.progress or "", float(_deadline(s))
        if s.module != "键盘":
            answer = answer[:len(s.target)]
        typed, correct = _score(s.module, s.target, answer)
        checks = _checks(s)
        why = "" if practice else _too_fast(s, checks, t, _high_water(checks, _measure(s.module, typed, correct)))
        if why:
            _void(db, s, why)
        attempt = SimpleNamespace(
            module=s.module, typed_chars=typed, correct_chars=correct, duration=t,
            target_chars=len(s.target), time_limit=s.time_limit, keystrokes=body.keystrokes)
        why = _not_done(attempt)
        if why:
            raise HTTPException(status_code=400, detail=why)   # 没打完：会话留着，可以接着练
        why = "" if practice else _cheated(attempt)
        if why:
            _void(db, s, why)
        s.progress = answer
        s.finished_at = s.started_at + timedelta(seconds=t)
        db.commit()

    # 放在最后判：前面几条不过的根本没交上，不该占这一分钟的名额
    who = throttle.device_of(request)
    gap = 0 if practice else site.typing.submit_interval_sec
    throttle.check(db, "submit", who, 1, gap,
                   f"交得太快了，同一台电脑每 {gap} 秒只能交一次成绩" if gap != 60
                   else "交得太快了，同一台电脑每分钟只能交一次成绩")

    typed, correct = _score(s.module, s.target, s.progress or "")
    secs = max(1, round((s.finished_at - s.started_at).total_seconds()))
    accuracy = round(correct / typed * 100) if typed else 0
    # 键盘模块统计的是按键次数，算"字/分"没有意义，统一记 0
    speed = 0 if s.module == "键盘" else round(correct / (secs / 60))
    stars = _stars(accuracy, speed, s.difficulty)
    floor = site.typing.min_accuracy
    counted = not (floor and accuracy < floor)

    # 一个会话只能交一次：两个请求同时到，只有一个能把 used 从 0 改成 1
    took = db.execute(update(TypingSession)
                      .where(TypingSession.id == s.id, TypingSession.used.is_(False))
                      .values(used=True))
    if took.rowcount != 1:
        db.rollback()
        raise HTTPException(status_code=409, detail="这次练习的成绩已经交过了，请重新开始")
    if practice:
        db.commit()
        return TypingResultOut(module=s.module, speed=0, accuracy=accuracy, duration=secs, stars=stars,
                               difficulty=s.difficulty, counted=False, practice=True,
                               note="打字入门是自己练习，结果只给你自己看，不交给老师，可以马上再练一遍")
    if not counted:
        # 正确率太低（2.25.2）：这次练习作数（会话用掉了），但成绩不入库 —— 老师的成绩页、打字学情、
        # 全校排名、学生首页都看不到它；速度乱敲出来的不算数，记作无效
        throttle.hit(db, "submit", who)
        db.commit()
        return TypingResultOut(
            module=s.module, speed=0, accuracy=accuracy, duration=secs, stars=0,
            difficulty=s.difficulty, counted=False,
            note=f"正确率 {accuracy}% 低于 {floor}%，这次不计成绩，速度无效。看准了再打，正确率比速度要紧",
        )
    rec = TypingRecord(
        student_id=s.student_id,
        student_name=s.student_name.strip()[:64],
        student_class=s.student_class.strip()[:64],
        module=s.module,
        difficulty=s.difficulty,
        article=s.article or "",
        speed=speed,
        accuracy=accuracy,
        duration=secs,
        typed_chars=typed,
        stars=stars,
    )
    db.add(rec)
    throttle.hit(db, "submit", who)
    db.commit()

    return TypingResultOut(
        module=s.module, speed=speed, accuracy=accuracy,
        duration=secs, stars=stars, difficulty=s.difficulty,
        history=my_history(db, rec),
        **school_rank(db, rec),
    )


HISTORY_MAX = 30


def my_history(db: Session, rec: TypingRecord) -> list[dict]:
    """这个学生「同模块 + 同难度」最近 HISTORY_MAX 次成绩（含这次），按时间先后，给成绩卡画历次速度折线（2.37.4）。

    认人和 school_rank 一样：挂了账号的按账号，再并上同班级姓名没挂账号的老记录；没挂账号的按班级 + 姓名。
    """
    same_cn = (TypingRecord.student_class == rec.student_class) & (TypingRecord.student_name == rec.student_name)
    if rec.student_id is not None:
        who = (TypingRecord.student_id == rec.student_id) | (TypingRecord.student_id.is_(None) & same_cn)
    else:
        who = same_cn
    rows = db.execute(
        select(TypingRecord.created_at, TypingRecord.speed)
        .where(TypingRecord.module == rec.module, TypingRecord.difficulty == rec.difficulty, who)
        .order_by(TypingRecord.created_at.desc(), TypingRecord.id.desc())
        .limit(HISTORY_MAX)
    ).all()
    return [{"at": at.isoformat(timespec="minutes"), "speed": sp} for at, sp in reversed(rows)]


def school_rank(db: Session, rec: TypingRecord) -> dict:
    """这次速度在「同模块 + 同难度」里排全校第几（2.17.2）。

    **排行榜上一个学生只算他最好的那一次**：有人练了 20 遍，也只占一个名次，
    名次不会超过总人数。只是排名时这样算 —— 每一次练习照样原样入库，
    成绩页、学情分析看到的还是全部记录。

    一个学生怎么认：挂了账号的按账号（改名、转班也是同一个人）；
    没挂账号的（免登录页校外来的）按「班级 + 姓名」。同一个班级姓名既有
    挂账号的、又有没挂上的老记录时，算到账号那个人头上，不拆成两个人。

    名次 = 最好成绩比**这次速度**快的人数 + 1（一样快的并列）；自己算在总人数里，
    只是不和自己比。顺带给出自己的最好成绩和那个成绩的名次。
    键盘模块没有速度，不排。
    """
    if rec.module == "键盘":
        return {}
    rows = db.execute(
        select(TypingRecord.student_id, TypingRecord.student_class, TypingRecord.student_name,
               func.max(TypingRecord.speed))
        .where(TypingRecord.module == rec.module, TypingRecord.difficulty == rec.difficulty)
        .group_by(TypingRecord.student_id, TypingRecord.student_class, TypingRecord.student_name)
    ).all()
    # 班级姓名 -> 账号：没挂账号的老记录据此并到账号上
    owner = {(c, n): sid for sid, c, n, _ in rows if sid is not None}
    best: dict = {}
    for sid, cls, name, top in rows:
        if sid is None:
            sid = owner.get((cls, name))
        key = ("id", sid) if sid is not None else ("cn", cls, name)
        best[key] = max(best.get(key, 0), top or 0)

    me = rec.student_id if rec.student_id is not None else owner.get((rec.student_class, rec.student_name))
    my_key = ("id", me) if me is not None else ("cn", rec.student_class, rec.student_name)
    my_best = best.get(my_key, rec.speed)
    others = [v for k, v in best.items() if k != my_key]
    return {
        "rank": sum(1 for v in others if v > rec.speed) + 1,
        "rank_total": len(others) + 1,
        "best_speed": my_best,
        "best_rank": sum(1 for v in others if v > my_best) + 1,
    }


# ---------------------------------------------------------------- 教师端（要登录）
class RecordFilter:
    """成绩页的筛选条件。分页查询、导出、按条件删除用的是同一份，删掉的正是看到的。"""

    def __init__(
        self,
        student_class: str = "",
        module: str = "",
        difficulty: str = "",
        keyword: str = Query("", max_length=64),
        date_from: date | None = None,
        date_to: date | None = None,
    ):
        self.student_class, self.module, self.difficulty = student_class, module, difficulty
        self.keyword = keyword.strip()
        self.date_from, self.date_to = date_from, date_to

    def apply(self, stmt):
        if self.student_class:
            stmt = stmt.where(TypingRecord.student_class == self.student_class)
        if self.module:
            stmt = stmt.where(TypingRecord.module == self.module)
        if self.difficulty:
            stmt = stmt.where(TypingRecord.difficulty == self.difficulty)
        if self.keyword:
            stmt = stmt.where(TypingRecord.student_name.like(f"%{self.keyword}%"))
        if self.date_from:
            stmt = stmt.where(TypingRecord.created_at >= datetime.combine(self.date_from, time.min))
        if self.date_to:
            stmt = stmt.where(TypingRecord.created_at < datetime.combine(self.date_to + timedelta(days=1), time.min))
        return stmt

    @property
    def empty(self) -> bool:
        return not any((self.student_class, self.module, self.difficulty, self.keyword,
                        self.date_from, self.date_to))


SORTS = {
    "speed": TypingRecord.speed, "accuracy": TypingRecord.accuracy, "duration": TypingRecord.duration,
    "stars": TypingRecord.stars, "time": TypingRecord.created_at, "name": TypingRecord.student_name,
    "class": TypingRecord.student_class,
}


@router.get("/records/search", response_model=TypingRecordPage, summary="成绩：筛选 + 排序 + 分页")
def search_records(
    f: RecordFilter = Depends(),
    sort: str = Query("time", pattern="^(" + "|".join(SORTS) + ")$"),
    order: str = Query("desc", pattern="^(asc|desc)$"),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    total = db.scalar(f.apply(select(func.count()).select_from(TypingRecord))) or 0
    col = SORTS[sort]
    stmt = f.apply(select(TypingRecord)).order_by(
        col.desc() if order == "desc" else col.asc(), TypingRecord.id.desc())
    items = db.scalars(stmt.offset((page - 1) * page_size).limit(page_size)).all()
    return TypingRecordPage(total=total, items=list(items))


@router.post("/records/delete", summary="批量删除勾选的成绩（需要删除权）")
def delete_records(
    body: IdsIn,
    me: User = Depends(require_delete_permission),
    db: Session = Depends(get_db),
):
    ids = list(dict.fromkeys(body.ids))
    if not ids:
        raise HTTPException(status_code=400, detail="没有勾选任何成绩")
    _trash_records(db, me, ids)
    n = recycle.delete_ids(db, TypingRecord, ids)
    db.commit()
    return {"deleted": n}


def _trash_records(db: Session, me: User, ids: list[int], f: "RecordFilter | None" = None) -> None:
    """打字成绩进回收站。标题里写上是哪个班、什么条件，回收站里一眼认得出。"""
    where = []
    if f is not None:
        where = [x for x in (f.student_class, f.module, f.difficulty,
                             f.keyword and f"姓名含「{f.keyword}」") if x]
        if f.date_from or f.date_to:
            where.append(f"{f.date_from or '…'} 至 {f.date_to or '…'}")
    first = db.get(TypingRecord, ids[0]) if len(ids) == 1 else None
    title = (f"{first.student_name}（{first.student_class}）的 {first.module} 打字成绩"
             if first else f"{len(ids)} 条打字成绩")
    recycle.trash(db, me, "typing_record", title, TypingRecord, ids,
                  detail="筛选：" + "，".join(where) if where else "")


@router.get("/analysis", summary="打字学情分析（可视化页用）")
def analysis(
    module: str = Query("", pattern="^(|中文|英文|键盘)$"),
    days: int = Query(30, ge=0, le=3650),
    classes: list[str] = Query([]),
    students: list[str] = Query([]),
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """module：只看一个模块（速度只在中文 / 英文里比）；days：最近几天，0 = 全部；
    classes：只看这几个班；students：几个学生对比（「班级|姓名」）。都不给就是全体。"""
    stmt = select(TypingRecord)
    if module:
        stmt = stmt.where(TypingRecord.module == module)
    today = clock.today()
    if days:
        stmt = stmt.where(TypingRecord.created_at >= datetime.combine(today - timedelta(days=days - 1), time.min))
    everyone = list(db.scalars(stmt))

    want_students = {s for s in students if s.strip()}
    want_classes = {c.strip() for c in classes if c.strip()}
    if want_students:
        rows, scope = [r for r in everyone if typing_analysis.key_of(r) in want_students], {"kind": "students"}
    elif want_classes:
        rows = [r for r in everyone if (r.student_class or "未填班级") in want_classes]
        scope = {"kind": "classes", "classes": sorted(want_classes)}
    else:
        rows, scope = everyone, {"kind": "all"}

    roster = dict(db.execute(
        select(Student.student_class, func.count()).where(Student.is_active.is_(True))
        .group_by(Student.student_class)).all())
    result = typing_analysis.analyze(rows, module, scope, roster, today, days)

    by_key: dict = {}
    for r in everyone:
        k = typing_analysis.key_of(r)
        o = by_key.setdefault(k, {"key": k, "name": r.student_name,
                                  "class": r.student_class or "未填班级", "count": 0})
        o["count"] += 1
    result["options"] = {
        "classes": sorted({r.student_class or "未填班级" for r in everyone}),
        "students": sorted(by_key.values(), key=lambda o: (o["class"], o["name"])),
    }
    result["days"] = days
    result["updated_at"] = clock.now().isoformat(sep=" ", timespec="seconds")
    return result


@router.get("/records", response_model=list[TypingRecordOut], summary="成绩列表")
def list_records(
    student_class: str | None = None,
    module: str | None = None,
    keyword: str | None = None,
    order: str = Query("speed", pattern="^(speed|accuracy|time)$"),
    limit: int = Query(200, ge=1, le=2000),
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    stmt = select(TypingRecord)
    if student_class:
        stmt = stmt.where(TypingRecord.student_class == student_class)
    if module:
        stmt = stmt.where(TypingRecord.module == module)
    if keyword:
        stmt = stmt.where(TypingRecord.student_name.like(f"%{keyword}%"))

    if order == "accuracy":
        stmt = stmt.order_by(TypingRecord.accuracy.desc(), TypingRecord.speed.desc())
    elif order == "time":
        stmt = stmt.order_by(TypingRecord.created_at.desc())
    else:
        stmt = stmt.order_by(TypingRecord.speed.desc(), TypingRecord.accuracy.desc())

    return list(db.scalars(stmt.limit(limit)))


@router.get("/stats", response_model=TypingStatsOut, summary="学情统计")
def stats(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    total = db.scalar(select(func.count()).select_from(TypingRecord)) or 0
    if not total:
        return TypingStatsOut(total=0)

    avg_acc = db.scalar(select(func.avg(TypingRecord.accuracy))) or 0
    avg_dur = db.scalar(select(func.avg(TypingRecord.duration))) or 0
    # 键盘模块速度恒为 0，算平均速度时要排除，否则会把均值拉低
    avg_spd = db.scalar(
        select(func.avg(TypingRecord.speed)).where(TypingRecord.speed > 0)
    ) or 0

    students = db.scalar(
        select(func.count()).select_from(
            select(TypingRecord.student_class, TypingRecord.student_name)
            .distinct()
            .subquery()
        )
    ) or 0

    by_module = dict(
        db.execute(
            select(TypingRecord.module, func.count()).group_by(TypingRecord.module)
        ).all()
    )

    # 正确率分布，和原页面一样分四档
    buckets = {"≥90": 0, "80-89": 0, "70-79": 0, "<70": 0}
    for (acc,) in db.execute(select(TypingRecord.accuracy)).all():
        key = "≥90" if acc >= 90 else "80-89" if acc >= 80 else "70-79" if acc >= 70 else "<70"
        buckets[key] += 1

    by_class = [
        {
            "student_class": row[0],
            "count": row[1],
            "avg_accuracy": round(row[2] or 0),
            "avg_speed": round(row[3] or 0),
        }
        for row in db.execute(
            select(
                TypingRecord.student_class,
                func.count(),
                func.avg(TypingRecord.accuracy),
                func.avg(TypingRecord.speed),
            )
            .group_by(TypingRecord.student_class)
            .order_by(func.avg(TypingRecord.accuracy).desc())
        ).all()
    ]

    return TypingStatsOut(
        total=total,
        students=students,
        avg_accuracy=round(avg_acc),
        avg_speed=round(avg_spd),
        avg_duration=round(avg_dur),
        by_module=by_module,
        accuracy_buckets=buckets,
        by_class=by_class,
    )


@router.get("/classes", response_model=list[str], summary="出现过的班级，供筛选下拉")
def classes(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        select(TypingRecord.student_class).distinct().order_by(TypingRecord.student_class)
    ).all()
    return [r[0] for r in rows]


@router.get("/export.xlsx", summary="导出成绩 Excel")
def export_xlsx(
    f: RecordFilter = Depends(),
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """导出的是成绩页上**当前筛选**出来的那些（没筛就是全部）。"""
    rows = db.scalars(f.apply(select(TypingRecord)).order_by(TypingRecord.created_at.desc())).all()

    wb = Workbook()
    ws = wb.active
    ws.title = "打字成绩"
    ws.append(["姓名", "班级", "模块", "难度", "篇目", "速度(字/分)", "正确率%", "用时(秒)", "敲字数", "星级", "时间"])
    for r in rows:
        ws.append([
            r.student_name, r.student_class, r.module, r.difficulty, r.article or "",
            r.speed or "", r.accuracy, r.duration, r.typed_chars, r.stars,
            r.created_at.strftime("%Y-%m-%d %H:%M:%S") if r.created_at else "",
        ])
    for col, w in zip("ABCDEFGHIJK", [12, 14, 8, 8, 18, 12, 9, 10, 9, 7, 20]):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = "A2"

    buf = io.BytesIO()
    wb.save(buf)
    name = quote("打字训练成绩.xlsx")
    return Response(
        content=buf.getvalue(),
        media_type=XLSX_MIME,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{name}"},
    )


@router.delete("/records/{record_id}", summary="删除一条成绩（需要删除权）")
def delete_record(
    record_id: int,
    me: User = Depends(require_delete_permission),
    db: Session = Depends(get_db),
):
    rec = db.get(TypingRecord, record_id)
    if not rec:
        raise HTTPException(status_code=404, detail="记录不存在")
    _trash_records(db, me, [rec.id])
    db.delete(rec)
    db.commit()
    return {"ok": True}


@router.delete("/records", summary="按筛选条件删除成绩，不带条件就是清空（需要删除权）")
def clear_records(
    f: RecordFilter = Depends(),
    me: User = Depends(require_delete_permission),
    db: Session = Depends(get_db),
):
    """条件和成绩页的筛选一样 —— 页面上「删除筛选出的 N 条」删掉的正是看到的那 N 条。

    **先把 id 查出来再按 id 删。** 原来写的是一条
    `DELETE FROM typing_records WHERE id IN (SELECT id FROM typing_records WHERE …)`，
    SQLite 认、MySQL 不认（错误 1093：不能在子查询里读正在删的表），
    于是正式服务器上一点「删除筛选出的全部」就 500，管理员和老师都一样。
    """
    ids = list(db.scalars(f.apply(select(TypingRecord.id))))
    if ids:
        _trash_records(db, me, ids, f)
    n = recycle.delete_ids(db, TypingRecord, ids)
    db.commit()
    return {"ok": True, "deleted": n}


# ---------------------------------------------------------------- 文本库管理（要登录）
@router.get("/texts", response_model=list[TypingTextOut], summary="文本列表")
def list_texts(
    mode: str | None = None,
    difficulty: str | None = None,
    keyword: str | None = None,
    theme_id: int | None = None,
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    stmt = select(TypingText)
    if theme_id:
        stmt = stmt.where(_in_theme(db, theme_id))
    if mode:
        stmt = stmt.where(TypingText.mode == mode)
    if difficulty:
        stmt = stmt.where(TypingText.difficulty == difficulty)
    if keyword:
        stmt = stmt.where(TypingText.content.like(f"%{keyword}%"))
    return list(db.scalars(stmt.order_by(TypingText.id.desc()).limit(500)))


@router.get("/texts/stats", summary="每种模式各难度有多少段")
def text_stats(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        select(TypingText.mode, TypingText.difficulty, func.count())
        .where(TypingText.is_active.is_(True))
        .group_by(TypingText.mode, TypingText.difficulty)
    ).all()
    out: dict[str, dict[str, int]] = {"english": {}, "chinese": {}}
    for mode, diff, n in rows:
        out.setdefault(mode, {})[diff] = n
    return out


@router.post("/texts", response_model=TypingTextOut, summary="新增一段文本")
def create_text(
    body: TypingTextIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    content = body.content.strip()
    if len(content) < 5:
        raise HTTPException(status_code=400, detail="文本太短，至少 5 个字符")

    h = text_hash(content)
    if db.scalar(select(TypingText).where(TypingText.content_hash == h)):
        raise HTTPException(status_code=409, detail="这段文本已经在库里了")

    row = TypingText(
        mode=body.mode,
        difficulty=body.difficulty,
        content=content,
        content_hash=h,
        source="自定义",
        created_by=user.id,
        theme_id=_theme_or_default(db, body.theme_id),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.put("/texts/{text_id}", response_model=TypingTextOut, summary="改一段文本")
def update_text(
    text_id: int,
    body: TypingTextUpdate,
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    row = db.get(TypingText, text_id)
    if not row:
        raise HTTPException(status_code=404, detail="文本不存在")

    data = body.model_dump(exclude_unset=True)
    if "content" in data:
        content = data["content"].strip()
        if len(content) < 5:
            raise HTTPException(status_code=400, detail="文本太短，至少 5 个字符")
        h = text_hash(content)
        other = db.scalar(
            select(TypingText).where(TypingText.content_hash == h, TypingText.id != text_id)
        )
        if other:
            raise HTTPException(status_code=409, detail="改成的内容和库里另一段重复了")
        row.content = content
        row.content_hash = h
        data.pop("content")
    if "theme_id" in data:
        data["theme_id"] = _theme_or_default(db, data["theme_id"])

    for k, v in data.items():
        setattr(row, k, v)
    db.commit()
    db.refresh(row)
    return row


@router.delete("/texts/{text_id}", summary="删一段文本")
def delete_text(
    text_id: int, me: User = Depends(require_delete_permission), db: Session = Depends(get_db)
):
    row = db.get(TypingText, text_id)
    if not row:
        raise HTTPException(status_code=404, detail="文本不存在")
    recycle.trash(db, me, "typing_text", f"练习文本：{(row.content or '')[:40]}", TypingText, [row.id])
    db.delete(row)
    db.commit()
    return {"ok": True}


@router.post("/texts/bulk", summary="批量操作选中的文本（删除／启用／停用）")
def bulk_texts(
    body: TypingTextBulkIn,
    me: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """界面上勾一批再一次性处理，省得一条条点。

    action=delete 删除，enable/disable 改启用状态。
    id 是前端勾出来的，不存在的直接忽略，不报错 —— 多半是别人已经删了。
    """
    ids = list(dict.fromkeys(body.ids))  # 去重且保持顺序
    if not ids:
        raise HTTPException(status_code=400, detail="没有选中任何文本")
    if len(ids) > 2000:
        raise HTTPException(status_code=400, detail="一次最多处理 2000 段")

    # 启停谁都能做，删除要权限 —— 在这里判而不是挂依赖，
    # 因为同一个接口三种动作，权限要求不一样
    if body.action == "delete" and me.role != "admin" and not me.can_delete:
        raise HTTPException(
            status_code=403,
            detail="你还没有删除权限。练习文本是全校共用的，"
            "需要请管理员在「账号」页面给你开通「删除权」后再操作。",
        )

    if body.action == "theme":
        tid = _theme_or_default(db, body.theme_id)
    rows = db.scalars(select(TypingText).where(TypingText.id.in_(ids))).all()
    if body.action == "theme":
        for r in rows:
            r.theme_id = tid
    elif body.action == "delete":
        if rows:
            recycle.trash(db, me, "typing_text", f"{len(rows)} 段练习文本", TypingText,
                          [r.id for r in rows], detail=(rows[0].content or "")[:40])
        for r in rows:
            db.delete(r)
    else:
        want = body.action == "enable"
        for r in rows:
            r.is_active = want
    db.commit()
    return {"action": body.action, "affected": len(rows), "requested": len(ids)}


@router.post("/texts/import", summary="上传 txt 批量导入")
async def import_texts(
    mode: str = Query(..., pattern="^(english|chinese)$"),
    difficulty: str = Query(...),
    split: str = Query("line", pattern="^(line|blank)$"),
    theme_id: int | None = Query(None, description="归到哪个主题，不给就是「信息生活」"),
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """split=line 一行一段（默认）；split=blank 空行分段。重复的自动跳过。"""
    if not (file.filename or "").lower().endswith(".txt"):
        raise HTTPException(status_code=400, detail="只支持 .txt 文件")

    raw = await file.read()
    if len(raw) > 2 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="文件不能超过 2 MB")

    try:
        chunks = parse_txt(raw, split)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    if not chunks:
        raise HTTPException(status_code=400, detail="这个文件里没读到内容")

    tid = _theme_or_default(db, theme_id)
    res = add_texts(db, mode, difficulty, chunks, source="导入", created_by=user.id, theme_id=tid)
    res["total"] = len(chunks)
    return res


# ---------------------------------------------------------------- 主题（2.15.0，要登录）
def _theme_or_default(db: Session, theme_id: int | None) -> int:
    """给了主题就核对一下它在不在，没给就归内置的「信息生活」。"""
    if theme_id:
        if not db.get(TypingTheme, theme_id):
            raise HTTPException(status_code=400, detail="这个主题不存在（可能刚被删了），刷新一下再选")
        return theme_id
    return default_theme_id(db) or ensure_default_theme(db)


def _in_theme(db: Session, theme_id: int):
    """属于这个主题的文本。theme_id 为空的文本算内置主题的。"""
    if theme_id == default_theme_id(db):
        return (TypingText.theme_id == theme_id) | TypingText.theme_id.is_(None)
    return TypingText.theme_id == theme_id


def _theme_out(db: Session, row: TypingTheme) -> TypingThemeOut:
    default = default_theme_id(db)
    stmt = (select(TypingText.mode, TypingText.difficulty, func.count())
            .where(TypingText.is_active.is_(True), _in_theme(db, row.id))
            .group_by(TypingText.mode, TypingText.difficulty))
    counts: dict = {}
    total = 0
    for mode, diff, n in db.execute(stmt).all():
        counts.setdefault(mode, {})[diff] = n
        total += n
    out = TypingThemeOut.model_validate(row)
    out.counts, out.total = counts, total
    out.is_builtin = row.is_builtin or row.id == default
    return out


def _keep_one_enabled(db: Session) -> None:
    if not db.scalar(select(TypingTheme.id).where(TypingTheme.is_enabled.is_(True)).limit(1)):
        raise HTTPException(status_code=400,
                            detail="至少要保留一个启用的主题，不然学生取不到练习文本")


@router.get("/themes", response_model=list[TypingThemeOut], summary="主题列表（带各难度文本数）")
def list_themes(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_default_theme(db)
    rows = db.scalars(select(TypingTheme).order_by(TypingTheme.sort_order, TypingTheme.id))
    return [_theme_out(db, r) for r in rows]


@router.post("/themes", response_model=TypingThemeOut, summary="新增主题")
def create_theme(body: TypingThemeIn, _: User = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="主题名不能为空")
    if db.scalar(select(TypingTheme.id).where(TypingTheme.name == name)):
        raise HTTPException(status_code=409, detail=f"已经有「{name}」这个主题了")
    last = db.scalar(select(func.max(TypingTheme.sort_order))) or 0
    row = TypingTheme(name=name, is_enabled=True, sort_order=last + 1, is_builtin=False)
    db.add(row)
    db.commit()
    db.refresh(row)
    return _theme_out(db, row)


@router.put("/themes/{theme_id}", response_model=TypingThemeOut, summary="改主题：名称、启用、排序")
def update_theme(theme_id: int, body: TypingThemeUpdate, _: User = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    row = db.get(TypingTheme, theme_id)
    if not row:
        raise HTTPException(status_code=404, detail="主题不存在")
    data = body.model_dump(exclude_unset=True)
    if "name" in data and data["name"] is not None:
        name = data["name"].strip()
        if not name:
            raise HTTPException(status_code=400, detail="主题名不能为空")
        if db.scalar(select(TypingTheme.id).where(TypingTheme.name == name, TypingTheme.id != theme_id)):
            raise HTTPException(status_code=409, detail=f"已经有「{name}」这个主题了")
        row.name = name
    if data.get("is_enabled") is not None:
        row.is_enabled = data["is_enabled"]
    if data.get("sort_order") is not None:
        row.sort_order = data["sort_order"]
    db.flush()
    _keep_one_enabled(db)
    db.commit()
    db.refresh(row)
    return _theme_out(db, row)


@router.delete("/themes/{theme_id}", summary="删除主题（文本归回「信息生活」；需要删除权）")
def delete_theme(theme_id: int, me: User = Depends(require_delete_permission),
                 db: Session = Depends(get_db)):
    """主题删了，它下面的文本**不删**，归回内置的「信息生活」（停用的照样停用）。
    进回收站：还原主题时，这些文本会接回原来的主题。"""
    row = db.get(TypingTheme, theme_id)
    if not row:
        raise HTTPException(status_code=404, detail="主题不存在")
    default = default_theme_id(db)
    if row.is_builtin or row.id == default:
        raise HTTPException(status_code=400, detail="内置主题「信息生活」不能删除")
    moved = db.scalar(select(func.count()).select_from(TypingText).where(TypingText.theme_id == row.id))
    recycle.trash(db, me, "typing_theme", f"打字主题：{row.name}", TypingTheme, [row.id],
                  detail=f"{moved} 段文本归回「信息生活」")
    # 置空 = 算内置主题；不直接改成内置主题的 id，回收站还原时才接得回去（只接还是空的那些）
    db.execute(update(TypingText).where(TypingText.theme_id == row.id).values(theme_id=None))
    db.delete(row)
    db.flush()
    if not db.scalar(select(TypingTheme.id).where(TypingTheme.is_enabled.is_(True)).limit(1)) and default:
        db.get(TypingTheme, default).is_enabled = True     # 删的是唯一启用的那个：把内置的打开
    db.commit()
    return {"ok": True, "moved": moved}