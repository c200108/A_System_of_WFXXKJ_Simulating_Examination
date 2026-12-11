#pragma once
// 课堂签到，对应 client/checkin.py：登录后每隔几秒问一次教师端有没有签到（这一问也是在线心跳）。
// 有就弹签到框、锁住整个窗口，选座号签到；时间到框自己关。认得出座号的直接签上，只在右下角提示。
// 绑座模式里这台电脑还没绑，弹「这台电脑是几号座位」让选一次（能关）。

#include <QJsonObject>
#include <QObject>
#include <QSet>
#include <QVariant>

class App;
class QWidget;
class QTimer;

namespace checkin {

class CheckinDialog;
class BindDialog;

class Watcher : public QObject {
    Q_OBJECT
public:
    Watcher(App *app, QWidget *shell);
    ~Watcher() override;
    void stop();
    App *app;
    QWidget *shell;
    CheckinDialog *dialog = nullptr;
    BindDialog *binder = nullptr;
    bool bindOff = false;

private:
    void tick();
    void later(int ms);
    void show(const QJsonObject &got);
    void tell(const QString &text, int ms, bool red);
    QTimer *timer;
    QWidget *notice = nullptr;
    bool busy = false, stopped = false;
    QSet<QString> told;
};

} // namespace checkin
