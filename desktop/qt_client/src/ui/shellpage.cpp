#include "ui/shellpage.h"

#include "app/app.h"
#include "core/api.h"
#include "core/desk.h"
#include "core/package.h"
#include "core/pathutil.h"
#include "app/scriptrun.h"
#include "ui/checkin.h"
#include "ui/donepage.h"
#include "ui/common.h"
#include "ui/theme.h"

#include <QButtonGroup>
#include <QComboBox>
#include <QContextMenuEvent>
#include <QDateTime>
#include <QElapsedTimer>
#include <QGridLayout>
#include <QHBoxLayout>
#include <QJsonArray>
#include <QKeyEvent>
#include <QLabel>
#include <QLineEdit>
#include <QMimeData>
#include <QPainter>
#include <QPainterPath>
#include <QPlainTextEdit>
#include <QPushButton>
#include <QRadioButton>
#include <QScrollArea>
#include <QTimer>
#include <QVBoxLayout>

#include <algorithm>
#include <cmath>
#include <functional>

namespace {
// 小工具：拿一个 lambda 当事件过滤器（窗口变窄时换排版、标题随宽度省略）
class Watch : public QObject {
public:
    Watch(QObject *target, std::function<void(QEvent *)> f) : QObject(target), f(std::move(f)) { target->installEventFilter(this); }
    bool eventFilter(QObject *, QEvent *e) override
    {
        f(e);
        return false;
    }

private:
    std::function<void(QEvent *)> f;
};
} // namespace

static QString s(const QJsonObject &o, const char *k) { return o.value(QLatin1String(k)).toVariant().toString(); }

// ================================================================ 内容页基类
Page::Page(ShellPage *sh) : QWidget(sh), shell(sh), app(sh->app)
{
    auto *outer = new QVBoxLayout(this);
    outer->setContentsMargins(0, 0, 0, 0);
    auto *scroll = new QScrollArea(this);
    scroll->setWidgetResizable(true);
    scroll->setFrameShape(QFrame::NoFrame);
    auto *inner = new QWidget(scroll);
    inner->setObjectName("pageInner");
    inner->setStyleSheet(QStringLiteral("#pageInner{background:%1;}").arg(theme::hex(theme::BG)));
    scroll->setWidget(inner);
    scroll->viewport()->setObjectName("vp");
    scroll->viewport()->setStyleSheet(QStringLiteral("#vp{background:%1;}").arg(theme::hex(theme::BG)));
    outer->addWidget(scroll);
    auto *v = new QVBoxLayout(inner);
    v->setContentsMargins(36, 6, 36, 28);
    v->setSpacing(12);
    // 提示行：转圈 + 一句话。服务器慢的时候学生看得见「还在等」，不会以为程序卡死了
    auto *line = new QHBoxLayout;
    line->setSpacing(8);
    spin = new ui::Spinner(inner, 16);
    line->addWidget(spin, 0, Qt::AlignVCenter);
    msg = ui::label(QStringLiteral("正在加载…"), 14, false, theme::TEXT2);
    msg->setWordWrap(true);
    line->addWidget(msg, 1);
    v->addLayout(line);
    box = new QVBoxLayout;
    box->setSpacing(12);
    v->addLayout(box);
    v->addStretch(1);
}

void Page::start()
{
    busy(QStringLiteral("正在加载…"));
    load();
}

void Page::say(const QString &text, bool bad)
{
    spin->hide();
    msg->setText(text);
    msg->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(bad ? theme::RED : theme::TEXT2)));
    msg->setVisible(!text.isEmpty());
}

void Page::busy(const QString &text)
{
    say(text);
    spin->setVisible(!text.isEmpty());
}

void Page::clearBox()
{
    while (QLayoutItem *it = box->takeAt(0)) {
        if (QWidget *w = it->widget()) {
            w->hide();
            w->deleteLater();
        } else if (QLayout *l = it->layout()) {
            // 子布局（成绩区之类）里的控件也一起删
            while (QLayoutItem *c = l->takeAt(0)) {
                if (c->widget())
                    c->widget()->deleteLater();
                delete c;
            }
        }
        delete it;
    }
}

void Page::loadCached(const QString &key, std::function<QJsonValue()> work,
                      std::function<void(const QJsonValue &)> show, std::function<bool()> canRedraw)
{
    bool had = app->pageCache.contains(key);
    QJsonValue old = app->pageCache.value(key);
    if (had) {
        show(old);
        busy(QStringLiteral("正在更新…"));
    }
    ui::run<QJsonValue>(this, work, [this, key, had, old, show, canRedraw](QJsonValue got, ui::Why why) {
        if (!why.empty()) {
            if (had)
                return say(QStringLiteral("%1（下面是上次取到的内容）").arg(why.text), true);
            return say(why.text, true);
        }
        app->pageCache.insert(key, got);
        say(QString());
        if (had && got == old)
            return;
        if (canRedraw && !canRedraw())
            return;
        clearBox();
        show(got);
    });
}

QWidget *Page::addCard(const QString &title)
{
    auto *c = ui::card();
    auto *v = new QVBoxLayout(c);
    v->setContentsMargins(22, 18, 22, 18);
    v->setSpacing(8);
    if (!title.isEmpty())
        v->addWidget(ui::label(title, 17, true));
    box->addWidget(c);
    return c;
}

// ================================================================ 首页
// 个人信息 + 几个学习数字 + 改密码，和网页端首页一一对应。欢迎横幅用柔和的橙色渐变
class Banner : public QWidget {
public:
    Banner(const QString &name, const QString &line, QWidget *parent) : QWidget(parent), name(name), line(line)
    {
        setMinimumHeight(132);
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        QRectF r = rect();
        p.setPen(Qt::NoPen);
        p.setBrush(theme::diagonal(r, theme::BANNER_FROM, theme::BANNER_TO));
        p.drawRoundedRect(r, 14, 14);
        p.setBrush(QColor(255, 255, 255, 22));
        p.save();
        QPainterPath clip;
        clip.addRoundedRect(r, 14, 14);
        p.setClipPath(clip);
        p.drawEllipse(QPointF(r.width() - 70, 10), 110, 110);
        p.drawEllipse(QPointF(r.width() - 190, r.height() + 30), 80, 80);
        p.restore();
        p.setPen(Qt::white);
        p.setFont(theme::font(26, true));
        p.drawText(QRectF(32, 26, r.width() - 64, 44), Qt::AlignLeft | Qt::AlignVCenter,
                   QStringLiteral("你好，%1").arg(name));
        p.setPen(QColor(255, 255, 255, 230));
        p.setFont(theme::font(15));
        p.drawText(QRectF(32, 76, r.width() - 64, 30), Qt::AlignLeft | Qt::AlignVCenter, line);
        p.drawPixmap(QPointF(r.width() - 96, (r.height() - 56) / 2), ui::icon(ui::Icon::Exam, QColor(255, 255, 255, 200), 56));
    }

private:
    QString name, line;
};

class HomePage : public Page {
public:
    using Page::Page;

protected:
    void load() override
    {
        QString server = app->server, token = app->token;
        loadCached(QStringLiteral("home"), [=]() { return QJsonValue(api::home(server, token)); },
                   [this](const QJsonValue &got) { showHome(got.toObject()); },
                   [this]() { return !pwdBusy(); });
    }

private:
    // 改密码填了一半或正在保存：首页不重画，免得把学生敲的字清掉
    bool pwdBusy() const
    {
        if (pwdBtn && !pwdBtn->isEnabled())
            return true;
        for (auto *e : pwd)
            if (!e->text().isEmpty())
                return true;
        return false;
    }

    void showHome(const QJsonObject &got)
    {
        pwd.clear();
        QJsonObject who = got.value("student").toObject();
        box->addWidget(new Banner(s(who, "name"),
                                  QStringLiteral("学号 %1　%2").arg(s(who, "student_no"), s(who, "student_class")), this));
        // 平均分折成百分制（各场卷面总分不一样），老师后台改分后点一下刷新就变
        auto *nums = new QHBoxLayout;
        nums->setSpacing(12);
        QJsonValue avg = got.value("exam_avg_score");
        const QList<QPair<QString, QString>> cells = {
            {QStringLiteral("能参加的考试"), got.value("exam_total").toVariant().toString()},
            {QStringLiteral("平均分"), avg.isNull() || avg.isUndefined() ? QStringLiteral("—")
                                                                       : QStringLiteral("%1 分").arg(avg.toVariant().toString())},
            {QStringLiteral("打字练习"), got.value("typing_count").toVariant().toString()},
            {QStringLiteral("最快速度"), QStringLiteral("%1 字/分").arg(got.value("typing_best_speed").toVariant().toString())},
            {QStringLiteral("平均正确率"), QStringLiteral("%1%").arg(got.value("typing_avg_accuracy").toVariant().toString())},
        };
        for (const auto &c : cells) {
            auto *cell = ui::card();
            auto *v = new QVBoxLayout(cell);
            v->setContentsMargins(16, 18, 16, 16);
            v->setSpacing(4);
            QString val = c.second.isEmpty() ? QStringLiteral("0") : c.second;
            auto *n = ui::label(val, 24, true, theme::PRIMARY);
            n->setAlignment(Qt::AlignCenter);
            auto *l = ui::label(c.first, 13, false, theme::TEXT2);
            l->setAlignment(Qt::AlignCenter);
            v->addWidget(n);
            v->addWidget(l);
            nums->addWidget(cell, 1);
        }
        box->addLayout(nums);
        passwordCard();
    }

    void passwordCard()
    {
        auto *c = addCard(QStringLiteral("修改密码"));
        auto *v = static_cast<QVBoxLayout *>(c->layout());
        v->addWidget(ui::label(QStringLiteral("初始密码是 %1，建议第一次登录后改掉。").arg(QString::fromLatin1(desk::NAME_LOGIN_PASSWORD)),
                               13, false, theme::TEXT2));
        auto *grid = new QGridLayout;
        grid->setHorizontalSpacing(14);
        grid->setVerticalSpacing(10);
        const QStringList labels = {QStringLiteral("原密码"), QStringLiteral("新密码"), QStringLiteral("再输一遍")};
        for (int i = 0; i < 3; ++i) {
            grid->addWidget(ui::label(labels[i], 14), i, 0);
            auto *e = new QLineEdit(c);
            e->setEchoMode(QLineEdit::Password);
            e->setFixedWidth(300);
            e->setMinimumHeight(38);
            grid->addWidget(e, i, 1);
            pwd << e;
        }
        grid->setColumnStretch(2, 1);
        v->addLayout(grid);
        pwdMsg = ui::label(QString(), 13, false, theme::RED);
        pwdMsg->hide();
        v->addWidget(pwdMsg);
        pwdBtn = ui::button(QStringLiteral("保存新密码"), QStringLiteral("primary"), 38, c);
        v->addWidget(pwdBtn, 0, Qt::AlignLeft);
        connect(pwdBtn, &QPushButton::clicked, this, [this]() { savePassword(); });
    }

    void tellPwd(const QString &t, bool bad)
    {
        pwdMsg->setText(t);
        pwdMsg->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(bad ? theme::RED : theme::GREEN)));
        pwdMsg->show();
    }

    void savePassword()
    {
        QString old = pwd[0]->text(), nw = pwd[1]->text(), again = pwd[2]->text();
        if (old.isEmpty() || nw.isEmpty())
            return tellPwd(QStringLiteral("原密码和新密码都要填"), true);
        if (nw != again)
            return tellPwd(QStringLiteral("两次输入的新密码不一致"), true);
        ui::busyButton(pwdBtn, QStringLiteral("保存中…"));
        QString server = app->server, token = app->token;
        ui::run<QJsonObject>(this, [=]() { return api::changePassword(server, token, old, nw); },
                             [this](QJsonObject, ui::Why why) {
                                 ui::idleButton(pwdBtn, QStringLiteral("保存新密码"));
                                 if (!why.empty())
                                     return tellPwd(why.text, true);
                                 for (auto *e : pwd)
                                     e->clear();
                                 tellPwd(QStringLiteral("密码已修改，下次登录用新密码"), false);
                             });
    }

    QList<QLineEdit *> pwd;
    QLabel *pwdMsg = nullptr;
    QPushButton *pwdBtn = nullptr;
};

// ================================================================ 考试列表
class ExamListPage : public Page {
public:
    using Page::Page;

protected:
    void load() override
    {
        if (script::active() && !script::demoExams().isEmpty()) {
            // 自动测试摆版式用：不连服务器，直接拿脚本给的考试列表（有名次 / 前三 / 旧服务端没名次 / 不给看分 / 长标题）
            say(QString());
            return showList(script::demoExams());
        }
        QString server = app->server, token = app->token;
        loadCached(QStringLiteral("exams"), [=]() { return QJsonValue(api::myExams(server, token)); },
                   [this](const QJsonValue &got) { showList(got.toArray()); },
                   [this]() { return !fetching; });
    }

private:
    void showList(const QJsonArray &exams)
    {
        // 「考试」：还能考的（没交过的、可以重考的）。
        // 「旧试卷」：所有交过的卷子（可重考的也在这儿），点进去看题目和自己的作答；
        // 老师开了「交卷后看答案」才另外显示每题对错和正确答案（由服务器的回看接口决定给不给）。
        QList<QJsonObject> now, old;
        for (const auto &v : exams) {
            QJsonObject e = v.toObject();
            bool sub = e.value("submitted").toBool();
            if (!sub || e.value("allow_retake").toBool())
                now << e;
            if (sub)
                old << e;
        }
        if (now.isEmpty() && old.isEmpty()) {
            auto *c = addCard();
            auto *v = static_cast<QVBoxLayout *>(c->layout());
            v->setContentsMargins(22, 34, 22, 34);
            auto *t = ui::label(QStringLiteral("现在没有你能参加的考试"), 17, true);
            t->setAlignment(Qt::AlignCenter);
            auto *d = ui::label(QStringLiteral("老师还没发布，或者这场考试不是发给你们班的。\n老师刚发的话，点右上角「刷新」再看看。"),
                                13, false, theme::TEXT2);
            d->setAlignment(Qt::AlignCenter);
            v->addWidget(t);
            v->addWidget(d);
            return;
        }
        if (!now.isEmpty() && !old.isEmpty())
            box->addWidget(section(QStringLiteral("考试"), now.size()));
        for (const QJsonObject &e : now)
            box->addWidget(row(e, false));
        if (!old.isEmpty()) {
            box->addSpacing(8);
            box->addWidget(section(QStringLiteral("旧试卷"), old.size(),
                                   QStringLiteral("交过的卷子：点「查看答卷」看题目和自己的作答（老师开放答案后还能看对错和正确答案）")));
            for (const QJsonObject &e : old)
                box->addWidget(oldRow(e));
        }
    }

    QWidget *section(const QString &name, int n, const QString &note = QString())
    {
        auto *w = new QWidget(this);
        auto *h = new QHBoxLayout(w);
        h->setContentsMargins(2, 4, 2, 0);
        h->setSpacing(8);
        h->addWidget(ui::label(name, 17, true));
        auto *cnt = ui::label(QString::number(n), 12, true, theme::PRIMARY);
        cnt->setStyleSheet(QStringLiteral("color:%1;background:%2;border-radius:9px;padding:1px 8px;")
                               .arg(theme::hex(theme::PRIMARY), theme::hex(theme::PRIMARY_SOFT)));
        h->addWidget(cnt);
        if (!note.isEmpty())
            h->addWidget(ui::label(note, 12, false, theme::TEXT2));
        h->addStretch();
        return w;
    }

    QWidget *row(const QJsonObject &e, bool old)
    {
        auto *c = ui::card();
        auto *h = new QHBoxLayout(c);
        h->setContentsMargins(22, 16, 22, 16);
        h->setSpacing(16);
        auto *tile = new QLabel(c);
        tile->setFixedSize(46, 46);
        tile->setAlignment(Qt::AlignCenter);
        tile->setPixmap(ui::icon(old ? ui::Icon::Folder : ui::Icon::Exam, theme::PRIMARY, 24));
        tile->setStyleSheet(QStringLiteral("background:%1;border-radius:12px;").arg(theme::hex(theme::PRIMARY_SOFT)));
        h->addWidget(tile);
        auto *left = new QVBoxLayout;
        left->setSpacing(4);
        QString t = s(e, "title");
        left->addWidget(ui::label(t.isEmpty() ? QStringLiteral("考试") : t, 17, true));
        QStringList bits{QStringLiteral("%1 题").arg(e.value("total").toInt())};
        if (e.value("submitted").toBool()) {
            bits << QStringLiteral("已交卷");
            QString at = s(e, "submitted_at");
            if (!at.isEmpty())
                bits << at.left(16).replace('T', ' ');
            if (e.value("score").isNull() && !e.value("show_score").toBool())
                bits << QStringLiteral("成绩由老师公布");
        }
        left->addWidget(ui::label(bits.join(QStringLiteral("　·　")), 13, false, theme::TEXT2));
        h->addLayout(left, 1);
        scoreBadge(h, e);
        bool sub = e.value("submitted").toBool();
        if (old) {
            auto *b = ui::button(QStringLiteral("查看答卷"), QStringLiteral("ghost"), 42, c);
            b->setMinimumWidth(124);
            connect(b, &QPushButton::clicked, this, [this, e]() { shell->go(QStringLiteral("review"), e); });
            h->addWidget(b);
        } else if (!sub || e.value("allow_retake").toBool()) {
            auto *b = ui::button(sub ? QStringLiteral("再考一次") : QStringLiteral("开始考试"), QStringLiteral("primary"), 42, c);
            b->setMinimumWidth(124);
            b->setObjectName(QStringLiteral("startExam"));
            connect(b, &QPushButton::clicked, this, [this, e, b]() { start(e, b); });
            h->addWidget(b);
        } else {
            // 交过卷就不该再有「开始考试」：换成「查看」，看自己写了什么
            auto *b = ui::button(QStringLiteral("查 看"), QStringLiteral("ghost"), 42, c);
            b->setMinimumWidth(124);
            connect(b, &QPushButton::clicked, this, [this, e]() { shell->go(QStringLiteral("review"), e); });
            h->addWidget(b);
        }
        return c;
    }

    // 「旧试卷」一行：左边图标；中间考试名（太长省略）+ 小字「N 题 · 交卷时间」；
    // 右边固定宽的成绩区：大号分数 +「/ 100 分」、圆角名次标签（前三名带奖牌）—— 每行同宽，多行纵向对齐；
    // 最右「查看答卷」。窗口窄于 1000 时名次标签折到分数下面，不挤考试名。
    // 没开看分数：成绩区只写「成绩由老师公布」。旧服务端不给名次：名次那格空着（照样占位，列不跳）。
    QWidget *oldRow(const QJsonObject &e)
    {
        auto *c = ui::card();
        c->setAccessibleName(QStringLiteral("旧试卷 %1").arg(s(e, "title")));
        auto *h = new QHBoxLayout(c);
        h->setContentsMargins(22, 14, 22, 14);
        h->setSpacing(16);
        auto *tile = new QLabel(c);
        tile->setFixedSize(46, 46);
        tile->setAlignment(Qt::AlignCenter);
        tile->setPixmap(ui::icon(ui::Icon::Folder, theme::PRIMARY, 24));
        tile->setStyleSheet(QStringLiteral("background:%1;border-radius:12px;").arg(theme::hex(theme::PRIMARY_SOFT)));
        h->addWidget(tile, 0, Qt::AlignVCenter);

        auto *mid = new QVBoxLayout;
        mid->setSpacing(4);
        QString t = s(e, "title").isEmpty() ? QStringLiteral("考试") : s(e, "title");
        auto *title = ui::label(t, 17, true);
        title->setToolTip(t);
        title->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
        title->setMinimumWidth(120);
        new Watch(title, [title, t](QEvent *ev) {
            if (ev->type() == QEvent::Resize)
                title->setText(QFontMetrics(title->font()).elidedText(t, Qt::ElideRight, title->width()));
        });
        mid->addWidget(title);
        QStringList bits{QStringLiteral("%1 题").arg(e.value("total").toInt())};
        QString at = s(e, "submitted_at");
        if (!at.isEmpty())
            bits << QStringLiteral("交卷 %1").arg(at.left(16).replace('T', ' '));
        auto *meta = ui::label(bits.join(QStringLiteral("　·　")), 13, false, theme::TEXT2);
        meta->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
        mid->addWidget(meta);
        int pend = e.value("pending_count").toInt();
        if (pend > 0)
            mid->addWidget(ui::label(QStringLiteral("有 %1 道题等老师批阅，批完分数会更新").arg(pend), 12, false, theme::AMBER));
        h->addLayout(mid, 1);

        // 成绩区：宽度按「最宽的分数」算死，每行一样，分数、名次两列上下对齐
        QFont bigF = theme::font(24, true), unitF = theme::font(12);
        int scoreW = QFontMetrics(bigF).horizontalAdvance(QStringLiteral("100.5")) + 6
                     + QFontMetrics(unitF).horizontalAdvance(QStringLiteral("/ 100 分")) + 4;
        int rankW = QFontMetrics(theme::font(13, true)).horizontalAdvance(QStringLiteral("当前第 288 名 / 共 288 人")) + 54;
        auto *area = new QWidget(c);
        auto *al = new QBoxLayout(QBoxLayout::LeftToRight, area);
        al->setContentsMargins(0, 0, 0, 0);
        al->setSpacing(14);
        QJsonValue sc = e.value("score");
        bool hasScore = !(sc.isNull() || sc.isUndefined());
        QWidget *rankSlot = nullptr;
        QLabel *noScore = nullptr;
        if (hasScore) {
            auto *sb = new QWidget(area);
            sb->setFixedWidth(scoreW);
            auto *sh = new QHBoxLayout(sb);
            sh->setContentsMargins(0, 0, 0, 0);
            sh->setSpacing(4);
            auto *n = ui::label(sc.toVariant().toString(), 24, true, theme::PRIMARY);
            n->setObjectName("oldScore");
            n->setAlignment(Qt::AlignRight | Qt::AlignBottom);
            n->setFixedWidth(QFontMetrics(bigF).horizontalAdvance(QStringLiteral("100.5")) + 6);
            QString full = e.value("full_score").toVariant().toString();
            bool hasFull = !full.isEmpty() && full != QLatin1String("0");
            auto *u = ui::label(hasFull ? QStringLiteral("/ %1 分").arg(full) : QStringLiteral("分"), 12, false, theme::TEXT2);
            u->setContentsMargins(0, 0, 0, 5);
            sh->addWidget(n, 0, Qt::AlignBottom);
            sh->addWidget(u, 0, Qt::AlignBottom);
            sh->addStretch();
            al->addWidget(sb, 0, Qt::AlignVCenter | Qt::AlignLeft);
            rankSlot = new QWidget(area);
            rankSlot->setFixedWidth(rankW);
            rankSlot->setFixedHeight(30);
            int rank = e.value("rank").toInt(), total = e.value("rank_total").toInt();
            if (rank > 0 && total > 0)
                (new RankChip(rank, total, rankSlot, true))->move(0, 0);
            al->addWidget(rankSlot, 0, Qt::AlignVCenter | Qt::AlignLeft);
        } else {
            noScore = ui::label(QStringLiteral("成绩由老师公布"), 13, false, theme::TEXT2);
            noScore->setFixedWidth(scoreW + 14 + rankW);
            noScore->setAlignment(Qt::AlignCenter);
            al->addWidget(noScore);
        }
        h->addWidget(area, 0, Qt::AlignVCenter);

        auto *b = ui::button(QStringLiteral("查看答卷"), QStringLiteral("ghost"), 42, c);
        b->setMinimumWidth(124);
        connect(b, &QPushButton::clicked, this, [this, e]() { shell->go(QStringLiteral("review"), e); });
        h->addWidget(b, 0, Qt::AlignVCenter);

        // 窄窗口：名次折到分数下一行
        new Watch(c, [c, al, area, noScore, scoreW, rankW](QEvent *ev) {
            if (ev->type() != QEvent::Resize)
                return;
            bool narrow = c->window()->width() < 1000;
            if (noScore) {
                noScore->setFixedWidth(narrow ? std::max(scoreW, rankW) : scoreW + 14 + rankW);
                return;
            }
            auto dir = narrow ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight;
            if (al->direction() != dir) {
                al->setDirection(dir);
                al->setSpacing(dir == QBoxLayout::TopToBottom ? 4 : 14);
                area->updateGeometry();
            }
        });
        return c;
    }

    // 分数来自服务器；老师关掉「交卷后看分数」时服务器不发，这里也不显示。
    // 操作题交卷时系统就自动判了，老师改分后这里刷新就是新分 —— 不再标「未批完」
    void scoreBadge(QHBoxLayout *h, const QJsonObject &e)
    {
        if (!e.value("submitted").toBool() || e.value("score").isNull() || e.value("score").isUndefined())
            return;
        auto *v = new QVBoxLayout;
        v->setSpacing(0);
        auto *n = ui::label(e.value("score").toVariant().toString(), 26, true, theme::GREEN);
        n->setAlignment(Qt::AlignCenter);
        QString full = e.value("full_score").toVariant().toString();
        bool hasFull = !full.isEmpty() && full != QLatin1String("0");
        auto *l = ui::label(hasFull ? QStringLiteral("/ %1 分").arg(full) : QStringLiteral("分"), 12, false, theme::TEXT2);
        l->setAlignment(Qt::AlignCenter);
        v->addWidget(n);
        v->addWidget(l);
        h->addLayout(v);
    }

    // 取卷期间所有「开始考试」都变灰：连点两下会取两次卷、开两次考场
    void start(const QJsonObject &e, QPushButton *clicked)
    {
        if (fetching)
            return;
        fetching = true;
        const auto all = findChildren<QPushButton *>(QStringLiteral("startExam"));
        for (QPushButton *b : all)
            b == clicked ? ui::busyButton(b, QStringLiteral("正在取卷…")) : b->setEnabled(false);
        busy(QStringLiteral("正在取卷：%1 …").arg(s(e, "title")));
        QString token = s(e, "token");
        QString dest = pathutil::join(app->outDir, QStringLiteral("考试包-%1.ekb").arg(token.left(8)));
        QString server = app->server;
        ui::run<QString>(this, [=]() { return api::fetchExam(server, token, dest); }, [this](QString path, ui::Why why) {
            auto release = [this]() {
                fetching = false;
                const auto all = findChildren<QPushButton *>(QStringLiteral("startExam"));
                for (QPushButton *b : all)
                    b->property("idleText").isValid() ? ui::idleButton(b) : b->setEnabled(true);
            };
            if (!why.empty()) {
                release();
                return say(why.text, true);
            }
            auto pack = std::make_shared<package::ExamPackage>(path);
            if (!pack->ok()) {
                release();
                return say(QStringLiteral("出错了：%1").arg(pack->error()), true);
            }
            app->startExam(pack);       // 成功就换成考试页，这一页跟着删掉
            if (app->frame != shell)
                return;
            release();                  // 准备考场失败，还在这一页：让学生能再点
        });
    }

    bool fetching = false;
};

// ================================================================ 交卷后回看
// 默认不显示对错：对错、得分、正确答案等老师打开「考后可看答案」之后由服务器发
class ReviewPage : public Page {
public:
    ReviewPage(ShellPage *sh, const QJsonObject &exam) : Page(sh), exam(exam) {}

protected:
    void load() override
    {
        QString server = app->server, token = app->token, id = s(exam, "id");
        loadCached(QStringLiteral("review:") + id, [=]() { return QJsonValue(api::review(server, token, id)); },
                   [this](const QJsonValue &got) { showReview(got.toObject()); });
    }

private:
    void showReview(const QJsonObject &got)
    {
        auto *head = addCard();
        auto *hv = static_cast<QVBoxLayout *>(head->layout());
        QString t = s(got, "title");
        hv->addWidget(ui::label(t.isEmpty() ? (s(exam, "title").isEmpty() ? QStringLiteral("考试") : s(exam, "title")) : t, 19, true));
        QStringList line{QStringLiteral("交卷 %1").arg(s(got, "submitted_at").left(16).replace('T', ' '))};
        if (!got.value("score").isNull() && !got.value("score").isUndefined())
            line << QStringLiteral("得分 %1/%2").arg(s(got, "score"), s(got, "full_score"));
        else
            line << QStringLiteral("成绩由老师统一公布");
        bool anyResult = false;
        for (const auto &gv : got.value("groups").toArray())
            for (const auto &qv : gv.toObject().value("items").toArray())
                anyResult = anyResult || qv.toObject().contains("ok");
        if (!got.value("show_answer").toBool())
            line << (anyResult ? QStringLiteral("答案未公开：显示你的作答和每题对错，不显示正确答案")
                               : QStringLiteral("答案未公开：只显示你的作答"));
        auto *l = ui::label(line.join(QStringLiteral("　·　")), 13, false, theme::TEXT2);
        l->setWordWrap(true);
        hv->addWidget(l);
        // 当前名次（新服务端才给）、还有几道题等老师批
        int rank = got.value("rank").toInt(), total = got.value("rank_total").toInt();
        int pend = got.value("pending_count").toInt();
        if ((rank > 0 && total > 0) || pend > 0) {
            auto *rh = new QHBoxLayout;
            rh->setSpacing(12);
            if (rank > 0 && total > 0)
                rh->addWidget(new RankChip(rank, total, head, true));
            if (pend > 0)
                rh->addWidget(ui::label(QStringLiteral("有 %1 道题等老师批阅，批完分数会更新").arg(pend), 12, false, theme::AMBER));
            rh->addStretch();
            hv->addLayout(rh);
        }
        // 对错、得分看服务器给没给（新服务器在给看分数时就给）；正确答案只在老师公开后才有
        bool told = got.value("show_answer").toBool();
        for (const auto &gv : got.value("groups").toArray()) {
            QJsonObject g = gv.toObject();
            if (!s(g, "name").isEmpty())
                box->addWidget(ui::label(s(g, "name"), 16, true, theme::PRIMARY));
            for (const auto &qv : g.value("items").toArray())
                one(qv.toObject(), told);
        }
    }

    void one(const QJsonObject &q, bool told)
    {
        auto *c = ui::card();
        auto *v = new QVBoxLayout(c);
        v->setContentsMargins(20, 14, 20, 14);
        v->setSpacing(6);
        auto *top = new QHBoxLayout;
        top->addWidget(ui::label(QStringLiteral("%1．%2").arg(s(q, "no"), s(q, "type")), 13, false, theme::TEXT2));
        top->addStretch();
        if (told || q.contains("ok")) {
            QJsonValue ok = q.value("ok");
            // 没有对错标记的题（比如部分得分的操作题）只显示得分，不写「评阅」之类的字
            QString mark = ok.isBool() ? (ok.toBool() ? QStringLiteral("√ 正确　") : QStringLiteral("× 错误　")) : QString();
            QColor col = ok.isBool() ? (ok.toBool() ? theme::GREEN : theme::RED) : theme::TEXT;
            top->addWidget(ui::label(QStringLiteral("%1得 %2 分").arg(mark, s(q, "earned").isEmpty() ? "0" : s(q, "earned")),
                                     13, true, col));
            top->addSpacing(10);
        }
        top->addWidget(ui::label(QStringLiteral("%1 分").arg(s(q, "score").isEmpty() ? "0" : s(q, "score")), 13, false, theme::TEXT2));
        v->addLayout(top);
        auto *stem = ui::label(s(q, "stem"), 15);
        stem->setWordWrap(true);
        v->addWidget(stem);
        if (!s(q, "image_url").isEmpty())
            v->addWidget(ui::label(QStringLiteral("（本题有配图，考试时显示在题目下方）"), 13, false, theme::TEXT2));
        for (const auto &ov : q.value("options").toArray()) {
            QJsonObject o = ov.toObject();
            auto *ol = ui::label(QStringLiteral("%1．%2").arg(s(o, "label"), s(o, "content")), 14, false, theme::TEXT2);
            ol->setWordWrap(true);
            ol->setContentsMargins(12, 0, 0, 0);
            v->addWidget(ol);
        }
        QString mine = s(q, "mine").trimmed();
        auto *m = ui::label(QStringLiteral("我的作答：") + (mine.isEmpty() ? QStringLiteral("（未作答）") : mine), 14, true,
                            mine.isEmpty() ? theme::TEXT2 : theme::PRIMARY);
        m->setWordWrap(true);
        v->addSpacing(4);
        v->addWidget(m);
        if (told) {
            if (!s(q, "answer").isEmpty()) {
                auto *a = ui::label(QStringLiteral("正确答案：") + desk::optionText(q.value("options").toArray(), s(q, "answer")),
                                    14, false, theme::GREEN);
                a->setWordWrap(true);
                v->addWidget(a);
            }
            for (const auto &cv : q.value("checks").toArray()) {
                QJsonObject ck = cv.toObject();
                bool ok = ck.value("ok").toBool();
                auto *cl = ui::label((ok ? QStringLiteral("　√ ") : QStringLiteral("　× ")) + s(ck, "desc"), 13, false,
                                     ok ? theme::GREEN : theme::RED);
                cl->setWordWrap(true);
                v->addWidget(cl);
            }
        }
        box->addWidget(c);
    }

    QJsonObject exam;
};

// ================================================================ 打字练习
// 只能一个字一个字敲：复制、粘贴、剪切、全选、右键菜单、拖放全部堵上
class NoCopyEdit : public QPlainTextEdit {
public:
    using QPlainTextEdit::QPlainTextEdit;

protected:
    void keyPressEvent(QKeyEvent *e) override
    {
        if (e->matches(QKeySequence::Copy) || e->matches(QKeySequence::Paste) || e->matches(QKeySequence::Cut)
            || e->matches(QKeySequence::SelectAll)
            || ((e->modifiers() & (Qt::ControlModifier | Qt::ShiftModifier)) && e->key() == Qt::Key_Insert)
            || ((e->modifiers() & Qt::ShiftModifier) && e->key() == Qt::Key_Delete))
            return;
        if ((e->modifiers() & Qt::ControlModifier)
            && (e->key() == Qt::Key_C || e->key() == Qt::Key_V || e->key() == Qt::Key_X || e->key() == Qt::Key_A))
            return;
        QPlainTextEdit::keyPressEvent(e);
    }
    void contextMenuEvent(QContextMenuEvent *) override {}
    bool canInsertFromMimeData(const QMimeData *) const override { return false; }
    void insertFromMimeData(const QMimeData *) override {}
    QMimeData *createMimeDataFromSelection() const override { return new QMimeData; }
    void mousePressEvent(QMouseEvent *e) override
    {
        if (e->button() == Qt::MiddleButton)
            return;
        QPlainTextEdit::mousePressEvent(e);
    }
};

class TypingPage : public Page {
public:
    using Page::Page;
    ~TypingPage() override
    {
        if (syncTimer)
            syncTimer->stop();
    }

protected:
    void load() override
    {
        say(QString());
        auto *bar = new QHBoxLayout;
        bar->setSpacing(10);
        bar->addWidget(ui::label(QStringLiteral("练习模式"), 14, false, theme::TEXT2));
        modeGroup = new QButtonGroup(this);
        for (const QString &m : {QStringLiteral("中文"), QStringLiteral("英文")}) {
            auto *r = new QRadioButton(m, this);
            r->setFont(theme::font(14));
            r->setChecked(m == QStringLiteral("中文"));
            modeGroup->addButton(r);
            bar->addWidget(r);
            connect(r, &QRadioButton::toggled, this, [this](bool on) {
                if (on)
                    fetch(false);
            });
        }
        bar->addSpacing(16);
        bar->addWidget(ui::label(QStringLiteral("难度"), 14, false, theme::TEXT2));
        levelBox = new QComboBox(this);
        levelBox->setMinimumSize(130, 36);
        bar->addWidget(levelBox);
        connect(levelBox, QOverload<int>::of(&QComboBox::activated), this, [this](int) { fetch(false); });
        swapBtn = ui::button(QStringLiteral("换一段"), QStringLiteral("ghost"), 36, this);
        connect(swapBtn, &QPushButton::clicked, this, [this]() { fetch(true); });
        bar->addWidget(swapBtn);
        bar->addStretch();
        box->addLayout(bar);

        auto *c = addCard();
        auto *cv = static_cast<QVBoxLayout *>(c->layout());
        textView = new NoCopyEdit(c);
        textView->setReadOnly(true);
        textView->setFont(theme::font(17));
        textView->setMinimumHeight(150);
        textView->setStyleSheet(QStringLiteral("QPlainTextEdit{background:%1;border:none;}").arg(theme::hex(theme::CARD)));
        textView->setTextInteractionFlags(Qt::NoTextInteraction);
        cv->addWidget(textView);

        box->addWidget(ui::label(QStringLiteral("在下面照着敲："), 14, false, theme::TEXT2));
        entry = new NoCopyEdit(this);
        entry->setFont(theme::font(17));
        entry->setMinimumHeight(150);
        box->addWidget(entry);
        connect(entry, &QPlainTextEdit::textChanged, this, [this]() { onKey(); });

        auto *row = new QHBoxLayout;
        live = ui::label(QStringLiteral("还没开始"), 14, false, theme::TEXT2);
        live->setWordWrap(true);
        row->addWidget(live, 1);
        submitBtn = ui::button(QStringLiteral("交成绩"), QStringLiteral("primary"), 40, this);
        submitBtn->setMinimumWidth(120);
        connect(submitBtn, &QPushButton::clicked, this, [this]() { submit(); });
        row->addWidget(submitBtn);
        box->addLayout(row);

        loadLevels();
        syncTimer = new QTimer(this);
        connect(syncTimer, &QTimer::timeout, this, [this]() { syncLoop(); });
        syncTimer->start(1500);
        countdown = new QTimer(this);
        connect(countdown, &QTimer::timeout, this, [this]() { onCountdown(); });
    }

private:
    QString mode() const { return modeGroup->checkedButton() ? modeGroup->checkedButton()->text() : QStringLiteral("中文"); }
    void setLive(const QString &t, const QColor &c)
    {
        live->setText(t);
        live->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(c)));
    }

    // 难度是后端配的，不在客户端写死
    void loadLevels()
    {
        // 难度表几乎不变：取过一次就记在 App 里，再进打字页直接用，不再等这一趟
        if (app->pageCache.contains(QStringLiteral("typingConfig")))
            return useLevels(app->pageCache.value(QStringLiteral("typingConfig")).toObject());
        busy(QStringLiteral("正在取练习文本…"));
        textView->setPlainText(QStringLiteral("正在取练习文本…"));
        QString server = app->server;
        ui::run<QJsonObject>(this, [=]() { return api::typingConfig(server); }, [this](QJsonObject got, ui::Why why) {
            if (!why.empty()) {
                textView->setPlainText(QStringLiteral("（没取到练习文本，过一会儿点右上角「刷新」再试）"));
                return say(why.text, true);
            }
            app->pageCache.insert(QStringLiteral("typingConfig"), got);
            useLevels(got);
        });
    }

    void useLevels(const QJsonObject &got)
    {
        {
            QStringList levels;
            for (const auto &v : got.value("difficulties").toArray())
                levels << v.toVariant().toString();
            ratio = got.value("min_done_ratio").toDouble();
            levelBox->clear();
            levelBox->addItems(levels);
            QString def = got.value("default_difficulty").toString();
            if (def.isEmpty() && !levels.isEmpty())
                def = levels.first();
            int i = levelBox->findText(def);
            if (i < 0 && !def.isEmpty()) {
                levelBox->addItem(def);
                i = levelBox->count() - 1;
            }
            levelBox->setCurrentIndex(i);
            fetch(false);
        }
    }

    // 取练习文本（= 领一次练习会话）。fresh：点了「换一段」或者刚交完，一定去要新的
    void fetch(bool fresh, bool keepLive = false)
    {
        QString m = mode(), level = levelBox->currentText();
        QString key = m + "|" + level;
        if (app->typingCache.contains(key) && !fresh) {
            QJsonObject kept = app->typingCache.value(key);
            ++fetchSeq;                // 还在路上的那次作废
            if (swapWait <= 0)
                holdSwap(0);
            return showText(kept.value("text").toString(), QString(), kept.value("sid").toString(), keepLive);
        }
        busy(QStringLiteral("正在取练习文本…"));
        swapBtn->setEnabled(false);
        if (passage.isEmpty())
            textView->setPlainText(QStringLiteral("正在取练习文本…"));
        int seq = ++fetchSeq;          // 等的时候又换了模式 / 难度：只认最后一次的回复
        QString server = app->server, token = app->token;
        QJsonObject student = app->student;
        ui::run<QJsonObject>(this, [=]() { return api::typingStart(server, m, level, student, token); },
                             [this, fresh, keepLive, key, seq](QJsonObject got, ui::Why why) {
                                 if (seq != fetchSeq)
                                     return;
                                 if (!why.empty()) {
                                     if (!fresh)
                                         showText(QString(), QStringLiteral("（没取到练习文本，过一会儿点「换一段」再试）"));
                                     say(why.text, true);
                                     return holdSwap(why.wait);
                                 }
                                 QString text = got.value("text").toString(), sid = got.value("session_id").toVariant().toString();
                                 if (!text.isEmpty() && !sid.isEmpty())
                                     app->typingCache.insert(key, {{"text", text}, {"sid", sid}});
                                 showText(text, QString(), sid, keepLive);
                                 holdSwap(0);
                             });
    }

    void showText(const QString &text, const QString &empty = QString(), const QString &session = QString(), bool keepLive = false)
    {
        say(QString());
        passage = text;
        sessionId = text.isEmpty() ? QString() : session;
        synced.clear();
        textView->setPlainText(text.isEmpty() ? (empty.isEmpty() ? QStringLiteral("（这个模式还没有练习文本）") : empty) : text);
        if (!frozen) {
            entry->setReadOnly(false);
            entry->blockSignals(true);
            entry->clear();
            entry->blockSignals(false);
            started = false;
            if (!keepLive)
                setLive(QStringLiteral("还没开始"), theme::TEXT2);
        }
    }

    void dropSession()
    {
        for (auto it = app->typingCache.begin(); it != app->typingCache.end();) {
            if (it.value().value("sid").toString() == sessionId)
                it = app->typingCache.erase(it);
            else
                ++it;
        }
        sessionId.clear();
    }

    // 「换一段」被服务端挡了（每分钟最多三次）就在按钮上倒数
    void holdSwap(int wait)
    {
        swapWait = wait;
        if (wait <= 0) {
            swapBtn->setEnabled(true);
            swapBtn->setText(QStringLiteral("换一段"));
            return;
        }
        swapBtn->setEnabled(false);
        swapBtn->setText(QStringLiteral("%1 秒后可换").arg(wait));
        QTimer::singleShot(1000, this, [this]() { holdSwap(swapWait - 1); });
    }

    // 第一下敲键才开始计时：看题的时间不算
    void onKey()
    {
        if (!started) {
            started = true;
            clock.start();
        }
        QString typed = entry->toPlainText();
        int right = 0;
        for (int i = 0; i < qMin(typed.size(), passage.size()); ++i)
            right += typed[i] == passage[i];
        setLive(QStringLiteral("已敲 %1 字　正确 %2　用时 %3 秒").arg(typed.size()).arg(right).arg(clock.elapsed() / 1000),
                theme::TEXT2);
    }

    // 每 1.5 秒把输入框内容同步给服务端（内容没变就不发）
    void syncLoop()
    {
        if (sessionId.isEmpty() || syncing || frozen)
            return;
        QString typed = entry->toPlainText();
        if (typed == synced)
            return;
        QString sid = sessionId, server = app->server, token = app->token;
        syncing = true;
        ui::run<QString>(this, [=]() { return api::typingProgress(server, sid, typed, token); },
                         [this, sid, typed](QString got, ui::Why why) {
                             syncing = false;
                             if (!why.empty() || sid != sessionId)
                                 return;
                             if (!got.isEmpty()) {
                                 // 服务端说这次练习不能用了（判成粘贴、过期、交过了）
                                 dropSession();
                                 entry->setReadOnly(true);
                                 started = false;
                                 return setLive(got + QStringLiteral("（点「换一段」重新开始）"), theme::RED);
                             }
                             synced = typed;
                         });
    }

    void submit()
    {
        if (frozen)
            return;
        QString typed = entry->toPlainText();
        if (!started || typed.trimmed().isEmpty())
            return setLive(QStringLiteral("先敲几个字再交"), theme::AMBER);
        if (passage.isEmpty() || sessionId.isEmpty())
            return setLive(QStringLiteral("还没取到练习文本，点「换一段」再试"), theme::AMBER);
        int need = ratio > 0 ? int(std::ceil(passage.size() * ratio)) : 0;
        if (typed.size() < need)
            return setLive(QStringLiteral("还没打完 %1%：这段 %2 字，已敲 %3 字，至少要 %4 字才能交")
                               .arg(qRound(ratio * 100))
                               .arg(passage.size())
                               .arg(typed.size())
                               .arg(need),
                           theme::AMBER);
        send(sessionId, typed);
    }

    void send(const QString &sid, const QString &typed)
    {
        ui::busyButton(submitBtn, QStringLiteral("正在交…"));
        app->pageCache.remove(QStringLiteral("home"));   // 首页的打字成绩会变
        QString server = app->server, token = app->token;
        ui::run<QJsonObject>(this, [=]() { return api::typingSubmit(server, sid, typed, token); },
                             [this, sid, typed](QJsonObject got, ui::Why why) {
                                 if (why.wait) {
                                     // 同一台电脑每分钟只能交一次：这次的内容先扣着、停表，倒数完自动再交
                                     frozen = true;
                                     frozenSid = sid;
                                     frozenText = typed;
                                     started = false;
                                     entry->setReadOnly(true);
                                     waitLeft = why.wait;
                                     ui::idleButton(submitBtn);
                                     submitBtn->setEnabled(false);
                                     onCountdown();
                                     countdown->start(1000);
                                     return;
                                 }
                                 frozen = false;
                                 entry->setReadOnly(false);
                                 ui::idleButton(submitBtn);
                                 if (!why.empty())
                                     return setLive(why.text, theme::RED);
                                 if (got.contains("counted") && got.value("counted").toBool(true) == false) {
                                     QString note = got.value("note").toString();
                                     setLive(note.isEmpty() ? QStringLiteral("正确率太低，这次不计成绩") : note, theme::RED);
                                     started = false;
                                     if (sid == sessionId) {
                                         dropSession();
                                         fetch(true, true);
                                     }
                                     return;
                                 }
                                 setLive(QStringLiteral("已记录：%1 字/分　正确率 %2%　用时 %3 秒　%4")
                                             .arg(got.value("speed").toVariant().toString(), got.value("accuracy").toVariant().toString(),
                                                  got.value("duration").toVariant().toString(),
                                                  QString(QChar(0x2605)).repeated(got.value("stars").toInt())),
                                         theme::GREEN);
                                 started = false;
                                 if (sid == sessionId) {
                                     dropSession();
                                     fetch(true, true);
                                 }
                             });
    }

    void onCountdown()
    {
        if (waitLeft <= 0) {
            countdown->stop();
            send(frozenSid, frozenText);
            return;
        }
        setLive(QStringLiteral("同一台电脑每分钟只能交一次成绩。这次的成绩已经留好，%1 秒后自动交，不用重敲，先别离开这一页")
                    .arg(waitLeft),
                theme::AMBER);
        --waitLeft;
    }

    QButtonGroup *modeGroup = nullptr;
    QComboBox *levelBox = nullptr;
    QPushButton *swapBtn = nullptr, *submitBtn = nullptr;
    NoCopyEdit *textView = nullptr, *entry = nullptr;
    QLabel *live = nullptr;
    QTimer *syncTimer = nullptr, *countdown = nullptr;
    QElapsedTimer clock;
    QString passage, sessionId, synced, frozenSid, frozenText;
    double ratio = 0;
    bool started = false, syncing = false, frozen = false;
    int swapWait = 0, waitLeft = 0, fetchSeq = 0;
};

// ================================================================ 壳子
class NavButton : public QPushButton {
public:
    NavButton(ui::Icon ic, const QString &text, QWidget *parent) : QPushButton(text, parent), ic(ic)
    {
        setCursor(Qt::PointingHandCursor);
        setCheckable(true);
        setFixedHeight(38);
        setFont(theme::font(15, true));
        setIconSize(QSize(18, 18));
        restyle();
        connect(this, &QPushButton::toggled, this, [this]() { restyle(); });
    }
    void restyle()
    {
        bool on = isChecked();
        setIcon(QIcon(ui::icon(ic, on ? theme::PRIMARY : theme::TEXT2, 18)));
        setStyleSheet(QStringLiteral("QPushButton{background:%1;color:%2;border:none;border-radius:19px;padding:0 18px;}"
                                     "QPushButton:hover{color:%3;}")
                          .arg(on ? theme::hex(theme::PRIMARY_SOFT) : QStringLiteral("transparent"),
                               theme::hex(on ? theme::PRIMARY : theme::TEXT2), theme::hex(theme::PRIMARY)));
    }

private:
    ui::Icon ic;
};

ShellPage::ShellPage(App *a, const QString &first) : QWidget(a), app(a)
{
    auto *v = new QVBoxLayout(this);
    v->setContentsMargins(0, 0, 0, 0);
    v->setSpacing(0);

    auto *top = new QFrame(this);
    top->setObjectName("topbar");
    top->setFixedHeight(66);
    top->setStyleSheet(QStringLiteral("QFrame#topbar{background:%1;border-bottom:1px solid %2;}")
                           .arg(theme::hex(theme::CARD), theme::hex(theme::LINE)));
    auto *h = new QHBoxLayout(top);
    h->setContentsMargins(28, 0, 28, 0);
    h->setSpacing(8);
    auto *logo = ui::label(QStringLiteral("科"), 16, true, Qt::white);
    logo->setFixedSize(34, 34);
    logo->setAlignment(Qt::AlignCenter);
    logo->setStyleSheet(QStringLiteral("background:%1;color:white;border-radius:9px;").arg(theme::hex(theme::PRIMARY)));
    h->addWidget(logo);
    h->addWidget(ui::label(QStringLiteral("学生平台"), 17, true));
    h->addSpacing(22);
    const struct {
        const char *key;
        ui::Icon ic;
        const char *text;
    } pages[] = {{"home", ui::Icon::Home, "首页"}, {"exam", ui::Icon::Exam, "考试"}, {"typing", ui::Icon::Key, "打字练习"}};
    for (const auto &p : pages) {
        auto *b = new NavButton(p.ic, QString::fromUtf8(p.text), top);
        QString key = QString::fromLatin1(p.key);
        connect(b, &QPushButton::clicked, this, [this, key]() { go(key); });
        tabs.insert(key, b);
        h->addWidget(b);
    }
    h->addStretch();
    h->addWidget(ui::label(QStringLiteral("%1 · %2").arg(app->student.value("name").toString(), app->student.value("cls").toString()),
                           14, false, theme::TEXT2));
    h->addSpacing(10);
    auto *out = ui::button(QStringLiteral("退出登录"), QStringLiteral("ghost"), 36, top);
    out->setIcon(QIcon(ui::icon(ui::Icon::Logout, theme::TEXT2, 16)));
    connect(out, &QPushButton::clicked, this, [this]() { app->signOut(); });
    h->addWidget(out);
    v->addWidget(top);

    // 标题行：页名 · 回看哪一场，右边「已更新 hh:mm:ss」「返回」「刷新」
    auto *head = new QWidget(this);
    auto *hh = new QHBoxLayout(head);
    hh->setContentsMargins(36, 20, 36, 8);
    title = ui::label(QString(), 26, true);
    hh->addWidget(title);
    hh->addStretch();
    hint = ui::label(QString(), 13, false, theme::TEXT2);
    hh->addWidget(hint);
    backBtn = ui::button(QStringLiteral("返回"), QStringLiteral("ghost"), 36, head);
    backBtn->setIcon(QIcon(ui::icon(ui::Icon::Back, theme::TEXT2, 16)));
    connect(backBtn, &QPushButton::clicked, this, [this]() { go(QStringLiteral("exam")); });
    hh->addWidget(backBtn);
    // 刷新：考试是老师随时发布的，学生不该为了看见新考试去重开程序
    refreshBtn = ui::button(QStringLiteral("刷新"), QStringLiteral("ghost"), 36, head);
    refreshBtn->setIcon(QIcon(ui::icon(ui::Icon::Refresh, theme::TEXT2, 16)));
    connect(refreshBtn, &QPushButton::clicked, this, [this]() { refresh(); });
    hh->addWidget(refreshBtn);
    v->addWidget(head);

    holder = new QVBoxLayout;
    holder->setContentsMargins(0, 0, 0, 0);
    v->addLayout(holder, 1);
    go(first);
    // 课堂签到：登录着就每几秒问一次教师端有没有发起签到
    watcher = new checkin::Watcher(app, this);
}

ShellPage::~ShellPage()
{
    if (watcher)
        watcher->stop();
}

void ShellPage::go(const QString &key, const QJsonObject &exam)
{
    ui::TraceScope ts(QStringLiteral("切页 ") + key);
    page = key;
    if (key == QLatin1String("review"))
        reviewing = exam.isEmpty() ? reviewing : exam;
    else
        reviewing = {};
    QString lit = key == QLatin1String("review") ? QStringLiteral("exam") : key;
    for (auto it = tabs.begin(); it != tabs.end(); ++it)
        it.value()->setChecked(it.key() == lit);
    static const QHash<QString, QString> names = {
        {"home", QStringLiteral("首页")}, {"exam", QStringLiteral("考试")}, {"typing", QStringLiteral("打字练习")}};
    title->setText(names.value(lit) + (key == QLatin1String("review")
                                           ? QStringLiteral("　·　回看：%1").arg(reviewing.value("title").toString())
                                           : QString()));
    backBtn->setVisible(key == QLatin1String("review"));
    if (body) {
        holder->removeWidget(body);
        body->hide();
        body->deleteLater();
    }
    Page *p = nullptr;
    if (key == QLatin1String("review"))
        p = new ReviewPage(this, reviewing);
    else if (key == QLatin1String("exam"))
        p = new ExamListPage(this);
    else if (key == QLatin1String("typing"))
        p = new TypingPage(this);
    else
        p = new HomePage(this);
    body = p;
    holder->addWidget(p);
    p->start();
}

// 3 秒内只能点一次：每点一下就把这一页的接口全打一遍，一个机房几十个人一起狂点会把服务器点慢
void ShellPage::refresh()
{
    if (!refreshBtn->isEnabled())
        return;
    refreshBtn->setEnabled(false);
    hint->clear();
    go(page);
    hint->setText(QStringLiteral("已更新 %1").arg(QDateTime::currentDateTime().toString(QStringLiteral("HH:mm:ss"))));
    QTimer::singleShot(3000, refreshBtn, [b = refreshBtn]() { b->setEnabled(true); });
}
