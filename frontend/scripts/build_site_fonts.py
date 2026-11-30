"""全站字体（2.30.0）的整理脚本：把下载好的开源字体整理进 frontend/public/fonts/<id>/。

用法（先 npm i 下载字体包到某个目录）：
  npm i @fontsource/noto-sans-sc @fontsource/noto-serif-sc @fontsource/zcool-xiaowei @fontsource/zcool-kuaile \\
        @fontsource/tinos @fontsource/arimo @fontsource/inter @fontsource/roboto @fontsource/source-serif-4 \\
        @fontsource/merriweather @fontsource/lexend @fontsource/comic-neue lxgw-wenkai-screen-webfont
  pip install fonttools brotli
  python frontend/scripts/build_site_fonts.py <node_modules> frontend/public/fonts <得意黑目录（含 SmileySans-Oblique.ttf 和 OFL.txt）>

只留 woff2、改族名为 "WF <id>"、写 font.css、带上 OFL 许可。
"""
import re, shutil, sys
from pathlib import Path

PK = Path(sys.argv[1])  # node_modules
OUT = Path(sys.argv[2])  # frontend/public/fonts
SMILEY = Path(sys.argv[3])  # smiley-sans dir with ttf + OFL

FS = PK / '@fontsource'

# id, 来源包, 权重, local() 名（系统装了就先用系统的）
FONTSOURCE = {
    'noto-sans-sc': ('noto-sans-sc', [400, 700], {}),
    'noto-serif-sc': ('noto-serif-sc', [400, 700], {}),
    'zcool-xiaowei': ('zcool-xiaowei', [400], {}),
    'zcool-kuaile': ('zcool-kuaile', [400], {}),
    'times': ('tinos', [400, 700], {400: ["Times New Roman", "TimesNewRomanPSMT"], 700: ["Times New Roman Bold", "TimesNewRomanPS-BoldMT"]}),
    'arial': ('arimo', [400, 700], {400: ["Arial", "ArialMT"], 700: ["Arial Bold", "Arial-BoldMT"]}),
    'inter': ('inter', [400, 700], {}),
    'roboto': ('roboto', [400, 700], {}),
    'source-serif-4': ('source-serif-4', [400, 700], {}),
    'merriweather': ('merriweather', [400, 700], {}),
    'lexend': ('lexend', [400, 700], {}),
    'comic-neue': ('comic-neue', [400, 700], {}),
}

BLOCK = re.compile(r'@font-face\s*\{(.*?)\}', re.S)


def prop(body, name):
    m = re.search(name + r'\s*:\s*([^;]+);?', body)
    return m.group(1).strip() if m else None


def face(family, weight, src, urange):
    s = f"@font-face{{font-family:'{family}';font-style:normal;font-weight:{weight};font-display:swap;src:{src}"
    if urange:
        s += f";unicode-range:{urange}"
    return s + '}'


def fontsource(fid, pkg, weights, local):
    d = OUT / fid
    d.mkdir(parents=True, exist_ok=True)
    css = []
    for w in weights:
        text = (FS / pkg / f'{w}.css').read_text()
        for body in BLOCK.findall(text):
            if prop(body, 'font-style') != 'normal':
                continue
            url = re.search(r"url\(\./files/([^)]+\.woff2)\)", body).group(1)
            shutil.copy(FS / pkg / 'files' / url, d / url)
            src = ''.join(f"local('{n}')," for n in local.get(w, [])) + f"url(./{url}) format('woff2')"
            css.append(face(f'WF {fid}', w, src, prop(body, 'unicode-range')))
    (d / 'font.css').write_text('\n'.join(css) + '\n')
    lic = FS / pkg / 'LICENSE'
    shutil.copy(lic, d / 'OFL.txt')


def wenkai():
    src_dir = PK / 'lxgw-wenkai-screen-webfont'
    d = OUT / 'lxgw-wenkai'
    d.mkdir(parents=True, exist_ok=True)
    css = []
    for body in BLOCK.findall((src_dir / 'lxgwwenkaigbscreen.css').read_text()):
        url = re.search(r"url\('\./files/([^']+)'\)", body).group(1)
        shutil.copy(src_dir / 'files' / url, d / url)
        css.append(face('WF lxgw-wenkai', 400, f"url(./{url}) format('woff2')", prop(body, 'unicode-range')))
    (d / 'font.css').write_text('\n'.join(css) + '\n')
    shutil.copy(src_dir / 'OFL.txt', d / 'OFL.txt')


def smiley():
    """得意黑官方只给整包 ttf（2.6MB），按思源黑体的分块切成 woff2，浏览器只下用到的块。"""
    from fontTools import subset
    from fontTools.ttLib import TTFont

    d = OUT / 'smiley-sans'
    d.mkdir(parents=True, exist_ok=True)
    ttf = next(SMILEY.glob('*.ttf'))
    cmap = set(TTFont(ttf).getBestCmap())
    css = []
    for body in BLOCK.findall((FS / 'noto-sans-sc' / '400.css').read_text()):
        urange = prop(body, 'unicode-range')
        cps = set()
        for part in urange.split(','):
            part = part.strip()[2:]
            a, _, b = part.partition('-')
            cps.update(range(int(a, 16), int(b or a, 16) + 1))
        cps &= cmap
        if not cps:
            continue
        n = re.search(r'noto-sans-sc-([\w-]+?)-400-normal', body).group(1)
        name = f'smiley-sans-{n}.woff2'
        opts = subset.Options()
        opts.flavor = 'woff2'
        opts.layout_features = ['*']
        font = TTFont(ttf)
        sub = subset.Subsetter(opts)
        sub.populate(unicodes=cps)
        sub.subset(font)
        font.flavor = 'woff2'
        font.save(d / name)
        css.append(face('WF smiley-sans', 400, f"url(./{name}) format('woff2')", urange))
    (d / 'font.css').write_text('\n'.join(css) + '\n')
    shutil.copy(SMILEY / 'OFL.txt', d / 'OFL.txt')


if __name__ == '__main__':
    if OUT.exists():
        shutil.rmtree(OUT)
    for fid, (pkg, ws, loc) in FONTSOURCE.items():
        fontsource(fid, pkg, ws, loc)
    wenkai()
    smiley()
    for d in sorted(OUT.iterdir()):
        size = sum(f.stat().st_size for f in d.iterdir())
        print(f'{d.name:16} {len(list(d.iterdir())):4} files {size/1e6:6.2f} MB')
