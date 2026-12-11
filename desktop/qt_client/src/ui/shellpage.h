#pragma once

#include <functional>

#include <QJsonValue>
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
    void busy(const QString &text);   // 「正在加载…」带转圈
    void clearBox();                  // 清掉卡片，重画用
    // 取一页的内容：有上次的就先摆上次的（提示「正在更新」），取到新的、和上次不一样才重画。
    // canRedraw 返回 false（比如正在取卷）就不重画，免得把变灰的按钮又换成能点的
    void loadCached(const QString &key, std::function<QJsonValue()> work,
                    std::function<void(const QJsonValue &)> show, std::function<bool()> canRedraw = {});
    QWidget *addCard(const QString &title = QString());
    QVBoxLayout *box = nullptr;   // 卡片往这里放
    QLabel *msg = nullptr;
    QWidget *spin = nullptr;
    ShellPage *shell;
    App *app;
};
