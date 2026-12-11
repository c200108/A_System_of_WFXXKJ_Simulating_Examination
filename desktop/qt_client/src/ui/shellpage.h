#pragma once
// 登录之后的主界面，对应 client/ui.py 的 ShellFrame 和四个内容页。
// 书卷风格：顶部一条横向导航（首页 / 考试 / 打字练习），下面是内容；打开默认停在首页。

#include <QJsonObject>
#include <QWidget>

class App;
class QLabel;
class QPushButton;
class QVBoxLayout;
class QScrollArea;
namespace checkin {
class Watcher;
}

class ShellPage : public QWidget {
    Q_OBJECT
public:
    ShellPage(App *app, const QString &page);
    ~ShellPage() override;
    void go(const QString &key, const QJsonObject &exam = {});
    App *app;

private:
    void refresh();
    QString page;
    QJsonObject reviewing;
    QHash<QString, QPushButton *> tabs;
    QLabel *title = nullptr, *hint = nullptr;
    QPushButton *refreshBtn = nullptr, *backBtn = nullptr;
    QWidget *body = nullptr;
    QVBoxLayout *holder = nullptr;
    checkin::Watcher *watcher = nullptr;
};

// 内容页的共同部分：一句状态提示 + 一列可以滚动的卡片
class Page : public QWidget {
    Q_OBJECT
public:
    Page(ShellPage *shell);
    void start();                 // 建好之后调一次：load()
protected:
    virtual void load() = 0;
    void say(const QString &text, bool bad = false);
    QWidget *addCard(const QString &title = QString());
    QVBoxLayout *box = nullptr;   // 卡片往这里放
    QLabel *msg = nullptr;
    ShellPage *shell;
    App *app;
};
