#include "core/docx.h"

#include "core/pathutil.h"
#include "core/pyfmt.h"
#include "core/xmltree.h"
#include "core/zipio.h"

#include <QFileInfo>
#include <QJsonArray>
#include <QRegularExpression>

#include <cmath>
#include <optional>
#include <stdexcept>

// 读的时候比写的时候松：每一项多处找、有兜底，读不出来就用默认值。
// Python 那边会让 read_docx 整个返回 {} 的几种情况（ValueError 等），这里用 Bad 异常表示。

namespace docx {

namespace {

struct Bad : std::runtime_error {
    Bad() : std::runtime_error("docx") {}
};

const QString W = QStringLiteral("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}");
const QString WP = QStringLiteral("{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}");
const QString A = QStringLiteral("{http://schemas.openxmlformats.org/drawingml/2006/main}");
const QString WPS = QStringLiteral("{http://schemas.microsoft.com/office/word/2010/wordprocessingShape}");
const QString MC = QStringLiteral("{http://schemas.openxmlformats.org/markup-compatibility/2006}");
const QString V = QStringLiteral("{urn:schemas-microsoft-com:vml}");
const QString W10 = QStringLiteral("{urn:schemas-microsoft-com:office:word}");
const QString PIC = QStringLiteral("{http://schemas.openxmlformats.org/drawingml/2006/picture}");
const double CM = 567.0;
const double EMU_MM = 36000.0;

using Node = xml::Node;
using Opt = std::optional<QString>;

struct Styles {
    QHash<QString, QString> ids;
    QString east;                          // 文档默认的中文字体（Python 里的 EAST 键）
};

// Python 的真值：None 和空串都是假
bool truthy(const Opt &s) { return s && !s->isEmpty(); }

Opt attr(const Node *n, const QString &key)
{
    if (!n || !n->has(key))
        return std::nullopt;
    return n->get(key);
}

Opt val(const Node *node, const QString &tag, const QString &a = QStringLiteral("val"))
{
    const Node *got = node ? node->find(W + tag) : nullptr;
    if (!got)
        return std::nullopt;
    return attr(got, W + a);
}

bool on(const Node *node, const QString &tag)
{
    if (!node)
        return false;
    const Node *got = node->find(W + tag);
    if (!got)
        return false;
    QString v = got->has(W + "val") ? got->get(W + "val") : QStringLiteral("1");
    v = v.toLower();
    return !(v == "0" || v == "false" || v == "off");
}

double num(const Opt &text, double def = 0.0)
{
    if (!text)
        return def;
    auto got = py::toFloat(*text);
    return got ? *got : def;
}

// Python int(float)：nan → ValueError，inf → OverflowError
int toInt(double x)
{
    if (!std::isfinite(x))
        throw Bad();
    return int(std::trunc(x));
}

QString strip(const QString &s) { return s.trimmed(); }

struct PtName { double pt; const char *name; };
const PtName PT_SIZE[] = {
    {42, "初号"}, {36, "小初"}, {26, "一号"}, {24, "小一"}, {22, "二号"}, {18, "小二"},
    {16, "三号"}, {15, "小三"}, {14, "四号"}, {12, "小四"}, {10.5, "五号"}, {9, "小五"},
    {7.5, "六号"}, {6.5, "小六"}, {5.5, "七号"}, {5, "八号"}};

QString alignBack(const QString &a, const QString &def)
{
    static const QHash<QString, QString> m = {
        {"left", "left"}, {"start", "left"}, {"center", "center"}, {"right", "right"},
        {"end", "right"}, {"both", "justify"}, {"distribute", "distribute"}};
    return m.value(a, def);
}

QString styleBack(const QString &s)
{
    static const QHash<QString, QString> m = {
        {"Normal", "正文"}, {"Heading1", "标题1"}, {"Heading2", "标题2"},
        {"Heading3", "标题3"}, {"a", "正文"}};
    return m.value(s);
}

QString sizeName(const Opt &halfPoints)
{
    double pt = num(halfPoints, 21) / 2;
    for (const auto &p : PT_SIZE)
        if (std::fabs(p.pt - pt) < 0.01)
            return QString::fromUtf8(p.name);
    if (py::isInteger(pt))
        return QString::number(qint64(pt));
    return py::floatRepr(pt);
}

QString fontOf(const Node *rpr)
{
    const Node *fonts = rpr ? rpr->find(W + "rFonts") : nullptr;
    if (!fonts)
        return QString();
    for (const char *a : {"eastAsia", "ascii", "hAnsi", "cs"}) {
        Opt got = attr(fonts, W + a);
        if (truthy(got))
            return *got;
    }
    return QString();
}

bool isFalsy(const QJsonValue &v)
{
    switch (v.type()) {
    case QJsonValue::Null:
    case QJsonValue::Undefined: return true;
    case QJsonValue::Bool: return !v.toBool();
    case QJsonValue::Double: return v.toDouble() == 0;
    case QJsonValue::String: return v.toString().isEmpty();
    case QJsonValue::Array: return v.toArray().isEmpty();
    case QJsonValue::Object: return v.toObject().isEmpty();
    }
    return true;
}

void applyRpr(QJsonObject &para, const Node *rpr)
{
    if (!rpr)
        return;
    QString font = fontOf(rpr);
    if (!font.isEmpty() && para.value("font").toString() == QStringLiteral("宋体"))
        para["font"] = font;
    Opt size = val(rpr, "sz");
    if (truthy(size) && para.value("size").toString() == QStringLiteral("五号"))
        para["size"] = sizeName(size);
    for (auto kv : {std::pair<const char *, const char *>{"bold", "b"}, {"italic", "i"}, {"strike", "strike"}})
        if (on(rpr, kv.second))
            para[kv.first] = true;
    if (rpr->find(W + "u")) {
        Opt uv = val(rpr, "u");
        QString u = truthy(uv) ? *uv : QStringLiteral("single");
        para["underline"] = u != "none";
        if (u != "none" && isFalsy(para.value("u")))
            para["u"] = u;
    }
    Opt vert = val(rpr, "vertAlign");
    if (vert && *vert == "superscript")
        para["sup"] = true;
    else if (vert && *vert == "subscript")
        para["sub"] = true;
    Opt color = val(rpr, "color");
    if (truthy(color)) {
        QString low = color->toLower();
        if (low != "auto" && low != "000000" && isFalsy(para.value("color")))
            para["color"] = "#" + low;
    }
    Opt high = val(rpr, "highlight");
    if (truthy(high) && *high != "none" && isFalsy(para.value("highlight")))
        para["highlight"] = *high;
    const Node *shd = rpr->find(W + "shd");
    if (shd && isFalsy(para.value("shading"))) {
        Opt f = attr(shd, W + "fill");
        QString fill = truthy(f) ? *f : QString();
        QString low = fill.toLower();
        if (!fill.isEmpty() && low != "auto" && low != "ffffff")
            para["shading"] = "#" + low;
    }
}

void readPpr(QJsonObject &para, const Node *ppr, const Styles &styles, double textPt)
{
    if (!ppr)
        return;
    Opt style = val(ppr, "pStyle");
    if (truthy(style)) {
        QString got = styles.ids.value(*style);
        if (got.isEmpty())
            got = styleBack(*style);
        if (got.isEmpty())
            got = styleName(*style);
        para["style"] = got;
    }
    if (const Node *numPr = ppr->find(W + "numPr")) {
        Opt n = val(numPr, "numId");
        QString id = truthy(n) ? *n : QStringLiteral("1");
        para["bullet"] = id == "2" ? "number" : "dot";
    }
    if (ppr->find(W + "pBdr"))
        para["border"] = true;
    Opt align = val(ppr, "jc");
    if (truthy(align))
        para["align"] = alignBack(*align, "left");

    double pt = 10.5;
    const Node *rpr = ppr->find(W + "rPr");
    if (rpr) {
        Opt size = val(rpr, "sz");
        if (truthy(size))
            pt = num(size, 21) / 2;
    }
    if (textPt)
        pt = textPt;

    if (const Node *ind = ppr->find(W + "ind")) {
        const char *keys[3][3] = {{"indent", "firstLineChars", "firstLine"},
                                  {"left", "leftChars", "left"},
                                  {"right", "rightChars", "right"}};
        for (auto &k : keys) {
            Opt chars = attr(ind, W + k[1]);
            if (chars) {
                para[k[0]] = py::round(num(chars) / 100, 2);
            } else if (Opt tw = attr(ind, W + k[2])) {
                if (pt == 0)
                    throw Bad();                   // Python 这里是 ZeroDivisionError
                para[k[0]] = py::round(num(tw) / (pt * 20), 2);
            }
        }
    }

    if (const Node *sp = ppr->find(W + "spacing")) {
        const char *keys[2][3] = {{"before", "beforeLines", "before"}, {"after", "afterLines", "after"}};
        for (auto &k : keys) {
            Opt lines = attr(sp, W + k[1]);
            if (lines)
                para[k[0]] = py::round(num(lines) / 100, 2);
            else if (Opt tw = attr(sp, W + k[2]))
                para[k[0]] = py::round(num(tw) / 240, 2);
        }
        Opt line = attr(sp, W + "line");
        Opt rule = attr(sp, W + "lineRule");
        if (line) {
            static const QHash<QString, QString> RULE_BACK = {
                {"exact", "fixed"}, {"atLeast", "least"}, {"auto", "multiple"}};
            QString r = truthy(rule) ? *rule : QStringLiteral("auto");
            QString kind = RULE_BACK.value(r, "multiple");
            double value = kind == "multiple" ? num(line) / 240 : num(line) / 20;
            para["line"] = QJsonObject{{"type", kind}, {"value", py::round(value, 2)}};
        }
    }

    applyRpr(para, rpr);
}

bool skipTag(const QString &tag)
{
    return tag == W + "drawing" || tag == W + "pict" || tag == W + "del"
        || tag == W + "txbxContent" || tag == MC + "AlternateContent" || tag == W + "object";
}

void ownRuns(const Node *node, std::vector<const Node *> &out)
{
    for (const auto &c : node->children) {
        if (skipTag(c->tag) || c->tag == W + "pPr")
            continue;
        if (c->tag == W + "r")
            out.push_back(c.get());
        else
            ownRuns(c.get(), out);
    }
}

std::vector<const Node *> ownRuns(const Node *node)
{
    std::vector<const Node *> out;
    ownRuns(node, out);
    return out;
}

QString runText(const Node *run)
{
    QString out;
    for (const auto &item : run->children) {
        if (item->tag == W + "t")
            out += item->text;
        else if (item->tag == W + "tab")
            out += QLatin1Char('\t');
    }
    return out;
}

bool hasCjk(const QString &text)
{
    for (QChar c : text) {
        ushort u = c.unicode();
        if ((u >= 0x3400 && u <= 0x9fff) || (u >= 0xf900 && u <= 0xfaff))
            return true;
    }
    return false;
}

QString eastFont(const Node *rpr, const QString &text, const QString &east)
{
    const Node *fonts = rpr ? rpr->find(W + "rFonts") : nullptr;
    if (fonts) {
        Opt e = attr(fonts, W + "eastAsia");
        if (truthy(e))
            return *e;
    }
    if (hasCjk(text))
        return east;
    return fontOf(rpr);
}

QJsonObject runFmt(const Node *run, const QString &east = QStringLiteral("宋体"))
{
    const Node *rpr = run->find(W + "rPr");
    if (!rpr)
        return {};
    QJsonObject got;
    QString font = eastFont(rpr, runText(run), east);
    if (!font.isEmpty())
        got["font"] = font;
    Opt size = val(rpr, "sz");
    if (truthy(size))
        got["size"] = sizeName(size);
    for (auto kv : {std::pair<const char *, const char *>{"bold", "b"}, {"italic", "i"}, {"strike", "strike"}})
        if (rpr->find(W + kv.second))
            got[kv.first] = on(rpr, kv.second);
    if (rpr->find(W + "u")) {
        Opt uv = val(rpr, "u");
        QString u = truthy(uv) ? *uv : QStringLiteral("single");
        got["underline"] = u != "none";
        got["u"] = u == "none" ? QString() : u;
    }
    Opt color = val(rpr, "color");
    if (truthy(color)) {
        QString low = color->toLower();
        got["color"] = (low == "auto" || low == "000000") ? QString() : "#" + low;
    }
    return got;
}

QJsonObject readPara(const Node *node, const Styles &styles)
{
    QJsonObject para = blankPara();
    double textPt = 0.0;
    const auto runs = ownRuns(node);
    for (const Node *run : runs) {
        Opt size = val(run->find(W + "rPr"), "sz");
        if (truthy(size) && !strip(runText(run)).isEmpty()) {
            textPt = num(size, 21) / 2;
            break;
        }
    }
    readPpr(para, node->find(W + "pPr"), styles, textPt);

    QString east = styles.east.isEmpty() ? QStringLiteral("宋体") : styles.east;
    QString texts;
    QJsonArray out;
    const Node *firstRpr = nullptr;
    bool haveFirst = false;
    for (const Node *run : runs) {
        if (!haveFirst) {
            firstRpr = run->find(W + "rPr");
            haveFirst = firstRpr != nullptr;   // Python: first_rpr 是 None 时下一个 run 接着试
        }
        QString text = runText(run);
        texts += text;
        if (!strip(text).isEmpty()) {
            QJsonObject r = runFmt(run, east);
            r["text"] = text;
            out.append(r);
        }
    }
    applyRpr(para, firstRpr);
    if (!out.isEmpty()) {
        QString f = out[0].toObject().value("font").toString();
        if (!f.isEmpty())
            para["font"] = f;
    }
    para["text"] = texts;
    para["runs"] = out;
    return para;
}

// ---------------------------------------------------------------- 图形
std::pair<QString, QJsonArray> shapeText(const Node *node)
{
    QString texts;
    QJsonArray fonts;
    for (const Node *box : node->iter(W + "txbxContent")) {
        for (const Node *p : box->iter(W + "p")) {
            for (const Node *run : ownRuns(p)) {
                QString text = runText(run);
                texts += text;
                if (!strip(text).isEmpty())
                    fonts.append(runFmt(run).value("font").toString());
            }
            texts += QLatin1Char('\n');
        }
    }
    return {strip(texts), fonts};
}

double ptOf(const QString &css, const QString &key)
{
    QRegularExpression re(QRegularExpression::escape(key)
                          + QStringLiteral("\\s*:\\s*([0-9.]+)\\s*(pt|mm|cm|in|px)?"));
    auto m = re.match(css);
    if (!m.hasMatch())
        return 0.0;
    auto value = py::toFloat(m.captured(1));
    if (!value)
        throw Bad();                           // Python float() 抛 ValueError
    QString unit = m.captured(2).isEmpty() ? QStringLiteral("pt") : m.captured(2);
    double perMm = unit == "pt" ? 72 / 25.4 : unit == "mm" ? 1 : unit == "cm" ? 0.1
                 : unit == "in" ? 1 / 25.4 : 96 / 25.4;
    return py::round(*value / perMm, 1);
}

QJsonObject drawingShape(const Node *holder)
{
    const Node *ext = holder->find(WP + "extent");
    QJsonObject shape{{"kind", "shape"}, {"text", ""}, {"fonts", QJsonArray()},
                      {"width_mm", ext ? py::round(num(attr(ext, "cx")) / EMU_MM, 1) : 0.0},
                      {"height_mm", ext ? py::round(num(attr(ext, "cy")) / EMU_MM, 1) : 0.0}};
    if (holder->tag == WP + "inline") {
        shape["wrap"] = "inline";
    } else {
        // 水平位置（4.20.1，和 Python 版 docx.py 一致）：判「把图片移到某段文字右侧」用
        if (const Node *posH = holder->find(WP + "positionH")) {
            shape["h_rel"] = posH->get("relativeFrom");
            const Node *align = posH->find(WP + "align");
            const Node *off = posH->find(WP + "posOffset");
            if (align && !align->text.trimmed().isEmpty())
                shape["h_align"] = align->text.trimmed();
            if (off && !off->text.trimmed().isEmpty())
                shape["h_mm"] = py::round(num(off->text.trimmed()) / EMU_MM, 1);
        }
        QString wrap = "front";
        const char *tags[4][2] = {{"wrapSquare", "square"}, {"wrapTight", "tight"},
                                  {"wrapThrough", "through"}, {"wrapTopAndBottom", "topAndBottom"}};
        for (auto &t : tags)
            if (holder->find(WP + t[0]))
                wrap = t[1];
        if (wrap == "front") {
            QString b = holder->has("behindDoc") ? holder->get("behindDoc") : QStringLiteral("None");
            if (b == "1" || b == "true")
                wrap = "behind";
        }
        shape["wrap"] = wrap;
    }
    auto [text, fonts] = shapeText(holder);
    shape["text"] = text;
    shape["fonts"] = fonts;
    const Node *body = holder->find(".//" + WPS + "bodyPr");
    if (holder->find(".//" + PIC + "pic")) {
        shape["kind"] = "image";
    } else if (body && ((body->has("fromWordArt") && (body->get("fromWordArt") == "1"
                                                      || body->get("fromWordArt") == "true"))
                        || body->find(A + "prstTxWarp"))) {
        shape["kind"] = "wordart";
    } else if (!text.isEmpty() || holder->find(".//" + WPS + "txbx")) {
        shape["kind"] = "textbox";
    }
    return shape;
}

QJsonObject vmlShape(const Node *node)
{
    Opt s = attr(node, "style");
    QString css = truthy(s) ? *s : QString();
    QJsonObject shape{{"kind", "shape"}, {"width_mm", ptOf(css, "width")},
                      {"height_mm", ptOf(css, "height")}, {"wrap", "inline"}};
    if (QString(css).remove(QLatin1Char(' ')).contains("position:absolute"))
        shape["wrap"] = "front";
    if (const Node *wrap = node->find(W10 + "wrap")) {
        static const QHash<QString, QString> VML_WRAP = {
            {"square", "square"}, {"tight", "tight"}, {"through", "through"},
            {"topAndBottom", "topAndBottom"}, {"top-and-bottom", "topAndBottom"}};
        Opt t = attr(wrap, "type");
        QString type = truthy(t) ? *t : QString();
        shape["wrap"] = VML_WRAP.value(type, shape.value("wrap").toString());
    }
    auto [text, fonts] = shapeText(node);
    shape["text"] = text;
    shape["fonts"] = fonts;
    if (const Node *path = node->find(V + "textpath")) {
        shape["kind"] = "wordart";
        if (text.isEmpty()) {
            Opt str = attr(path, "string");
            shape["text"] = truthy(str) ? *str : QString();
        }
    } else if (node->find(V + "imagedata")) {
        shape["kind"] = "image";
    } else if (node->find(V + "textbox")) {
        shape["kind"] = "textbox";
    }
    return shape;
}

void shapesWalk(const Node *el, int at, QJsonArray &out)
{
    for (const auto &c : el->children) {
        if (c->tag == MC + "Fallback")
            continue;
        if (c->tag == WP + "anchor" || c->tag == WP + "inline") {
            QJsonObject got = drawingShape(c.get());
            got["para"] = at;
            out.append(got);
            continue;
        }
        if (c->tag == V + "shape" || c->tag == V + "rect" || c->tag == V + "roundrect") {
            QJsonObject got = vmlShape(c.get());
            got["para"] = at;
            out.append(got);
            continue;
        }
        shapesWalk(c.get(), at, out);
    }
}

// ---------------------------------------------------------------- 页面 / 分节
QString paperName(const Opt &width, const Opt &height)
{
    double w = num(width), h = num(height);
    if (!w || !h)
        return QString();
    double lo = qMin(w, h), hi = qMax(w, h);
    struct P { const char *name; double w, h; };
    const P sizes[] = {{"A3", 16838, 23811}, {"A4", 11906, 16838}, {"A5", 8391, 11906},
                       {"B4", 14570, 20636}, {"B5", 9978, 14173}, {"Letter", 12240, 15840},
                       {"16开", 10433, 14740}};
    for (const auto &p : sizes)
        if (std::fabs(lo - p.w) <= 220 && std::fabs(hi - p.h) <= 220)
            return QString::fromUtf8(p.name);
    return QString();
}

std::pair<QJsonObject, int> readSect(const Node *sect)
{
    QJsonObject page;
    int columns = 1;
    if (!sect)
        return {page, columns};
    if (const Node *mar = sect->find(W + "pgMar")) {
        for (const char *key : {"left", "right", "top", "bottom"}) {
            Opt got = attr(mar, W + key);
            if (got)
                page[key] = py::round(num(got) / CM, 2);
        }
    }
    if (const Node *size = sect->find(W + "pgSz")) {
        page["orient"] = attr(size, W + "orient").value_or(QString()) == "landscape" ? "landscape" : "portrait";
        QString got = paperName(attr(size, W + "w"), attr(size, W + "h"));
        if (!got.isEmpty())
            page["size"] = got;
    }
    if (const Node *cols = sect->find(W + "cols")) {
        double n = num(attr(cols, W + "num"), 1);
        columns = toInt(n ? n : 1);
    }
    if (const Node *borders = sect->find(W + "pgBorders")) {
        for (const char *side : {"top", "left", "bottom", "right"}) {
            const Node *got = borders->find(W + side);
            if (!got)
                continue;
            Opt v = attr(got, W + "val");
            QString vs = truthy(v) ? *v : QStringLiteral("none");
            if (vs == "none" || vs == "nil")
                continue;
            Opt c = attr(got, W + "color");
            QString color = (truthy(c) ? *c : QStringLiteral("auto")).toLower();
            page["border"] = QJsonObject{{"val", v ? QJsonValue(*v) : QJsonValue()},
                                         {"color", color == "auto" ? QString() : "#" + color}};
            break;
        }
    }
    return {page, columns};
}

QJsonObject colsOf(const Node *sect)
{
    const Node *cols = sect ? sect->find(W + "cols") : nullptr;
    if (!cols)
        return QJsonObject{{"num", 1}, {"space", 0}, {"equal", true}};
    double n = num(attr(cols, W + "num"), 1);
    QString eq = (attr(cols, W + "equalWidth").value_or(QStringLiteral("1"))).toLower();
    return QJsonObject{{"num", toInt(n ? n : 1)},
                       {"space", num(attr(cols, W + "space"), 425)},
                       {"equal", !(eq == "0" || eq == "false")}};
}

QString partText(const zipio::Reader &zf, const QRegularExpression &pattern)
{
    QStringList out;
    for (const QString &name : zf.names()) {
        if (!pattern.match(name).hasMatch())
            continue;
        auto root = xml::parse(zf.read(name));
        if (!root)
            continue;
        QString all;
        for (const Node *t : root->iter(W + "t"))
            all += t->text;
        out << all;
    }
    QStringList keep;
    for (const QString &x : out)
        if (!strip(x).isEmpty())
            keep << x;
    return strip(keep.join(QLatin1Char('\n')));
}

std::pair<QString, QString> partInfo(const zipio::Reader &zf, const QRegularExpression &pattern)
{
    QString align, pageNumber;
    QStringList names = zf.names();
    std::sort(names.begin(), names.end());
    static const QRegularExpression PAGE(QStringLiteral("\\bPAGE\\b"),
                                         QRegularExpression::UseUnicodePropertiesOption);
    for (const QString &name : names) {
        if (!pattern.match(name).hasMatch())
            continue;
        auto root = xml::parse(zf.read(name));
        if (!root)
            continue;
        for (const Node *p : root->iter(W + "p")) {
            Opt jcv = val(p->find(W + "pPr"), "jc");
            QString jc = alignBack(truthy(jcv) ? *jcv : QStringLiteral("left"), "left");
            QStringList code;
            for (const Node *f : p->iter(W + "fldSimple"))
                code << f->get(W + "instr");
            for (const Node *t : p->iter(W + "instrText"))
                code << t->text;
            if (PAGE.match(code.join(QLatin1Char(' '))).hasMatch() && pageNumber.isEmpty())
                pageNumber = jc;
            QString all;
            for (const Node *t : p->iter(W + "t"))
                all += t->text;
            if (!strip(all).isEmpty() && align.isEmpty())
                align = jc;
        }
    }
    return {align, pageNumber};
}

Styles readStyles(const zipio::Reader &zf)
{
    Styles out;
    if (!zf.has("word/styles.xml"))
        return out;
    auto root = xml::parse(zf.read("word/styles.xml"));
    if (!root)
        return out;
    const Node *fonts = root->find(W + "docDefaults/" + W + "rPrDefault/" + W + "rPr/" + W + "rFonts");
    if (fonts) {
        Opt e = attr(fonts, W + "eastAsia");
        if (truthy(e))
            out.east = *e;
    }
    for (const Node *st : root->iter(W + "style")) {
        Opt sid = attr(st, W + "styleId");
        if (!truthy(sid))
            continue;
        Opt name = val(st, "name");
        if (truthy(name)) {
            out.ids[*sid] = styleName(*name);
            continue;
        }
        Opt level = val(st->find(W + "pPr"), "outlineLvl");
        if (level && !level->isEmpty()) {
            bool digits = true;
            for (QChar c : *level)
                if (!c.isDigit())
                    digits = false;
            if (digits) {
                bool ok = false;
                int lv = level->toInt(&ok);
                if (ok && lv < 9)
                    out.ids[*sid] = QStringLiteral("标题%1").arg(lv + 1);
            }
        }
    }
    return out;
}

QJsonObject readDocxOrThrow(const QString &path)
{
    if (!QFileInfo::exists(path))
        return {};
    zipio::Reader zf(path);
    if (!zf.ok())
        return {};
    if (!zf.has("word/document.xml"))
        return {};
    auto root = xml::parse(zf.read("word/document.xml"));
    if (!root)
        return {};
    const Node *body = root->find(W + "body");
    if (!body)
        return {};
    Styles styles = readStyles(zf);
    QJsonArray paras, shapes;
    std::vector<int> pending;

    auto close = [&](const Node *sect) {
        QJsonObject cols = colsOf(sect);
        for (int i : pending) {
            QJsonObject p = paras[i].toObject();
            p["cols"] = cols;
            paras[i] = p;
        }
        pending.clear();
    };

    for (const auto &nodeHolder : body->children) {
        const Node *node = nodeHolder.get();
        if (node->tag == W + "p") {
            QJsonArray got;
            shapesWalk(node, paras.size(), got);
            for (const auto &s : got)
                shapes.append(s);
            pending.push_back(paras.size());
            paras.append(readPara(node, styles));
            if (const Node *sect = node->find(W + "pPr/" + W + "sectPr"))
                close(sect);
        } else if (node->tag == W + "tbl") {
            for (const Node *p : node->iter(W + "p")) {
                pending.push_back(paras.size());
                paras.append(readPara(p, styles));
            }
        }
    }
    close(body->find(W + "sectPr"));
    auto [page, columns] = readSect(body->find(W + "sectPr"));
    static const QRegularExpression HEAD(QStringLiteral("^word/header\\d*\\.xml$"));
    static const QRegularExpression FOOT(QStringLiteral("^word/footer\\d*\\.xml$"));
    auto head = partInfo(zf, HEAD);
    auto foot = partInfo(zf, FOOT);
    return QJsonObject{
        {"paras", paras},
        {"page", page},
        {"columns", columns},
        {"header", partText(zf, HEAD)},
        {"footer", partText(zf, FOOT)},
        {"header_align", head.first},
        {"footer_align", foot.first},
        {"page_number", foot.second.isEmpty() ? head.second : foot.second},
        {"shapes", shapes},
    };
}

} // namespace

QJsonObject blankPara()
{
    return QJsonObject{
        {"text", ""}, {"font", "宋体"}, {"size", "五号"}, {"bold", false},
        {"italic", false}, {"underline", false}, {"color", ""}, {"align", "left"},
        {"indent", 0}, {"left", 0}, {"right", 0}, {"line", QJsonValue()}, {"before", 0},
        {"after", 0}, {"strike", false}, {"sup", false}, {"sub", false},
        {"highlight", ""}, {"shading", ""}, {"border", false}, {"bullet", "none"},
        {"style", "正文"}};
}

QString styleName(const QString &raw)
{
    QString s = raw;
    s.remove(QRegularExpression(QStringLiteral("\\s+"), QRegularExpression::UseUnicodePropertiesOption));
    QString low = s.toLower();
    static const QRegularExpression HEAD(QStringLiteral("^(?:heading|标题)(\\d)$"));
    auto m = HEAD.match(low);
    if (m.hasMatch())
        return QStringLiteral("标题") + m.captured(1);
    if (low == "title")
        return QStringLiteral("标题");
    if (low == "subtitle")
        return QStringLiteral("副标题");
    if (low == "normal")
        return QStringLiteral("正文");
    return s;
}

QJsonObject readDocx(const QString &path)
{
    try {
        return readDocxOrThrow(path);
    } catch (...) {
        return {};
    }
}

QStringList findDocs(const QString &root)
{
    QStringList out;
    for (const QString &rel : pathutil::rglobSorted(root)) {
        QFileInfo fi(pathutil::join(root, rel));
        if (fi.isFile() && pathutil::suffix(fi.fileName()).toLower() == ".docx"
            && !fi.fileName().startsWith("~$"))
            out << fi.filePath();
    }
    return out;
}

} // namespace docx
