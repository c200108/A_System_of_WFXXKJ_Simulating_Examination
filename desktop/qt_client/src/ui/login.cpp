#include "ui/login.h"

#include "app/scriptrun.h"

#include "app/app.h"
#include "app/updater.h"
#include "core/address.h"
#include "core/api.h"
#include "core/desk.h"
#include "core/package.h"
#include "core/store.h"
#include "ui/common.h"
#include "ui/theme.h"

#include <QComboBox>
#include <QDate>
#include <QEvent>
#include <QFrame>
#include <QFileDialog>
#include <QGridLayout>
#include <QHBoxLayout>
#include <QJsonArray>
#include <QLabel>
#include <QLineEdit>
#include <QPainter>
#include <QPainterPath>
#include <QPushButton>
#include <QTimer>
#include <QVBoxLayout>

// ================================================================ 左边品牌区
class BrandPanel : public QWidget {
public:
    explicit BrandPanel(QWidget *parent) : QWidget(parent)
    {
        setMinimumWidth(360);
        // 断网时也有字可显示：上次连上时记下来的校名、平台名
        QJsonObject kept = store::loadConfig().value("brand").toObject();
        school = kept.value("school").toString();
        title = kept.value("title").toString();
    }
    void setBrand(const QString &s, const QString &t, const QPixmap &logo)
    {
        school = s;
        title = t;
        if (!logo.isNull())
            this->logo = logo;
        update();
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.setRenderHint(QPainter::TextAntialiasing);
        QRectF r = rect();
        p.fillRect(r, theme::diagonal(r, theme::BRAND_FROM, theme::BRAND_TO));
        // 两个很淡的圆，让大块渐变不那么平
        p.setPen(Qt::NoPen);
        p.setBrush(QColor(255, 255, 255, 18));
        p.drawEllipse(QPointF(r.width() * 0.92, r.height() * 0.12), r.width() * 0.34, r.width() * 0.34);
        p.setBrush(QColor(255, 255, 255, 12));
        p.drawEllipse(QPointF(r.width() * 0.05, r.height() * 0.98), r.width() * 0.42, r.width() * 0.42);

        const QString name = school.isEmpty() ? shownTitle() : school;
        int pad = qBound(32, int(r.width() * 0.08), 64);
        qreal w = r.width() - pad * 2;

        // 校徽 + 校名
        QRectF lg(pad, 44, 40, 40);
        if (!logo.isNull()) {
            QPainterPath clip;
            clip.addRoundedRect(lg, 11, 11);
            p.setBrush(Qt::white);
            p.drawPath(clip);
            p.save();
            p.setClipPath(clip);
            QPixmap s = logo.scaled(QSize(40, 40) * devicePixelRatioF(), Qt::KeepAspectRatio, Qt::SmoothTransformation);
            s.setDevicePixelRatio(devicePixelRatioF());
            QSizeF sz = QSizeF(s.size()) / devicePixelRatioF();
            p.drawPixmap(QPointF(lg.center().x() - sz.width() / 2, lg.center().y() - sz.height() / 2), s);
            p.restore();
        } else {
            p.setBrush(QColor(255, 255, 255, 56));
            p.drawRoundedRect(lg, 11, 11);
            p.setPen(Qt::white);
            p.setFont(theme::font(20, true));
            p.drawText(lg, Qt::AlignCenter, QStringLiteral("科"));
        }
        p.setPen(Qt::white);
        p.setFont(theme::font(19, true));
        p.drawText(QRectF(lg.right() + 12, lg.top(), w - 52, 40), Qt::AlignVCenter | Qt::AlignLeft,
                   p.fontMetrics().elidedText(name, Qt::ElideRight, int(w - 52)));

        // 中间：平台名 + 一句话 + 三条
        QFont big = theme::font(r.width() > 560 ? 32 : 26, true);
        p.setFont(big);
        QRectF titleBox = p.boundingRect(QRectF(pad, 0, w, 400), Qt::TextWordWrap, shownTitle());
        qreal blockH = titleBox.height() + 14 + 26 + 34 + 3 * 52;
        qreal y = qMax<qreal>(120, (r.height() - blockH) / 2);
        p.drawText(QRectF(pad, y, w, titleBox.height()), Qt::TextWordWrap, shownTitle());
        y += titleBox.height() + 14;
        p.setFont(theme::font(16));
        p.setPen(QColor(255, 255, 255, 225));
        p.drawText(QRectF(pad, y, w, 26), Qt::AlignLeft | Qt::AlignVCenter,
                   QStringLiteral("在这里参加考试、练习打字，成绩自动记到你名下。"));
        y += 26 + 34;
        const struct {
            ui::Icon ic;
            const char *text;
        } items[] = {{ui::Icon::Exam, "参加老师发布的考试"}, {ui::Icon::Key, "中英文打字练习"}, {ui::Icon::Chart, "查看自己的成绩"}};
        for (const auto &it : items) {
            QRectF tile(pad, y, 40, 40);
            p.setPen(Qt::NoPen);
            p.setBrush(QColor(255, 255, 255, 46));
            p.drawRoundedRect(tile, 10, 10);
            p.drawPixmap(QPointF(tile.x() + 9, tile.y() + 9), ui::icon(it.ic, Qt::white, 22));
            p.setPen(Qt::white);
            p.setFont(theme::font(16, true));
            p.drawText(QRectF(tile.right() + 14, y, w - 54, 40), Qt::AlignVCenter | Qt::AlignLeft,
                       QString::fromUtf8(it.text));
            y += 52;
        }

        p.setPen(QColor(255, 255, 255, 190));
        p.setFont(theme::font(13));
        p.drawText(QRectF(pad, r.height() - 52, w, 24), Qt::AlignLeft | Qt::AlignVCenter,
                   QStringLiteral("© %1 %2").arg(QDate::currentDate().year()).arg(name));
    }

private:
    QString shownTitle() const { return title.isEmpty() ? QStringLiteral("信息科技学生实践平台") : title; }
    QString school, title;
    QPixmap logo;
};

// ================================================================ 登录页
static QLabel *fieldLabel(const QString &t)
{
    return ui::label(t, 14, false, theme::TEXT2);
}

LoginPage::LoginPage(App *a) : QWidget(a), app(a)
{
    build();
    QTimer::singleShot(80, this, [this]() {
        if (serverEdit->text().isEmpty()) {
            // GitHub 上下的原版 exe 没有烤地址：直接把设置面板打开，光标放进地址框
            netSay(QStringLiteral("还没有学生端地址：请点右下角齿轮填写（地址问监考老师）"));
            showPanel(true);
            serverEdit->setFocus();
        } else {
            noEdit->setFocus();
        }
    });
    QTimer::singleShot(120, this, [this]() { checkNet(); });
}

void LoginPage::build()
{
    const bool byName = app->nameLogin;
    const QString pw = QString::fromLatin1(desk::NAME_LOGIN_PASSWORD);
    auto *root = new QHBoxLayout(this);
    root->setContentsMargins(0, 0, 0, 0);
    root->setSpacing(0);
    brand = new BrandPanel(this);
    root->addWidget(brand, 46);

    auto *right = new QWidget(this);
    rightSide = right;
    right->setAttribute(Qt::WA_StyledBackground);
    right->setObjectName("loginRight");
    right->setStyleSheet(QStringLiteral("#loginRight{background:%1;}").arg(theme::hex(theme::CARD)));
    root->addWidget(right, 54);
    auto *rl = new QVBoxLayout(right);
    rl->setContentsMargins(40, 24, 24, 16);
    rl->addStretch(3);

    auto *form = new QWidget(right);
    form->setFixedWidth(420);
    auto *v = new QVBoxLayout(form);
    v->setContentsMargins(0, 0, 0, 0);
    v->setSpacing(8);
    v->addWidget(ui::label(QStringLiteral("学生登录"), 30, true));
    v->addWidget(ui::label(byName ? QStringLiteral("选班级、填姓名登录，做考试和打字练习")
                                  : QStringLiteral("填学号登录，做考试和打字练习"),
                           15, false, theme::TEXT2));
    v->addSpacing(14);

    if (byName) {
        v->addWidget(fieldLabel(QStringLiteral("班级")));
        clsBox = new QComboBox(form);
        clsBox->setMinimumHeight(42);
        clsBox->setEditable(false);
        clsBox->setPlaceholderText(QStringLiteral("选择你的班级"));
        v->addWidget(clsBox);
        v->addSpacing(6);
        v->addWidget(fieldLabel(QStringLiteral("姓名")));
    } else {
        v->addWidget(fieldLabel(QStringLiteral("学号")));
    }
    noEdit = new QLineEdit(form);
    noEdit->setMinimumHeight(42);
    noEdit->setPlaceholderText(byName ? QStringLiteral("你的中文姓名") : QStringLiteral("如 26070101"));
    v->addWidget(noEdit);
    v->addSpacing(6);
    v->addWidget(fieldLabel(QStringLiteral("密码")));
    pwdEdit = new QLineEdit(form);
    pwdEdit->setMinimumHeight(42);
    pwdEdit->setEchoMode(QLineEdit::Password);
    pwdEdit->setPlaceholderText(QStringLiteral("初始密码 %1").arg(pw));
    v->addWidget(pwdEdit);

    msg = ui::label(QString(), 13, false, theme::RED);
    msg->setWordWrap(true);
    msg->hide();
    v->addSpacing(4);
    v->addWidget(msg);
    v->addSpacing(8);
    loginBtn = ui::button(QStringLiteral("登录"), QStringLiteral("primary"), 46, form);
    loginBtn->setFont(theme::font(16, true));
    v->addWidget(loginBtn);

    // 平时不显示连接状态；没地址、连不上才在这儿出一行红字，指向右下角齿轮
    netMsg = ui::label(QString(), 13, false, theme::RED);
    netMsg->setWordWrap(true);
    netMsg->setAlignment(Qt::AlignCenter);
    netMsg->hide();
    v->addWidget(netMsg);

    // 有没传上去的答卷：学生自己能补传，一行就够
    pendRow = new QWidget(form);
    auto *ph = new QHBoxLayout(pendRow);
    ph->setContentsMargins(0, 0, 0, 0);
    ph->setSpacing(6);
    ph->addStretch();
    pendText = ui::label(QString(), 13, false, theme::AMBER);
    retryBtn = ui::button(QStringLiteral("补传"), QStringLiteral("link"), 22, pendRow);
    ph->addWidget(pendText);
    ph->addWidget(retryBtn);
    ph->addStretch();
    pendRow->hide();
    v->addWidget(pendRow);

    auto *off = ui::button(QStringLiteral("没有网络？用本地考试包开考"), QStringLiteral("link"), 28, form);
    v->addWidget(off, 0, Qt::AlignHCenter);
    v->addSpacing(6);

    auto *tip = new QLabel(form);
    tip->setWordWrap(true);
    tip->setTextFormat(Qt::RichText);
    tip->setFont(theme::font(13));
    tip->setText(byName
                     ? QStringLiteral("<b>第一次登录？</b>先选班级，再填中文姓名，密码是 %1，登录后到「首页」改掉。"
                                      "班里有同名同学的，姓名改填学号。忘记密码找任课老师重置。")
                           .arg(pw)
                     : QStringLiteral("<b>第一次登录？</b>填学号，密码是 %1，登录后到「首页」改掉。"
                                      "忘记密码找任课老师重置。")
                           .arg(pw));
    tip->setStyleSheet(QStringLiteral("QLabel{background:%1;color:%2;border-radius:8px;padding:14px 16px;line-height:150%;}")
                           .arg(theme::hex(theme::BG), theme::hex(theme::TEXT2)));
    // 换行标签在定宽表单里会被纵向压扁（第三行被截），先套上样式再按宽度算好高度
    tip->ensurePolished();
    tip->setMinimumHeight(tip->heightForWidth(420));
    v->addWidget(tip);

    rl->addWidget(form, 0, Qt::AlignHCenter);
    rl->addStretch(4);

    // 右下角：齿轮。学生端地址、版本、检查更新都收在里面
    auto *foot = new QHBoxLayout;
    foot->addStretch();
    gearBtn = new QPushButton(right);
    gearBtn->setObjectName("gearBtn");
    gearBtn->setAccessibleName(QStringLiteral("设置"));
    gearBtn->setToolTip(QStringLiteral("设置：学生端地址、检查更新"));
    gearBtn->setCursor(Qt::PointingHandCursor);
    gearBtn->setFixedSize(38, 38);
    gearBtn->setIcon(QIcon(ui::icon(ui::Icon::Gear, theme::TEXT2, 22)));
    gearBtn->setIconSize(QSize(22, 22));
    gearBtn->setStyleSheet(QStringLiteral("QPushButton{background:transparent;border:none;border-radius:19px;}"
                                          "QPushButton:hover{background:%1;}")
                               .arg(theme::hex(theme::PRIMARY_SOFT)));
    foot->addWidget(gearBtn);
    rl->addLayout(foot);

    // ---- 设置面板：浮在齿轮上方的一张卡片
    panel = ui::card(right, 12);
    panel->setFixedWidth(360);
    ui::shadow(panel, 30, 8, 40);
    auto *pv = new QVBoxLayout(panel);
    pv->setContentsMargins(20, 16, 20, 16);
    pv->setSpacing(8);
    auto *ptop = new QHBoxLayout;
    ptop->addWidget(ui::label(QStringLiteral("设置"), 17, true));
    ptop->addStretch();
    auto *close = new QPushButton(panel);
    close->setAccessibleName(QStringLiteral("关闭设置"));
    close->setFixedSize(26, 26);
    close->setIcon(QIcon(ui::icon(ui::Icon::Cross, theme::TEXT2, 16)));
    close->setStyleSheet(QStringLiteral("QPushButton{background:transparent;border:none;border-radius:13px;}"
                                        "QPushButton:hover{background:%1;}").arg(theme::hex(theme::BG)));
    close->setCursor(Qt::PointingHandCursor);
    ptop->addWidget(close);
    pv->addLayout(ptop);
    pv->addWidget(fieldLabel(QStringLiteral("学生端地址")));
    serverEdit = new QLineEdit(panel);
    serverEdit->setObjectName("serverEdit");
    serverEdit->setPlaceholderText(QStringLiteral("如 203.0.113.10:8080，问监考老师"));
    serverEdit->setMinimumHeight(40);
    serverEdit->setText(api::bare(app->server.isEmpty() ? address::defaultServer() : app->server));
    pv->addWidget(serverEdit);
    auto *net = new QHBoxLayout;
    net->setSpacing(6);
    netDot = new QLabel(panel);
    netDot->setFixedSize(10, 10);
    netText = ui::label(QString(), 13, false, theme::TEXT2);
    netText->setWordWrap(true);
    net->addWidget(netDot);
    net->addWidget(netText, 1);
    pv->addLayout(net);
    auto *hint = ui::label(QStringLiteral("从老师网站下载的客户端已经填好地址，一般不用改。改了以后登录成功就会记住。"),
                           12, false, theme::TEXT2);
    hint->setWordWrap(true);
    hint->setFixedWidth(320);
    hint->ensurePolished();
    hint->setMinimumHeight(hint->heightForWidth(320));
    pv->addWidget(hint);
    auto *apply = ui::button(QStringLiteral("连接试试"), QStringLiteral("ghost"), 34, panel);
    pv->addWidget(apply, 0, Qt::AlignLeft);
    auto *line = new QFrame(panel);
    line->setFixedHeight(1);
    line->setStyleSheet(QStringLiteral("background:%1;").arg(theme::hex(theme::LINE)));
    pv->addSpacing(4);
    pv->addWidget(line);
    pv->addSpacing(2);
    auto *ver = ui::label(QStringLiteral("客户端 %1%2\n构建 %3　操作题在真实系统中完成")
                              .arg(address::clientVersion(), byName ? QStringLiteral("（姓名登录版）") : QString(),
                                   address::buildStamp()),
                          12, false, theme::TEXT2);
    pv->addWidget(ver);
    updBtn = ui::button(QStringLiteral("检查更新"), QStringLiteral("ghost"), 34, panel);
    updBtn->setIcon(QIcon(ui::icon(ui::Icon::Update, theme::PRIMARY, 16)));
    pv->addWidget(updBtn, 0, Qt::AlignLeft);
    panel->hide();
    right->installEventFilter(this);

    connect(loginBtn, &QPushButton::clicked, this, &LoginPage::login);
    connect(off, &QPushButton::clicked, this, &LoginPage::offline);
    connect(retryBtn, &QPushButton::clicked, this, &LoginPage::doRetry);
    connect(updBtn, &QPushButton::clicked, this, &LoginPage::checkUpdate);
    connect(gearBtn, &QPushButton::clicked, this, [this]() { showPanel(!panel->isVisible()); });
    connect(close, &QPushButton::clicked, this, [this]() { showPanel(false); });
    connect(apply, &QPushButton::clicked, this, [this]() { checkNet(); });
    connect(noEdit, &QLineEdit::returnPressed, this, &LoginPage::login);
    connect(pwdEdit, &QLineEdit::returnPressed, this, &LoginPage::login);
    connect(serverEdit, &QLineEdit::returnPressed, this, [this]() { checkNet(); });
    connect(serverEdit, &QLineEdit::editingFinished, this, [this]() {
        if (api::norm(serverEdit->text()) != lastPinged)
            checkNet();
    });
    updater::coolDown(updBtn);
}

void LoginPage::showPanel(bool on)
{
    panel->setVisible(on);
    if (on) {
        placePanel();
        panel->raise();
    }
}

void LoginPage::placePanel()
{
    if (!panel || !rightSide)
        return;
    panel->adjustSize();
    QPoint g = gearBtn->mapTo(rightSide, QPoint(gearBtn->width(), 0));
    panel->move(qMax(8, g.x() - panel->width()), qMax(8, g.y() - panel->height() - 8));
}

bool LoginPage::eventFilter(QObject *o, QEvent *e)
{
    if (o == rightSide && (e->type() == QEvent::Resize || e->type() == QEvent::LayoutRequest) && panel->isVisible())
        QTimer::singleShot(0, this, [this]() { placePanel(); });
    return QWidget::eventFilter(o, e);
}

void LoginPage::say(const QString &text, bool bad)
{
    msg->setStyleSheet(QStringLiteral("color:%1;").arg(theme::hex(bad ? theme::RED : theme::TEXT2)));
    msg->setText(text);
    msg->setVisible(!text.isEmpty());
}

void LoginPage::netSay(const QString &text)
{
    netMsg->setText(text);
    netMsg->setVisible(!text.isEmpty());
    if (!text.isEmpty())
        netMsg->setMinimumHeight(netMsg->heightForWidth(420));
}

static void dot(QLabel *l, const QColor &c)
{
    l->setStyleSheet(QStringLiteral("background:%1;border-radius:5px;").arg(theme::hex(c)));
}

// ---------------- 服务器状态与补传 ----------------
void LoginPage::checkNet()
{
    QStringList pend = store::pendingUploads(app->outDir);
    pendRow->setVisible(!pend.isEmpty());
    if (!pend.isEmpty())
        pendText->setText(QStringLiteral("有 %1 份答卷没传上去").arg(pend.size()));
    QString server = api::norm(serverEdit->text());
    lastPinged = server;
    int seq = ++netSeq;
    if (server.isEmpty()) {
        dot(netDot, theme::LINE);
        netText->setText(QStringLiteral("请填写学生端地址（问监考老师）"));
        netSay(QStringLiteral("还没有学生端地址：请点右下角齿轮填写（地址问监考老师）"));
        return;
    }
    dot(netDot, theme::LINE);
    netText->setText(QStringLiteral("正在连 %1 …").arg(server));
    ui::run<bool>(this, [server]() { return api::ping(server); }, [this, server, seq](bool ok, ui::Why) {
        if (seq != netSeq)
            return;
        if (ok) {
            dot(netDot, theme::GREEN);
            netText->setText(QStringLiteral("已连上 %1").arg(server));
            netSay(QString());
            if (app->nameLogin)
                loadClasses(server);
            loadBrand(server);
        } else {
            dot(netDot, theme::AMBER);
            netText->setText(QStringLiteral("连不上 %1").arg(server));
            netSay(QStringLiteral("连不上学生端地址 %1。点右下角齿轮检查地址，或叫监考老师。").arg(server));
        }
    });
}

void LoginPage::loadClasses(const QString &server)
{
    ui::run<QJsonArray>(this, [server]() { return api::loginClasses(server); }, [this](QJsonArray got, ui::Why why) {
        if (!why.empty() || got.isEmpty())
            return;
        QList<QPair<QString, QVariant>> items;
        for (const auto &v : got) {
            QJsonObject c = v.toObject();
            QString disp = c.value("display").toVariant().toString();
            if (!disp.isEmpty())
                items << qMakePair(disp, c.value("id").toVariant());
        }
        setClasses(items);
    });
}

void LoginPage::setClasses(const QList<QPair<QString, QVariant>> &items)
{
    if (!clsBox)
        return;
    QString cur = clsBox->currentText();
    classIds.clear();
    clsBox->clear();
    for (const auto &it : items) {
        classIds.insert(it.first, it.second);
        clsBox->addItem(it.first);
    }
    QString last = store::loadConfig().value("last_class").toVariant().toString();
    QString want = !cur.isEmpty() && classIds.contains(cur) ? cur : (classIds.contains(last) ? last : QString());
    clsBox->setCurrentIndex(want.isEmpty() ? -1 : clsBox->findText(want));
}

// 左边的校名、平台名、校徽：和网页登录页同一份配置（/api/config）
void LoginPage::loadBrand(const QString &server)
{
    struct Got {
        QString school, title;
        QByteArray logo;
    };
    ui::run<Got>(
        this,
        [server]() {
            Got g;
            QJsonObject cfg = api::siteConfig(server);
            QJsonObject site = cfg.value("site").toObject();
            g.school = cfg.value("school").toString().trimmed();
            g.title = site.value("student_title").toString().trimmed();
            QString fav = site.value("favicon").toString().trimmed();
            if (fav.startsWith(QLatin1String("data:"))) {
                int comma = fav.indexOf(',');
                if (comma > 0 && fav.left(comma).contains(QLatin1String("base64")))
                    g.logo = QByteArray::fromBase64(fav.mid(comma + 1).toLatin1());
            } else if (!fav.isEmpty()) {
                try {
                    g.logo = api::fetchBytes(server, fav);
                } catch (...) {
                }
            }
            return g;
        },
        [this](Got g, ui::Why why) {
            if (!why.empty())
                return;
            QPixmap pm;
            if (!g.logo.isEmpty())
                pm.loadFromData(g.logo);       // SVG 之类读不了的就退回文字「科」
            brand->setBrand(g.school, g.title, pm);
            QJsonObject keep{{"school", g.school}, {"title", g.title}};
            store::saveConfig({{"brand", keep}});
        });
}

void LoginPage::doRetry()
{
    retryBtn->setEnabled(false);
    retryBtn->setText(QStringLiteral("上传中"));
    App::UploadJob job = app->uploadJob(serverEdit->text());
    ui::run<QPair<int, int>>(this, [job]() { return App::retryPending(job); }, [this](QPair<int, int> r, ui::Why why) {
        retryBtn->setEnabled(true);
        retryBtn->setText(QStringLiteral("补传"));
        if (!why.empty())
            ui::warn(this, QStringLiteral("补传"), why.text);
        else
            ui::info(this, QStringLiteral("补传"),
                     QStringLiteral("%1 份里传上去了 %2 份。").arg(r.second).arg(r.first)
                         + (r.first == r.second ? QString() : QStringLiteral("\n剩下的等网络好了再试。")));
        checkNet();
    });
}

// ---------------- 登录 ----------------
static QJsonObject studentOf(const QJsonObject &raw)
{
    return {{"no", raw.value("student_no").toVariant().toString()},
            {"name", raw.value("name").toVariant().toString()},
            {"cls", raw.value("student_class").toVariant().toString()}};
}

void LoginPage::login()
{
    if (busy)
        return;
    const QString pw = QString::fromLatin1(desk::NAME_LOGIN_PASSWORD);
    QString server = api::norm(serverEdit->text());
    QString no = noEdit->text().trimmed();
    QString pwd = pwdEdit->text();
    if (server.isEmpty()) {
        showPanel(true);
        serverEdit->setFocus();
        return say(QStringLiteral("请先点右下角齿轮，填写学生端地址（问监考老师）"));
    }
    QString cls = app->nameLogin && clsBox ? clsBox->currentText().trimmed() : QString();
    if (app->nameLogin && !classIds.isEmpty() && cls.isEmpty())
        return say(QStringLiteral("请先选择班级"));
    if (no.isEmpty() || pwd.isEmpty())
        return say(app->nameLogin ? QStringLiteral("姓名和密码都要填（初始密码 %1）").arg(pw)
                                  : QStringLiteral("学号和密码都要填（初始密码 %1）").arg(pw));
    QVariant classId = classIds.value(cls);
    busy = true;
    say(QString());
    loginBtn->setEnabled(false);
    loginBtn->setText(QStringLiteral("正在登录…"));
    bool byName = app->nameLogin;
    ui::run<QJsonObject>(
        this,
        [=]() { return byName ? api::loginByName(server, no, pwd, classId) : api::login(server, no, pwd); },
        [this, server, cls](QJsonObject got, ui::Why why) {
            busy = false;
            loginBtn->setEnabled(true);
            loginBtn->setText(QStringLiteral("登录"));
            if (!why.empty())
                return say(why.text);
            // server_v = 2：新版登录成功时记下的地址才算数（store::rememberedServer）
            QJsonObject change{{"server", server}, {"server_v", 2}};
            if (!cls.isEmpty())
                change.insert("last_class", cls);
            store::saveConfig(change);
            app->server = server;
            app->token = got.value("access_token").toString();
            app->student = studentOf(got.value("student").toObject());
            app->enterShell();
        });
}

// ---------------- 离线后路 ----------------
// 离线开考按「班级 + 姓名」在考试包名单里找人，规矩和服务端姓名登录一样
static QJsonObject rosterByName(const QJsonArray &roster, const QString &text, const QString &cls, QString *why)
{
    QString who = text.trimmed(), c = cls.trimmed();
    QList<QJsonObject> named;
    for (const auto &v : roster) {
        QJsonObject r = v.toObject();
        if (!c.isEmpty() && r.value("cls").toVariant().toString() != c)
            continue;
        if (r.value("name").toVariant().toString().trimmed() == who)
            named << r;
    }
    if (named.size() > 1) {
        *why = !c.isEmpty() ? QStringLiteral("这个班里有 %1 位同学叫「%2」，请改填学号").arg(named.size()).arg(who)
                            : QStringLiteral("名单里有 %1 位同学叫「%2」，请先选择班级或改填学号").arg(named.size()).arg(who);
        return {};
    }
    return named.isEmpty() ? QJsonObject() : named.first();
}

void LoginPage::offline()
{
    QString got = script::takeFile();      // 自动测试时脚本直接给路径，不弹系统对话框
    if (got.isEmpty())
        got = QFileDialog::getOpenFileName(this, QStringLiteral("选择考试包"), QString(),
                                               QStringLiteral("考试包 (*.ekb);;所有文件 (*.*)"));
    if (got.isEmpty())
        return;
    QString no = noEdit->text().trimmed();
    if (no.isEmpty())
        return say(QStringLiteral("离线开考也要先填") + (app->nameLogin ? QStringLiteral("姓名") : QStringLiteral("学号")));
    auto pack = std::make_shared<package::ExamPackage>(got);
    if (!pack->ok())
        return say(QStringLiteral("这个考试包打不开：%1").arg(pack->error()));
    // 离线时服务器认不了人，只能靠包里的名单
    QJsonArray roster = pack->roster();
    QJsonObject hit;
    for (const auto &v : roster)
        if (v.toObject().value("no").toVariant().toString() == no) {
            hit = v.toObject();
            break;
        }
    if (hit.isEmpty() && app->nameLogin) {
        if (classIds.isEmpty()) {
            // 连不上教师端时班级下拉是空的，拿考试包名单里的班级补上
            QStringList names;
            for (const auto &v : roster) {
                QString c = v.toObject().value("cls").toVariant().toString();
                if (!c.isEmpty() && !names.contains(c))
                    names << c;
            }
            names.sort();
            QList<QPair<QString, QVariant>> items;
            for (const QString &n : names)
                items << qMakePair(n, QVariant());
            if (!items.isEmpty())
                setClasses(items);
        }
        QString why;
        hit = rosterByName(roster, no, clsBox ? clsBox->currentText() : QString(), &why);
        if (!why.isEmpty())
            return say(why);
        if (!hit.isEmpty())
            no = hit.value("no").toVariant().toString();
    }
    if (!roster.isEmpty() && hit.isEmpty())
        return say(QStringLiteral("名单里没有这个") + (app->nameLogin ? QStringLiteral("姓名") : QStringLiteral("学号"))
                   + QStringLiteral("，请找监考老师"));
    app->student = {{"no", no},
                    {"name", hit.isEmpty() ? no : hit.value("name").toVariant().toString()},
                    {"cls", hit.value("cls").toVariant().toString()}};
    QString srv = api::norm(serverEdit->text());
    app->server = srv.isEmpty() ? pack->server() : srv;
    app->startExam(pack);
}

void LoginPage::checkUpdate()
{
    updater::checkFromLogin(this, updBtn);
}
