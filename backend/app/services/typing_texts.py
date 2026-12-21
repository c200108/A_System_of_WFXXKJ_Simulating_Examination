"""打字练习文本库。

文本原来写死在 config.yaml 里，现在挪进数据库：老师能在界面上增删改、
也能上传 txt 批量导入。config.yaml 里那份退化成「首次建库时的初始值」，
和知识范围、题型是同一个套路。

## 主题（2.15.0）

每段文本属于一个主题（信息生活、……）。学生取文本时**先在启用的主题里等概率随机挑一个，
再只在这个主题里抽几段拼成一篇**，绝不跨主题拼 —— 一篇读下来讲的是同一件事。
每次请求各自随机（不用固定种子），一个机房六十台同时取也是各取各的。
theme_id 为空的文本当内置的「信息生活」算。
"""

import hashlib
import json
import random
import re
from pathlib import Path

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..models import AppMeta, TypingText, TypingTheme
from ..siteconfig import site

# txt 批量导入：一行一段；空行分隔的多行会被拼成一段（方便贴长文）
_BLANK_LINES = re.compile(r"\n\s*\n+")

DEFAULT_THEME = "信息生活"
# 每次请求独立随机：用系统熵，不受谁在别处 random.seed() 影响
_rng = random.SystemRandom()


def default_theme_id(db: Session) -> int | None:
    """内置主题「信息生活」的 id；还没建（新库还没跑 seed）返回 None。"""
    return db.scalar(
        select(TypingTheme.id).where(TypingTheme.is_builtin.is_(True)).order_by(TypingTheme.id).limit(1)
    )


def ensure_default_theme(db: Session) -> int:
    """确保有内置主题「信息生活」，没归主题的文本归它。返回它的 id。迁移也做同样的事，
    这里是给 create_all 建出来的库（测试、全新部署）兜底的。"""
    tid = default_theme_id(db)
    if tid is None:
        row = db.scalar(select(TypingTheme).where(TypingTheme.name == DEFAULT_THEME))
        if row is None:
            row = TypingTheme(name=DEFAULT_THEME, is_enabled=True, sort_order=0, is_builtin=True)
            db.add(row)
        row.is_builtin = True
        db.flush()
        tid = row.id
    db.execute(update(TypingText).where(TypingText.theme_id.is_(None)).values(theme_id=tid))
    db.commit()
    return tid


def text_hash(content: str) -> str:
    """按去掉所有空白后的内容查重，避免同一段文字因为多个空格被重复导入。"""
    return hashlib.sha256(re.sub(r"\s+", "", content).encode("utf-8")).hexdigest()


def seed_from_config(db: Session) -> int:
    """把 config.yaml 里的内置文本灌进空库。已有数据就跳过，不覆盖老师的修改。"""
    if db.scalar(select(TypingText.id).limit(1)):
        return 0

    tid = ensure_default_theme(db)
    added = 0
    for mode, lib in (("english", site.typing.english), ("chinese", site.typing.chinese)):
        for difficulty, items in (lib or {}).items():
            for content in items:
                content = content.strip()
                if not content:
                    continue
                db.add(
                    TypingText(
                        mode=mode,
                        difficulty=difficulty,
                        content=content,
                        content_hash=text_hash(content),
                        source="内置",
                        theme_id=tid,
                    )
                )
                added += 1
    db.commit()
    return added


def parse_txt(raw: bytes, split: str = "line") -> list[str]:
    """解析上传的 txt。

    split="line"  一行一段（默认）。空行直接忽略。
    split="blank" 空行分段，段内换行折成空格 —— 贴整篇文章时用。

    刻意做成显式参数而不是自动判断：老师的文件里多一个空行是常事，
    靠"有没有空行"猜分段方式，会莫名其妙把几十行并成一大段。
    """
    for encoding in ("utf-8-sig", "utf-8", "gbk", "gb18030"):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ValueError("这个文件的编码认不出来，请另存为 UTF-8 或 GBK 再传")

    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return []

    if split == "blank":
        chunks = [re.sub(r"\s*\n\s*", " ", c).strip() for c in _BLANK_LINES.split(text)]
    else:
        chunks = [line.strip() for line in text.split("\n")]

    return [c for c in chunks if c]


def add_texts(
    db: Session,
    mode: str,
    difficulty: str,
    contents: list[str],
    source: str = "自定义",
    created_by: int | None = None,
    theme_id: int | None = None,
) -> dict:
    """批量入库，按内容哈希去重（库内已有的、以及本次文件内重复的都跳过）。"""
    existing = {h for (h,) in db.execute(select(TypingText.content_hash)).all()}
    seen: set[str] = set()
    added = 0
    skipped = 0
    too_short = 0

    for content in contents:
        content = content.strip()
        if len(content) < 5:  # 太短的练不出东西，多半是误传的空行或标题
            too_short += 1
            continue
        h = text_hash(content)
        if h in existing or h in seen:
            skipped += 1
            continue
        seen.add(h)
        db.add(
            TypingText(
                mode=mode,
                difficulty=difficulty,
                content=content,
                content_hash=h,
                source=source,
                created_by=created_by,
                theme_id=theme_id,
            )
        )
        added += 1

    db.commit()
    return {"added": added, "skipped": skipped, "too_short": too_short}


def build_passage(db: Session, mode: str, difficulty: str, rng=None) -> str:
    """拼一篇练习文：先挑主题，再在这个主题里随机抽几段。

    1. 候选主题 = 启用的、并且这个语言 + 难度下有启用文本的主题；
    2. 候选里**等概率**挑一个（不按段数加权：段多的主题不该老被抽到）；
    3. 只在这个主题里洗牌抽 passages_per_round 段；不够就有几段拼几段，**不拿别的主题凑**。
    """
    rng = rng or _rng
    rows = db.execute(
        select(TypingText.content, TypingText.theme_id).where(
            TypingText.mode == mode,
            TypingText.difficulty == difficulty,
            TypingText.is_active.is_(True),
            TypingText.title == "",     # 整篇的篇目只供点名练，不拆开拼段（2.38.0）
        )
    ).all()
    if not rows:
        return ""

    default = default_theme_id(db)
    enabled = set(db.scalars(select(TypingTheme.id).where(TypingTheme.is_enabled.is_(True))))
    groups: dict = {}
    for content, tid in rows:
        tid = tid if tid is not None else default
        # 内置主题还没建的老库：没归主题的文本照样能用
        if tid in enabled or (tid is None and not enabled):
            groups.setdefault(tid, []).append(content)
    if not groups:
        return ""

    pool = list(groups[rng.choice(sorted(groups, key=lambda k: (k is None, k or 0)))])
    rng.shuffle(pool)
    lo, hi = (list(site.typing.passages_per_round) + [7, 9])[:2]
    count = min(len(pool), rng.randint(min(lo, hi), max(lo, hi)))
    sep = " " if mode == "english" else ""
    return sep.join(pool[:count]).rstrip()


# ---------------- 篇目（2.38.0；英文 2.39.0） ----------------
# 中文：古诗词、古文启蒙、中小学课文、美文词句；英文：诗歌、寓言故事、经典名篇、名言美句。
# 学生在打字页点名练某一篇。底本见 json 里的 origin：
# 古诗文用统编教材通行本，与维基文库逐字比对过；英文全是公有领域原文（古登堡 / 维基文库，第二来源比对过）。
ARTICLES_FILE = Path(__file__).with_name("typing_articles.json")
ARTICLES_EN_FILE = Path(__file__).with_name("typing_articles_en.json")
ARTICLE_THEMES = ("古诗词", "古文启蒙", "中小学课文", "美文词句")
ARTICLE_THEMES_EN = ("诗歌 Poems", "寓言故事 Fables & Stories", "经典名篇 Classic Prose & Speeches",
                     "名言美句 Quotes & Proverbs")
_ARTICLES_KEY = "typing_articles_v1"
_ARTICLES_EN_KEY = "typing_articles_en_v1"


def _seed_articles(db: Session, key: str, path: Path, theme_names: tuple, mode: str) -> int:
    if db.get(AppMeta, key) is not None:
        return 0
    items = json.loads(path.read_text(encoding="utf-8"))
    themes = {}
    top = db.scalar(select(TypingTheme.sort_order).order_by(TypingTheme.sort_order.desc()).limit(1)) or 0
    for i, name in enumerate(theme_names, 1):
        row = db.scalar(select(TypingTheme).where(TypingTheme.name == name))
        if row is None:
            row = TypingTheme(name=name, is_enabled=True, sort_order=top + i, is_builtin=False)
            db.add(row)
            db.flush()
        themes[name] = row.id
    have = set(db.scalars(select(TypingText.content_hash)))
    added = 0
    for it in items:
        h = text_hash(it["content"])
        if h in have:
            continue
        db.add(TypingText(
            mode=mode, difficulty=it["difficulty"], content=it["content"], content_hash=h,
            source="内置", is_active=True, theme_id=themes[it["theme"]],
            title=it["title"][:64], author=it["author"][:128], origin=it["origin"][:512],
        ))
        have.add(h)
        added += 1
    db.add(AppMeta(key=key, value=str(added)))
    db.flush()
    return added


# 已入库篇目的订正（2.39.0 起）：(AppMeta 键, 标题, 旧正文的 content_hash 们)。新正文取 json 里同名那篇。
# 只改正文还等于某个旧版的那一行 —— 老师改过、删掉的不动。
_ARTICLE_FIXES = (
    # 《落花生》助词「底」改「的」（「埋在地底」不改）、指物的「他」改「它」（2.39.1）；
    # 旧版：2.38.0 导入的原文、2.39.0 只改了「底」的那版
    ("typing_article_fix_luohuasheng_v2", "落花生",
     ("8fcdc9448cdd3ef1e502aca08e305044d8c5d670aa4250a8ddbf70b359c5cd0d",
      "0012889e43628644c5ff7eb9aea953ee6e7e529accea2ec9d3ba18860c0419bf")),
)


def _fix_articles(db: Session) -> int:
    items = None
    fixed = 0
    for key, title, old_hashes in _ARTICLE_FIXES:
        if db.get(AppMeta, key) is not None:
            continue
        if items is None:
            items = {it["title"]: it for it in json.loads(ARTICLES_FILE.read_text(encoding="utf-8"))}
        it = items[title]
        row = db.scalar(select(TypingText).where(TypingText.title == title, TypingText.content_hash.in_(old_hashes)))
        new_hash = text_hash(it["content"])
        if row is not None and db.scalar(select(TypingText.id).where(TypingText.content_hash == new_hash)) is None:
            row.content, row.content_hash, row.origin = it["content"], new_hash, it["origin"][:512]
            fixed += 1
        db.add(AppMeta(key=key, value="1" if row is not None else "0"))
    db.flush()
    return fixed


def seed_articles(db: Session) -> int:
    """篇目导入一次（AppMeta 记着做过了，中英文各记各的）：老师后来删掉或改掉的不会被启动流程再加回来。
    同样内容已经在库里的（按 content_hash）不重复插入。返回新增几篇。调用方负责 commit。
    已入库的篇目有订正的（_ARTICLE_FIXES），正文没被老师改过就换成订正后的。"""
    added = (_seed_articles(db, _ARTICLES_KEY, ARTICLES_FILE, ARTICLE_THEMES, "chinese")
             + _seed_articles(db, _ARTICLES_EN_KEY, ARTICLES_EN_FILE, ARTICLE_THEMES_EN, "english"))
    _fix_articles(db)
    return added


def han_count(content: str) -> int:
    """篇目字数：只数汉字，不算标点（和分档口径一致）。"""
    return len(re.findall(r"[\u3400-\u9fff\U00020000-\U0002ffff]", content))


def word_count(content: str) -> int:
    """英文篇目词数：按空白分开、含字母或数字的才算一个词（和分档口径一致）。"""
    return sum(1 for w in content.split() if re.search(r"[A-Za-z0-9]", w))


def list_articles(db: Session, mode: str = "chinese") -> list:
    """学生端选文章用：启用的主题里、启用的篇目，不带正文（正文开练时由服务端发）。
    chars 是篇幅：中文数汉字，英文数词。"""
    rows = db.execute(
        select(TypingText.id, TypingText.title, TypingText.author, TypingText.difficulty,
               TypingText.content, TypingTheme.name, TypingTheme.sort_order)
        .join(TypingTheme, TypingTheme.id == TypingText.theme_id)
        .where(TypingText.mode == mode, TypingText.is_active.is_(True), TypingText.title != "",
               TypingTheme.is_enabled.is_(True))
        .order_by(TypingTheme.sort_order, TypingTheme.id, TypingText.id)
    ).all()
    size = word_count if mode == "english" else han_count
    return [
        {"id": r.id, "title": r.title, "author": r.author, "difficulty": r.difficulty,
         "chars": size(r.content), "theme": r.name}
        for r in rows
    ]


def get_article(db: Session, article_id: int, mode: str = "chinese"):
    """点名练的那一篇；停用了、主题停用了、和这次练的语种对不上的返回 None。"""
    row = db.get(TypingText, article_id)
    if row is None or not row.is_active or not row.title or row.mode != mode:
        return None
    theme = db.get(TypingTheme, row.theme_id) if row.theme_id else None
    if theme is not None and not theme.is_enabled:
        return None
    return row
