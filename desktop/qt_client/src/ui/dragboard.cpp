#include "ui/dragboard.h"

#include "ui/common.h"
#include "ui/theme.h"

#include <QFontMetricsF>
#include <QHBoxLayout>
#include <QJsonArray>
#include <QLabel>
#include <QLineEdit>
#include <QMouseEvent>
#include <QPainter>
#include <QPainterPath>
#include <QProcess>
#include <QPushButton>
#include <QRegularExpression>
#include <QVBoxLayout>

#include <cmath>
#include <windows.h>

// 颜色跟着书卷：卡片是浅橙底，热区是原考试系统那种绿色虚线框
static const QColor CHIP("#F8E9E1");
static const QColor CHIP_EDGE("#D9A58E");
static const QColor CHIP_TEXT("#5A2E1E");
static const QColor SLOT_EDGE("#4E8A55");
static const QColor SLOT_FILL("#F3F8F2");
static const QColor ZONE_EDGE("#8A7B6B");
static const QColor NOTE("#FFF8E6");
static const qreal PAD = 12, CHIP_H = 30, DIAMOND_H = 40, GAP = 10;

static QString str(const QJsonValue &v) { return v.toVariant().toString(); }

DragBoard::DragBoard(const QJsonObject &e, const QJsonObject &state, Changed cb, QWidget *parent)
    : QWidget(parent), env(e), onChange(std::move(cb))
{
    mode = env.value("mode").toString();
    if (mode.isEmpty())
        mode = QStringLiteral("diagram");
    QJsonObject pl = state.value("placed").toObject();
    for (auto it = pl.begin(); it != pl.end(); ++it) {
        QStringList got;
        for (const auto &x : it.value().toArray())
            got << str(x);
        placed.insert(it.key(), got);
    }
    for (const auto &v : env.value("items").toArray()) {
        QJsonObject it = v.toObject();
        QString id = str(it.value("id"));
        items.insert(id, it);
        itemOrder << id;
    }
    for (const auto &v : env.value("slots").toArray()) {
        QJsonObject s = v.toObject();
        QString id = str(s.value("id"));
        slotMap.insert(id, s);
        slotOrder << id;
    }
    font = theme::font(13);
    // 代码用等宽：英文 Consolas（Win7 起都带），中文落到思源黑体。不用新宋体：不要衬线字
    codeFont = QFont(QStringLiteral("Consolas"));
    codeFont.setFamilies(QStringList{QStringLiteral("Consolas")} + theme::families());
    codeFont.setStyleHint(QFont::Monospace);
    codeFont.setPixelSize(15);
    setMouseTracking(false);
    setAttribute(Qt::WA_OpaquePaintEvent, false);
    layoutAll();
}

QSize DragBoard::sizeHint() const { return QSize(int(boardW) + 2, int(boardH + PAD)); }

QString DragBoard::where(const QString &iid) const
{
    for (auto it = placed.begin(); it != placed.end(); ++it)
        if (it.value().contains(iid))
            return it.key();
    return {};
}

void DragBoard::place(const QString &iid, const QString &sid)
{
    for (auto &got : placed)
        got.removeAll(iid);
    if (!sid.isEmpty()) {
        int cap = qMax(1, slotMap.value(sid).value("cap").toVariant().toInt());
        QStringList &here = placed[sid];
        while (here.size() >= cap)           // 满了：最早放进去的那张退回素材区
            here.removeFirst();
        here << iid;
    }
    for (auto it = placed.begin(); it != placed.end();) {
        if (it.value().isEmpty())
            it = placed.erase(it);
        else
            ++it;
    }
    layoutAll();
    update();
    QJsonObject out;
    for (auto it = placed.begin(); it != placed.end(); ++it)
        out.insert(it.key(), QJsonArray::fromStringList(it.value()));
    onChange({{"placed", out}});
}

QSizeF DragBoard::chipSize(const QJsonObject &it) const
{
    QFontMetricsF fm(mode == QLatin1String("code") ? codeFont : font);
    qreal w = qMax<qreal>(70, fm.horizontalAdvance(str(it.value("text"))) + 24);
    if (it.value("shape").toString() == QLatin1String("diamond"))
        return {w + 30, DIAMOND_H};
    return {w, CHIP_H};
}

void DragBoard::layoutAll()
{
    chips.clear();
    slotBox.clear();
    top = palette();
    if (mode == QLatin1String("code")) {
        boardH = codeRows(top);
        boardW = 720;
    } else {
        boardW = env.value("w").toDouble(720);
        if (boardW <= 0)
            boardW = 720;
        qreal h = env.value("h").toDouble(400);
        boardH = top + (h > 0 ? h : 400);
        slotAreas(top);
    }
    setFixedSize(int(boardW) + 2, int(boardH + PAD));
}

// 素材区：还没放进热区的卡片排在最上面，一行放不下就换行
qreal DragBoard::palette()
{
    qreal x = PAD, y = PAD + 20, rowH = CHIP_H;
    bool any = false;
    for (const QString &id : itemOrder) {
        if (!where(id).isEmpty())
            continue;
        any = true;
        QSizeF s = chipSize(items[id]);
        if (x + s.width() > 700 && x > PAD) {
            x = PAD;
            y += rowH + GAP;
            rowH = CHIP_H;
        }
        chips << Chip{id, QRectF(QPointF(x, y), s)};
        x += s.width() + GAP;
        rowH = qMax(rowH, s.height());
    }
    Q_UNUSED(any);
    return y + rowH + PAD + PAD;
}

void DragBoard::putSlot(const QString &sid, const QRectF &r)
{
    slotBox.insert(sid, r);
    const QStringList inside = placed.value(sid);
    if (inside.isEmpty())
        return;
    int cap = qMax(1, slotMap.value(sid).value("cap").toVariant().toInt());
    if (cap == 1) {
        if (!items.contains(inside.first()))
            return;
        QSizeF s = chipSize(items[inside.first()]);
        qreal cw = mode == QLatin1String("code") ? r.width() - 6 : s.width();
        cw = qMin(cw, r.width() - 6);
        qreal ch = qMin(s.height(), r.height() - 6);
        chips << Chip{inside.first(), QRectF(r.x() + (r.width() - cw) / 2, r.y() + (r.height() - ch) / 2, cw, ch)};
        return;
    }
    // 能放很多张的大框（归类题）：卡片排成几行
    qreal cx = r.x() + 10, cy = r.y() + 30;
    for (const QString &iid : inside) {
        if (!items.contains(iid))
            continue;
        QSizeF s = chipSize(items[iid]);
        if (cx + s.width() > r.right() - 8) {
            cx = r.x() + 10;
            cy += CHIP_H + 8;
        }
        chips << Chip{iid, QRectF(QPointF(cx, cy), s)};
        cx += s.width() + 8;
    }
}

void DragBoard::slotAreas(qreal t)
{
    for (const QString &sid : slotOrder) {
        QJsonObject s = slotMap[sid];
        putSlot(sid, QRectF(s.value("x").toDouble(), s.value("y").toDouble() + t, s.value("w").toDouble(),
                            s.value("h").toDouble()));
    }
}

qreal DragBoard::codeRows(qreal t)
{
    qreal y = t + 4;
    QFontMetricsF fm(codeFont);
    for (const auto &rowV : env.value("rows").toArray()) {
        qreal x = 20;
        for (const auto &seg : rowV.toArray()) {
            if (seg.isObject()) {
                QString sid = str(seg.toObject().value("slot"));
                qreal w = slotMap.value(sid).value("w").toDouble(110);
                if (w <= 0)
                    w = 110;
                putSlot(sid, QRectF(x, y, w, 28));
                x += w + 4;
            } else {
                x += fm.horizontalAdvance(str(seg));
            }
        }
        y += 34;
    }
    return y + 6;
}

void DragBoard::drawShape(QPainter &p, const QString &shape, const QRectF &r) const
{
    if (shape == QLatin1String("diamond")) {
        QPolygonF poly(QVector<QPointF>{{r.center().x(), r.top()}, {r.right(), r.center().y()}, {r.center().x(), r.bottom()}, {r.left(), r.center().y()}});
        p.drawPolygon(poly);
    } else if (shape == QLatin1String("para")) {
        qreal k = qMin<qreal>(14, r.width() / 6);
        QPolygonF poly(QVector<QPointF>{{r.left() + k, r.top()}, {r.right(), r.top()}, {r.right() - k, r.bottom()}, {r.left(), r.bottom()}});
        p.drawPolygon(poly);
    } else if (shape == QLatin1String("round") || shape == QLatin1String("chip")) {
        qreal rad = shape == QLatin1String("round") ? 12 : 6;
        rad = qMin(rad, qMin(r.width(), r.height()) / 2);
        p.drawRoundedRect(r, rad, rad);
    } else if (shape == QLatin1String("cloud") || shape == QLatin1String("circle")) {
        p.drawEllipse(r);
    } else {
        p.drawRect(r);
    }
}

void DragBoard::drawChip(QPainter &p, const Chip &c, const QPointF &offset) const
{
    QJsonObject it = items.value(c.iid);
    QRectF r = c.r.translated(offset);
    p.setPen(QPen(CHIP_EDGE, 1));
    p.setBrush(CHIP);
    drawShape(p, it.value("shape").toString() == QLatin1String("diamond") ? "diamond" : "chip", r);
    p.setPen(CHIP_TEXT);
    QString text = str(it.value("text"));
    if (mode == QLatin1String("code")) {
        // 代码卡片左对齐：行首的空格就是缩进，而缩进正是排序题的考点
        p.setFont(codeFont);
        p.drawText(r.adjusted(8, 0, 0, 0), Qt::AlignLeft | Qt::AlignVCenter, text);
    } else {
        p.setFont(font);
        p.drawText(r, Qt::AlignCenter, text);
    }
}

void DragBoard::paintEvent(QPaintEvent *)
{
    QPainter p(this);
    p.setRenderHint(QPainter::Antialiasing);
    p.fillRect(rect(), Qt::white);
    p.setPen(theme::LINE);
    p.drawRect(QRectF(0.5, 0.5, boardW + 1, boardH + PAD - 1));
    p.setFont(theme::font(12));
    p.setPen(theme::TEXT2);
    p.drawText(QPointF(PAD, PAD + 12), QStringLiteral("素材区"));
    bool loose = false;
    for (const QString &id : itemOrder)
        if (where(id).isEmpty())
            loose = true;
    if (!loose) {
        p.setPen(QColor("#B9AC9C"));
        p.drawText(QPointF(PAD, PAD + 40), QStringLiteral("（卡片都放上去了。要改的话，把卡片拖回这里）"));
    }
    p.setPen(theme::LINE);
    p.drawLine(QPointF(0, top - PAD), QPointF(boardW + 2, top - PAD));

    if (mode == QLatin1String("code")) {
        qreal y = top + 4;
        QFontMetricsF fm(codeFont);
        for (const auto &rowV : env.value("rows").toArray()) {
            qreal x = 20;
            for (const auto &seg : rowV.toArray()) {
                if (seg.isObject()) {
                    QString sid = str(seg.toObject().value("slot"));
                    qreal w = slotMap.value(sid).value("w").toDouble(110);
                    x += (w <= 0 ? 110 : w) + 4;
                } else {
                    p.setFont(codeFont);
                    p.setPen(QColor("#2B2520"));
                    p.drawText(QRectF(x, y, 1000, 28), Qt::AlignLeft | Qt::AlignVCenter, str(seg));
                    x += fm.horizontalAdvance(str(seg));
                }
            }
            y += 34;
        }
    } else {
        for (const auto &v : env.value("shapes").toArray()) {
            QJsonObject s = v.toObject();
            QString t = s.value("t").toString();
            if (t == QLatin1String("line")) {
                QPolygonF pts;
                for (const auto &pv : s.value("pts").toArray()) {
                    QJsonArray a = pv.toArray();
                    if (a.size() >= 2)
                        pts << QPointF(a[0].toDouble(), a[1].toDouble() + top);
                }
                if (pts.size() < 2)
                    continue;
                QPen pen(QColor("#555555"), 1.5);
                if (s.value("dash").toBool())
                    pen.setDashPattern({5 / 1.5, 3 / 1.5});
                p.setPen(pen);
                p.setBrush(Qt::NoBrush);
                p.drawPolyline(pts);
                if (s.value("arrow").toBool()) {
                    QPointF a = pts[pts.size() - 2], b = pts.last();
                    qreal ang = std::atan2(b.y() - a.y(), b.x() - a.x());
                    QPointF l = b - QPointF(std::cos(ang - 0.4) * 10, std::sin(ang - 0.4) * 10);
                    QPointF r = b - QPointF(std::cos(ang + 0.4) * 10, std::sin(ang + 0.4) * 10);
                    p.setBrush(QColor("#555555"));
                    p.setPen(Qt::NoPen);
                    p.drawPolygon(QPolygonF(QVector<QPointF>{b, l, r}));
                }
                if (!s.value("text").toString().isEmpty()) {
                    QPointF m = (pts[0] + pts[1]) / 2;
                    p.setPen(QColor("#333333"));
                    p.setFont(theme::font(12));
                    p.drawText(QRectF(m.x() - 30, m.y() - 22, 80, 20), Qt::AlignCenter, s.value("text").toString());
                }
            } else if (t == QLatin1String("zone")) {
                QRectF r(s.value("x").toDouble(), s.value("y").toDouble() + top, s.value("w").toDouble(), s.value("h").toDouble());
                QPen pen(ZONE_EDGE, 1);
                pen.setDashPattern({4, 3});
                p.setPen(pen);
                p.setBrush(Qt::NoBrush);
                p.drawRect(r);
                p.setFont(theme::font(12));
                p.drawText(r.adjusted(6, 4, 0, 0), Qt::AlignLeft | Qt::AlignTop, s.value("text").toString());
            } else if (t == QLatin1String("box")) {
                QRectF r(s.value("x").toDouble(), s.value("y").toDouble() + top, s.value("w").toDouble(), s.value("h").toDouble());
                QString shape = s.value("shape").toString();
                if (shape.isEmpty())
                    shape = QStringLiteral("rect");
                QColor fill = shape == QLatin1String("device") ? QColor("#F5F1EA")
                            : shape == QLatin1String("note")   ? NOTE
                            : shape == QLatin1String("cloud")  ? QColor("#F3ECE2")
                            : shape == QLatin1String("circle") ? QColor("#F7F1E8")
                                                               : QColor(Qt::white);
                p.setPen(QPen(QColor("#555555"), 1.5));
                p.setBrush(fill);
                drawShape(p, shape, r);
                p.setPen(QColor("#222222"));
                p.setFont(theme::font(13));
                p.drawText(r.adjusted(5, 0, -5, 0), Qt::AlignCenter | Qt::TextWordWrap, s.value("text").toString());
            }
        }
    }
    // 热区
    for (const QString &sid : slotOrder) {
        if (!slotBox.contains(sid))
            continue;
        QRectF r = slotBox[sid];
        QJsonObject s = slotMap[sid];
        QString shape = mode == QLatin1String("code") ? QStringLiteral("rect") : s.value("shape").toString();
        if (shape.isEmpty())
            shape = QStringLiteral("rect");
        bool empty = placed.value(sid).isEmpty();
        QPen pen(SLOT_EDGE, 2);
        pen.setDashPattern({2.5, 1.5});
        p.setPen(pen);
        p.setBrush(empty ? SLOT_FILL : QColor(Qt::white));
        drawShape(p, shape, r);
        QString label = s.value("label").toString();
        if (label.isEmpty())
            label = sid;
        int cap = qMax(1, s.value("cap").toVariant().toInt());
        p.setPen(SLOT_EDGE);
        if (empty) {
            p.setFont(theme::font(13, true));
            p.drawText(r, Qt::AlignCenter, label);
        } else if (cap > 1) {
            p.setFont(theme::font(12, true));
            p.drawText(r.adjusted(8, 6, 0, 0), Qt::AlignLeft | Qt::AlignTop, label);
        }
    }
    for (const Chip &c : chips)
        if (!(dragging && c.iid == dragIid))
            drawChip(p, c);
    if (dragging)
        for (const Chip &c : chips)
            if (c.iid == dragIid)
                drawChip(p, c, dragNow - dragStart);
}

void DragBoard::mousePressEvent(QMouseEvent *e)
{
    if (e->button() != Qt::LeftButton)
        return;
    for (int i = chips.size() - 1; i >= 0; --i) {
        if (chips[i].r.contains(e->pos())) {
            dragIid = chips[i].iid;
            dragFrom = where(dragIid);
            dragStart = dragNow = e->pos();
            dragging = true;
            setCursor(Qt::ClosedHandCursor);
            update();
            return;
        }
    }
}

void DragBoard::mouseMoveEvent(QMouseEvent *e)
{
    if (!dragging)
        return;
    dragNow = e->pos();
    update();
}

void DragBoard::mouseReleaseEvent(QMouseEvent *e)
{
    if (!dragging)
        return;
    dragging = false;
    unsetCursor();
    QString target = slotAt(e->pos());
    if (!target.isEmpty())
        place(dragIid, target);
    else if (!dragFrom.isEmpty())
        place(dragIid, QString());          // 从热区拖出来、松在外面：拿回素材区
    else
        update();                           // 素材区里挪了挪又放下：回原位
}

// 重叠时取面积小的那个（大框套小框时要的是小框）
QString DragBoard::slotAt(const QPointF &pt) const
{
    QString best;
    qreal area = -1;
    for (auto it = slotBox.begin(); it != slotBox.end(); ++it) {
        const QRectF &b = it.value();
        if (pt.x() >= b.left() && pt.x() <= b.right() && pt.y() >= b.top() && pt.y() <= b.bottom()) {
            qreal a = std::abs(b.width() * b.height());
            if (area < 0 || a < area || (a == area && it.key() < best)) {
                area = a;
                best = it.key();
            }
        }
    }
    return best;
}

// ================================================================ 本机 IP 查询
IpBox::IpBox(const QJsonObject &env, const QJsonObject &state, DragBoard::Changed cb, QWidget *parent)
    : QWidget(parent), onChange(std::move(cb))
{
    auto *v = new QVBoxLayout(this);
    v->setContentsMargins(0, 0, 0, 0);
    v->setSpacing(8);
    auto *tip = ui::label(env.value("tip").toString(), 13, false, theme::TEXT2);
    tip->setWordWrap(true);
    v->addWidget(tip);
    auto *row = new QHBoxLayout;
    auto *btn = ui::button(QStringLiteral("打开命令提示符"), QStringLiteral("primary"), 38, this);
    connect(btn, &QPushButton::clicked, this, []() {
        STARTUPINFOW si{};
        si.cb = sizeof(si);
        PROCESS_INFORMATION pi{};
        wchar_t cmd[] = L"cmd.exe";
        if (CreateProcessW(nullptr, cmd, nullptr, nullptr, FALSE, CREATE_NEW_CONSOLE, nullptr, nullptr, &si, &pi)) {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
        }
    });
    row->addWidget(btn);
    row->addSpacing(16);
    row->addWidget(ui::label(QStringLiteral("查到的 IPv4 地址："), 14));
    edit = new QLineEdit(this);
    QFont mono(QStringLiteral("Consolas"));
    mono.setPixelSize(16);
    edit->setFont(mono);
    edit->setFixedWidth(200);
    edit->setMinimumHeight(38);
    edit->setText(state.value("ip").toVariant().toString());
    row->addWidget(edit);
    row->addStretch();
    v->addLayout(row);
    hint = ui::label(QString(), 13, false, theme::TEXT2);
    v->addWidget(hint);
    connect(edit, &QLineEdit::textChanged, this, [this]() { changed(false); });
    changed(true);
}

void IpBox::changed(bool first)
{
    static const QRegularExpression ipv4(QStringLiteral(
        "^(25[0-5]|2[0-4]\\d|1?\\d?\\d)(\\.(25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}$"));
    QString text = edit->text();
    text.remove(QRegularExpression(QStringLiteral("\\s+")));
    if (text.isEmpty()) {
        hint->setText(QString());
    } else if (ipv4.match(text).hasMatch()) {
        hint->setText(QStringLiteral("格式正确，交卷时一起提交"));
        hint->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(theme::GREEN)));
    } else {
        hint->setText(QStringLiteral("格式不对：IPv4 地址是四组 0～255 的数字，用点隔开"));
        hint->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(theme::RED)));
    }
    if (!first)
        onChange({{"ip", text}});
}

QPointF DragBoard::chipCenter(const QString &text) const
{
    for (const Chip &c : chips)
        if (items.value(c.iid).value("text").toVariant().toString() == text || c.iid == text)
            return c.r.center();
    return {-1, -1};
}

QPointF DragBoard::slotCenter(const QString &key) const
{
    for (auto it = slotBox.begin(); it != slotBox.end(); ++it) {
        const QJsonObject s = slotMap.value(it.key());
        if (it.key() == key || s.value("label").toVariant().toString() == key
            || s.value("text").toVariant().toString() == key)
            return it.value().center();
    }
    return {-1, -1};
}

QStringList DragBoard::describe() const
{
    QStringList out;
    for (const QString &iid : itemOrder)
        out << QStringLiteral("[卡片] %1 = %2").arg(iid, items.value(iid).value("text").toVariant().toString());
    for (const QString &sid : slotOrder) {
        const QJsonObject s = slotMap.value(sid);
        out << QStringLiteral("[热区] %1 编号=%2 字=%3 放了=%4")
                   .arg(sid, s.value("label").toVariant().toString(), s.value("text").toVariant().toString(),
                        placed.value(sid).join(","));
    }
    return out;
}
