#include "ui/checkin.h"

#include "app/app.h"
#include "core/api.h"
#include "ui/common.h"
#include "ui/theme.h"

#include <QCloseEvent>
#include <QComboBox>
#include <QDialog>
#include <QHBoxLayout>
#include <QJsonArray>
#include <QLabel>
#include <QPointer>
#include <QPushButton>
#include <QTimer>
#include <QVBoxLayout>

namespace checkin {

static const int FIRST = 1500;
static const int IDLE = 5000;

static QStringList freeSeats(const QJsonArray &seats)
{
    QStringList out;
    for (const auto &v : seats) {
        QJsonObject s = v.toObject();
        if (!s.value("taken").toBool())
            out << s.value("seat").toVariant().toString();
    }
    return out;
}

static void setItems(QComboBox *box, const QStringList &items)
{
    QString cur = box->currentText();
    box->blockSignals(true);
    box->clear();
    box->addItems(items);
    box->setCurrentIndex(items.contains(cur) ? items.indexOf(cur) : -1);
    box->blockSignals(false);
}

// ================================================================ 签到框：模态、置顶、关不掉
class CheckinDialog : public QDialog {
public:
    CheckinDialog(Watcher *w, const QJsonObject &got) : QDialog(w->shell->window()), w(w)
    {
        setWindowTitle(QStringLiteral("课堂签到"));
        setWindowFlags((windowFlags() | Qt::WindowStaysOnTopHint) & ~Qt::WindowContextHelpButtonHint
                       & ~Qt::WindowCloseButtonHint);
        setModal(true);
        setAttribute(Qt::WA_StyledBackground);
        frame = new QFrame(this);
        frame->setObjectName("ring");
        auto *outer = new QVBoxLayout(this);
        outer->setContentsMargins(0, 0, 0, 0);
        outer->addWidget(frame);
        auto *v = new QVBoxLayout(frame);
        v->setContentsMargins(26, 20, 26, 20);
        v->setSpacing(8);
        title = ui::label(QStringLiteral("老师发起了课堂签到"), 18, true);
        v->addWidget(title);
        v->addSpacing(4);
        v->addWidget(ui::label(QStringLiteral("我是：%1").arg(w->app->student.value("name").toString()), 14));
        auto *row = new QHBoxLayout;
        row->addWidget(ui::label(QStringLiteral("我的座号"), 14));
        combo = new QComboBox(frame);
        combo->setMinimumSize(150, 38);
        row->addWidget(combo);
        btn = ui::button(QStringLiteral("签 到"), QStringLiteral("primary"), 38, frame);
        row->addWidget(btn);
        row->addStretch();
        v->addLayout(row);
        msg = ui::label(QString(), 13, false, theme::TEXT2);
        msg->setWordWrap(true);
        v->addWidget(msg);
        clock = ui::label(QString(), 13, false, theme::RED);
        v->addWidget(clock);
        auto *tip = ui::label(QStringLiteral("签到完成之前不能使用客户端。看座位上贴的座号选，不要选别人的。"), 12, false,
                              theme::TEXT2);
        tip->setWordWrap(true);
        v->addWidget(tip);
        setFixedWidth(440);
        paintRing();
        checkinId = got.value("checkin_id").toVariant();
        remind = got.value("remind").toInt(60);
        connect(btn, &QPushButton::clicked, this, [this]() { send(); });
        tickTimer = new QTimer(this);
        connect(tickTimer, &QTimer::timeout, this, [this]() { count(); });
        updateFrom(got);
        count();
        tickTimer->start(1000);
        show();
        raise();
        activateWindow();
    }

    void updateFrom(const QJsonObject &got)
    {
        if (got.contains("checkin_id"))
            checkinId = got.value("checkin_id").toVariant();
        left = got.value("remaining").toInt();
        if (got.value("remind").toInt())
            remind = got.value("remind").toInt();
        QJsonObject autoSeat = got.value("auto").toObject();
        if (!autoSeat.value("seat").toString().isEmpty()) {
            QString s = autoSeat.value("seat").toVariant().toString();
            setItems(combo, {s});
            combo->setCurrentIndex(0);
            QString err = autoSeat.value("error").toString();
            say(QStringLiteral("这台电脑是 %1 号座位，%2").arg(s, err.isEmpty() ? QStringLiteral("没签上") : err), true);
            return;
        }
        QStringList free = freeSeats(got.value("seats").toArray());
        QString picked = combo->currentText();
        setItems(combo, free);
        if (!picked.isEmpty() && !free.contains(picked))
            say(QStringLiteral("你刚才选的座号被别人签走了，请重新选"), true);
        if (free.isEmpty()) {
            say(QStringLiteral("座次表里的座号都被签完了，请找老师"), true);
        } else if (!got.value("elsewhere").toArray().isEmpty() && msg->text().isEmpty()) {
            QStringList where;
            for (const auto &x : got.value("elsewhere").toArray())
                where << x.toVariant().toString();
            say(QStringLiteral("你在别的电脑上签过（%1），换到这台电脑要在这里再签一次").arg(where.join(QStringLiteral("、"))), false);
        }
    }

    void finish()
    {
        tickTimer->stop();
        if (w && w->dialog == this)
            w->dialog = nullptr;
        allowClose = true;
        close();
        deleteLater();
    }

protected:
    void closeEvent(QCloseEvent *e) override
    {
        if (allowClose)
            return e->accept();
        say(QStringLiteral("请先选座号签到，签完这个框会自己关掉"), true);
        e->ignore();
    }
    void keyPressEvent(QKeyEvent *e) override
    {
        if (e->key() == Qt::Key_Escape)
            return;          // Esc 也不让关
        QDialog::keyPressEvent(e);
    }

private:
    void paintRing()
    {
        frame->setStyleSheet(QStringLiteral("QFrame#ring{background:%1;border:4px solid %2;}")
                                 .arg(theme::hex(theme::CARD), theme::hex(red ? theme::RED : theme::CARD)));
    }
    void say(const QString &t, bool bad)
    {
        msg->setText(t);
        msg->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(bad ? theme::RED : theme::TEXT2)));
    }
    void count()
    {
        if (left <= 0) {
            clock->setText(QStringLiteral("签到时间到了"));
            return;
        }
        clock->setText(QStringLiteral("剩余时间 %1:%2").arg(left / 60, 2, 10, QChar('0')).arg(left % 60, 2, 10, QChar('0')));
        if (left <= remind && !red) {
            red = true;           // 快结束了：边框变红、标题改成催签
            paintRing();
            title->setText(QStringLiteral("签到快结束了，请马上签到！"));
            title->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(theme::RED)));
            clock->setFont(theme::font(15, true));
            showNormal();
            raise();
        }
        --left;
    }
    void send()
    {
        QString seat = combo->currentText().trimmed();
        if (seat.isEmpty())
            return say(QStringLiteral("先在下拉框里选你的座号"), true);
        if (sending)
            return;
        sending = true;
        btn->setEnabled(false);
        say(QStringLiteral("正在签到…"), false);
        QString server = w->app->server, token = w->app->token;
        int cid = checkinId.toInt();
        ui::run<QJsonObject>(this, [=]() { return api::checkinSign(server, token, cid, seat); },
                             [this, seat](QJsonObject got, ui::Why why) {
                                 sending = false;
                                 btn->setEnabled(true);
                                 if (!why.empty())
                                     return say(why.text, true);
                                 QString s = got.value("seat").toVariant().toString();
                                 msg->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(theme::GREEN)));
                                 msg->setText(QStringLiteral("签到成功：座号 %1").arg(s.isEmpty() ? seat : s));
                                 QTimer::singleShot(900, this, [this]() { finish(); });
                             });
    }

    QPointer<Watcher> w;
    QFrame *frame;
    QLabel *title, *msg, *clock;
    QComboBox *combo;
    QPushButton *btn;
    QTimer *tickTimer;
    QVariant checkinId;
    int left = 0, remind = 60;
    bool red = false, sending = false, allowClose = false;
};

// ================================================================ 绑座框：能关，不锁窗口
class BindDialog : public QDialog {
public:
    BindDialog(Watcher *w, const QJsonObject &bind) : QDialog(w->shell->window()), w(w)
    {
        setWindowTitle(QStringLiteral("绑定座号"));
        setWindowFlags((windowFlags() | Qt::WindowStaysOnTopHint) & ~Qt::WindowContextHelpButtonHint);
        setModal(false);
        setStyleSheet(QStringLiteral("QDialog{background:%1;}").arg(theme::hex(theme::CARD)));
        auto *v = new QVBoxLayout(this);
        v->setContentsMargins(28, 22, 28, 22);
        v->setSpacing(8);
        v->addWidget(ui::label(QStringLiteral("老师在给机房的电脑绑座号"), 18, true));
        QString host = api::hostName();
        v->addWidget(ui::label(QStringLiteral("这台电脑：%1").arg(host.isEmpty() ? QStringLiteral("（没有电脑名）") : host), 13,
                               false, theme::TEXT2));
        auto *row = new QHBoxLayout;
        row->addWidget(ui::label(QStringLiteral("这台电脑的座号"), 14));
        combo = new QComboBox(this);
        combo->setMinimumSize(130, 38);
        row->addWidget(combo);
        btn = ui::button(QStringLiteral("绑 定"), QStringLiteral("primary"), 38, this);
        row->addWidget(btn);
        row->addStretch();
        v->addLayout(row);
        msg = ui::label(QString(), 13, false, theme::TEXT2);
        msg->setWordWrap(true);
        v->addWidget(msg);
        auto *tip = ui::label(QStringLiteral("看桌上贴的座号选。绑好以后签到时这台电脑自动签到这个座位，不用再选。"), 12, false,
                              theme::TEXT2);
        tip->setWordWrap(true);
        v->addWidget(tip);
        setFixedWidth(440);
        connect(btn, &QPushButton::clicked, this, [this]() { send(); });
        updateFrom(bind);
        show();
    }
    void updateFrom(const QJsonObject &bind)
    {
        QStringList free = freeSeats(bind.value("seats").toArray());
        QString picked = combo->currentText();
        setItems(combo, free);
        if (!picked.isEmpty() && !free.contains(picked))
            say(QStringLiteral("你选的座号刚被别的电脑绑了，请重新选"), true);
    }
    void finish()
    {
        if (w && w->binder == this)
            w->binder = nullptr;
        done = true;
        close();
        deleteLater();
    }

protected:
    void closeEvent(QCloseEvent *e) override
    {
        if (!done && w) {
            w->bindOff = true;        // 学生把绑座框关了：这一轮绑座模式里不再弹
            if (w->binder == this)
                w->binder = nullptr;
            deleteLater();
        }
        e->accept();
    }

private:
    void say(const QString &t, bool bad)
    {
        msg->setText(t);
        msg->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(bad ? theme::RED : theme::GREEN)));
    }
    void send()
    {
        QString seat = combo->currentText().trimmed();
        if (seat.isEmpty())
            return say(QStringLiteral("先在下拉框里选这台电脑的座号"), true);
        if (sending)
            return;
        sending = true;
        btn->setEnabled(false);
        QString server = w->app->server, token = w->app->token;
        ui::run<QJsonObject>(this, [=]() { return api::seatBind(server, token, seat); },
                             [this, seat](QJsonObject got, ui::Why why) {
                                 sending = false;
                                 btn->setEnabled(true);
                                 if (!why.empty())
                                     return say(why.text, true);
                                 QString s = got.value("seat").toVariant().toString();
                                 say(QStringLiteral("绑好了：这台电脑是 %1 号座位").arg(s.isEmpty() ? seat : s), false);
                                 QTimer::singleShot(1200, this, [this]() { finish(); });
                             });
    }
    QPointer<Watcher> w;
    QComboBox *combo;
    QPushButton *btn;
    QLabel *msg;
    bool sending = false, done = false;
};

// ================================================================ 定时问
Watcher::Watcher(App *a, QWidget *s) : QObject(s), app(a), shell(s)
{
    timer = new QTimer(this);
    timer->setSingleShot(true);
    connect(timer, &QTimer::timeout, this, [this]() { tick(); });
    timer->start(FIRST);
}

Watcher::~Watcher() { stop(); }

void Watcher::stop()
{
    stopped = true;
    timer->stop();
    if (dialog)
        dialog->finish();
    if (binder)
        binder->finish();
    if (notice) {
        notice->deleteLater();
        notice = nullptr;
    }
}

void Watcher::later(int ms)
{
    if (!stopped)
        timer->start(ms);
}

void Watcher::tick()
{
    if (stopped || busy || app->token.isEmpty())
        return later(IDLE);
    busy = true;
    QString server = app->server, token = app->token;
    ui::run<QJsonObject>(this, [=]() { return api::checkinStatus(server, token); }, [this](QJsonObject got, ui::Why why) {
        busy = false;
        if (stopped)
            return;
        if (!why.empty())
            return later(IDLE);          // 连不上 / 老服务端没这个接口：照常用，过会儿再问
        show(got);
        later(qMax(2, got.value("poll").toInt(5)) * 1000);
    });
}

void Watcher::show(const QJsonObject &got)
{
    bool need = got.value("active").toBool() && !(got.value("signed").isObject() && !got.value("signed").toObject().isEmpty());
    if (need && !dialog)
        dialog = new CheckinDialog(this, got);
    else if (need)
        dialog->updateFrom(got);
    else if (dialog)
        dialog->finish();
    QJsonObject signedInfo = got.value("signed").toObject();
    QString cid = got.value("checkin_id").toVariant().toString();
    if (signedInfo.value("limit").toBool() && !told.contains(cid)) {
        told.insert(cid);
        tell(QStringLiteral("你已经在两台电脑上签过到了，这台电脑不再签到"), 6000, true);
    } else {
        QString how = signedInfo.value("how").toString();
        if ((how == QLatin1String("auto") || how == QLatin1String("bind")) && !told.contains(cid)) {
            told.insert(cid);
            tell(QStringLiteral("已按这台电脑的座号自动签到：%1").arg(signedInfo.value("seat").toVariant().toString()), 4000,
                 false);
        }
    }
    QJsonObject bind = got.value("bind").toObject();
    if (bind.isEmpty()) {
        bindOff = false;
        if (binder)
            binder->finish();
    } else if (binder) {
        binder->updateFrom(bind);
    } else if (!need && !bindOff) {
        binder = new BindDialog(this, bind);
    }
}

// 右下角提示几秒，不抢焦点、不锁窗口
void Watcher::tell(const QString &text, int ms, bool red)
{
    if (notice)
        notice->deleteLater();
    QWidget *top = shell->window();
    auto *n = new QLabel(text, nullptr, Qt::ToolTip | Qt::FramelessWindowHint | Qt::WindowStaysOnTopHint);
    n->setAttribute(Qt::WA_ShowWithoutActivating);
    n->setFont(theme::font(14, true));
    n->setStyleSheet(QStringLiteral("QLabel{background:%1;color:white;padding:10px 18px;border-radius:8px;}")
                         .arg(theme::hex(red ? theme::RED : theme::GREEN)));
    n->adjustSize();
    QRect g = top->frameGeometry();
    n->move(g.right() - n->width() - 24, g.bottom() - n->height() - 24);
    n->show();
    notice = n;
    QPointer<QLabel> keep(n);
    QTimer::singleShot(ms, this, [this, keep]() {
        if (keep) {
            if (notice == keep)
                notice = nullptr;
            keep->deleteLater();
        }
    });
}

} // namespace checkin
