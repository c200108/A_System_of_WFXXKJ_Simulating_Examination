#include "ui/donepage.h"

#include "app/app.h"
#include "app/scriptrun.h"
#include "core/cleanup.h"
#include "core/pathutil.h"
#include "ui/common.h"
#include "ui/theme.h"

#include <QDir>
#include <QElapsedTimer>
#include <QFileInfo>
#include <QGraphicsOpacityEffect>
#include <QGuiApplication>
#include <QHBoxLayout>
#include <QLabel>
#include <QPainter>
#include <QPainterPath>
#include <QPropertyAnimation>
#include <QPushButton>
#include <QRandomGenerator>
#include <QResizeEvent>
#include <QTimer>
#include <QVBoxLayout>

#include <cmath>

#include <windows.h>
#include <mmsystem.h>

static const double PI = 3.14159265358979;

static QString s(const QJsonObject &o, const char *k) { return o.value(QLatin1String(k)).toVariant().toString(); }
static bool has(const QJsonObject &o, const char *k)
{
    QJsonValue v = o.value(QLatin1String(k));
    return !v.isNull() && !v.isUndefined() && !(v.isString() && v.toString().isEmpty());
}
// 85 → "85"，85.5 → "85.5"
static QString num(double v)
{
    return std::fabs(v - std::round(v)) < 1e-6 ? QString::number(qRound64(v)) : QString::number(v, 'f', 1);
}
static double easeOut(double t) { return 1 - std::pow(1 - qBound(0.0, t, 1.0), 3); }

// 书卷色系里挑的几种喜庆颜色：暖橙、深橙、金、绿、奶油、浅红
static const QColor PARTY[] = {QColor("#E8935F"), QColor("#C2613F"), QColor("#E8B44A"), QColor("#5B9A62"),
                               QColor("#F3D29B"), QColor("#E57B6B"), QColor("#F0A35E")};

// ================================================================ 对勾：圆圈弹出 → 光环扩散 → 一笔画出对勾
class TickMark : public QWidget {
public:
    TickMark(const QColor &color, bool exclaim, bool animate, QWidget *parent)
        : QWidget(parent), color(color), exclaim(exclaim), animate(animate)
    {
        setFixedSize(150, 150);
        clock.start();
        if (animate) {
            auto *t = new QTimer(this);
            connect(t, &QTimer::timeout, this, [this, t]() {
                update();
                if (clock.elapsed() > 1400)
                    t->stop();
            });
            t->start(16);
        }
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        double sec = animate ? clock.elapsed() / 1000.0 : 10;
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        QPointF c(width() / 2.0, height() / 2.0);
        const double R = 44;
        // 光环：从圆边往外扩，越扩越淡
        if (animate && sec > 0.28 && sec < 1.3) {
            double k = (sec - 0.28) / 1.0;
            QColor ring = color;
            ring.setAlphaF(0.45 * (1 - k));
            p.setPen(QPen(ring, 6 * (1 - k) + 1));
            p.setBrush(Qt::NoBrush);
            p.drawEllipse(c, R + 30 * easeOut(k), R + 30 * easeOut(k));
        }
        // 圆：0 → 1.12 → 1 回弹
        double sc = 1;
        if (sec < 0.45) {
            double t = sec / 0.45;
            sc = t < 0.7 ? 1.12 * easeOut(t / 0.7) : 1.12 - 0.12 * ((t - 0.7) / 0.3);
        }
        p.setPen(Qt::NoPen);
        QColor soft = color;
        soft.setAlpha(40);
        p.setBrush(soft);
        p.drawEllipse(c, R * sc + 8, R * sc + 8);
        p.setBrush(color);
        p.drawEllipse(c, R * sc, R * sc);
        p.setPen(QPen(Qt::white, 7, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
        p.setBrush(Qt::NoBrush);
        if (exclaim) {
            p.drawLine(QPointF(c.x(), c.y() - 20), QPointF(c.x(), c.y() + 6));
            p.drawPoint(QPointF(c.x(), c.y() + 20));
            return;
        }
        // 对勾按长度一点点画出来
        double k = animate ? easeOut((sec - 0.3) / 0.42) : 1;
        if (k <= 0)
            return;
        QPainterPath tick;
        tick.moveTo(c + QPointF(-20, 2));
        tick.lineTo(c + QPointF(-6, 16));
        tick.lineTo(c + QPointF(22, -14));
        double len = 0;
        const QPointF pts[] = {c + QPointF(-20, 2), c + QPointF(-6, 16), c + QPointF(22, -14)};
        double seg1 = std::hypot(14.0, 14.0), seg2 = std::hypot(28.0, 30.0);
        len = (seg1 + seg2) * k;
        QPainterPath part;
        part.moveTo(pts[0]);
        if (len <= seg1) {
            part.lineTo(pts[0] + (pts[1] - pts[0]) * (len / seg1));
        } else {
            part.lineTo(pts[1]);
            part.lineTo(pts[1] + (pts[2] - pts[1]) * ((len - seg1) / seg2));
        }
        p.drawPath(part);
    }

private:
    QColor color;
    bool exclaim, animate;
    QElapsedTimer clock;
};

// ================================================================ 彩带 + 纸屑（整页一层，鼠标点得穿）
class Confetti : public QWidget {
public:
    explicit Confetti(QWidget *parent) : QWidget(parent)
    {
        setAttribute(Qt::WA_TransparentForMouseEvents);
        setAttribute(Qt::WA_NoSystemBackground);
        hide();
    }

    void fire()
    {
        // 固定种子：自动测试截图每次一样
        QRandomGenerator rnd(20261211);
        bits.clear();
        auto add = [&](QPointF at, double angle, double speed, int kind) {
            Bit b;
            b.pos = at;
            b.vel = QPointF(std::cos(angle), std::sin(angle)) * speed;
            b.kind = kind;
            b.color = PARTY[rnd.bounded(int(sizeof(PARTY) / sizeof(PARTY[0])))];
            b.size = kind == 2 ? 26 + rnd.bounded(22) : 6 + rnd.bounded(6);
            b.spin = (rnd.generateDouble() - 0.5) * 12;
            b.angle = rnd.generateDouble() * 2 * PI;
            b.flutter = rnd.generateDouble() * 2 * PI;
            b.delay = rnd.generateDouble() * 0.25;
            bits << b;
        };
        double w = width(), h = height();
        // 两门礼炮：左下、右下往斜上方喷
        for (int side = 0; side < 2; ++side) {
            QPointF at(side == 0 ? w * 0.04 : w * 0.96, h * 0.98);
            for (int i = 0; i < 70; ++i) {
                double base = side == 0 ? -PI * 0.30 : -PI * 0.70;
                double angle = base + (rnd.generateDouble() - 0.5) * 0.55;
                double speed = h * (1.9 + rnd.generateDouble() * 0.9);
                int kind = i % 5 == 0 ? 2 : (i % 3 == 0 ? 1 : 0);      // 0 纸片 1 圆点 2 彩带
                add(at, angle, speed, kind);
            }
        }
        // 顶上再洒一阵慢慢飘的
        for (int i = 0; i < 46; ++i) {
            QPointF at(rnd.generateDouble() * w, -20 - rnd.generateDouble() * h * 0.3);
            add(at, PI / 2 + (rnd.generateDouble() - 0.5) * 0.6, h * 0.12, i % 4 == 0 ? 2 : 0);
        }
        clock.start();
        last = 0;
        show();
        raise();
        if (!timer) {
            timer = new QTimer(this);
            connect(timer, &QTimer::timeout, this, [this]() { step(); });
        }
        timer->start(16);
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        double sec = clock.elapsed() / 1000.0;
        double fade = sec > LIFE - 0.7 ? qMax(0.0, (LIFE - sec) / 0.7) : 1.0;
        for (const Bit &b : bits) {
            if (sec < b.delay)
                continue;
            QColor col = b.color;
            col.setAlphaF(fade);
            p.save();
            p.translate(b.pos);
            p.rotate(b.angle * 180 / PI);
            if (b.kind == 0) {
                // 纸片：翻转时宽度忽大忽小，看着像在空中打转
                double flip = std::fabs(std::cos(b.flutter));
                p.setPen(Qt::NoPen);
                p.setBrush(col);
                p.drawRect(QRectF(-b.size / 2 * flip, -b.size * 0.8, b.size * flip, b.size * 1.6));
            } else if (b.kind == 1) {
                p.setPen(Qt::NoPen);
                p.setBrush(col);
                p.drawEllipse(QPointF(0, 0), b.size * 0.45, b.size * 0.45);
            } else {
                // 彩带：一段弯弯的细长条
                QPainterPath path;
                for (int i = 0; i <= 12; ++i) {
                    double x = (i / 12.0 - 0.5) * b.size * 2.2;
                    double y = std::sin(i / 12.0 * PI * 2 + b.flutter) * 4;
                    if (i == 0)
                        path.moveTo(x, y);
                    else
                        path.lineTo(x, y);
                }
                p.setPen(QPen(col, 3.2, Qt::SolidLine, Qt::RoundCap));
                p.setBrush(Qt::NoBrush);
                p.drawPath(path);
            }
            p.restore();
        }
    }

private:
    struct Bit {
        QPointF pos, vel;
        QColor color;
        int kind = 0;
        double size = 8, spin = 0, angle = 0, flutter = 0, delay = 0;
    };

    void step()
    {
        double sec = clock.elapsed() / 1000.0;
        double dt = qBound(0.0, sec - last, 0.05);
        last = sec;
        const double g = height() * 1.25;
        for (Bit &b : bits) {
            if (sec < b.delay)
                continue;
            // 空气阻力：越快拖得越狠，落到后面就是慢慢飘
            // 刚喷出来阻力小、冲得远，飞了半秒以后阻力变大，开始慢慢飘
            double drag = (b.kind == 2 ? 2.2 : 1.5) * (sec - b.delay < 0.5 ? 0.8 : 1.4);
            b.vel *= std::exp(-drag * dt);
            b.vel.ry() += g * dt * (b.kind == 2 ? 0.55 : 0.7);
            b.vel.rx() += std::sin(b.flutter) * 18 * dt;
            b.pos += b.vel * dt;
            b.angle += b.spin * dt;
            b.flutter += dt * (b.kind == 2 ? 7 : 9);
        }
        update();
        if (sec > LIFE) {
            timer->stop();
            hide();
        }
    }

    static constexpr double LIFE = 4.2;
    QList<Bit> bits;
    QElapsedTimer clock;
    QTimer *timer = nullptr;
    double last = 0;
};

// ================================================================ 名次：奖牌（前三名）+ 文字
RankChip::RankChip(int rank, int total, QWidget *parent, bool compact)
    : QWidget(parent), rank(rank), total(total), compact(compact)
{
    int h = compact ? 30 : 46, fs = compact ? 13 : 16;
    setFixedHeight(h);
    QFont f = theme::font(fs, true);
    int tw = QFontMetrics(f).horizontalAdvance(text()) + 6;
    int x = rank <= 3 ? (compact ? 36 : 56) : (compact ? 14 : 22);
    setFixedWidth(x + tw + (compact ? 12 : 20));
    // 字用标签（读屏、自动测试都认得出），底色和奖牌自己画
    QColor medal = medalColor();
    auto *l = ui::label(text(), fs, true, rank <= 3 ? medal.darker(170) : theme::PRIMARY, this);
    l->setObjectName("rankText");
    l->setGeometry(x, 0, tw, h);
    l->setAlignment(Qt::AlignVCenter | Qt::AlignLeft);
}

void RankChip::paintEvent(QPaintEvent *)
{
    QPainter p(this);
    p.setRenderHint(QPainter::Antialiasing);
    QRectF r = QRectF(rect()).adjusted(1, 1, -1, -1);
    QColor medal = medalColor();
    QColor bg = rank <= 3 ? medal.lighter(175) : theme::PRIMARY_SOFT;
    p.setPen(QPen(rank <= 3 ? medal.lighter(130) : theme::LINE, 1));
    p.setBrush(bg);
    p.drawRoundedRect(r, r.height() / 2, r.height() / 2);
    if (rank > 3)
        return;
    // 奖牌：两条小绶带 + 圆牌 + 名次数字（compact 按比例缩小）
    double k = compact ? 0.62 : 1.0;
    QPointF c((compact ? 20 : 32), r.center().y() + 2 * k);
    p.setPen(Qt::NoPen);
    p.setBrush(theme::PRIMARY);
    auto pt = [&](double dx, double dy) { return QPointF(c.x() + dx * k, c.y() + dy * k); };
    p.drawPolygon(QPolygonF(QVector<QPointF>{pt(-9, -22), pt(-3, -22), pt(1, -8), pt(-5, -8)}));
    p.drawPolygon(QPolygonF(QVector<QPointF>{pt(9, -22), pt(3, -22), pt(-1, -8), pt(5, -8)}));
    p.setBrush(medal);
    p.setPen(QPen(medal.darker(125), 1.5));
    p.drawEllipse(c, 12 * k, 12 * k);
    p.setPen(Qt::white);
    p.setFont(theme::font(compact ? 9 : 13, true));
    p.drawText(QRectF(c.x() - 12 * k, c.y() - 12 * k, 24 * k, 24 * k), Qt::AlignCenter, QString::number(rank));
}

QColor RankChip::medalColor() const { return rank == 1 ? QColor("#E0A82E") : rank == 2 ? QColor("#A9B1BA") : QColor("#C7834F"); }
QString RankChip::text() const { return QStringLiteral("当前第 %1 名 / 共 %2 人").arg(rank).arg(total); }

// ================================================================ 右下角「?」：出了问题变红、带角标
class HelpButton : public QPushButton {
public:
    explicit HelpButton(QWidget *parent) : QPushButton(QStringLiteral("?"), parent)
    {
        setObjectName("helpBtn");
        setFixedSize(46, 46);
        setCursor(Qt::PointingHandCursor);
        setToolTip(QStringLiteral("交卷详情（给监考老师看）"));
    }
    void setAlert(bool on)
    {
        alert = on;
        update();
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        QRectF r(4, 6, 36, 36);
        bool hot = underMouse() || isDown();
        p.setPen(QPen(alert ? theme::RED : theme::LINE, 1.2));
        p.setBrush(alert ? theme::RED : (hot ? theme::PRIMARY_SOFT : theme::CARD));
        p.drawEllipse(r);
        p.setPen(alert ? Qt::white : theme::TEXT2);
        p.setFont(theme::font(18, true));
        p.drawText(r, Qt::AlignCenter, QStringLiteral("?"));
        if (alert) {
            // 角标：白边小红点里一个「!」
            QRectF b(29, 1, 16, 16);
            p.setPen(QPen(Qt::white, 2));
            p.setBrush(QColor("#B23A2E"));
            p.drawEllipse(b);
            p.setPen(Qt::white);
            p.setFont(theme::font(11, true));
            p.drawText(b, Qt::AlignCenter, QStringLiteral("!"));
        }
    }

private:
    bool alert = false;
};

// ================================================================ 提示音
namespace sound {

// 四个音的上行琶音（C5 E5 G5 C6），每个音带一点泛音、按指数衰减；总长约 1 秒，幅度只用到三成
static QByteArray makeCheer()
{
    const int rate = 22050;
    const double total = 1.05;
    const int n = int(rate * total);
    QVector<double> buf(n, 0.0);
    const double freqs[] = {523.25, 659.25, 783.99, 1046.50};
    for (int k = 0; k < 4; ++k) {
        int start = int(rate * 0.10 * k);
        double len = k == 3 ? 0.75 : 0.45;
        for (int i = 0; i < int(rate * len) && start + i < n; ++i) {
            double t = i / double(rate);
            double env = std::min(1.0, t / 0.008) * std::exp(-t * (k == 3 ? 4.2 : 6.5));
            double v = std::sin(2 * PI * freqs[k] * t) + 0.25 * std::sin(2 * PI * freqs[k] * 2 * t)
                       + 0.08 * std::sin(2 * PI * freqs[k] * 3 * t);
            buf[start + i] += v * env;
        }
    }
    double peak = 1e-9;
    for (double v : buf)
        peak = std::max(peak, std::fabs(v));
    const double gain = 0.30 * 32767 / peak;
    QByteArray pcm;
    pcm.resize(n * 2);
    for (int i = 0; i < n; ++i) {
        double fadeOut = i > n - rate * 0.05 ? (n - i) / (rate * 0.05) : 1.0;
        qint16 v = qint16(qBound(-32767.0, buf[i] * gain * fadeOut, 32767.0));
        pcm[2 * i] = char(v & 0xff);
        pcm[2 * i + 1] = char((v >> 8) & 0xff);
    }
    auto le32 = [](quint32 v) {
        QByteArray b(4, 0);
        for (int i = 0; i < 4; ++i)
            b[i] = char((v >> (8 * i)) & 0xff);
        return b;
    };
    auto le16 = [](quint16 v) {
        QByteArray b(2, 0);
        b[0] = char(v & 0xff);
        b[1] = char(v >> 8);
        return b;
    };
    QByteArray wav;
    wav += "RIFF" + le32(36 + pcm.size()) + "WAVE";
    wav += "fmt " + le32(16) + le16(1) + le16(1) + le32(rate) + le32(rate * 2) + le16(2) + le16(16);
    wav += "data" + le32(pcm.size()) + pcm;
    return wav;
}

void cheer()
{
    if (script::active() || QGuiApplication::platformName() == QLatin1String("offscreen"))
        return;
    // 异步播放时 PlaySound 直接读这块内存，得一直留着
    static const QByteArray wav = makeCheer();
    PlaySoundW(reinterpret_cast<LPCWSTR>(wav.constData()), nullptr, SND_MEMORY | SND_ASYNC | SND_NODEFAULT);
}

} // namespace sound

// ================================================================ 交卷完成页
QString DonePage::cheer(double ratio)
{
    if (ratio >= 0.9)
        return QStringLiteral("太棒了，发挥出色！");
    if (ratio >= 0.6)
        return QStringLiteral("完成得不错，继续保持！");
    return QStringLiteral("已经完成了，回去再看看错题，下次更好！");
}

DonePage::DonePage(App *a, const QString &p, const QJsonObject &sh, bool autoSubmit, bool up, const QString &m, bool cl,
                   const QStringList &lf, const QJsonObject &res)
    : QWidget(a), app(a), path(p), msg(m), shot(sh), result(res), uploaded(up), clean(cl), left(lf)
{
    offline = !uploaded && app->server.isEmpty();
    const bool failed = !uploaded && !offline;
    const bool showScore = uploaded && has(result, "score");

    auto *outer = new QVBoxLayout(this);
    outer->setContentsMargins(24, 24, 24, 24);
    outer->addStretch(2);
    auto *col = new QWidget(this);
    col->setFixedWidth(620);
    auto *v = new QVBoxLayout(col);
    v->setSpacing(8);
    v->setContentsMargins(0, 0, 0, 0);

    auto *mark = new TickMark(failed ? theme::AMBER : theme::GREEN, failed, !failed, col);
    v->addWidget(mark, 0, Qt::AlignHCenter);

    QString head = failed ? QStringLiteral("答卷已保存到本机") : QStringLiteral("交卷成功");
    if (autoSubmit)
        head += QStringLiteral("（时间到，自动交卷）");
    auto *title = ui::label(head, 28, true);
    title->setAlignment(Qt::AlignCenter);
    v->addWidget(title);
    QStringList who;
    for (const char *k : {"cls", "name"})
        if (!s(app->student, k).isEmpty())
            who << s(app->student, k);
    if (!who.isEmpty()) {
        auto *w = ui::label(who.join(QStringLiteral("　")), 14, false, theme::TEXT2);
        w->setAlignment(Qt::AlignCenter);
        v->addWidget(w);
    }
    v->addSpacing(10);

    if (failed) {
        // 学生必须看到：卷子还没到老师那儿
        auto *warn = ui::label(QStringLiteral("答卷还没上传成功，点右下角 ? 处理，或举手告诉监考老师。"), 15, true, theme::RED);
        warn->setObjectName("uploadWarn");
        warn->setAlignment(Qt::AlignCenter);
        warn->setWordWrap(true);
        warn->setFixedWidth(600);
        warn->setMinimumHeight(warn->heightForWidth(600));
        v->addWidget(warn, 0, Qt::AlignHCenter);
    } else if (offline) {
        auto *t = ui::label(QStringLiteral("答卷已存到本机，由监考老师统一收取。"), 15, false, theme::TEXT2);
        t->setAlignment(Qt::AlignCenter);
        v->addWidget(t);
    } else if (!showScore) {
        auto *t = ui::label(QStringLiteral("交卷成功，成绩由老师统一公布。"), 16, false, theme::TEXT2);
        t->setAlignment(Qt::AlignCenter);
        v->addWidget(t);
    } else {
        // 分数卡片：大数字从 0 滚到实际分
        auto *card = ui::card(col, 16);
        auto *cv = new QVBoxLayout(card);
        cv->setContentsMargins(28, 20, 28, 22);
        cv->setSpacing(6);
        const double score = result.value("score").toVariant().toDouble();
        const double full = has(result, "full_score") ? result.value("full_score").toVariant().toDouble() : 0;
        auto *cap = ui::label(QStringLiteral("本次得分"), 14, false, theme::TEXT2);
        cap->setAlignment(Qt::AlignCenter);
        cv->addWidget(cap);
        auto *row = new QHBoxLayout;
        row->setSpacing(6);
        row->addStretch();
        auto *big = ui::label(QStringLiteral("0"), 56, true, theme::PRIMARY);
        big->setObjectName("scoreNum");
        big->setMinimumWidth(QFontMetrics(theme::font(56, true)).horizontalAdvance(num(score)) + 8);
        big->setAlignment(Qt::AlignRight | Qt::AlignBottom);
        row->addWidget(big, 0, Qt::AlignBottom);
        auto *unit = ui::label(full > 0 ? QStringLiteral("/ %1 分").arg(num(full)) : QStringLiteral("分"), 18, false,
                               theme::TEXT2);
        unit->setContentsMargins(0, 0, 0, 12);
        row->addWidget(unit, 0, Qt::AlignBottom);
        row->addStretch();
        cv->addLayout(row);
        int objN = result.value("objective_count").toInt();
        if (objN > 0) {
            auto *right = ui::label(QStringLiteral("答对 %1 / %2 题").arg(result.value("right_count").toInt()).arg(objN), 14,
                                    false, theme::TEXT2);
            right->setAlignment(Qt::AlignCenter);
            cv->addWidget(right);
        }
        if (full > 0) {
            auto *c = ui::label(cheer(score / full), 17, true, theme::GREEN);
            c->setObjectName("cheer");
            c->setAlignment(Qt::AlignCenter);
            cv->addSpacing(2);
            cv->addWidget(c);
        }
        // 还有题等老师批（判不了的操作题、答错了空的填空题）：分数是当前得分，批完自动更新
        int pend = result.value("pending_manual").toInt();
        if (pend > 0) {
            auto *w = ui::label(QStringLiteral("有 %1 道题等老师批阅，批完分数会更新").arg(pend), 13, false, theme::AMBER);
            w->setObjectName("pendingNote");
            w->setAlignment(Qt::AlignCenter);
            cv->addWidget(w);
        }
        v->addWidget(card);

        // 名次：分数滚完再弹出来
        QWidget *rankBox = nullptr;
        int rank = result.value("rank").toInt(), total = result.value("rank_total").toInt();
        if (rank > 0 && total > 0) {
            rankBox = new QWidget(col);
            auto *rv = new QVBoxLayout(rankBox);
            rv->setContentsMargins(0, 8, 0, 0);
            rv->setSpacing(4);
            rv->addWidget(new RankChip(rank, total, rankBox), 0, Qt::AlignHCenter);
            auto *note = ui::label(QStringLiteral("后面还有同学交卷，名次会变"), 12, false, theme::TEXT2);
            note->setAlignment(Qt::AlignCenter);
            rv->addWidget(note);
            v->addWidget(rankBox);
            auto *fx = new QGraphicsOpacityEffect(rankBox);
            fx->setOpacity(0);
            rankBox->setGraphicsEffect(fx);
        }
        auto *clock = new QElapsedTimer;
        clock->start();
        auto *tick = new QTimer(this);
        connect(tick, &QTimer::timeout, this, [=]() {
            double t = (clock->elapsed() / 1000.0 - 0.55) / 1.1;
            double shown = score * easeOut(t);
            big->setText(t >= 1 ? num(score) : (score == std::round(score) ? QString::number(qRound64(shown)) : num(shown)));
            if (t >= 1) {
                tick->stop();
                delete clock;
                if (rankBox) {
                    auto *anim = new QPropertyAnimation(rankBox->graphicsEffect(), "opacity", rankBox);
                    anim->setDuration(380);
                    anim->setStartValue(0.0);
                    anim->setEndValue(1.0);
                    anim->start(QAbstractAnimation::DeleteWhenStopped);
                }
            }
        });
        tick->start(16);
    }

    v->addSpacing(14);
    auto *back = ui::button(QStringLiteral("返回首页"), QStringLiteral("primary"), 46, col);
    back->setMinimumWidth(170);
    connect(back, &QPushButton::clicked, this, [this]() { app->backToShell(); });
    v->addWidget(back, 0, Qt::AlignHCenter);
    outer->addWidget(col, 0, Qt::AlignHCenter);
    outer->addStretch(3);

    buildHelp();
    confetti = new Confetti(this);
    if (uploaded) {
        // 对勾画完再放彩带和提示音
        QTimer::singleShot(260, this, [this]() {
            confetti->setGeometry(rect());
            confetti->fire();
            sound::cheer();
        });
    }
}

void DonePage::buildHelp()
{
    const bool failed = !uploaded && !offline;
    helpBtn = new HelpButton(this);
    helpBtn->setAlert(failed || !clean);

    helpPanel = ui::card(this, 12);
    helpPanel->setFixedWidth(400);
    ui::shadow(helpPanel, 30, 8, 40);
    auto *v = new QVBoxLayout(helpPanel);
    v->setContentsMargins(20, 16, 20, 16);
    v->setSpacing(8);
    auto *top = new QHBoxLayout;
    top->addWidget(ui::label(QStringLiteral("交卷详情"), 16, true));
    top->addStretch();
    auto *close = new QPushButton(helpPanel);
    close->setAccessibleName(QStringLiteral("关闭详情"));
    close->setFixedSize(26, 26);
    close->setIcon(QIcon(ui::icon(ui::Icon::Cross, theme::TEXT2, 16)));
    close->setStyleSheet(QStringLiteral("QPushButton{background:transparent;border:none;border-radius:13px;}"
                                        "QPushButton:hover{background:%1;}").arg(theme::hex(theme::BG)));
    connect(close, &QPushButton::clicked, helpPanel, &QWidget::hide);
    top->addWidget(close);
    v->addLayout(top);

    auto line = [&](const QString &head, const QString &body, const QColor &color) {
        auto *h = ui::label(head, 13, true, color);
        v->addWidget(h);
        if (body.isEmpty())
            return;
        auto *b = ui::label(body, 13, false, theme::TEXT2);
        b->setWordWrap(true);
        b->setTextInteractionFlags(Qt::TextSelectableByMouse);
        b->setFixedWidth(360);
        b->setMinimumHeight(b->heightForWidth(360));
        v->addWidget(b);
    };

    // 上传
    if (uploaded) {
        line(QStringLiteral("上传：已上传到教师端"), QStringLiteral("老师那边已经能看到这份答卷。"), theme::GREEN);
    } else if (offline) {
        line(QStringLiteral("上传：离线开考"), QStringLiteral("没有连教师端，交卷文件由监考老师统一收取。"), theme::TEXT);
    } else {
        line(QStringLiteral("上传：没能上传"),
             (msg.isEmpty() ? QStringLiteral("网络不通") : msg) + QStringLiteral("\n卷子没丢，已经存在本机，网络恢复后可以补传。"),
             theme::RED);
        retryBtn = ui::button(QStringLiteral("重试上传"), QStringLiteral("primary"), 36, helpPanel);
        retryBtn->setIcon(QIcon(ui::icon(ui::Icon::Upload, Qt::white, 16)));
        connect(retryBtn, &QPushButton::clicked, this, [this]() { retryUpload(); });
        v->addWidget(retryBtn, 0, Qt::AlignLeft);
    }
    // 本机备份
    line(QStringLiteral("本机备份"),
         QStringLiteral("%1\n在 %2\n已记录考试文件夹里的 %3 个对象")
             .arg(QFileInfo(path).fileName(),
                  // 路径太长时中间省略，不然一串没空格的字会把面板撑破
                  QFontMetrics(theme::font(13)).elidedText(QDir::toNativeSeparators(QFileInfo(path).absolutePath()),
                                                           Qt::ElideMiddle, 340))
             .arg(shot.value("meta").toObject().value("count").toInt()),
         theme::TEXT);
    // 考场清理
    if (clean) {
        line(QStringLiteral("考试文件夹：已自动清空"), QString(), theme::GREEN);
    } else {
        line(QStringLiteral("考试文件夹：没清干净"),
             QStringLiteral("还剩：%1\n多半是有程序还开着这些文件，下一场可能铺不进去。").arg(left.join(QStringLiteral("、"))),
             theme::AMBER);
        auto *again = ui::button(QStringLiteral("再清一次"), QStringLiteral("ghost"), 34, helpPanel);
        connect(again, &QPushButton::clicked, this, [this]() { cleanAgain(); });
        v->addWidget(again, 0, Qt::AlignLeft);
    }
    auto *tail = ui::label(QStringLiteral("有问题请举手示意监考老师。"), 12, false, theme::TEXT2);
    v->addSpacing(2);
    v->addWidget(tail);
    helpPanel->hide();
    connect(helpBtn, &QPushButton::clicked, this, [this]() {
        helpPanel->setVisible(!helpPanel->isVisible());
        placeOverlays();
    });
}

void DonePage::placeOverlays()
{
    if (helpBtn) {
        helpBtn->move(width() - helpBtn->width() - 18, height() - helpBtn->height() - 16);
        helpBtn->raise();
    }
    if (helpPanel && helpPanel->isVisible()) {
        helpPanel->adjustSize();
        helpPanel->move(width() - helpPanel->width() - 22, helpBtn->y() - helpPanel->height() - 8);
        helpPanel->raise();
    }
    if (confetti && confetti->isVisible()) {
        confetti->setGeometry(rect());
        confetti->raise();
    }
}

void DonePage::resizeEvent(QResizeEvent *e)
{
    QWidget::resizeEvent(e);
    placeOverlays();
}

void DonePage::retryUpload()
{
    retryBtn->setEnabled(false);
    retryBtn->setText(QStringLiteral("上传中…"));
    App::UploadJob job = app->uploadJob();
    QString pth = path;
    struct Got {
        bool ok = false;
        QString msg;
        QJsonObject result;
    };
    ui::run<Got>(this,
                 [job, pth]() {
                     Got g;
                     auto r = App::upload(job, pth, nullptr, {}, &g.result);
                     g.ok = r.first;
                     g.msg = r.second;
                     return g;
                 },
                 [this](Got g, ui::Why) {
                     if (g.ok) {
                         // 补传成功：换成成功的样子，彩带这时候再放
                         app->swap(new DonePage(app, path, shot, false, true, g.msg, clean, left, g.result));
                     } else {
                         retryBtn->setEnabled(true);
                         retryBtn->setText(QStringLiteral("重试上传"));
                         ui::warn(this, QStringLiteral("还是没传上去"), g.msg);
                     }
                 });
}

void DonePage::cleanAgain()
{
    QStringList rest;
    bool ok = cleanup::wipe(app->examRoot, &rest);
    ui::info(this, QStringLiteral("清理考场"),
             ok ? QStringLiteral("清干净了。")
                : QStringLiteral("还有文件删不掉：%1\n多半是有程序锁着它，请叫监考老师。").arg(rest.join(QStringLiteral("、"))));
    if (ok) {
        clean = true;
        left.clear();
        helpBtn->setAlert(!uploaded && !offline);
    }
}
