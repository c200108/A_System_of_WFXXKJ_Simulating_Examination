#include "ui/exampage.h"

#include "app/app.h"
#include "core/address.h"
#include "core/api.h"
#include "core/cleanup.h"
#include "core/desk.h"
#include "core/pathutil.h"
#include "core/shuffle.h"
#include "core/snapshot.h"
#include "core/states.h"
#include "core/store.h"
#include "ui/common.h"
#include "ui/dragboard.h"
#include "ui/theme.h"

#include <QApplication>
#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <QGridLayout>
#include <QHBoxLayout>
#include <QJsonDocument>
#include <QKeyEvent>
#include <QLabel>
#include <QLineEdit>
#include <QMouseEvent>
#include <QPlainTextEdit>
#include <QPushButton>
#include <QRandomGenerator>
#include <QScreen>
#include <QScrollArea>
#include <QScrollBar>
#include <QTextBrowser>
#include <QTimer>
#include <QVBoxLayout>

#include <windows.h>

static QString s(const QJsonObject &o, const char *k) { return o.value(QLatin1String(k)).toVariant().toString(); }

// 至少要答几题、至少要考几秒：都是一半，向上取整
static QPair<int, int> submitNeeds(int totalQuestions, int totalSeconds)
{
    return {(totalQuestions + 1) / 2, (totalSeconds + 1) / 2};
}

// 选项一行：左边字母圆片，右边文字。点一下选中（多选是勾上 / 取消）
class OptionRow : public QFrame {
public:
    OptionRow(const QString &letter, const QString &text, bool multi, QWidget *parent)
        : QFrame(parent), multi(multi)
    {
        setCursor(Qt::PointingHandCursor);
        setObjectName("opt");
        auto *h = new QHBoxLayout(this);
        h->setContentsMargins(14, 10, 16, 10);
        h->setSpacing(14);
        badge = new QLabel(letter, this);
        badge->setFixedSize(32, 32);
        badge->setAlignment(Qt::AlignCenter);
        badge->setFont(theme::font(15, true));
        h->addWidget(badge, 0, Qt::AlignTop);
        body = ui::label(text, 16);
        body->setWordWrap(true);
        body->setTextInteractionFlags(Qt::NoTextInteraction);
        h->addWidget(body, 1);
        setOn(false);
    }
    void setOn(bool v)
    {
        on = v;
        int r = multi ? 6 : 16;
        setStyleSheet(QStringLiteral("QFrame#opt{background:%1;border:%2 solid %3;border-radius:10px;}"
                                     "QFrame#opt:hover{border-color:%4;}")
                          .arg(theme::hex(on ? theme::PRIMARY_SOFT : theme::CARD), on ? "2px" : "1px",
                               theme::hex(on ? theme::PRIMARY : theme::LINE), theme::hex(theme::PRIMARY)));
        badge->setStyleSheet(QStringLiteral("background:%1;color:%2;border-radius:%3px;")
                                 .arg(theme::hex(on ? theme::PRIMARY : theme::BG), on ? "#FFFFFF" : theme::hex(theme::TEXT2))
                                 .arg(r));
    }
    bool isOn() const { return on; }
    std::function<void()> clicked;

protected:
    void mouseReleaseEvent(QMouseEvent *e) override
    {
        if (e->button() == Qt::LeftButton && rect().contains(e->pos()) && clicked)
            clicked();
    }

private:
    QLabel *badge, *body;
    bool on = false, multi;
};

// AI 工具题的输入框：回车发送、Shift+回车换行
class ChatEdit : public QPlainTextEdit {
public:
    using QPlainTextEdit::QPlainTextEdit;
    std::function<void()> send;

protected:
    void keyPressEvent(QKeyEvent *e) override
    {
        if ((e->key() == Qt::Key_Return || e->key() == Qt::Key_Enter) && !(e->modifiers() & Qt::ShiftModifier)) {
            if (send)
                send();
            return;
        }
        QPlainTextEdit::keyPressEvent(e);
    }
};

// ================================================================ 答题
ExamPage::ExamPage(App *a) : QWidget(a), app(a)
{
    paper = app->pack->paper;
    // 选择判断题乱序：按「考试 + 学号」打乱，重开程序、接着考都是同一套顺序
    if (app->pack->shuffle())
        paper = shuffle::shufflePaper(paper, QStringLiteral("%1-%2").arg(app->pack->examId(), app->student.value("no").toString()));
    left = app->pack->durationMin() * 60;
    started = QDateTime::currentDateTime().toString(QStringLiteral("yyyy-MM-dd HH:mm:ss"));
    liveSlot = int(QRandomGenerator::global()->bounded(60));
    build();
    // 考试窗口允许拉得很小（学生要一边看题一边在 WPS 里做）：高到屏幕的 1/3、宽到屏幕的 1/8
    shellMin = app->minimumSize();
    QRect scr = app->screen() ? app->screen()->geometry() : QRect(0, 0, 1920, 1080);
    app->setMinimumSize(qMax(1, scr.width() / 8), qMax(1, scr.height() / 3));
    QTimer::singleShot(0, this, [this]() {
        restoreDraft();
        show(0);
        tick();
        timer->start(1000);
    });
}

ExamPage::~ExamPage()
{
    if (shrunk) {
        HWND h = reinterpret_cast<HWND>(app->winId());
        SetWindowPos(h, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }
    app->setMinimumSize(shellMin);
}

bool ExamPage::canShrink(const QJsonObject &q) const
{
    QString t = s(q, "type");
    QString kind = q.value("sim").toObject().value("kind").toString();
    return t != QStringLiteral("选择题") && t != QStringLiteral("判断题") && t != QStringLiteral("填空题")
        && (kind == QLatin1String("win") || kind == QLatin1String("wps"));
}

void ExamPage::build()
{
    auto *v = new QVBoxLayout(this);
    v->setContentsMargins(0, 0, 0, 0);
    v->setSpacing(0);

    // 顶栏：考试名、考生、倒计时、交卷（交卷和倒计时最先保证；窗口窄了挤掉的是标题）
    topbar = new QFrame(this);
    topbar->setObjectName("examTop");
    topbar->setFixedHeight(64);
    topbar->setStyleSheet(QStringLiteral("QFrame#examTop{background:%1;border-bottom:1px solid %2;}")
                              .arg(theme::hex(theme::CARD), theme::hex(theme::LINE)));
    auto *th = new QHBoxLayout(topbar);
    th->setContentsMargins(24, 0, 20, 0);
    th->setSpacing(12);
    auto *t = ui::label(app->pack->title(), 18, true);
    t->setMinimumWidth(10);
    th->addWidget(t, 0);
    const QJsonObject &st = app->student;
    auto *who = ui::label(QStringLiteral("%1　%2　%3").arg(st.value("cls").toString(), st.value("name").toString(),
                                                        st.value("no").toString()),
                          14, false, theme::TEXT2);
    who->setMinimumWidth(10);
    th->addWidget(who, 1);
    clock = new QLabel(topbar);
    clock->setFont(theme::font(18, true));
    clock->setAlignment(Qt::AlignCenter);
    clock->setMinimumWidth(116);
    clock->setFixedHeight(38);
    clockStyle(false);
    th->addWidget(clock);
    btnSubmit = ui::button(QStringLiteral("交 卷"), QStringLiteral("primary"), 40, topbar);
    btnSubmit->setMinimumWidth(96);
    connect(btnSubmit, &QPushButton::clicked, this, [this]() { confirmSubmit(); });
    th->addWidget(btnSubmit);
    v->addWidget(topbar);

    auto *bodyW = new QWidget(this);
    auto *body = new QHBoxLayout(bodyW);
    body->setContentsMargins(0, 0, 0, 0);
    body->setSpacing(0);

    // 答题卡
    side = new QFrame(bodyW);
    side->setObjectName("sheet");
    side->setFixedWidth(224);
    side->setStyleSheet(QStringLiteral("QFrame#sheet{background:%1;border-right:1px solid %2;}")
                            .arg(theme::hex(theme::CARD), theme::hex(theme::LINE)));
    auto *sv = new QVBoxLayout(side);
    sv->setContentsMargins(16, 16, 16, 12);
    sv->setSpacing(6);
    sv->addWidget(ui::label(QStringLiteral("答题卡"), 16, true));
    progress = ui::label(QString(), 13, false, theme::TEXT2);
    sv->addWidget(progress);
    sv->addSpacing(4);
    auto *gridScroll = new QScrollArea(side);
    gridScroll->setWidgetResizable(true);
    gridScroll->setFrameShape(QFrame::NoFrame);
    auto *gw = new QWidget(gridScroll);
    gw->setObjectName("gridw");
    gw->setStyleSheet(QStringLiteral("#gridw{background:%1;}").arg(theme::hex(theme::CARD)));
    auto *grid = new QGridLayout(gw);
    grid->setContentsMargins(0, 0, 0, 0);
    grid->setSpacing(6);
    for (int i = 0; i < paper.size(); ++i) {
        auto *b = new QPushButton(QString::number(i + 1), gw);
        b->setFixedSize(32, 32);
        b->setCursor(Qt::PointingHandCursor);
        b->setFont(theme::font(13));
        connect(b, &QPushButton::clicked, this, [this, i]() { show(i); });
        grid->addWidget(b, i / 5, i % 5);
        numBtns << b;
    }
    grid->setRowStretch(paper.size() / 5 + 1, 1);
    gridScroll->setWidget(gw);
    sv->addWidget(gridScroll, 1);
    sv->addWidget(ui::label(QStringLiteral("橙色 = 已答　白色 = 未答"), 12, false, theme::TEXT2));
    body->addWidget(side);

    // 答题卡折叠按钮：一个小方块，贴在答题卡右边
    foldCol = new QWidget(bodyW);
    auto *fv = new QVBoxLayout(foldCol);
    fv->setContentsMargins(4, 10, 0, 0);
    btnFold = new QPushButton(foldCol);
    btnFold->setFixedSize(24, 36);
    btnFold->setCursor(Qt::PointingHandCursor);
    btnFold->setIcon(QIcon(ui::icon(ui::Icon::Left, theme::TEXT2, 16)));
    btnFold->setToolTip(QStringLiteral("收起 / 展开答题卡"));
    btnFold->setStyleSheet(QStringLiteral("QPushButton{background:%1;border:1px solid %2;border-radius:6px;}"
                                          "QPushButton:hover{border-color:%3;}")
                               .arg(theme::hex(theme::CARD), theme::hex(theme::LINE), theme::hex(theme::PRIMARY)));
    connect(btnFold, &QPushButton::clicked, this, [this]() {
        autoFolded = false;            // 学生自己点过，就按学生的来
        toggleCard();
    });
    fv->addWidget(btnFold);
    fv->addStretch();
    body->addWidget(foldCol);

    // 题目区：题干可能很长，整块放进滚动区
    mainCol = new QWidget(bodyW);
    auto *mv = new QVBoxLayout(mainCol);
    mv->setContentsMargins(0, 0, 0, 0);
    scroll = new QScrollArea(mainCol);
    scroll->setWidgetResizable(true);
    scroll->setFrameShape(QFrame::NoFrame);
    pageW = new QWidget(scroll);
    pageW->setObjectName("qpage");
    pageW->setStyleSheet(QStringLiteral("#qpage{background:%1;}").arg(theme::hex(theme::BG)));
    scroll->viewport()->setObjectName("vp");
    scroll->viewport()->setStyleSheet(QStringLiteral("#vp{background:%1;}").arg(theme::hex(theme::BG)));
    scroll->setWidget(pageW);
    auto *pv = new QVBoxLayout(pageW);
    pv->setContentsMargins(28, 20, 28, 20);
    pv->setSpacing(0);
    auto *qcard = ui::card(pageW, 14);
    ui::shadow(qcard, 24, 6, 18);
    auto *qv = new QVBoxLayout(qcard);
    qv->setContentsMargins(40, 26, 40, 30);
    qv->setSpacing(12);
    auto *hr = new QHBoxLayout;
    head = ui::label(QString(), 14, true, theme::TEXT2);
    head->setMinimumWidth(10);
    hr->addWidget(head, 1);
    btnShrink = ui::button(QStringLiteral("一键收缩"), QStringLiteral("ghost"), 32, qcard);
    btnShrink->setIcon(QIcon(ui::icon(ui::Icon::Shrink, theme::TEXT2, 16)));
    btnShrink->setFont(theme::font(13));
    connect(btnShrink, &QPushButton::clicked, this, [this]() {
        if (shrunk)
            unshrink();
        else
            shrink();
    });
    hr->addWidget(btnShrink);
    qv->addLayout(hr);
    stem = ui::label(QString(), 19);
    stem->setWordWrap(true);
    stem->setTextInteractionFlags(Qt::TextSelectableByMouse);
    qv->addWidget(stem);
    pic = new QLabel(qcard);
    pic->hide();
    qv->addWidget(pic, 0, Qt::AlignLeft);
    area = new QWidget(qcard);
    areaLay = new QVBoxLayout(area);
    areaLay->setContentsMargins(0, 6, 0, 0);
    areaLay->setSpacing(10);
    qv->addWidget(area);
    pv->addWidget(qcard);
    pv->addStretch(1);
    mv->addWidget(scroll);
    body->addWidget(mainCol, 1);
    v->addWidget(bodyW, 1);

    // 页脚钉在底部：题干再长，「上一题 / 下一题」也不会被挤没
    foot = new QFrame(this);
    foot->setObjectName("examFoot");
    foot->setFixedHeight(60);
    foot->setStyleSheet(QStringLiteral("QFrame#examFoot{background:%1;border-top:1px solid %2;}")
                            .arg(theme::hex(theme::CARD), theme::hex(theme::LINE)));
    auto *fh = new QHBoxLayout(foot);
    fh->setContentsMargins(24, 0, 24, 0);
    auto *prev = ui::button(QStringLiteral("上一题"), QStringLiteral("ghost"), 40, foot);
    prev->setMinimumWidth(110);
    connect(prev, &QPushButton::clicked, this, [this]() { show(index - 1); });
    fh->addWidget(prev);
    fh->addStretch();
    tip = ui::label(QString(), 13, false, theme::TEXT2);
    tip->setMinimumWidth(10);
    fh->addWidget(tip);
    fh->addStretch();
    auto *next = ui::button(QStringLiteral("下一题"), QStringLiteral("primary"), 40, foot);
    next->setMinimumWidth(110);
    connect(next, &QPushButton::clicked, this, [this]() { show(index + 1); });
    fh->addWidget(next);
    v->addWidget(foot);

    timer = new QTimer(this);
    connect(timer, &QTimer::timeout, this, [this]() { tick(); });
}

void ExamPage::clockStyle(bool late)
{
    // 最后 3 分钟倒计时整块变红
    clock->setStyleSheet(late ? QStringLiteral("background:%1;color:white;border-radius:8px;padding:0 10px;").arg(theme::hex(theme::RED))
                              : QStringLiteral("background:%1;color:%2;border-radius:8px;padding:0 10px;")
                                    .arg(theme::hex(theme::PRIMARY_SOFT), theme::hex(theme::PRIMARY)));
}

// 窗口拉窄了，答题卡会把题目挤成一条缝 —— 窄到放不下就自动收起；拉宽回来、而且是自动收的，再展开
void ExamPage::resizeEvent(QResizeEvent *e)
{
    QWidget::resizeEvent(e);
    if (shrunk || width() <= 1)
        return;
    bool narrow = width() < 520 + 224;
    if (narrow && !cardFolded) {
        toggleCard();
        autoFolded = true;
    } else if (!narrow && cardFolded && autoFolded) {
        toggleCard();
        autoFolded = false;
    }
}

void ExamPage::toggleCard()
{
    cardFolded = !cardFolded;
    side->setVisible(!cardFolded);
    btnFold->setIcon(QIcon(ui::icon(cardFolded ? ui::Icon::Right : ui::Icon::Left, theme::TEXT2, 16)));
}

// ---------------- 一键收缩 ----------------
// 只留题干，窗口缩成一小条贴在屏幕右上角并且置顶：学生在资源管理器 / WPS 里做题时题目一直看得见
void ExamPage::shrink()
{
    if (shrunk || done || index >= paper.size() || !canShrink(paper[index].toObject()))
        return;
    beforeMax = app->isMaximized();
    beforeGeom = app->normalGeometry();
    shrunk = true;
    topbar->hide();
    foot->hide();
    side->hide();
    foldCol->hide();
    pic->hide();
    area->hide();
    btnShrink->setText(QStringLiteral("还原"));
    btnShrink->setIcon(QIcon(ui::icon(ui::Icon::Restore, theme::TEXT2, 16)));
    app->setMinimumSize(1, 1);
    if (beforeMax)
        app->showNormal();
    QRect scr = app->screen() ? app->screen()->availableGeometry() : QRect(0, 0, 1920, 1040);
    int w = qMin(460, qMax(240, scr.width() / 3));
    pageW->layout()->activate();
    stem->setFixedWidth(qMax(160, w - 140));
    int need = head->sizeHint().height() + stem->heightForWidth(qMax(160, w - 140)) + 150;
    int h = qMax(160, qMin(need, scr.height() / 2));
    app->setGeometry(scr.right() - w - 16, scr.top() + 40, w, h);
    stem->setMinimumWidth(0);
    stem->setMaximumWidth(QWIDGETSIZE_MAX);
    HWND hw = reinterpret_cast<HWND>(app->winId());
    SetWindowPos(hw, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    scroll->verticalScrollBar()->setValue(0);
}

void ExamPage::unshrink()
{
    if (!shrunk)
        return;
    shrunk = false;
    HWND hw = reinterpret_cast<HWND>(app->winId());
    SetWindowPos(hw, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    QRect scr = app->screen() ? app->screen()->geometry() : QRect(0, 0, 1920, 1080);
    app->setMinimumSize(qMax(1, scr.width() / 8), qMax(1, scr.height() / 3));
    if (beforeGeom.isValid())
        app->setGeometry(beforeGeom);
    if (beforeMax)
        app->showMaximized();
    topbar->show();
    foot->show();
    foldCol->show();
    side->setVisible(!cardFolded);
    area->show();
    if (!pic->pixmap() || pic->pixmap()->isNull())
        pic->hide();
    else
        pic->show();
    btnShrink->setText(QStringLiteral("一键收缩"));
    btnShrink->setIcon(QIcon(ui::icon(ui::Icon::Shrink, theme::TEXT2, 16)));
}

// ---------------- 渲染 ----------------
static void clearLayout(QLayout *lay)
{
    while (QLayoutItem *it = lay->takeAt(0)) {
        if (it->widget())
            it->widget()->deleteLater();
        else if (it->layout()) {
            clearLayout(it->layout());
            delete it->layout();
            continue;
        }
        delete it;
    }
}

void ExamPage::show(int i)
{
    if (i < 0 || i >= paper.size())
        return;
    QJsonObject q = paper[i].toObject();
    // 收缩着切到一道不能收缩的题：先还原，不然学生面对一个只剩题干的小窗口没地方作答
    if (shrunk && !canShrink(q))
        unshrink();
    index = i;
    QString qid = s(q, "id");
    QString sec = s(q, "section");
    head->setText(QStringLiteral("第 %1 / %2 题　%3　%4 分")
                      .arg(i + 1)
                      .arg(paper.size())
                      .arg(sec.isEmpty() ? s(q, "type") : sec, s(q, "score").isEmpty() ? QStringLiteral("0") : s(q, "score")));
    stem->setText(s(q, "stem"));
    showPicture(q);
    opState = nullptr;
    clearLayout(areaLay);
    QString type = s(q, "type");
    if (type == QStringLiteral("选择题") || type == QStringLiteral("判断题")) {
        renderChoice(q, qid);
        tip->setText(q.value("multi").toBool() ? QStringLiteral("多选题：勾完点「下一题」") : QStringLiteral("选好后点「下一题」"));
    } else if (type == QStringLiteral("填空题")) {
        renderBlank(q, qid);
        tip->clear();
    } else {
        renderOperation(q, qid);
        tip->clear();
    }
    btnShrink->setVisible(canShrink(q));
    if (shrunk) {
        pic->hide();
        area->hide();
    }
    scroll->verticalScrollBar()->setValue(0);
    refreshMarks();
}

// 有配图就显示在题干下面；图坏了不能影响答题，读不出来就当没有图
void ExamPage::showPicture(const QJsonObject &q)
{
    pic->clear();
    pic->hide();
    QString name = s(q, "image");
    QString path = name.isEmpty() ? QString() : app->pictures.value(name);
    if (path.isEmpty() || !QFileInfo::exists(path))
        return;
    QPixmap pm(path);
    if (pm.isNull())
        return;
    pic->setPixmap(pm);
    if (!shrunk)
        pic->show();
}

void ExamPage::renderChoice(const QJsonObject &q, const QString &qid)
{
    QJsonArray opts = q.value("options").toArray();
    if (opts.isEmpty() && s(q, "type") == QStringLiteral("判断题"))
        opts = QJsonArray{QJsonObject{{"label", "A"}, {"content", QStringLiteral("正确")}},
                          QJsonObject{{"label", "B"}, {"content", QStringLiteral("错误")}}};
    bool multi = q.value("multi").toBool();
    if (multi) {
        auto *n = ui::label(QStringLiteral("多选题：有两个或两个以上正确选项，多选、错选、漏选均不得分"), 13, false, theme::AMBER);
        areaLay->addWidget(n);
    }
    QString have = answers.value(qid).toString();
    auto rows = std::make_shared<QList<QPair<QString, OptionRow *>>>();
    for (const auto &ov : opts) {
        QJsonObject o = ov.toObject();
        QString label = s(o, "label");
        QString shown = s(o, "show").isEmpty() ? label : s(o, "show");   // 乱序时显示新字母，交原字母
        auto *row = new OptionRow(shown, s(o, "content"), multi, area);
        row->setOn(multi ? have.contains(label) && !label.isEmpty() : have == label);
        rows->append({label, row});
        areaLay->addWidget(row);
    }
    for (const auto &pr : *rows) {
        OptionRow *row = pr.second;
        QString label = pr.first;
        row->clicked = [this, rows, row, label, multi, qid]() {
            if (multi) {
                row->setOn(!row->isOn());
                QStringList got;
                for (const auto &x : *rows)
                    if (x.second->isOn())
                        got << x.first;
                got.sort();
                answer(qid, got.join(QString()));
            } else {
                for (const auto &x : *rows)
                    x.second->setOn(x.second == row);
                answer(qid, label);        // 选完不自动跳：选好了自己点「下一题」
            }
        };
    }
}

// 填空题：一个空一个输入框。一个空交那段文字；几个空交 JSON 数组，全空交空串
void ExamPage::renderBlank(const QJsonObject &q, const QString &qid)
{
    int n = qMax(1, q.value("blanks").toVariant().toInt());
    areaLay->addWidget(ui::label(n == 1 ? QStringLiteral("在下面填写答案：") : QStringLiteral("本题有 %1 个空，每空填一个：").arg(n), 13,
                                 false, theme::TEXT2));
    QString old = answers.value(qid).toString();
    QStringList values;
    if (n == 1) {
        values << old;
    } else {
        QJsonArray got;
        bool parsed = false;
        if (old.startsWith('[')) {
            QJsonDocument d = QJsonDocument::fromJson(old.toUtf8());
            if (d.isArray()) {
                got = d.array();
                parsed = true;
            }
        }
        if (!parsed)
            got = QJsonArray{old};
        for (int i = 0; i < n; ++i)
            values << (i < got.size() && !got[i].isNull() ? got[i].toVariant().toString() : QString());
    }
    const QString cn = QStringLiteral("一二三四五六七八九十");
    auto edits = std::make_shared<QList<QLineEdit *>>();
    for (int i = 0; i < n; ++i) {
        auto *row = new QHBoxLayout;
        if (n > 1) {
            auto *l = ui::label(QStringLiteral("第%1空").arg(i < cn.size() ? QString(cn[i]) : QString::number(i + 1)), 14, false,
                                theme::TEXT2);
            l->setFixedWidth(56);
            row->addWidget(l);
        }
        auto *e = new QLineEdit(area);
        e->setFont(theme::font(16));
        e->setMinimumHeight(42);
        e->setText(values[i]);
        row->addWidget(e, 1);
        areaLay->addLayout(row);
        edits->append(e);
    }
    for (QLineEdit *e : *edits) {
        // 跟着文字走而不是键盘事件：右键粘贴、输入法上屏都算
        connect(e, &QLineEdit::textChanged, this, [this, edits, n, qid]() {
            QStringList texts;
            bool any = false;
            for (auto *x : *edits) {
                texts << x->text();
                any = any || !x->text().trimmed().isEmpty();
            }
            if (n == 1)
                answer(qid, texts.first());
            else
                answer(qid, any ? states::pyDumps(QJsonArray::fromStringList(texts)) : QString());
        });
    }
}

void ExamPage::renderOperation(const QJsonObject &q, const QString &qid)
{
    QJsonObject sim = q.value("sim").toObject();
    QString kind = sim.value("kind").toString();
    if (kind == QLatin1String("ai"))
        return renderAi(q, qid);
    if (kind == QLatin1String("drag") || kind.isEmpty())
        return renderDrag(q, qid);
    QString rel = sim.value("open").toString();
    QString target = QDir::toNativeSeparators(rel.isEmpty() ? app->examRoot : pathutil::join(app->examRoot, rel));

    auto *box = new QFrame(area);
    box->setObjectName("opbox");
    box->setStyleSheet(QStringLiteral("QFrame#opbox{background:%1;border:1px solid %2;border-radius:10px;}")
                           .arg(theme::hex(theme::BG), theme::hex(theme::LINE)));
    auto *v = new QVBoxLayout(box);
    v->setContentsMargins(20, 16, 20, 16);
    v->setSpacing(6);
    v->addWidget(ui::label(QStringLiteral("这道题在真实系统中完成"), 16, true, theme::PRIMARY));
    auto *loc = ui::label(QStringLiteral("考试文件位置：%1").arg(target), 13, false, theme::TEXT2);
    loc->setWordWrap(true);
    loc->setTextInteractionFlags(Qt::TextSelectableByMouse);
    v->addWidget(loc);
    QString how = kind == QLatin1String("win")  ? QStringLiteral("在资源管理器里按题目要求操作文件和文件夹。")
                : kind == QLatin1String("wps")  ? QStringLiteral("用 WPS 文字打开这个文档，按要求改好后原名原位置保存。")
                : kind == QLatin1String("html") ? QStringLiteral("打开「网页」文件夹，用记事本改里面的 index.html 和 style.css，按要求改好后原名保存。")
                                                : QStringLiteral("按题目要求操作。");
    // 操作题交卷时一律由系统自动判分（老师之后可以在后台改分），不再提「老师评阅」
    auto *note = ui::label(how + QStringLiteral("完成后回到本窗口继续答题，交卷时系统自动检查并评分。"),
                           13, false, theme::TEXT2);
    note->setWordWrap(true);
    v->addWidget(note);
    auto *row = new QHBoxLayout;
    auto *open = ui::button(QStringLiteral("打 开"), QStringLiteral("primary"), 40, box);
    open->setIcon(QIcon(ui::icon(ui::Icon::Open, Qt::white, 16)));
    open->setMinimumWidth(130);
    connect(open, &QPushButton::clicked, this, [this, target, qid]() { openTarget(target, qid); });
    row->addWidget(open);
    auto *folder = ui::button(QStringLiteral("打开考试主文件夹"), QStringLiteral("ghost"), 40, box);
    folder->setIcon(QIcon(ui::icon(ui::Icon::Folder, theme::TEXT2, 16)));
    connect(folder, &QPushButton::clicked, this, [this]() { openTarget(app->examRoot, QString()); });
    row->addWidget(folder);
    row->addStretch();
    v->addSpacing(4);
    v->addLayout(row);
    opState = ui::label(answers.value(qid).toString().isEmpty() ? QString() : QStringLiteral("已打开，操作结果以交卷时的检查为准"), 13,
                        false, theme::GREEN);
    v->addWidget(opState);
    areaLay->addWidget(box);
}

void ExamPage::renderDrag(const QJsonObject &q, const QString &qid)
{
    QJsonObject env = q.value("sim").toObject().value("env").toObject();
    auto *box = new QFrame(area);
    box->setObjectName("dragbox");
    box->setStyleSheet(QStringLiteral("QFrame#dragbox{background:%1;border:1px solid %2;border-radius:10px;}")
                           .arg(theme::hex(theme::BG), theme::hex(theme::LINE)));
    auto *v = new QVBoxLayout(box);
    v->setContentsMargins(16, 14, 16, 16);
    v->setSpacing(6);
    if (env.isEmpty()) {
        // 老考试包、或者服务端认不出来的拖拽题：没有图可画，老实说清楚，别给「打开」按钮
        v->addWidget(ui::label(QStringLiteral("这道题在本机不能作答"), 16, true, theme::AMBER));
        auto *l = ui::label(QStringLiteral("这道题在本机没有可操作的作答区，可以先做别的题，不影响交卷。"), 13, false, theme::TEXT2);
        l->setWordWrap(true);
        v->addWidget(l);
        areaLay->addWidget(box);
        return;
    }
    QString mode = env.value("mode").toString();
    if (mode.isEmpty())
        mode = QStringLiteral("diagram");
    QString title = mode == QLatin1String("ip")     ? QStringLiteral("查询本机 IP 地址")
                  : mode == QLatin1String("code")   ? QStringLiteral("把代码块拖到程序里")
                                                    : QStringLiteral("拖拽作答");
    v->addWidget(ui::label(title, 16, true, theme::PRIMARY));
    auto changed = [this, qid](const QJsonObject &nw) {
        QJsonObject cur = drags.value(qid).toObject();
        for (auto it = nw.begin(); it != nw.end(); ++it)
            cur.insert(it.key(), it.value());
        drags.insert(qid, cur);
        answer(qid, dragMark(qid));
    };
    QJsonObject state = drags.value(qid).toObject();
    if (mode == QLatin1String("ip")) {
        v->addWidget(new IpBox(env, state, changed, box));
    } else {
        QString t = env.value("tip").toString();
        if (!t.isEmpty()) {
            auto *tl = ui::label(t, 13, false, theme::TEXT2);
            tl->setWordWrap(true);
            v->addWidget(tl);
        }
        auto *wrap = new QScrollArea(box);
        wrap->setFrameShape(QFrame::NoFrame);
        wrap->setWidgetResizable(false);
        wrap->setHorizontalScrollBarPolicy(Qt::ScrollBarAsNeeded);
        wrap->setVerticalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        auto *board = new DragBoard(env, state, changed);
        wrap->setWidget(board);
        wrap->setMinimumHeight(board->height() + 18);
        v->addWidget(wrap);
    }
    areaLay->addWidget(box);
}

// 答题卡上的进度：放了几张 / 填没填。空串表示还没作答
QString ExamPage::dragMark(const QString &qid) const
{
    QJsonObject got = drags.value(qid).toObject();
    if (!got.value("ip").toString().isEmpty())
        return QStringLiteral("已填写 IP 地址");
    int n = 0;
    QJsonObject placed = got.value("placed").toObject();
    for (auto it = placed.begin(); it != placed.end(); ++it)
        n += it.value().toArray().size();
    return n ? QStringLiteral("已放 %1 张卡片").arg(n) : QString();
}

// AI 工具题：通用对话框。考点是「会不会把需求说清楚」；回复是本地模板拼的，不联网
void ExamPage::renderAi(const QJsonObject &, const QString &qid)
{
    auto *box = new QFrame(area);
    box->setObjectName("aibox");
    box->setStyleSheet(QStringLiteral("QFrame#aibox{background:%1;border:1px solid %2;border-radius:10px;}")
                           .arg(theme::hex(theme::BG), theme::hex(theme::LINE)));
    auto *v = new QVBoxLayout(box);
    v->setContentsMargins(16, 14, 16, 14);
    v->setSpacing(8);
    auto *hh = new QHBoxLayout;
    hh->addWidget(ui::label(QStringLiteral("AI 工具"), 16, true, theme::PRIMARY));
    hh->addWidget(ui::label(QStringLiteral("把题目要求描述给它并发送　·　回复由本地模板生成，不联网"), 12, false, theme::TEXT2));
    hh->addStretch();
    v->addLayout(hh);
    auto *view = new QTextBrowser(box);
    view->setMinimumHeight(220);
    view->setFont(theme::font(14));
    v->addWidget(view);
    auto repaint = [this, view, qid]() {
        const QJsonArray chat = chats.value(qid);
        QString html;
        if (chat.isEmpty())
            html = QStringLiteral("<p style='color:%1'>（还没有提问。在下面输入你的要求，点发送）</p>").arg(theme::hex(theme::TEXT2));
        for (const auto &mv : chat) {
            QJsonObject m = mv.toObject();
            bool me = m.value("role").toString() == QLatin1String("user");
            QString text = m.value("text").toString().toHtmlEscaped().replace('\n', QStringLiteral("<br>"));
            html += QStringLiteral("<p style='color:%1;%2'>%3%4</p>")
                        .arg(theme::hex(me ? theme::PRIMARY : theme::TEXT), me ? "font-weight:bold;" : "",
                             me ? QStringLiteral("我：") : QStringLiteral("AI："), text);
        }
        view->setHtml(html);
        view->verticalScrollBar()->setValue(view->verticalScrollBar()->maximum());
    };
    repaint();
    auto *row = new QHBoxLayout;
    auto *draft = new ChatEdit(box);
    draft->setFixedHeight(84);
    draft->setFont(theme::font(14));
    draft->setPlaceholderText(QStringLiteral("回车发送，Shift+回车换行"));
    row->addWidget(draft, 1);
    auto *send = ui::button(QStringLiteral("发 送"), QStringLiteral("primary"), 40, box);
    send->setIcon(QIcon(ui::icon(ui::Icon::Send, Qt::white, 16)));
    row->addWidget(send, 0, Qt::AlignBottom);
    v->addLayout(row);
    auto doSend = [this, draft, repaint, qid]() {
        QString text = draft->toPlainText().trimmed();
        if (text.isEmpty())
            return;
        QJsonArray chat = chats.value(qid);
        chat.append(QJsonObject{{"role", "user"}, {"text", text}});
        chat.append(QJsonObject{{"role", "ai"}, {"text", desk::aiReply(text)}});
        chats.insert(qid, chat);
        draft->clear();
        repaint();
        int asked = 0;
        for (const auto &m : chat)
            asked += m.toObject().value("role").toString() == QLatin1String("user");
        // 提交过就算答过了；真正算分的是对话内容
        answer(qid, QStringLiteral("已向 AI 工具提交 %1 次").arg(asked));
    };
    draft->send = doSend;
    connect(send, &QPushButton::clicked, this, doSend);
    areaLay->addWidget(box);
}

void ExamPage::openTarget(const QString &path, const QString &qid)
{
    QString err = desk::openInSystem(path);
    if (!err.isEmpty()) {
        unshrink();
        ui::warn(this, QStringLiteral("打不开"), err);
        return;
    }
    if (!qid.isEmpty()) {
        // 记一笔「打开过」，答题卡上好看出进度；真正算分的是交卷时拍的快照
        answer(qid, QStringLiteral("已在系统中操作"));
        if (opState)
            opState->setText(QStringLiteral("已打开，操作结果以交卷时的检查为准"));
    }
}

// ---------------- 作答与草稿 ----------------
void ExamPage::answer(const QString &qid, const QString &value)
{
    answers.insert(qid, value);
    refreshMarks();
    saveDraft();
}

void ExamPage::refreshMarks()
{
    int doneN = 0;
    for (int i = 0; i < paper.size(); ++i) {
        bool filled = !answers.value(s(paper[i].toObject(), "id")).toString().isEmpty();
        doneN += filled;
        if (i >= numBtns.size())
            continue;
        bool cur = i == index;
        numBtns[i]->setStyleSheet(
            QStringLiteral("QPushButton{background:%1;color:%2;border:%3 solid %4;border-radius:7px;}"
                           "QPushButton:hover{border-color:%5;}")
                .arg(theme::hex(filled ? theme::PRIMARY : theme::CARD), filled ? "#FFFFFF" : theme::hex(theme::TEXT),
                     cur ? "2px" : "1px", theme::hex(cur ? theme::TEXT : (filled ? theme::PRIMARY : theme::LINE)),
                     theme::hex(theme::PRIMARY)));
    }
    progress->setText(QStringLiteral("已答 %1 / %2").arg(doneN).arg(paper.size()));
}

void ExamPage::saveDraft()
{
    QJsonObject ch;
    store::saveDraft(app->pack->examId(), app->student.value("no").toString(),
                     {{"answers", answers}, {"drags", drags}, {"started", started}, {"left", left}});
    Q_UNUSED(ch);
}

void ExamPage::restoreDraft()
{
    QJsonObject got = store::loadDraft(app->pack->examId(), app->student.value("no").toString());
    if (got.value("answers").toObject().isEmpty())
        return;
    if (ui::ask(this, QStringLiteral("接着考"),
                QStringLiteral("发现上次没交完的答卷（可能是断电或程序关闭）。\n要接着考吗？\n\n选「否」则从头开始。"),
                QStringLiteral("是"), QStringLiteral("否"))) {
        QJsonObject a = got.value("answers").toObject();
        answers = {};
        for (auto it = a.begin(); it != a.end(); ++it)
            answers.insert(it.key(), it.value().toVariant().toString());
        drags = got.value("drags").toObject();
        if (got.contains("started"))
            started = got.value("started").toVariant().toString();
        int l = got.value("left").toVariant().toInt();
        if (l)
            left = l;
    }
}

// ---------------- 倒计时 ----------------
void ExamPage::tick()
{
    if (done)
        return;
    if (left <= 0) {
        unshrink();
        // 时间到直接强制交卷，不弹框等学生点确定
        clock->setText(QStringLiteral("00:00:00"));
        clockStyle(true);
        tip->setText(QStringLiteral("考试时间到，正在自动交卷……"));
        doSubmit(true);
        return;
    }
    --left;
    int l = qMax(0, left);
    clock->setText(QStringLiteral("%1:%2:%3").arg(l / 3600, 2, 10, QChar('0')).arg(l / 60 % 60, 2, 10, QChar('0')).arg(l % 60, 2, 10, QChar('0')));
    clockStyle(left < 180);
    if (left % 15 == 0)
        saveDraft();
    int total = app->pack->durationMin() * 60;
    auto need = submitNeeds(paper.size(), total);
    int wait = qMax(0, need.second - (total - left));
    int moreQ = qMax(0, need.first - answeredCount());
    // 每 60 秒问一次教师端（每台机器随机错开）：老师中途打开「允许提前交卷」要跟上
    if (left % 60 == liveSlot)
        syncLive();
    QString t = s(paper[index].toObject(), "type");
    if (!earlySubmit() && (wait || moreQ))
        tip->setText(QStringLiteral("答满 %1 题、并且开考 %2 分钟后才能交卷").arg(need.first).arg((need.second + 59) / 60));
    else if (tip->text().startsWith(QStringLiteral("答满")))
        tip->clear();
    Q_UNUSED(t);
}

int ExamPage::answeredCount() const
{
    int n = 0;
    for (const auto &q : paper)
        n += !answers.value(s(q.toObject(), "id")).toString().isEmpty();
    return n;
}

// 交卷门槛：考试时间过了一半、并且答完一半的题才能交（和网页端 submitGate.js 一条规矩）
QString ExamPage::gateReason() const
{
    if (earlySubmit())
        return {};
    int total = app->pack->durationMin() * 60;
    auto need = submitNeeds(paper.size(), total);
    int moreQ = qMax(0, need.first - answeredCount());
    int wait = qMax(0, need.second - (total - left));
    if (!moreQ && !wait)
        return {};
    QStringList parts;
    if (moreQ)
        parts << QStringLiteral("还要再答 %1 题").arg(moreQ);
    if (wait) {
        int m = wait / 60, sec = wait % 60;
        parts << (m ? QStringLiteral("还要再等 %1 分 %2 秒").arg(m).arg(sec, 2, 10, QChar('0')) : QStringLiteral("还要再等 %1 秒").arg(sec));
    }
    return QStringLiteral("考试时间过了一半、并且答完一半的题（至少 %1 题）才能交卷。\n\n").arg(need.first)
         + parts.join(QStringLiteral("，")) + QStringLiteral("。");
}

bool ExamPage::earlySubmit() const { return liveEarly < 0 ? app->pack->earlySubmit() : liveEarly == 1; }

void ExamPage::syncLive(std::function<void()> then)
{
    QString server = app->server.isEmpty() ? app->pack->server() : app->server;
    QString token = app->pack->token();
    if (server.isEmpty() || token.isEmpty() || liveBusy) {
        if (then)
            then();
        return;
    }
    liveBusy = true;
    ui::run<QJsonObject>(this, [=]() { return api::examLive(server, token); }, [this, then](QJsonObject got, ui::Why) {
        liveBusy = false;
        if (got.contains("early_submit"))
            liveEarly = got.value("early_submit").toBool() ? 1 : 0;
        if (then)
            then();
    });
}

void ExamPage::confirmSubmit()
{
    unshrink();
    QString why = gateReason();
    if (!why.isEmpty() && !askedLive) {
        // 被门槛拦住时当场再问一次：老师刚打开「允许提前交卷」，不用等下一个 60 秒
        askedLive = true;
        syncLive([this]() {
            if (!done)
                confirmSubmit();
        });
        return;
    }
    askedLive = false;
    if (!why.isEmpty()) {
        ui::info(this, QStringLiteral("还不能交卷"), why);
        return;
    }
    QStringList blank;
    for (int i = 0; i < paper.size(); ++i)
        if (answers.value(s(paper[i].toObject(), "id")).toString().isEmpty())
            blank << QString::number(i + 1);
    QString text = QStringLiteral("确定交卷吗？交卷后不能再修改。");
    if (!blank.isEmpty())
        text = QStringLiteral("还有 %1 题没有作答：第 %2%3 题。\n\n").arg(blank.size()).arg(blank.mid(0, 12).join(QStringLiteral("、")),
                                                                     blank.size() > 12 ? QStringLiteral("…") : QString())
             + text;
    if (ui::ask(this, QStringLiteral("交卷"), text, QStringLiteral("交卷"), QStringLiteral("再看看")))
        doSubmit();
}

void ExamPage::doSubmit(bool autoSubmit)
{
    if (done)
        return;
    unshrink();
    done = true;
    timer->stop();
    btnSubmit->setEnabled(false);
    btnSubmit->setText(QStringLiteral("交卷中…"));
    tip->setText(QStringLiteral("正在检查考试文件夹，请稍候…"));

    struct Out {
        QString path, writeError, msg;
        QJsonObject shot, result;
        bool uploaded = false, clean = true;
        QStringList left;
    };
    QJsonObject chatObj;
    for (auto it = chats.begin(); it != chats.end(); ++it)
        chatObj.insert(it.key(), it.value());
    auto pack = app->pack;
    QString root = app->examRoot, outDir = app->outDir, startedAt = started;
    QJsonObject student = app->student, ans = answers, dr = drags;
    QJsonArray pp = paper;
    App::UploadJob job = app->uploadJob();
    QPointer<QLabel> tipP(tip);
    QPointer<ExamPage> self(this);
    auto say = [self, tipP](const QString &t) {
        if (self)
            ui::postToMain(self, [tipP, t]() {
                if (tipP)
                    tipP->setText(t);
            });
    };
    ui::run<Out>(
        this,
        [=]() {
            Out o;
            // 操作题各收各的终态；另拍一份整机快照存档，老师能核
            QJsonObject got = states::collect(pp, root, pack->logicalRoot(), chatObj, dr);
            o.shot = snapshot::take(root);
            QString name = QStringLiteral("%1-%2").arg(student.value("no").toString(), student.value("name").toString());
            o.path = package::writeAnswer(pathutil::join(outDir, name), *pack, student, ans, o.shot, startedAt,
                                          QStringLiteral("%1 Qt %2").arg(QString::fromUtf8(desk::APP_NAME), address::clientVersion()),
                                          got);
            if (o.path.isEmpty()) {
                o.writeError = QStringLiteral("写不了文件：%1").arg(QDir::toNativeSeparators(outDir));
                return o;
            }
            store::dropDraft(pack->examId(), student.value("no").toString());
            // 落地之后才轮到上传：传不上去不算交卷失败，卷子已经在硬盘上，之后能补传
            say(QStringLiteral("正在上传到教师端…"));
            auto r = App::upload(job, o.path, &ans, got, &o.result);
            o.uploaded = r.first;
            o.msg = r.second;
            store::logSitting(outDir, student, pack->title(), startedAt, QFileInfo(o.path).fileName(), o.uploaded);
            // 清场：快照已经拍完、答卷已经落地，还开着的考试文件会被关掉
            say(QStringLiteral("正在清理考场…"));
            o.clean = cleanup::wipe(root, &o.left);
            return o;
        },
        [this, autoSubmit](Out o, ui::Why why) {
            if (!why.empty() || !o.writeError.isEmpty()) {
                done = false;
                btnSubmit->setEnabled(true);
                btnSubmit->setText(QStringLiteral("交 卷"));
                timer->start(1000);
                ui::error(this, QStringLiteral("交卷失败"),
                          QStringLiteral("答案包写不出来：%1\n\n请立刻叫监考老师。").arg(why.empty() ? o.writeError : why.text));
                return;
            }
            app->swap(new DonePage(app, o.path, o.shot, autoSubmit, o.uploaded, o.msg, o.clean, o.left, o.result));
        });
}

