# -*- coding: utf-8 -*-
r"""把 256×256 的 png 图标打包成 exe 用的 ico（16～256 共 7 个尺寸）。

    python 制作图标.py                          两枚都按默认源图重做
    python 制作图标.py --样式 蓝色               只做 64 位那枚
    python 制作图标.py --样式 橙色 --源图 x.png   用自己的图片做 32 位那枚

    样式   源图                    出到                   谁用
    蓝色   考试客户端.png          考试客户端.ico          64 位 exe
    橙色   考试客户端-蓝红.png     考试客户端-蓝红.ico     32 位 exe

两枚颜色不同，是为了机房里两版 exe 并存时，不看文件名也能分清位数
（64 位那份在 32 位机器上起不来）。文件名沿用旧名，build.py 与 CMakeLists.txt 不用改。

默认图标是项目自带的通用图标（矢量原稿：同目录的 .svg）。学校想换成自己的校徽，
用 --源图 指向本机图片即可；校徽属于学校，请只在本机使用，不要提交进仓库。
"""

from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
SIZES = (256, 128, 64, 48, 32, 24, 16)
STYLES = {
    "蓝色": ("考试客户端.png", "考试客户端.ico"),
    "橙色": ("考试客户端-蓝红.png", "考试客户端-蓝红.ico"),
}


def square(img: Image.Image) -> Image.Image:
    """居中裁成正方形，保留透明通道。"""
    img = img.convert("RGBA")
    w, h = img.size
    side = min(w, h)
    left, top = (w - side) // 2, (h - side) // 2
    return img.crop((left, top, left + side, top + side))


def make(src: Path, out: Path) -> None:
    base = square(Image.open(src))
    frames = [base.resize((s, s), Image.LANCZOS) for s in SIZES]
    frames[0].save(out, format="ICO", sizes=[(s, s) for s in SIZES],
                   append_images=frames[1:])
    print(f"{out.name}  ←  {src.name}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--样式", dest="style", choices=list(STYLES), help="只做一枚")
    ap.add_argument("--源图", dest="src", type=Path, help="自定义源图（png，建议 256×256 以上）")
    args = ap.parse_args()
    for name in ([args.style] if args.style else list(STYLES)):
        png, ico = STYLES[name]
        make(args.src or HERE / png, HERE / ico)


if __name__ == "__main__":
    main()
