# -*- coding: utf-8 -*-
"""把思源黑体（Noto Sans SC 就是它，同一套字形，SIL OFL 许可）截成子集，嵌进 exe。

整套 Regular + Bold 有 17 MB，全塞进去 exe 就过了 30 MB 的线。截子集：

  · GB2312 全部 6763 个汉字 + 全角/半角标点 + ASCII
  · 客户端自己界面上的字（qt_client/src 里所有源码）
  · 题库里出现过的字（backend/app 下的种子和题库源码），题干里的生僻字也有字形

子集里没有的字（极少见），Qt 会自动退到系统的微软雅黑 / 宋体，不会显示成方框。
族名改成 "SourceHanSansWF"，免得和机器上已经装的思源黑体 / Noto 打架。

用法（要 fonttools，anaconda 自带）：

    python desktop/qt_client/tools/build_fonts.py [Regular.otf] [Bold.otf]
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

HERE = Path(__file__).resolve().parent
QT = HERE.parent
ROOT = QT.parent.parent
OUT = QT / "res" / "fonts"
FAMILY = "SourceHanSansWF"

SRC = {
    "Regular": Path(sys.argv[1]) if len(sys.argv) > 1 else Path(r"C:\Windows\Fonts\Noto Sans SC (TrueType).otf"),
    "Bold": Path(sys.argv[2]) if len(sys.argv) > 2 else Path(r"C:\Windows\Fonts\Noto Sans SC Bold (TrueType).otf"),
}


def gb2312() -> set:
    out = set()
    for hi in range(0xA1, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                out.add(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError:
                pass
    return out


def chars_in(paths) -> set:
    out = set()
    for p in paths:
        try:
            out |= set(p.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError):
            continue
    return out


def wanted() -> str:
    chars = gb2312()
    chars |= {chr(c) for c in range(0x20, 0x7F)}
    chars |= set("，。、；：？！“”‘’（）【】《》〈〉「」『』…—～·￥％＋－×÷＝＜＞①②③④⑤⑥⑦⑧⑨⑩"
                 "　℃°※→←↑↓√×○●□■△▲◆◇☆★")
    chars |= chars_in((QT / "src").rglob("*.*"))
    chars |= chars_in((ROOT / "desktop" / "client").rglob("*.py"))
    chars |= chars_in((ROOT / "backend" / "app").rglob("*.py"))
    keep = {c for c in chars if c.isprintable() and ord(c) >= 0x20}
    return "".join(sorted(keep))


def rename(font: TTFont, style: str):
    name = font["name"]
    full = f"{FAMILY} {style}" if style != "Regular" else FAMILY
    ps = f"{FAMILY}-{style}"
    for rec in list(name.names):
        if rec.nameID in (1, 16):
            rec.string = FAMILY
        elif rec.nameID in (2, 17):
            rec.string = style
        elif rec.nameID == 4:
            rec.string = full
        elif rec.nameID == 6:
            rec.string = ps
        elif rec.nameID == 3:
            rec.string = f"{ps};subset"
    if "CFF " in font:
        cff = font["CFF "].cff
        cff.fontNames = [ps]
        top = cff.topDictIndex[0]
        top.FamilyName = FAMILY
        top.FullName = full


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    text = wanted()
    print(f"字符 {len(text)} 个")
    for style, src in SRC.items():
        opts = subset.Options()
        opts.name_IDs = ["*"]
        opts.name_languages = ["*"]
        opts.layout_features = ["*"]
        opts.hinting = False
        opts.desubroutinize = False
        font = TTFont(str(src))
        sub = subset.Subsetter(options=opts)
        sub.populate(text=text)
        sub.subset(font)
        rename(font, style)
        dest = OUT / f"SourceHanSansWF-{style}.otf"
        font.save(str(dest))
        print(f"{dest.name}: {dest.stat().st_size / 1024 / 1024:.2f} MB")
    lic = ROOT / "frontend" / "public" / "fonts" / "noto-sans-sc" / "OFL.txt"
    if lic.exists():
        (OUT / "OFL.txt").write_bytes(lic.read_bytes())


if __name__ == "__main__":
    main()
