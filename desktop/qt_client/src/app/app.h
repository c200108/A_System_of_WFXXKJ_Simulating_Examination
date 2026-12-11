#pragma once
// 主窗口和整个程序的状态，对应 client/ui.py 的 ExamApp：
//   登录页 → 主界面（顶部导航：首页 / 考试 / 打字练习）→ 答题（整页沉浸）→ 交完
// 页面之间只通过这里换（swap），谁也不直接 new 别的页面。

#include "core/package.h"

#include <QHash>
#include <QJsonValue>
#include <QJsonObject>
#include <QPair>
#include <QWidget>

#include <memory>

class QVBoxLayout;

class App : public QWidget {
    Q_OBJECT
public:
    App(const QString &examRoot, const QString &outDir, const QString &server, bool nameLogin);

    QString examRoot, outDir, server, token;
    QJsonObject student;                       // {"no","name","cls"}
    bool nameLogin = false;
    std::shared_ptr<package::ExamPackage> pack;
    QHash<QString, QString> pictures;          // 题目配图：{包里的名字: 本地路径}
    QHash<QString, QJsonObject> typingCache;   // 打字练习取过的文本 {"模式|难度": {text, sid}}
    // 上次从服务器取到的页面内容 {"home" / "exams" / "review:<id>" / "typingConfig": 回复}。
    // 再点进这一页先把它摆出来，后台同时去取新的 —— 服务器慢也不用对着空白页干等
    QHash<QString, QJsonValue> pageCache;
    QWidget *frame = nullptr;

    void swap(QWidget *page);
    void showLogin();
    void enterShell(const QString &page = QStringLiteral("home"));
    void signOut();
    void startExam(std::shared_ptr<package::ExamPackage> p);
    void backToShell();

    // 传一份答卷。answers 为 null 表示「补传」：全部从 .ans 里读。阻塞，放后台线程里叫
    struct UploadJob {
        QString outDir, server, token;
        QJsonObject student;
    };
    UploadJob uploadJob(const QString &serverOverride = QString()) const;
    // result：交卷接口的原样回复（分数、名次……），交卷页拿来显示
    static QPair<bool, QString> upload(const UploadJob &job, const QString &path,
                                       const QJsonObject *answers, const QJsonObject &got = {},
                                       QJsonObject *result = nullptr);
    static QPair<int, int> retryPending(const UploadJob &job);

protected:
    void closeEvent(QCloseEvent *e) override;

private:
    QVBoxLayout *lay = nullptr;
};
