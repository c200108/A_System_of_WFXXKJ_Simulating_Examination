#pragma once
// 交卷完成页（4.20.0 改版）：学生只看自己关心的 —— 交上去了没有、多少分、排第几，
// 再放一段彩带 + 一小声提示音当庆祝。给监考老师查问题的东西（本机备份文件名、
// 记录了几个对象、考试文件夹清没清干净、上传失败的原因）都收进右下角的「?」里；
// 出了问题「?」变红带角标，上传失败另在页面上留一行红字，学生不会看漏。
//
// result 是交卷接口的原样回复：score / full_score / right_count / objective_count /
// rank / rank_total。老师关了「交卷后看分数」时没有 score，只说「成绩由老师统一公布」。

#include <QJsonObject>
#include <QStringList>
#include <QColor>
#include <QWidget>

class App;
class QFrame;
class QLabel;
class QPushButton;
class Confetti;
class HelpButton;

class DonePage : public QWidget {
    Q_OBJECT
public:
    DonePage(App *app, const QString &path, const QJsonObject &shot, bool autoSubmit, bool uploaded,
             const QString &msg, bool clean, const QStringList &left, const QJsonObject &result = {});

    // 交卷后的一句鼓励（按得分率，score / full_score）
    static QString cheer(double ratio);

protected:
    void resizeEvent(QResizeEvent *e) override;

private:
    void buildHelp();
    void placeOverlays();
    void retryUpload();
    void cleanAgain();

    App *app;
    QString path, msg;
    QJsonObject shot, result;
    bool uploaded = false, clean = true, offline = false;
    QStringList left;
    Confetti *confetti = nullptr;
    HelpButton *helpBtn = nullptr;
    QFrame *helpPanel = nullptr;
    QPushButton *retryBtn = nullptr;
};

// 名次标签：圆角底 + 前三名的金银铜奖牌 + 「当前第 N 名 / 共 M 人」。
// 交卷页用大号；考试页「旧试卷」列表用 compact（小一号）。
class RankChip : public QWidget {
public:
    RankChip(int rank, int total, QWidget *parent, bool compact = false);

protected:
    void paintEvent(QPaintEvent *) override;

private:
    QColor medalColor() const;
    QString text() const;
    int rank, total;
    bool compact;
};

namespace sound {
// 一声很短的柔和提示音（程序里现合成的 WAV，Win32 PlaySound 异步放）。
// 无声卡、静音都不报错；自动测试（--script / offscreen）时不出声。
void cheer();
}
