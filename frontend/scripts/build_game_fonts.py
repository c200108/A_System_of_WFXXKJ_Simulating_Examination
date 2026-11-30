# -*- coding: utf-8 -*-
"""
打字小游戏的字体裁剪脚本（开发时用，网站运行不需要它）。

游戏界面只用到几百个汉字，整套中文字体动辄几 MB，所以这里把字体裁成「只含游戏界面用字」的小文件，
放进 src/typingGame/fonts/，随网站一起发布，不连外网加载。

什么时候要重跑：游戏界面（src/typingGame/*.js、components/typing/TqGame.vue）里新增了文字之后。
没跑也不会坏：缺的字会自动用系统字体（Win7 上是微软雅黑）显示。

用法（需要 Python 3 和 fontTools：pip install fonttools brotli）：
    python scripts/build_game_fonts.py <字体原文件目录>

<字体原文件目录> 里每款字体一个子目录（名字见下面 FACES），子目录里放这款字体的原文件
（.woff2 / .ttf / .otf，可以是官方拆好的很多小块，脚本会合并）和授权文件 OFL.txt。
原文件来源：
    noto-sans-sc-500 / -700     npm @fontsource/noto-sans-sc（files/*-500-normal.woff2、*-700-normal.woff2）
    zcool-kuaile                npm @fontsource/zcool-kuaile
    zcool-qingke-huangyou       npm @fontsource/zcool-qingke-huangyou
    fusion-pixel-12px-proportional-zh_hans
                                缝合像素 https://github.com/TakWolf/fusion-pixel-font （12px proportional zh_hans）
    smiley-sans                 得意黑 https://github.com/atelier-anchor/smiley-sans
    fredoka-700 / lilita-one / orbitron-900
                                npm @fontsource/fredoka、@fontsource/lilita-one、@fontsource/orbitron（latin）
"""
import glob
import io
import os
import re
import shutil
import sys
import tempfile

from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
FRONT = os.path.dirname(HERE)
OUT = os.path.join(FRONT, 'src', 'typingGame', 'fonts')

# (CSS 字体名, 粗细, 原文件子目录, 输出文件名, 是否中文字体, 字体说明)
FACES = [
    ('TQ Noto', 500, 'noto-sans-sc-500', 'noto-sans-sc-500', True, '思源黑体 Noto Sans SC'),
    ('TQ Noto', 700, 'noto-sans-sc-700', 'noto-sans-sc-700', True, '思源黑体 Noto Sans SC'),
    ('TQ KuaiLe', 400, 'zcool-kuaile', 'zcool-kuaile', True, '站酷快乐体 ZCOOL KuaiLe'),
    ('TQ HuangYou', 400, 'zcool-qingke-huangyou', 'zcool-qingke-huangyou', True, '站酷庆科黄油体 ZCOOL QingKe HuangYou'),
    ('TQ Fusion', 400, 'fusion-pixel-12px-proportional-zh_hans', 'fusion-pixel-12px', True, '缝合像素 Fusion Pixel Font 12px'),
    ('TQ Smiley', 400, 'smiley-sans', 'smiley-sans', True, '得意黑 Smiley Sans'),
    ('TQ Fredoka', 700, 'fredoka-700', 'fredoka-700', False, 'Fredoka'),
    ('TQ Lilita', 400, 'lilita-one', 'lilita-one', False, 'Lilita One'),
    ('TQ Orbitron', 900, 'orbitron-900', 'orbitron-900', False, 'Orbitron'),
]

# 游戏界面用到的文字从这些文件里收集（注释里的字不算）
TEXT_FILES = glob.glob(os.path.join(FRONT, 'src', 'typingGame', '*.js')) + [
    os.path.join(FRONT, 'src', 'components', 'typing', 'TqGame.vue'),
]
EXTRA = '★☆·…—–「」『』，。！？：；、（）《》【】×÷±%‰°℃→←↑↓●○■□◆◇▲△▼▽'


def game_chars():
    text = ''
    for p in TEXT_FILES:
        s = open(p, encoding='utf-8').read()
        s = re.sub(r'/\*.*?\*/', '', s, flags=re.S)
        s = re.sub(r'(?m)^\s*//.*$', '', s)
        s = re.sub(r'<!--.*?-->', '', s, flags=re.S)
        text += s
    cjk = set(ord(c) for c in text if ord(c) >= 0x2E80)
    return cjk | set(range(0x20, 0x7F)) | set(ord(c) for c in EXTRA)


def build_face(src_dir, cps, tmp):
    files = sorted(glob.glob(os.path.join(src_dir, '*.woff2')) + glob.glob(os.path.join(src_dir, '*.ttf')) + glob.glob(os.path.join(src_dir, '*.otf')))
    if not files:
        raise SystemExit('没找到字体原文件：' + src_dir)
    parts, got = [], set()
    for p in files:
        f = TTFont(p)
        cmap = f.getBestCmap() or {}
        want = [c for c in cps if c in cmap and c not in got]
        if not want:
            continue
        got.update(want)
        opt = subset.Options()
        opt.layout_features = ['*']
        opt.name_IDs = ['*']
        opt.notdef_outline = True
        opt.hinting = False
        s = subset.Subsetter(opt)
        s.populate(unicodes=want)
        s.subset(f)
        f.flavor = None
        q = os.path.join(tmp, 'part%d.%s' % (len(parts), 'otf' if 'CFF ' in f else 'ttf'))
        f.save(q)
        parts.append(q)
    font = TTFont(parts[0]) if len(parts) == 1 else Merger().merge(parts)
    font.flavor = 'woff2'
    buf = io.BytesIO()
    font.save(buf)
    return buf.getvalue(), got


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(1)
    src = sys.argv[1]
    cps = game_chars()
    os.makedirs(os.path.join(OUT, 'licenses'), exist_ok=True)
    for old in glob.glob(os.path.join(OUT, '*.woff2')):
        os.remove(old)
    css = ['/* 打字小游戏字体：由 scripts/build_game_fonts.py 生成，请勿手改。',
           '   全部为开源字体（SIL OFL 1.1），只保留游戏界面用到的字，授权文件见 licenses/。',
           '   字体只在用到它的界面风格出现时才下载；缺字时自动落到系统字体。 */']
    total = 0
    with tempfile.TemporaryDirectory() as tmp:
        for fam, w, sub, name, is_cjk, label in FACES:
            data, got = build_face(os.path.join(src, sub), cps, tmp)
            fn = name + '.woff2'
            open(os.path.join(OUT, fn), 'wb').write(data)
            total += len(data)
            lic = sorted(glob.glob(os.path.join(src, sub, '*.txt')))
            for l in lic:
                shutil.copy(l, os.path.join(OUT, 'licenses', sub + '.' + os.path.basename(l)))
            for sl in glob.glob(os.path.join(src, sub, 'LICENSES', '*', '*')):
                shutil.copy(sl, os.path.join(OUT, 'licenses', sub + '.' + os.path.basename(os.path.dirname(sl)) + '.' + os.path.basename(sl)))
            css.append("/* %s */\n@font-face{font-family:'%s';font-style:normal;font-weight:%d;font-display:swap;src:url(./%s) format('woff2')}" % (label, fam, w, fn))
            print('%-14s %3d  %-40s %4d 字  %6.1f KB' % (fam, w, sub, len(got), len(data) / 1024))
    open(os.path.join(OUT, 'fonts.css'), 'w', encoding='utf-8').write('\n'.join(css) + '\n')
    print('共 %.1f KB，游戏界面用字 %d 个' % (total / 1024, len([c for c in cps if c >= 0x2E80])))


if __name__ == '__main__':
    main()
