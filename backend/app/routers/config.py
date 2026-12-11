"""把配置里跟界面有关的部分发给前端，让前后端共用同一份 config.yaml。

只发界面要用的字段，密钥、数据库地址这些一概不出现（它们在 .env 里，
本来也不在 config.yaml 中）。学生答题页也要读，所以不要求登录。
"""

from typing import Literal, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..deps import get_current_user, require_root
from ..models import AppMeta, User
from ..services.images import small_logo
from ..services.netaddr import in_container, server_addresses
from ..siteconfig import site

router = APIRouter(prefix="/api/config", tags=["配置"])


# ---------------------------------------------------------------- 界面主题（2.22.0）
# 全站共用一套：系统管理员在「我的账号 → 数据备份与系统更新」里选，存在 app_meta 里。
# 主题本身（颜色、圆角）都在前端 frontend/src/theme.js，这里只存选了哪个。
THEMES = ("default", "ant", "primer", "naive", "indigo", "warm", "contrast")
FONTS = ("normal", "large", "larger", "huge")
# 全站字体（2.30.0）：中文、英文分开选。字体文件打包在 frontend/public/fonts/<id>/，
# 列表和 frontend/src/theme.js 的 ZH_FONTS / EN_FONTS 保持一致。英文默认 Times New Roman。
FONTS_ZH = ("system", "noto-sans-sc", "noto-serif-sc", "lxgw-wenkai", "zcool-xiaowei", "zcool-kuaile", "smiley-sans")
FONTS_EN = ("times", "follow", "arial", "inter", "roboto", "lexend", "comic-neue", "source-serif-4", "merriweather")
# 界面版本（2.35.0）：v1 经典版（顶栏菜单），v2 新版（左侧导航 + 吸顶顶栏）。只换外壳和样式，功能两版一样；
# 切换是纯前端的事，存下来后其他人刷新页面就换，服务不用重启。/dazi 打字页两版都不变。
LAYOUTS = ("v1", "v2")
UI_DEFAULT = {"theme": "default", "font": "large", "font_zh": "system", "font_en": "times", "layout": "v1"}
UI_CHOICES = {"theme": THEMES, "font": FONTS, "font_zh": FONTS_ZH, "font_en": FONTS_EN, "layout": LAYOUTS}


def ui_settings(db: Session) -> dict:
    out = dict(UI_DEFAULT)
    for key, choices in UI_CHOICES.items():
        row = db.get(AppMeta, f"ui_{key}")
        if row and row.value in choices:
            out[key] = row.value
    return out


class UiIn(BaseModel):
    theme: Literal[THEMES]  # type: ignore[valid-type]
    font: Literal[FONTS]  # type: ignore[valid-type]
    # 老版本教师端 APP 只传主题和字号：不传就保持原来的字体不动
    font_zh: Optional[Literal[FONTS_ZH]] = None  # type: ignore[valid-type]
    font_en: Optional[Literal[FONTS_EN]] = None  # type: ignore[valid-type]
    # 界面版本（2.35.0），老 APP 不传就保持不变
    layout: Optional[Literal[LAYOUTS]] = None  # type: ignore[valid-type]


@router.put("/ui", summary="改全站界面主题、字号、中英文字体、界面版本（系统管理员）")
def set_ui(body: UiIn, _: User = Depends(require_root), db: Session = Depends(get_db)):
    for key, value in body.model_dump().items():
        if value is None:
            continue
        row = db.get(AppMeta, f"ui_{key}")
        if row:
            row.value = value
        else:
            db.add(AppMeta(key=f"ui_{key}", value=value))
    db.commit()
    # 个人云盘（OpenList）的主色跟着换；云盘服务不在就算了，下次后台扫描时会补上
    from ..services import cloud

    if cloud.enabled():
        try:
            cloud.apply_branding(db)
        except cloud.CloudError:
            pass
    return ui_settings(db)


@router.get("", summary="前端要用的配置（公开，不含任何密钥）")
def get_config(db: Session = Depends(get_db)):
    return {
        # 全站界面主题、字号（2.22.0）、中英文字体（2.30.0）
        "ui": ui_settings(db),
        "school": site.school.name,
        # 平台名称等门面文案，改 config.yaml 重启后端即生效，前端不用重新构建
        # 校徽给小图（2.37.2）：原图可能有几兆，界面上最大只显示一百来像素
        "site": {**site.site.model_dump(), "favicon": small_logo(site.site.favicon)},
        # 学生链接（考试、打字）拼这个前缀。为空时前端退回浏览器当前地址。
        "public_base_url": settings.public_url,
        "paper": {
            "default_title": site.paper.default_title,
            "default_duration": site.paper.default_duration,
            "default_counts": site.paper.default_counts,
            "shuffle_objective": site.paper.shuffle_objective,
            # 老前端、老 APP 读的键，值和上面同一个
            "shuffle_options": site.paper.shuffle_objective,
            "require_answer": site.paper.require_answer,
            "use_pinned": site.paper.use_pinned,
            "section_numerals": site.paper.section_numerals,
            # 卷面结构。组卷页照这个渲染六个大题的题量和分值输入框，
            # 学校改 config.yaml 的 paper.sections，界面跟着变，前端不用重新构建。
            "sections": [s.model_dump() for s in site.paper.sections],
            "full_score": site.paper.full_score,
        },
        "exam": {
            "pass_score": site.exam.pass_score,
            "defaults": site.exam.defaults.model_dump(),
            # 哪些题型要老师人工评阅，界面上据此显示「待阅」
            "manual_types": site.exam.manual_types,
        },
        "upload": {
            "max_mb": site.upload.max_mb,
            "image_extensions": site.upload.image_extensions,
        },
    }


@router.get("/addresses", summary="服务器自己的可访问地址（拼学生链接用，要登录）")
def addresses(_: User = Depends(get_current_user)):
    """老师在服务器本机用 localhost 打开后台时，学生链接不能用 localhost，
    前端拿这里的地址换掉主机名（端口用浏览器实际的端口）。

    public_base_url 配了就以它为准；ips 是本机网卡上的 IPv4（公网在前、局域网其次），
    在 Docker 容器里查不到宿主机的地址，返回空并带 in_container，前端提示去配 PUBLIC_BASE_URL。
    不放进公开的 /api/config：内网地址不必告诉所有人。
    """
    return {
        "public_base_url": settings.public_url,
        "ips": server_addresses(),
        "in_container": in_container(),
    }