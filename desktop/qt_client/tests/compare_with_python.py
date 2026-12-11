# -*- coding: utf-8 -*-
"""C++ Qt 版核心层 vs Python 版 client：同样的输入，逐项比结果。

客户端不判分 —— 分数是服务器按客户端交上去的「终态」算的。所以两个客户端判分一致，
等价于**交上去的东西一致**：乱序后的题目顺序、docx 读出来的段落模型、文件夹快照、
各类操作题的终态、拼好的 payload。这里把这些一项一项喂给两边，结果必须相同。

跑法（用后端那个 venv：要 app.services.docx_io 造文档）：

    backend\\.venv\\Scripts\\python.exe desktop\\qt_client\\tests\\compare_with_python.py [qt_core_cli.exe]

连服务器的那一半（取卷、交卷、判分结果对照）在 test_e2e_vs_python.py，走 pytest。
"""

from __future__ import annotations

import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
QT = HERE.parent
DESKTOP = QT.parent
ROOT = DESKTOP.parent
sys.path.insert(0, str(DESKTOP))
sys.path.insert(0, str(ROOT / "backend"))

os.environ.setdefault("DATABASE_URL", "sqlite:///" + tempfile.mktemp(suffix=".db").replace("\\", "/"))

from client import docx, package, shuffle, slot, snapshot, states, store  # noqa: E402

CLI = Path(sys.argv[1]) if len(sys.argv) > 1 else QT / "build" / "Release" / "qt_core_cli.exe"
WORK = Path(tempfile.mkdtemp(prefix="qtcmp-"))
RESULTS: list = []


def cpp(cmd: str, *args):
    out = WORK / "out.json"
    if out.exists():
        out.unlink()
    subprocess.run([str(CLI), cmd, *[str(a) for a in args], "--out", str(out)], check=True,
                   timeout=120)
    got = json.loads(out.read_text(encoding="utf-8"))
    if not got.get("ok"):
        raise RuntimeError(f"C++ {cmd} 出错：{got.get('error')}")
    return got.get("result")


def same(a, b, path="") -> str:
    """语义相等（2 和 2.0 算一样；字典不看键的先后）。不等返回第一处不同的位置。"""
    if isinstance(a, bool) or isinstance(b, bool):
        return "" if a is b or a == b and type(a) is type(b) else f"{path}: {a!r} != {b!r}"
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return "" if float(a) == float(b) else f"{path}: {a!r} != {b!r}"
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            return f"{path}: 键不同 只在 Python {sorted(set(a) - set(b))} 只在 C++ {sorted(set(b) - set(a))}"
        for k in a:
            d = same(a[k], b[k], f"{path}.{k}")
            if d:
                return d
        return ""
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return f"{path}: 长度 {len(a)} != {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)):
            d = same(x, y, f"{path}[{i}]")
            if d:
                return d
        return ""
    return "" if a == b else f"{path}: {a!r} != {b!r}"


def check(group: str, name: str, py, cc):
    diff = same(py, cc)
    RESULTS.append((group, name, diff))
    if diff:
        print(f"  ✗ {group} / {name}: {diff}")


# ================================================================ 乱序
def gen_paper(rnd: random.Random) -> list:
    secs = [f"{'一二三四五六'[i]}、第{i}部分" for i in range(rnd.randint(1, 5))]
    types = ["选择题", "判断题", "操作题", "填空题"]
    paper = []
    for n in range(rnd.randint(1, 40)):
        t = rnd.choice(types)
        q = {"id": n + 1, "type": t, "stem": f"题{n}"}
        r = rnd.random()
        if r < 0.7:
            q["section"] = rnd.choice(secs)
        elif r < 0.8:
            q["section"] = ""                  # 空串要退回按题型分组
        if t == "选择题":
            k = rnd.randint(0, 6)
            q["options"] = [{"label": "ABCDEFG"[i], "content": f"选项{i}"} for i in range(k)]
        elif t == "判断题":
            q["options"] = [{"label": "A", "content": "正确"}, {"label": "B", "content": "错误"}]
        paper.append(q)
    return paper


def test_shuffle(rnd):
    for n in range(300):
        paper = gen_paper(rnd)
        seed = rnd.choice([f"{rnd.randint(1, 999)}-2609{rnd.randint(0, 9999):04d}",
                           f"exam-{n}", "中文种子-张三", "", "x" * rnd.randint(1, 200)])
        f = WORK / "paper.json"
        f.write_text(json.dumps(paper, ensure_ascii=False), encoding="utf-8")
        check("乱序", f"#{n} seed={seed[:20]!r}", shuffle.shuffle_paper(paper, seed), cpp("shuffle", f, seed))


# ================================================================ 数值
def test_numbers(rnd):
    pairs = [[0.125, 2], [0.375, 2], [2.675, 2], [1.005, 2], [-0.001, 2], [2.5, 0], [3.5, 0],
             [0.5, 0], [1.15, 1], [1.25, 1], [123.456, 1], [1e-7, 3], [1.0 / 3, 2]]
    for _ in range(3000):
        k = rnd.choice([1, 2, 3])
        pairs.append([rnd.choice([rnd.uniform(-50, 50), rnd.randint(-10000, 10000) / 1000,
                                  rnd.randint(0, 100000) / 240, rnd.randint(0, 50000) / 36000,
                                  rnd.randint(0, 1000) / (rnd.choice([10.5, 12, 7.5, 22]) * 20)]), k])
    f = WORK / "round.json"
    f.write_text(json.dumps(pairs), encoding="utf-8")
    got = cpp("round", f)
    want = [round(x, k) for x, k in pairs]
    bad = [(p, w, g) for p, w, g in zip(pairs, want, got) if w != g]
    RESULTS.append(("数值", f"round × {len(pairs)}", f"{len(bad)} 处不同，如 {bad[:3]}" if bad else ""))
    vals = [0.5, 2.0, 10.25, 11.0, 1e16, 1.5e-5, 0.0001, 123456789.125, 5.25, 13.75]
    vals += [rnd.randint(1, 400) / 2 for _ in range(200)] + [rnd.uniform(0, 1e6) for _ in range(200)]
    f.write_text(json.dumps(vals), encoding="utf-8")
    got = cpp("repr", f)
    bad = [(v, repr(v), g) for v, g in zip(vals, got) if repr(v) != g]
    RESULTS.append(("数值", f"repr × {len(vals)}", f"{len(bad)} 处不同，如 {bad[:3]}" if bad else ""))


# ================================================================ docx
NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" '
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
      'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" '
      'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w10="urn:schemas-microsoft-com:office:word"')

TEXTS = ["让青春在不懈奋斗中绽放绚丽之花", "qingchun 由磨砺而出彩", "  ", "", "Hello World",
         "第二段：带\t制表符", "锄禾日当午，汗滴禾下土。", "1234", "混合 Mixed 文字", "&lt;标签&gt;"]
FONTS = ["宋体", "黑体", "楷体", "仿宋", "微软雅黑", "Times New Roman", "Arial", ""]


def maybe(rnd, p=0.5):
    return rnd.random() < p


def r_rpr(rnd) -> str:
    parts = []
    if maybe(rnd):
        attrs = " ".join(f'w:{a}="{rnd.choice(FONTS)}"' for a in ("eastAsia", "ascii", "hAnsi", "cs")
                         if maybe(rnd))
        parts.append(f"<w:rFonts {attrs}/>")
    for tag in ("b", "i", "strike"):
        if maybe(rnd, 0.3):
            v = rnd.choice(["", ' w:val="0"', ' w:val="false"', ' w:val="1"', ' w:val="off"', ' w:val="true"'])
            parts.append(f"<w:{tag}{v}/>")
    if maybe(rnd, 0.4):
        parts.append(f'<w:sz w:val="{rnd.choice(["21", "44", "32", "24", "28", "23", "15", "abc", "", "84", "13"])}"/>')
    if maybe(rnd, 0.3):
        v = rnd.choice(["", ' w:val="single"', ' w:val="double"', ' w:val="none"', ' w:val="wavyDouble"'])
        parts.append(f"<w:u{v}/>")
    if maybe(rnd, 0.2):
        parts.append(f'<w:vertAlign w:val="{rnd.choice(["superscript", "subscript", "baseline"])}"/>')
    if maybe(rnd, 0.3):
        parts.append(f'<w:color w:val="{rnd.choice(["FF0000", "auto", "000000", "00B050", ""])}"/>')
    if maybe(rnd, 0.2):
        parts.append(f'<w:highlight w:val="{rnd.choice(["yellow", "none", "green"])}"/>')
    if maybe(rnd, 0.2):
        parts.append(f'<w:shd w:val="clear" w:fill="{rnd.choice(["FFFF00", "auto", "FFFFFF", ""])}"/>')
    rnd.shuffle(parts)
    return f"<w:rPr>{''.join(parts)}</w:rPr>" if parts or maybe(rnd, 0.2) else ""


def r_run(rnd) -> str:
    text = rnd.choice(TEXTS)
    inner = r_rpr(rnd)
    if maybe(rnd, 0.2):
        inner += "<w:tab/>"
    space = ' xml:space="preserve"' if maybe(rnd) else ""
    inner += f"<w:t{space}>{text}</w:t>"
    if maybe(rnd, 0.1):
        inner += "<w:t>续</w:t>"
    run = f"<w:r>{inner}</w:r>"
    wrap = rnd.random()
    if wrap < 0.08:
        run = f'<w:hyperlink r:id="x" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">{run}</w:hyperlink>'
    elif wrap < 0.14:
        run = f'<w:del w:id="1" w:author="a">{run}</w:del>'
    elif wrap < 0.2:
        run = f'<w:ins w:id="2" w:author="a">{run}</w:ins>'
    elif wrap < 0.24:
        run = f'<w:fldSimple w:instr=" PAGE ">{run}</w:fldSimple>'
    return run


def r_ppr(rnd) -> str:
    parts = []
    if maybe(rnd, 0.3):
        parts.append(f'<w:pStyle w:val="{rnd.choice(["1", "2", "3", "a", "Heading1", "Normal", "Title", "15", "a3", "zz"])}"/>')
    if maybe(rnd, 0.15):
        nid = rnd.choice(["1", "2", "3", ""])
        num_id = '<w:numId w:val="%s"/>' % nid if nid else ""
        parts.append(f'<w:numPr><w:ilvl w:val="0"/>{num_id}</w:numPr>')
    if maybe(rnd, 0.1):
        parts.append('<w:pBdr><w:top w:val="single"/></w:pBdr>')
    if maybe(rnd, 0.4):
        parts.append(f'<w:jc w:val="{rnd.choice(["left", "center", "right", "both", "distribute", "start", "end", "weird", ""])}"/>')
    if maybe(rnd, 0.4):
        attrs = []
        for chars, tw in (("firstLineChars", "firstLine"), ("leftChars", "left"), ("rightChars", "right")):
            r = rnd.random()
            if r < 0.3:
                attrs.append(f'w:{chars}="{rnd.choice(["200", "100", "0", "150", "x"])}"')
            if r < 0.6 and maybe(rnd):
                attrs.append(f'w:{tw}="{rnd.choice(["420", "640", "0", "567", "883", "-210"])}"')
        parts.append(f"<w:ind {' '.join(attrs)}/>")
    if maybe(rnd, 0.4):
        attrs = []
        for lines, tw in (("beforeLines", "before"), ("afterLines", "after")):
            if maybe(rnd, 0.3):
                attrs.append(f'w:{lines}="{rnd.choice(["100", "50", "0", "33"])}"')
            if maybe(rnd, 0.4):
                attrs.append(f'w:{tw}="{rnd.choice(["240", "120", "0", "156", "312"])}"')
        if maybe(rnd, 0.6):
            attrs.append(f'w:line="{rnd.choice(["240", "360", "480", "300", "400", "276"])}"')
            if maybe(rnd, 0.7):
                attrs.append(f'w:lineRule="{rnd.choice(["auto", "exact", "atLeast", "odd"])}"')
        parts.append(f"<w:spacing {' '.join(attrs)}/>")
    if maybe(rnd, 0.4):
        parts.append(r_rpr(rnd))
    rnd.shuffle(parts)
    return f"<w:pPr>{''.join(parts)}</w:pPr>" if parts else ""


def r_shape(rnd) -> str:
    text = rnd.choice(["锄禾日当午", "家国情怀", "", "Text box"])
    if maybe(rnd, 0.3):                         # VML
        css = rnd.choice(["width:141.7pt;height:170pt", "position:absolute;width:50mm;height:2cm",
                          "width:1in;height:96px", "margin-left:0;width:100;height:20pt",
                          "position: absolute; width:10pt;height:10pt", ""])
        tag = rnd.choice(["shape", "rect", "roundrect"])
        inner = ""
        if maybe(rnd, 0.3):
            inner += f'<w10:wrap type="{rnd.choice(["square", "tight", "top-and-bottom", "none"])}"/>'
        k = rnd.random()
        if k < 0.3:
            inner += f'<v:textpath string="{text or "艺术字"}"/>'
        elif k < 0.5:
            inner += '<v:imagedata r:id="x" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>'
        elif k < 0.8:
            inner += f'<v:textbox><w:txbxContent><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:txbxContent></v:textbox>'
        return f'<w:r><w:pict><v:{tag} style="{css}">{inner}</v:{tag}></w:pict></w:r>'
    inline = maybe(rnd, 0.3)
    wrap = "" if inline else rnd.choice(["<wp:wrapSquare/>", "<wp:wrapTight/>", "<wp:wrapThrough/>",
                                         "<wp:wrapTopAndBottom/>", "<wp:wrapNone/>", ""])
    box = (f"<wps:txbx><w:txbxContent><w:p><w:r>{r_rpr(rnd)}<w:t>{text}</w:t></w:r></w:p>"
           f"<w:p><w:r><w:t>第二行</w:t></w:r></w:p></w:txbxContent></wps:txbx>") if text and maybe(rnd, 0.8) else ""
    extra = rnd.choice(["", ' fromWordArt="1"', ' fromWordArt="true"'])
    warp = '<a:prstTxWarp prst="textPlain"/>' if maybe(rnd, 0.1) else ""
    body = (f'<pic:pic/>' if maybe(rnd, 0.15) else f"<wps:wsp>{box}<wps:bodyPr{extra}>{warp}</wps:bodyPr></wps:wsp>")
    cx, cy = rnd.choice([1800000, 2160000, 1234567, 0]), rnd.choice([2160000, 720000, 999999])
    tag = "inline" if inline else "anchor"
    behind = f' behindDoc="{rnd.choice(["0", "1", "true"])}"' if not inline and maybe(rnd) else ""
    ext = f'<wp:extent cx="{cx}" cy="{cy}"/>' if maybe(rnd, 0.9) else ""
    drawing = (f"<w:drawing><wp:{tag}{behind}>{ext}{wrap}<a:graphic><a:graphicData>{body}"
               f"</a:graphicData></a:graphic></wp:{tag}></w:drawing>")
    if maybe(rnd, 0.5):
        return (f'<w:r><mc:AlternateContent><mc:Choice Requires="wps">{drawing}</mc:Choice>'
                f'<mc:Fallback><w:pict><v:rect style="width:10pt;height:10pt"><v:textbox>'
                f"<w:txbxContent><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:txbxContent>"
                f"</v:textbox></v:rect></w:pict></mc:Fallback></mc:AlternateContent></w:r>")
    return f"<w:r>{drawing}</w:r>"


def r_sect(rnd) -> str:
    parts = []
    if maybe(rnd, 0.6):
        w, h = rnd.choice([(11906, 16838), (16838, 11906), (9978, 14173), (10433, 14740), (12000, 12000), (11800, 16700)])
        orient = ' w:orient="landscape"' if maybe(rnd, 0.3) else ""
        parts.append(f'<w:pgSz w:w="{w}" w:h="{h}"{orient}/>')
    if maybe(rnd, 0.6):
        parts.append('<w:pgMar ' + " ".join(f'w:{k}="{rnd.choice([1440, 1800, 1134, 1797])}"'
                                           for k in ("top", "right", "bottom", "left") if maybe(rnd, 0.8)) + "/>")
    if maybe(rnd, 0.5):
        num = rnd.choice(['', ' w:num="2"', ' w:num="3"', ' w:num="0"', ' w:num="1.7"'])
        sp = rnd.choice(['', ' w:space="425"', ' w:space="720"'])
        eq = rnd.choice(['', ' w:equalWidth="0"', ' w:equalWidth="false"', ' w:equalWidth="1"'])
        parts.append(f"<w:cols{num}{sp}{eq}/>")
    if maybe(rnd, 0.2):
        side = rnd.choice(["top", "left", "bottom", "right"])
        parts.append(f'<w:pgBorders><w:{side} w:val="{rnd.choice(["single", "none", "double"])}" '
                     f'w:color="{rnd.choice(["FF0000", "auto", "00ff00"])}"/></w:pgBorders>')
    return f"<w:sectPr>{''.join(parts)}</w:sectPr>"


def r_para(rnd, shapes=True) -> str:
    runs = "".join(r_run(rnd) for _ in range(rnd.randint(0, 4)))
    if shapes and maybe(rnd, 0.2):
        runs += r_shape(rnd)
    ppr = r_ppr(rnd)
    if maybe(rnd, 0.1):
        ppr = ppr.replace("</w:pPr>", r_sect(rnd) + "</w:pPr>") if ppr else f"<w:pPr>{r_sect(rnd)}</w:pPr>"
    return f"<w:p>{ppr}{runs}</w:p>"


def r_doc(rnd) -> dict:
    body = []
    for _ in range(rnd.randint(1, 8)):
        if maybe(rnd, 0.1):
            body.append("<w:tbl><w:tr><w:tc>" + r_para(rnd, False) + "</w:tc><w:tc>"
                        + r_para(rnd, False) + "</w:tc></w:tr></w:tbl>")
        else:
            body.append(r_para(rnd))
    if maybe(rnd, 0.8):
        body.append(r_sect(rnd))
    files = {"word/document.xml": f"<w:document {NS}><w:body>{''.join(body)}</w:body></w:document>"}
    if maybe(rnd, 0.6):
        styles = ""
        if maybe(rnd):
            styles += (f'<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="{rnd.choice(FONTS)}"/>'
                       f"</w:rPr></w:rPrDefault></w:docDefaults>")
        for sid, name in rnd.sample([("1", "heading 1"), ("2", "heading 2"), ("a", "Normal"),
                                     ("Title", "Title"), ("15", "副标题"), ("a3", "标题"),
                                     ("3", ""), ("zz", "标题 3")], rnd.randint(0, 8)):
            nm = f'<w:name w:val="{name}"/>' if name else ""
            lvl = f'<w:pPr><w:outlineLvl w:val="{rnd.choice(["0", "1", "9", "x"])}"/></w:pPr>' if not name else ""
            styles += f'<w:style w:type="paragraph" w:styleId="{sid}">{nm}{lvl}</w:style>'
        files["word/styles.xml"] = f"<w:styles {NS}>{styles}</w:styles>"
    for kind, tag in (("header", "hdr"), ("footer", "ftr")):
        for n in range(rnd.randint(0, 2)):
            jc = f'<w:pPr><w:jc w:val="{rnd.choice(["center", "right", "left"])}"/></w:pPr>' if maybe(rnd) else ""
            page = rnd.choice(["", '<w:r><w:instrText> PAGE \\* MERGEFORMAT </w:instrText></w:r>',
                               '<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>',
                               '<w:r><w:instrText>NUMPAGES</w:instrText></w:r>'])
            words = rnd.choice(["", "<w:r><w:t>页眉文字</w:t></w:r>", "<w:r><w:t> </w:t></w:r>"])
            files[f"word/{kind}{n + 1 if n else ''}.xml"] = f"<w:{tag} {NS}><w:p>{jc}{page}{words}</w:p></w:{tag}>"
    return files


def write_zip(path: Path, files: dict):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, text in files.items():
            z.writestr(name, text)


def test_docx(rnd):
    d = WORK / "docx"
    d.mkdir()
    cases = []
    # ① 服务器出的那几道 WPS 题，原样写出去
    from app.services import docx_io, sim, wps_bank
    for key, make in wps_bank.BANK:
        env = {k: v for k, v in make().items() if k != "checks"}
        p = d / f"bank-{len(cases)}.docx"
        p.write_bytes(docx_io.build_docx(env))
        cases.append((f"题库 {key}", p))
    # ② 随机改格式之后再写出去（模拟学生做完题）
    for n in range(40):
        paras = []
        for _ in range(rnd.randint(1, 6)):
            paras.append({**sim.blank_para(), "text": rnd.choice(TEXTS),
                          "font": rnd.choice(FONTS[:-1]), "size": rnd.choice(["二号", "小四", "五号", "三号", "14"]),
                          "align": rnd.choice(["left", "center", "right", "justify"]),
                          "bold": maybe(rnd), "italic": maybe(rnd), "underline": maybe(rnd),
                          "indent": rnd.choice([0, 2, 1.5]), "before": rnd.choice([0, 0.5, 1]),
                          "line": rnd.choice([None, {"type": "fixed", "value": 24},
                                              {"type": "multiple", "value": 1.5}])})
        env = {"paras": paras, "page": {"left": 3.17, "right": 3.17, "top": 2.54, "bottom": 2.54,
                                        "orient": rnd.choice(["portrait", "landscape"])}}
        p = d / f"env-{n}.docx"
        p.write_bytes(docx_io.build_docx(env))
        cases.append((f"改过格式 #{n}", p))
    # ③ 手写的各种 WPS / Word / LibreOffice 写法，随机组合
    for n in range(600):
        p = d / f"fuzz-{n}.docx"
        write_zip(p, r_doc(rnd))
        cases.append((f"随机文档 #{n}", p))
    # ④ 坏文件：不是 zip、zip 里没有 document.xml、XML 坏了
    (d / "bad1.docx").write_bytes(b"not a zip at all")
    write_zip(d / "bad2.docx", {"word/other.xml": "<a/>"})
    write_zip(d / "bad3.docx", {"word/document.xml": "<w:document><unclosed>"})
    write_zip(d / "bad4.docx", {"word/document.xml": f"<w:document {NS}><w:nobody/></w:document>"})
    cases += [("不是 zip", d / "bad1.docx"), ("缺 document.xml", d / "bad2.docx"),
              ("XML 坏了", d / "bad3.docx"), ("没有 body", d / "bad4.docx"),
              ("文件不存在", d / "missing.docx")]
    for name, p in cases:
        check("docx", name, docx.read_docx(p), cpp("docx", p))
    # find_docs：锁文件要跳过，排序按 Windows 路径
    fd = WORK / "finddocs"
    for rel in ("B.docx", "a/x.DOCX", "~$锁.docx", "a/b/c.docx", "中文.docx", "z.doc", "A/y.docx"):
        (fd / rel).parent.mkdir(parents=True, exist_ok=True)
        (fd / rel).write_bytes(b"x")
    check("docx", "find_docs", [str(x) for x in docx.find_docs(fd)],
          [str(Path(x)) for x in cpp("find_docs", fd)])
    for raw in ("heading 1", "Heading1", "标题 2", " Title ", "subtitle", "Normal", "正文", "heading  3", "abc"):
        check("docx", f"style_name {raw!r}", docx.style_name(raw), cpp("style_name", raw))


# ================================================================ 快照
def make_tree(root: Path, rnd: random.Random):
    root.mkdir(parents=True, exist_ok=True)
    (root / snapshot.MARK).write_text("记号\n", encoding="utf-8")
    dirs = [root]
    for i in range(rnd.randint(1, 6)):
        d = rnd.choice(dirs) / rnd.choice(["会徽", "素材", "上交", "网页", f"d{i}", ".hidden", "带 空格"])
        d.mkdir(parents=True, exist_ok=True)
        dirs.append(d)
    samples = {
        "utf8.txt": "一起向未来".encode("utf-8"),
        "bom.txt": "\ufeff一起向未来".encode("utf-8"),
        "gbk.txt": "一起向未来".encode("gbk"),
        "u16.txt": "一起向未来".encode("utf-16"),
        "u16be.txt": b"\xfe\xff" + "冬奥".encode("utf-16-be"),
        "odd16.txt": b"\xff\xfe" + "冬".encode("utf-16-le") + b"\x41",
        "empty.txt": b"",
        "big.txt": ("字" * 30000).encode("utf-8"),
        "bin.dat": bytes(range(256)) * 10,
        "page.HTML": "<title>校园网</title>".encode("utf-8"),
        "gb18030.txt": "𠀀".encode("gb18030"),
        "bad.txt": b"\xff\xfe\xfd\x80\x81",
        "style.css": b"body{color:red}",
        "说明.md": "# 标题\r\n第二行".encode("utf-8"),
        ".txt": b"dot only",
        "noext": b"plain",
        "a.b.json": b'{"k": 1}',
        "~$锁.docx": b"lock",
    }
    for name, data in samples.items():
        if maybe(rnd, 0.6):
            p = rnd.choice(dirs) / name
            p.write_bytes(data)
            if maybe(rnd, 0.2):
                os.chmod(p, 0o444)
            if maybe(rnd, 0.15):
                subprocess.run(["attrib", "+h", str(p)], capture_output=True)


def strip_meta(shot: dict) -> dict:
    shot = json.loads(json.dumps(shot))
    for k in ("at", "seconds"):
        shot.get("meta", {}).pop(k, None)
    return shot


def test_snapshot(rnd):
    for n in range(25):
        root = WORK / f"lab{n}" / "EXAM"
        make_tree(root, rnd)
        check("快照", f"文件夹 #{n}", strip_meta(snapshot.snapshot(root)), strip_meta(cpp("snapshot", root)))
        for p in list(root.rglob("*"))[:12]:
            if p.is_file():
                check("快照", f"read_text {p.name}", snapshot.read_text(p), cpp("read_text", p))
    for raw in ("c:\\EXAM\\\\a\\", "C:/EXAM//b/", " d:/x ", "rel\\path\\", "///", "e:"):
        check("快照", f"norm {raw!r}", snapshot.norm(raw), cpp("norm", raw))
    # 清考场的两道闸
    lab = WORK / "clear" / "EXAM"
    lab.mkdir(parents=True)
    (lab / "x.txt").write_text("1")
    got = cpp("clear_root", lab)
    check("快照", "没记号不肯删", True, "不是考试程序建的" in got and lab.exists())
    cpp("mark_root", lab)
    ro = lab / "只读.txt"
    ro.write_text("1")
    os.chmod(ro, 0o444)
    check("快照", "有记号能删（含只读文件）", "", cpp("clear_root", lab))
    check("快照", "删干净了", False, lab.exists())
    check("快照", "盘符根目录拒绝", True, "盘符根目录" in cpp("clear_root", "C:\\"))


# ================================================================ 终态
def test_states(rnd):
    from app.services import docx_io, sim
    for n in range(15):
        root = WORK / f"st{n}" / "EXAM"
        make_tree(root, rnd)
        (root / "网页").mkdir(exist_ok=True)
        (root / "网页" / "index.html").write_text("<title>校园网</title>", encoding="utf-8")
        (root / "网页" / "style.css").write_text("h1{color:red}", encoding="gbk")
        (root / "网页" / "sub").mkdir(exist_ok=True)
        (root / "网页" / "sub" / "a.js").write_text("var a=1", encoding="utf-8")
        (root / "网页" / "img.png").write_bytes(b"\x89PNG")
        env = {"paras": [{**sim.blank_para(), "text": "标题", "font": "黑体"}]}
        doc_name = rnd.choice(["职业教育.docx", "文档/悯农.docx", ""])
        if doc_name:
            (root / doc_name).parent.mkdir(parents=True, exist_ok=True)
            (root / doc_name).write_bytes(docx_io.build_docx(env))
        if maybe(rnd):
            (root / "另存的.docx").write_bytes(docx_io.build_docx(env))
        paper = [
            {"id": 1, "type": "选择题"},
            {"id": 2, "type": "操作题", "sim": {"kind": "win"}},
            {"id": 3, "type": "操作题", "sim": {"kind": "wps", "open": rnd.choice(["职业教育.docx", "文档/悯农.docx", "不存在.docx", "文档", ""])}},
            {"id": 4, "type": "操作题", "sim": {"kind": "html", "open": rnd.choice(["网页", "网页/index.html", "", "没有"])}},
            {"id": 5, "type": "操作题", "sim": {"kind": "ai"}},
            {"id": 6, "type": "操作题", "sim": {"kind": "drag", "env": {"mode": "slots"}}},
            {"id": "7", "type": "操作题", "sim": {"kind": "drag", "env": {"mode": "ip"}}},
            {"id": 8, "type": "操作题", "sim": {"kind": "win", "manual": True}},
            {"id": 9, "type": "操作题", "sim": {"kind": ""}},
        ]
        chats = {"5": [{"role": "user", "text": "请生成鉴赏"}, {"role": "ai", "text": "好的"}]}
        drags = {"6": {"placed": {"a": ["卡1"]}}, "7": {"placed": {}, "ips": ["192.168.1.2"]}}
        lr = rnd.choice(["C:/EXAM", "C:\\EXAM\\", "", "D:/考试"])
        pf, cf, df = WORK / "paper.json", WORK / "chats.json", WORK / "drags.json"
        pf.write_text(json.dumps(paper, ensure_ascii=False), encoding="utf-8")
        cf.write_text(json.dumps(chats, ensure_ascii=False), encoding="utf-8")
        df.write_text(json.dumps(drags, ensure_ascii=False), encoding="utf-8")
        py = states.collect(paper, root, lr, chats, drags)
        cc = cpp("collect", pf, root, lr, cf, df)
        for got in (py, cc):
            for v in got.values():
                if "meta" in v:
                    v["meta"].pop("at", None)
                    v["meta"].pop("seconds", None)
                if "real_ips" in v:
                    v["real_ips"] = sorted(v["real_ips"])
        check("终态", f"collect #{n} root={lr!r}", py, cc)
        # payload：服务器拿到的是 json 字符串，按内容比
        answers = {"1": "B", "10": "A,C"}
        af, sf = WORK / "answers.json", WORK / "states.json"
        af.write_text(json.dumps(answers, ensure_ascii=False), encoding="utf-8")
        sf.write_text(json.dumps(py, ensure_ascii=False), encoding="utf-8")
        p1 = states.payload(answers, py)
        p2 = cpp("payload", af, sf)
        dec = lambda p: {k: (json.loads(v) if k not in answers else v) for k, v in p.items()}  # noqa: E731
        check("终态", f"payload #{n}", dec(p1), dec(p2))
    check("终态", "local_ipv4", sorted(states.local_ipv4()), sorted(cpp("local_ipv4")))


# ================================================================ 考试包 / 答案包
def test_package(rnd):
    d = WORK / "pkg"
    d.mkdir()
    paper = gen_paper(rnd)
    raw = json.dumps(paper, ensure_ascii=False).encode("utf-8")
    import hashlib
    for n, manifest in enumerate([
        {"title": "期中测验", "duration_min": 45, "exam_id": 12, "server": "http://203.0.113.10:8080/",
         "token": "abc", "logical_root": "C:/EXAM", "shuffle": True, "early_submit": False,
         "paper_sha": hashlib.sha256(raw).hexdigest()[:16], "roster": [{"no": "1", "name": "甲"}]},
        {"duration_min": "30", "paper_sha": "deadbeefdeadbeef"},
        {"title": "", "exam_id": None, "duration_min": None},
    ]):
        p = d / f"卷{n}.ekb"
        with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
            z.writestr("paper.json", raw)
            z.writestr("files/", "")
            z.writestr("files/会徽/", "")
            z.writestr("files/素材/说明.txt", "冬奥会")
            z.writestr("images/读图题.png", b"\x89PNG")
            z.writestr("images/sub/", "")
        pk = package.ExamPackage(p)
        py = {"title": pk.title, "duration_min": pk.duration_min, "early_submit": pk.early_submit,
              "shuffle": pk.shuffle, "exam_id": pk.exam_id, "server": pk.server, "token": pk.token,
              "logical_root": pk.logical_root, "tampered": pk.tampered, "roster": pk.roster(),
              "paper": pk.paper}
        check("考试包", f"属性 #{n}", py, cpp("package", p))
        a, b = d / f"py{n}", d / f"cc{n}"
        n1 = pk.deploy_files(a)
        n2 = cpp("deploy_files", p, b)
        check("考试包", f"铺文件个数 #{n}", n1, n2)
        tree = lambda r: sorted(str(x.relative_to(r)) + ("/" if x.is_dir() else "") for x in r.rglob("*"))  # noqa: E731
        check("考试包", f"铺出来的文件 #{n}", tree(a), tree(b))
        imgs1 = {k: str(Path(v).relative_to(d / f"pi{n}")) for k, v in pk.deploy_images(d / f"pi{n}").items()}
        imgs2 = {k: str(Path(v).relative_to(d / f"ci{n}")) for k, v in cpp("deploy_images", p, d / f"ci{n}").items()}
        check("考试包", f"配图 #{n}", imgs1, imgs2)
    # 答案包：C++ 写的 Python 读得回，反过来也一样
    pk = package.ExamPackage(d / "卷0.ekb")
    body = {"student": {"no": "26090118", "name": "机房18", "cls": "九年级1班"},
            "answers": {"1": "A"}, "snapshot": {"fs": {"a.txt": {"type": "file"}}},
            "started": "2026-12-10 09:00:00", "client": "qt-5.0.0",
            "states": {"2": {"fs": {}}}}
    bf = WORK / "body.json"
    bf.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    out = cpp("write_answer", d / "答卷" / "26090118-机房18.tmp", d / "卷0.ekb", bf)
    ans, shot = package.read_answer(out)
    check("答案包", "C++ 写 → Python 读 扩展名", ".ans", Path(out).suffix)
    for k in ("student", "answers", "started", "client", "states"):
        check("答案包", f"C++ 写 → Python 读 {k}", body[k], ans[k])
    check("答案包", "C++ 写 → Python 读 口令/考试", [pk.token, pk.exam_id, pk.title, pk.logical_root, 1],
          [ans["token"], ans["exam_id"], ans["title"], ans["logical_root"], ans["format"]])
    check("答案包", "C++ 写 → Python 读 快照", body["snapshot"], shot)
    pyout = package.write_answer(d / "答卷" / "py.ans", pk, body["student"], body["answers"],
                                 body["snapshot"], body["started"], body["client"], body["states"])
    got = cpp("read_answer", pyout)
    ans2, _ = package.read_answer(pyout)
    check("答案包", "Python 写 → C++ 读", {"answer": ans2, "snapshot": body["snapshot"],
                                         "seconds": package.answer_seconds(ans2)}, got)


# ================================================================ 存储 / 地址槽 / 地址
def test_store_slot_address(rnd):
    for exam_id, no in (("12", "26090118"), ("考试 1", "张三"), ("a/b", "c:d"), ("x_y-z", "①②")):
        check("存储", f"草稿路径 {exam_id}/{no}", str(store.draft_path(exam_id, no)),
              str(Path(cpp("draft_path", exam_id, no))))
    out = WORK / "log"
    rows = [{"student": {"no": "26090118", "name": "机房18", "cls": "九年级1班"}, "title": "期中,测验",
             "started": "2026-12-10 09:00:00", "file": "a.ans", "uploaded": True},
            {"student": {"no": "1", "name": "带\"引号\"", "cls": ""}, "title": "𠀀生僻字",
             "started": "", "file": "", "uploaded": False}]
    for row in rows:
        f = WORK / "row.json"
        f.write_text(json.dumps(row, ensure_ascii=False), encoding="utf-8")
        cc_lines = cpp("log_sitting", out, f)
        store.log_sitting(out, row["student"], row["title"], row["started"], row["file"], row["uploaded"])
    lines = store.read_log(out)
    # 一行 C++ 写、一行 Python 写，除了交卷时间都该一样
    strip_time = lambda line: ",".join(c for i, c in enumerate(line.split(",")) if i != 6)  # noqa: E731
    check("存储", "考试记录.csv（GBK）表头", lines[0], cc_lines[0])
    check("存储", "考试记录.csv 第一行两边一样", strip_time(lines[1]), strip_time(lines[2]))
    check("存储", "考试记录.csv 第二行两边一样", strip_time(lines[3]), strip_time(lines[4]))
    up = WORK / "up"
    up.mkdir()
    for name in ("b.ans", "a.ans", "C.ANS", "x.txt"):
        (up / name).write_bytes(b"x")
    store.mark_uploaded(up, "a.ans", True, "ok")
    got = cpp("mark_uploaded", up, "b.ans", "0", "失败")
    check("存储", "待补传列表", [str(p) for p in store.pending_uploads(up)], [str(Path(p)) for p in got])
    check("存储", "上传状态.json 两边都读得懂", sorted(store.upload_state(up)), ["a.ans", "b.ans"])

    # 地址槽：C++ 写 Python 读、Python 写 C++ 读，和服务端一个格式
    exe = WORK / "fake.exe"
    exe.write_bytes(b"MZ" + os.urandom(5000) + slot.placeholder().encode("utf-16-le") + os.urandom(3000))
    check("地址槽", "空槽读出空串", "", cpp("slot_read", exe))
    for addr in ("203.0.113.10:8080", "https://exam.example.edu.cn", "[::1]:8000", "a" * 120):
        cc = WORK / "cc.exe"
        cpp("slot_write", exe, cc, addr)
        check("地址槽", f"C++ 写 {addr[:20]} → Python 读", slot.read_file(cc), addr)
        py = WORK / "py.exe"
        py.write_bytes(slot.write(exe.read_bytes(), addr))
        check("地址槽", f"Python 写 {addr[:20]} → C++ 读", addr, cpp("slot_read", py))
        check("地址槽", f"两边写出的字节一样 {addr[:20]}", py.read_bytes(), cc.read_bytes())
    for addr in ("a" * 121, "x/y", "~", "http://a b", "", "1.2.3.4:123456", "host:80/", "ftp://x"):
        check("地址槽", f"valid {addr[:24]!r}", slot.valid(addr), cpp("slot_valid", addr))

    from client import api, shell
    for stem in ("考试客户端@203.0.113.10_8080", "考试客户端@192.168.1.8:8000", "x@exam_example_edu_cn",
                 "考试客户端", "x@", "x@ host_80 ", "a@b@c_1", "StudentClient-qt-5.0.0-IDLogin@10.0.0.1_80"):
        sys_exe, frozen = sys.executable, getattr(sys, "frozen", None)
        try:
            sys.frozen = True
            sys.executable = str(WORK / (stem + ".exe"))
            want = shell.server_from_name()
        finally:
            sys.executable = sys_exe
            if frozen is None:
                del sys.frozen
        check("地址", f"文件名 {stem}", want, cpp("server_from_stem", stem))
    for s in ("192.168.1.8:8000", "localhost", "[::1]:80", "exam.example.edu.cn", "http://exam.x",
              "1.2.3", "::1", "LOCALHOST:8000/", "https://10.0.0.1/path"):
        check("地址", f"is_ip {s}", api.is_ip_address(s), cpp("is_ip", s))
        check("地址", f"bare {s}", api.bare(s), cpp("bare", s))
    check("地址", "设备号 X-Device-Id", api.DEVICE_ID, cpp("device_id"))
    check("地址", "电脑名", api.HOST_NAME, cpp("host_name"))
    for t in ("一起向未来", "𠀀", "😀", "abc", "镕"):
        from client import shell as _s  # noqa: F401
        try:
            t.encode("gbk")
            fits = True
        except UnicodeEncodeError:
            fits = False
        check("编码", f"GBK 能不能表示 {t!r}", fits, cpp("fits_gbk", t))


def main():
    rnd = random.Random(20261210)
    print(f"C++：{CLI}\n临时目录：{WORK}")
    for fn in (test_numbers, test_shuffle, test_docx, test_snapshot, test_states, test_package,
               test_store_slot_address):
        print(f"· {fn.__name__}")
        try:
            fn(rnd)
        except Exception as exc:                            # noqa: BLE001
            import traceback
            traceback.print_exc()
            RESULTS.append((fn.__name__, "崩了", repr(exc)))
    groups: dict = {}
    for g, _, diff in RESULTS:
        ok, bad = groups.get(g, (0, 0))
        groups[g] = (ok + (not diff), bad + bool(diff))
    print("\n分组        一致    不一致")
    for g, (ok, bad) in groups.items():
        print(f"{g:<10}{ok:>6}{bad:>9}")
    total_bad = sum(b for _, b in groups.values())
    print(f"\n共 {len(RESULTS)} 项，不一致 {total_bad} 项")
    report = QT / "tests" / "last_compare.json"
    report.write_text(json.dumps({"total": len(RESULTS), "bad": total_bad,
                                  "groups": {g: {"same": a, "diff": b} for g, (a, b) in groups.items()},
                                  "diffs": [r for r in RESULTS if r[2]]}, ensure_ascii=False, indent=1),
                      encoding="utf-8")
    shutil.rmtree(WORK, ignore_errors=True)
    sys.exit(1 if total_bad else 0)


if __name__ == "__main__":
    main()
