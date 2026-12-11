#pragma once
// 考试中的两屏：答题和交完，对应 client/exam_ui.py。整页沉浸，没有导航（考试中途点走太容易误操作）。

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QRect>
#include <QStringList>
#include <QWidget>

#include "ui/donepage.h"

class App;
class QGridLayout;
class QLabel;
class QPushButton;
class QScrollArea;
class QTimer;
class QVBoxLayout;
class QFrame;

class ExamPage : public QWidget {
    Q_OBJECT
public:
    explicit ExamPage(App *app);
    ~ExamPage() override;
    bool submitted() const { return done; }
    void unshrink();

protected:
    void resizeEvent(QResizeEvent *e) override;

private:
    void build();
    void show(int i);
    void showPicture(const QJsonObject &q);
    void renderChoice(const QJsonObject &q, const QString &qid);
    void renderBlank(const QJsonObject &q, const QString &qid);
    void renderOperation(const QJsonObject &q, const QString &qid);
    void renderDrag(const QJsonObject &q, const QString &qid);
    void renderAi(const QJsonObject &q, const QString &qid);
    void openTarget(const QString &path, const QString &qid);
    void answer(const QString &qid, const QString &value);
    void refreshMarks();
    void saveDraft();
    void restoreDraft();
    void tick();
    int answeredCount() const;
    QString gateReason() const;
    bool earlySubmit() const;
    void syncLive(std::function<void()> then = nullptr);
    void confirmSubmit();
    void doSubmit(bool autoSubmit = false);
    void toggleCard();
    void shrink();
    void clockStyle(bool late);
    bool canShrink(const QJsonObject &q) const;
    QString dragMark(const QString &qid) const;

    App *app;
    QJsonArray paper;
    QJsonObject answers, drags;
    QHash<QString, QJsonArray> chats;
    int index = 0, left = 0, liveSlot = 0;
    QString started;
    bool done = false, cardFolded = false, autoFolded = false, shrunk = false;
    bool liveBusy = false, askedLive = false;
    int liveEarly = -1;                  // -1 = 没问到过
    QRect beforeGeom;
    bool beforeMax = false;
    QSize shellMin;

    QFrame *topbar = nullptr, *foot = nullptr, *side = nullptr;
    QWidget *foldCol = nullptr, *mainCol = nullptr, *pageW = nullptr, *area = nullptr;
    QLabel *clock = nullptr, *tip = nullptr, *progress = nullptr, *head = nullptr, *stem = nullptr, *pic = nullptr;
    QLabel *opState = nullptr;
    QPushButton *btnSubmit = nullptr, *btnFold = nullptr, *btnShrink = nullptr;
    QScrollArea *scroll = nullptr;
    QVBoxLayout *areaLay = nullptr;
    QList<QPushButton *> numBtns;
    QTimer *timer = nullptr;
};

// 交完那一屏在 ui/donepage.h
