#pragma once
// 登录页，对应 client/ui.py 的 LoginFrame。长相照学生网页端（v2）的登录页：
// 左边品牌区（橙色斜向渐变，校徽 + 校名 + 平台名 + 三条说明），右边登录框。
// 客户端多出来的：离线开考、补传；学生端地址、版本、检查更新收在右下角的齿轮里（4.20.0）。

#include <QHash>
#include <QJsonObject>
#include <QVariant>
#include <QWidget>

class App;
class QComboBox;
class QFrame;
class QLabel;
class QLineEdit;
class QPushButton;
class BrandPanel;

class LoginPage : public QWidget {
    Q_OBJECT
public:
    explicit LoginPage(App *app);

private:
    void build();
    void checkNet();
    void loadClasses(const QString &server);
    void setClasses(const QList<QPair<QString, QVariant>> &items);
    void loadBrand(const QString &server);
    void doRetry();
    void login();
    void offline();
    void checkUpdate();
    void say(const QString &text, bool bad = true);
    void netSay(const QString &text);                // 表单下面那行红字：只在没地址 / 连不上时出现
    void showPanel(bool on);                         // 右下角齿轮的设置面板
    void placePanel();

protected:
    bool eventFilter(QObject *o, QEvent *e) override;

private:

    App *app;
    bool busy = false;
    BrandPanel *brand = nullptr;
    QLineEdit *serverEdit = nullptr, *noEdit = nullptr, *pwdEdit = nullptr;
    QComboBox *clsBox = nullptr;
    QHash<QString, QVariant> classIds;          // 班级显示名 → 班级 id
    QLabel *netDot = nullptr, *netText = nullptr, *msg = nullptr, *netMsg = nullptr, *pendText = nullptr;
    QPushButton *retryBtn = nullptr, *loginBtn = nullptr, *updBtn = nullptr, *gearBtn = nullptr;
    QWidget *rightSide = nullptr, *pendRow = nullptr;
    QFrame *panel = nullptr;
    QString lastPinged;
    int netSeq = 0;
};
