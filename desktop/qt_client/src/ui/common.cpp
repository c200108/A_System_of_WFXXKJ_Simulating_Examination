#include "ui/common.h"

#include <cmath>

#include "ui/theme.h"

#include "core/store.h"

#include <QApplication>
#include <QIcon>

#include <atomic>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QMutex>
#include <QGraphicsDropShadowEffect>
#include <QMetaObject>
#include <QPainter>
#include <QPainterPath>
#include <QTimer>

namespace ui {

void postToMain(QObject *ctx, std::function<void()> fn)
{
    // 投给 qApp 而不是 ctx：ctx 在排队期间被删掉时，Qt 会把投给它的回调连同计数一起丢掉
    Q_UNUSED(ctx);
    QMetaObject::invokeMethod(qApp, std::move(fn), Qt::QueuedConnection);
}

static std::atomic<int> g_busy{0};
void busyAdd(int d) { g_busy += d; }
int busyCount() { return g_busy.load(); }

// ---------------------------------------------------------------- 转圈
Spinner::Spinner(QWidget *parent, int size, const QColor &c)
    : QWidget(parent), px(size), color(c.isValid() ? c : theme::PRIMARY), timer(new QTimer(this))
{
    setFixedSize(size, size);
    timer->setInterval(60);
    connect(timer, &QTimer::timeout, this, [this]() {
        angle = (angle + 30) % 360;
        update();
    });
}

QPixmap Spinner::frame(int size, const QColor &color, int angle)
{
    qreal dpr = qApp ? qApp->devicePixelRatio() : 1.0;
    QPixmap pm(int(size * dpr), int(size * dpr));
    pm.setDevicePixelRatio(dpr);
    pm.fill(Qt::transparent);
    QPainter p(&pm);
    p.setRenderHint(QPainter::Antialiasing);
    qreal w = qMax(1.6, size / 8.0);
    QRectF r(w / 2 + 0.5, w / 2 + 0.5, size - w - 1, size - w - 1);
    QColor faint = color;
    faint.setAlpha(50);
    p.setPen(QPen(faint, w));
    p.drawEllipse(r);
    p.setPen(QPen(color, w, Qt::SolidLine, Qt::RoundCap));
    p.drawArc(r, -angle * 16, 100 * 16);
    return pm;
}

void Spinner::paintEvent(QPaintEvent *)
{
    QPainter p(this);
    p.drawPixmap(0, 0, frame(px, color, angle));
}

void Spinner::showEvent(QShowEvent *) { timer->start(); }
void Spinner::hideEvent(QHideEvent *) { timer->stop(); }

void busyButton(QPushButton *b, const QString &text)
{
    if (!b)
        return;
    if (!b->property("idleText").isValid()) {
        b->setProperty("idleText", b->text());
        b->setProperty("idleIcon", QVariant::fromValue(b->icon()));
    }
    b->setEnabled(false);
    b->setText(QStringLiteral(" ") + text);     // 和转圈图标隔开一点
    // 主按钮是橙底白字，转圈用白色；描边按钮用橙色
    QColor c = b->property("kind").toString() == QLatin1String("primary") ? QColor(Qt::white) : theme::PRIMARY;
    auto *t = b->findChild<QTimer *>(QStringLiteral("busySpin"));
    if (!t) {
        t = new QTimer(b);
        t->setObjectName(QStringLiteral("busySpin"));
        t->setInterval(60);
        QObject::connect(t, &QTimer::timeout, b, [b, t, c]() {
            int a = (t->property("a").toInt() + 30) % 360;
            t->setProperty("a", a);
            b->setIcon(QIcon(Spinner::frame(16, c, a)));
        });
    }
    b->setIcon(QIcon(Spinner::frame(16, c, 0)));
    t->start();
}

void idleButton(QPushButton *b, const QString &text)
{
    if (!b)
        return;
    if (auto *t = b->findChild<QTimer *>(QStringLiteral("busySpin")))
        t->stop();
    b->setText(text.isEmpty() ? b->property("idleText").toString() : text);
    b->setIcon(b->property("idleIcon").value<QIcon>());
    b->setProperty("idleText", QVariant());
    b->setEnabled(true);
}

// ---------------------------------------------------------------- 临时：量耗时
static QMutex traceLock;
static QString lastTrace;

bool tracing()
{
    static const bool on = !qEnvironmentVariableIsEmpty("WFXX_TRACE");
    return on;
}

void trace(const QString &line)
{
    if (!tracing())
        return;
    QMutexLocker g(&traceLock);
    static QFile f;
    if (!f.isOpen()) {
        QDir().mkpath(store::dataDir());
        f.setFileName(QDir(store::dataDir()).filePath(QStringLiteral("耗时.log")));
        f.open(QIODevice::Append);
    }
    f.write((QDateTime::currentDateTime().toString(QStringLiteral("HH:mm:ss.zzz ")) + line + "\n").toUtf8());
    f.flush();
    lastTrace = line;
}

QString traceWhat()
{
    QMutexLocker g(&traceLock);
    return lastTrace;
}

void startStallWatch()
{
    if (!tracing())
        return;
    trace(QStringLiteral("—— 启动 ——"));
    auto *t = new QTimer(qApp);
    auto *clock = new QElapsedTimer;
    clock->start();
    t->setInterval(20);
    QObject::connect(t, &QTimer::timeout, [clock]() {
        qint64 gap = clock->restart();
        if (gap > 150)
            trace(QStringLiteral("界面卡住 %1 ms（之前最后一条：%2）").arg(gap).arg(traceWhat()));
    });
    t->start();
}

// ---------------------------------------------------------------- 图标
// 24×24 的格子里画线条图标，按 size 缩放。线宽 1.8，圆头 —— 和网页端 V2Icon 一个路子
QPixmap icon(Icon kind, const QColor &color, int size)
{
    qreal dpr = qApp ? qApp->devicePixelRatio() : 1.0;
    QPixmap pm(int(size * dpr), int(size * dpr));
    pm.setDevicePixelRatio(dpr);
    pm.fill(Qt::transparent);
    QPainter p(&pm);
    p.setRenderHint(QPainter::Antialiasing);
    p.scale(size / 24.0, size / 24.0);
    QPen pen(color, 1.8, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin);
    p.setPen(pen);
    p.setBrush(Qt::NoBrush);
    auto poly = [&](std::initializer_list<QPointF> pts) {
        QPainterPath path;
        bool first = true;
        for (const auto &pt : pts) {
            if (first)
                path.moveTo(pt);
            else
                path.lineTo(pt);
            first = false;
        }
        p.drawPath(path);
    };
    switch (kind) {
    case Icon::Exam:          // 日历夹着一个勾
        p.drawRoundedRect(QRectF(4, 5, 16, 15), 2.5, 2.5);
        p.drawLine(QPointF(8, 3), QPointF(8, 7));
        p.drawLine(QPointF(16, 3), QPointF(16, 7));
        poly({{8.5, 13}, {11, 15.5}, {15.5, 11}});
        break;
    case Icon::Key:           // 键盘
        p.drawRoundedRect(QRectF(3, 6, 18, 12), 2.5, 2.5);
        for (qreal x : {7.0, 10.5, 14.0, 17.0})
            p.drawPoint(QPointF(x, 10));
        p.drawLine(QPointF(8, 14), QPointF(16, 14));
        break;
    case Icon::Chart:         // 柱状图
        p.drawLine(QPointF(4, 20), QPointF(20, 20));
        p.drawLine(QPointF(7, 20), QPointF(7, 13));
        p.drawLine(QPointF(12, 20), QPointF(12, 7));
        p.drawLine(QPointF(17, 20), QPointF(17, 10));
        break;
    case Icon::Home:
        poly({{4, 11}, {12, 4}, {20, 11}});
        poly({{6.5, 9.5}, {6.5, 20}, {17.5, 20}, {17.5, 9.5}});
        p.drawLine(QPointF(10.5, 20), QPointF(10.5, 14.5));
        p.drawLine(QPointF(10.5, 14.5), QPointF(13.5, 14.5));
        p.drawLine(QPointF(13.5, 14.5), QPointF(13.5, 20));
        break;
    case Icon::Typing:        // 笔 + 横线
        poly({{5, 19}, {6, 15}, {15.5, 5.5}, {18.5, 8.5}, {9, 18}, {5, 19}});
        p.drawLine(QPointF(13, 20), QPointF(20, 20));
        break;
    case Icon::Logout:
        poly({{10, 4}, {5, 4}, {5, 20}, {10, 20}});
        p.drawLine(QPointF(10, 12), QPointF(20, 12));
        poly({{16, 8}, {20, 12}, {16, 16}});
        break;
    case Icon::Refresh: {
        p.drawArc(QRectF(5, 5, 14, 14), 30 * 16, 290 * 16);
        poly({{19, 4.5}, {19, 9}, {14.5, 9}});
        break;
    }
    case Icon::Check:
        poly({{5, 12.5}, {10, 17.5}, {19, 7}});
        break;
    case Icon::Cross:
        p.drawLine(QPointF(6, 6), QPointF(18, 18));
        p.drawLine(QPointF(18, 6), QPointF(6, 18));
        break;
    case Icon::Warn:
        poly({{12, 4}, {21, 19.5}, {3, 19.5}, {12, 4}});
        p.drawLine(QPointF(12, 10), QPointF(12, 14));
        p.drawPoint(QPointF(12, 17));
        break;
    case Icon::Info:
        p.drawEllipse(QRectF(3.5, 3.5, 17, 17));
        p.drawLine(QPointF(12, 11), QPointF(12, 16.5));
        p.drawPoint(QPointF(12, 7.8));
        break;
    case Icon::Folder:
        poly({{3.5, 7}, {3.5, 19}, {20.5, 19}, {20.5, 8.5}, {11.5, 8.5}, {9.5, 6}, {3.5, 6}, {3.5, 7}});
        break;
    case Icon::Open:          // 方框 + 斜出箭头
        poly({{13, 4}, {20, 4}, {20, 11}});
        p.drawLine(QPointF(20, 4), QPointF(11, 13));
        poly({{17, 14}, {17, 20}, {4, 20}, {4, 7}, {10, 7}});
        break;
    case Icon::Back:
    case Icon::Left:
        poly({{14.5, 5.5}, {8, 12}, {14.5, 18.5}});
        break;
    case Icon::Right:
        poly({{9.5, 5.5}, {16, 12}, {9.5, 18.5}});
        break;
    case Icon::Shrink:
        poly({{4, 14}, {10, 14}, {10, 20}});
        poly({{20, 10}, {14, 10}, {14, 4}});
        break;
    case Icon::Restore:
        poly({{4, 10}, {4, 4}, {10, 4}});
        poly({{20, 14}, {20, 20}, {14, 20}});
        break;
    case Icon::Upload:
        p.drawLine(QPointF(12, 16), QPointF(12, 4));
        poly({{7, 9}, {12, 4}, {17, 9}});
        poly({{4, 15}, {4, 20}, {20, 20}, {20, 15}});
        break;
    case Icon::Server:
        p.drawRoundedRect(QRectF(4, 4, 16, 7), 2, 2);
        p.drawRoundedRect(QRectF(4, 13, 16, 7), 2, 2);
        p.drawPoint(QPointF(8, 7.5));
        p.drawPoint(QPointF(8, 16.5));
        break;
    case Icon::Update:
        p.drawArc(QRectF(4.5, 4.5, 15, 15), 100 * 16, 300 * 16);
        poly({{9, 3}, {12.5, 4.5}, {10, 7.5}});
        p.drawLine(QPointF(12, 9), QPointF(12, 15));
        poly({{9.5, 12.5}, {12, 15}, {14.5, 12.5}});
        break;
    case Icon::Package:
        poly({{12, 3.5}, {20, 7.5}, {20, 16.5}, {12, 20.5}, {4, 16.5}, {4, 7.5}, {12, 3.5}});
        poly({{4, 7.5}, {12, 11.5}, {20, 7.5}});
        p.drawLine(QPointF(12, 11.5), QPointF(12, 20.5));
        break;
    case Icon::User:
        p.drawEllipse(QRectF(8, 4, 8, 8));
        p.drawArc(QRectF(4.5, 13, 15, 14), 0, 180 * 16);
        break;
    case Icon::Lock:
        p.drawRoundedRect(QRectF(5, 10.5, 14, 10), 2, 2);
        p.drawArc(QRectF(8, 4, 8, 12), 0, 180 * 16);
        p.drawLine(QPointF(8, 10), QPointF(8, 10.5));
        p.drawLine(QPointF(16, 10), QPointF(16, 10.5));
        break;
    case Icon::Send:
        poly({{4, 11}, {20, 4}, {14, 20}, {11, 13}, {4, 11}});
        p.drawLine(QPointF(11, 13), QPointF(20, 4));
        break;
    case Icon::Clock:
        p.drawEllipse(QRectF(3.5, 3.5, 17, 17));
        poly({{12, 7.5}, {12, 12}, {15, 14}});
        break;
    case Icon::Gear: {        // 八个齿的齿轮 + 中间的圆孔
        QPainterPath g;
        const int teeth = 8;
        for (int i = 0; i < teeth * 4; ++i) {
            qreal a = (i / qreal(teeth * 4)) * 2 * 3.14159265358979 - 3.14159265358979 / 2;
            qreal r = (i % 4 == 1 || i % 4 == 2) ? 9.2 : 6.9;
            QPointF pt(12 + r * std::cos(a), 12 + r * std::sin(a));
            if (i == 0)
                g.moveTo(pt);
            else
                g.lineTo(pt);
        }
        g.closeSubpath();
        p.drawPath(g);
        p.drawEllipse(QPointF(12, 12), 2.8, 2.8);
        break;
    }
    }
    return pm;
}

// ---------------------------------------------------------------- 控件
QLabel *label(const QString &text, int px, bool bold, const QColor &color, QWidget *parent)
{
    auto *l = new QLabel(text, parent);
    l->setFont(theme::font(px, bold));
    QColor c = color.isValid() ? color : theme::TEXT;
    l->setStyleSheet(QStringLiteral("color:%1;background:transparent;").arg(theme::hex(c)));
    return l;
}

QPushButton *button(const QString &text, const QString &kind, int height, QWidget *parent)
{
    auto *b = new QPushButton(text, parent);
    b->setProperty("kind", kind);
    b->setCursor(Qt::PointingHandCursor);
    b->setFont(theme::font(kind == QLatin1String("link") ? 13 : 14, kind != QLatin1String("link")));
    if (height > 0)
        b->setFixedHeight(height);
    return b;
}

QFrame *card(QWidget *parent, int radius)
{
    auto *f = new QFrame(parent);
    f->setObjectName(QStringLiteral("card"));
    f->setAttribute(Qt::WA_StyledBackground);
    f->setStyleSheet(QStringLiteral("QFrame#card{background:%1;border:1px solid %2;border-radius:%3px;}")
                         .arg(theme::hex(theme::CARD), theme::hex(theme::LINE))
                         .arg(radius));
    return f;
}

void shadow(QWidget *w, int blur, int dy, int alpha)
{
    auto *e = new QGraphicsDropShadowEffect(w);
    e->setBlurRadius(blur);
    e->setOffset(0, dy);
    e->setColor(QColor(80, 50, 30, alpha));
    w->setGraphicsEffect(e);
}

QString appStyleSheet()
{
    using namespace theme;
    return QStringLiteral(
               "QWidget{color:%7;}"
               "QToolTip{background:%2;color:%7;border:1px solid %3;padding:4px 8px;}"
               "QLineEdit,QComboBox,QPlainTextEdit,QTextEdit,QTextBrowser{background:#FFFFFF;border:1px solid %3;"
               " border-radius:8px;padding:8px 12px;color:%7;selection-background-color:%6;selection-color:%7;}"
               "QLineEdit:focus,QComboBox:focus,QPlainTextEdit:focus,QTextEdit:focus{border:1px solid %4;}"
               "QLineEdit:disabled{background:%1;color:%8;}"
               "QComboBox::drop-down{border:none;width:30px;}"
               "QComboBox::down-arrow{image:url(:/arrow-down.png);width:12px;height:8px;margin-right:12px;}"
               "QComboBox QAbstractItemView{background:#FFFFFF;border:1px solid %3;outline:none;padding:4px;"
               " selection-background-color:%6;selection-color:%7;}"
               "QPushButton[kind=\"primary\"]{background:%4;color:#FFFFFF;border:none;border-radius:8px;padding:0 22px;}"
               "QPushButton[kind=\"primary\"]:hover{background:%5;}"
               "QPushButton[kind=\"primary\"]:disabled{background:#D9B3A3;color:#FFF7F2;}"
               "QPushButton[kind=\"ghost\"]{background:%2;color:%7;border:1px solid %3;border-radius:8px;padding:0 16px;}"
               "QPushButton[kind=\"ghost\"]:hover{border-color:%4;color:%4;background:%6;}"
               "QPushButton[kind=\"ghost\"]:disabled{color:%8;background:%1;}"
               "QPushButton[kind=\"link\"]{background:transparent;color:%4;border:none;padding:0 2px;}"
               "QPushButton[kind=\"link\"]:hover{color:%5;text-decoration:underline;}"
               "QPushButton[kind=\"link\"]:disabled{color:%8;}"
               "QPushButton[kind=\"light\"]{background:#FFFFFF;color:%4;border:none;border-radius:8px;padding:0 20px;}"
               "QPushButton[kind=\"light\"]:hover{background:%6;}"
               "QPushButton[kind=\"light\"]:disabled{background:#F3DCD0;color:%8;}"
               "QScrollArea{background:transparent;border:none;}"
               "QScrollBar:vertical{background:transparent;width:10px;margin:2px;}"
               "QScrollBar::handle:vertical{background:#D8CCBC;border-radius:4px;min-height:30px;}"
               "QScrollBar::handle:vertical:hover{background:#C4B4A0;}"
               "QScrollBar::add-line,QScrollBar::sub-line{height:0;width:0;}"
               "QScrollBar::add-page,QScrollBar::sub-page{background:transparent;}"
               "QCheckBox,QRadioButton{spacing:8px;}"
               "QRadioButton::indicator{width:14px;height:14px;border-radius:8px;border:1px solid %3;background:#FFFFFF;}"
               "QRadioButton::indicator:hover{border-color:%4;}"
               "QRadioButton::indicator:checked{border:5px solid %4;width:6px;height:6px;}"
               "QMessageBox{background:%2;}"
               "QMessageBox QPushButton{background:%2;color:%7;border:1px solid %3;border-radius:6px;"
               " padding:6px 18px;min-width:64px;}"
               "QMessageBox QPushButton:default{background:%4;color:#FFFFFF;border:none;}")
        .arg(hex(BG), hex(CARD), hex(LINE), hex(PRIMARY), hex(PRIMARY_HOVER), hex(PRIMARY_SOFT), hex(TEXT), hex(TEXT2));
}

static int box(QWidget *parent, QMessageBox::Icon kind, const QString &title, const QString &text,
               QMessageBox::StandardButtons buttons, const QString &yes, const QString &no)
{
    QMessageBox m(parent);
    m.setWindowTitle(title);
    m.setText(text);
    m.setIcon(QMessageBox::NoIcon);
    QColor c = kind == QMessageBox::Critical ? theme::RED
             : kind == QMessageBox::Warning  ? theme::AMBER
             : kind == QMessageBox::Question ? theme::PRIMARY
                                             : theme::GREEN;
    Icon ic = kind == QMessageBox::Critical ? Icon::Cross
            : kind == QMessageBox::Warning  ? Icon::Warn
                                            : Icon::Info;
    m.setIconPixmap(icon(ic, c, 36));
    m.setStandardButtons(buttons);
    if (buttons & QMessageBox::Yes) {
        m.button(QMessageBox::Yes)->setText(yes);
        m.button(QMessageBox::No)->setText(no);
        m.setDefaultButton(QMessageBox::Yes);
    } else {
        m.button(QMessageBox::Ok)->setText(QStringLiteral("确定"));
    }
    return m.exec();
}

void info(QWidget *parent, const QString &title, const QString &text)
{
    box(parent, QMessageBox::Information, title, text, QMessageBox::Ok, {}, {});
}

void warn(QWidget *parent, const QString &title, const QString &text)
{
    box(parent, QMessageBox::Warning, title, text, QMessageBox::Ok, {}, {});
}

void error(QWidget *parent, const QString &title, const QString &text)
{
    box(parent, QMessageBox::Critical, title, text, QMessageBox::Ok, {}, {});
}

bool ask(QWidget *parent, const QString &title, const QString &text, const QString &yes, const QString &no)
{
    return box(parent, QMessageBox::Question, title, text, QMessageBox::Yes | QMessageBox::No, yes, no)
        == QMessageBox::Yes;
}

} // namespace ui
