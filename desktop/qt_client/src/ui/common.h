#pragma once
// 界面的公共件：后台跑慢活儿、QPainter 画的图标、几种按钮 / 卡片 / 提示框。
// 对应 Python 版 client/shell.py 里界面用的那部分（in_thread、配色、字体）。

#include "core/api.h"

#include <QDateTime>
#include <QFrame>
#include <QLabel>
#include <QMessageBox>
#include <QPixmap>
#include <QPointer>
#include <QPushButton>
#include <QString>

#include <exception>
#include <functional>
#include <thread>

namespace ui {

// ---------------------------------------------------------------- 后台
// 出错原因：一句中文；wait 是服务器说「过 N 秒再来」（429）的秒数
struct Why {
    QString text;
    int wait = 0;
    bool net = false;
    int status = 0;
    bool empty() const { return text.isEmpty(); }
};

void postToMain(QObject *ctx, std::function<void()> fn);

// 临时：量耗时。设了环境变量 WFXX_TRACE=1 才写 %LOCALAPPDATA%\信息技术考试客户端\耗时.log
bool tracing();
void trace(const QString &line);
void startStallWatch();       // 界面线程卡住超过 150 毫秒就记一笔（带上卡住前最后一条记录）
QString traceWhat();          // 当前 run 的调用位置（给日志用）
struct TraceScope {
    QString name;
    qint64 t0;
    explicit TraceScope(const QString &n) : name(n), t0(tracing() ? QDateTime::currentMSecsSinceEpoch() : 0)
    {
        if (t0)
            trace(QStringLiteral("开始 %1").arg(name));
    }
    ~TraceScope()
    {
        if (t0)
            trace(QStringLiteral("%1：%2 ms").arg(name).arg(QDateTime::currentMSecsSinceEpoch() - t0));
    }
};

// 正在跑的后台请求数：脚本测试「等空闲」用（idle 步骤），界面别的地方不看它
void busyAdd(int d);
int busyCount();

// 慢活儿丢到后台线程，结果回主线程交给 then。ctx 没了（页面换掉了）就不回调。
// 网络不通时要等好几秒，卡在主线程上窗口会「未响应」，学生以为程序挂了会去点关闭。
template <class T>
void run(QObject *ctx, std::function<T()> work, std::function<void(T, Why)> then)
{
    QPointer<QObject> guard(ctx);
    QString what = ctx ? QString::fromLatin1(ctx->metaObject()->className()) : QStringLiteral("?");
    qint64 posted = tracing() ? QDateTime::currentMSecsSinceEpoch() : 0;
    busyAdd(1);
    std::thread([guard, what, posted, work = std::move(work), then = std::move(then)]() mutable {
        T got{};
        Why why;
        qint64 t0 = posted ? QDateTime::currentMSecsSinceEpoch() : 0;
        try {
            got = work();
        } catch (const api::ApiError &e) {
            why = {e.message, e.retryAfter, e.net, e.status};
        } catch (const std::exception &e) {
            why.text = QStringLiteral("出错了：%1").arg(QString::fromLocal8Bit(e.what()));
        } catch (...) {
            why.text = QStringLiteral("出错了");
        }
        qint64 t1 = posted ? QDateTime::currentMSecsSinceEpoch() : 0;
        if (!guard) {
            busyAdd(-1);
            return;
        }
        postToMain(guard.data(), [guard, then, got, why, what, posted, t0, t1]() {
            qint64 t2 = posted ? QDateTime::currentMSecsSinceEpoch() : 0;
            if (guard)
                then(got, why);
            busyAdd(-1);
            if (posted)
                trace(QStringLiteral("请求 %1：网络 %2 ms，排队回界面 %3 ms，界面处理 %4 ms%5")
                          .arg(what).arg(t1 - t0).arg(t2 - t1)
                          .arg(QDateTime::currentMSecsSinceEpoch() - t2)
                          .arg(why.empty() ? QString() : QStringLiteral("（失败：%1）").arg(why.text)));
        });
    }).detach();
}

// ---------------------------------------------------------------- 图标（不用图片、不用 emoji）
enum class Icon {
    Exam, Key, Chart, Home, Typing, Logout, Refresh, Check, Cross, Warn, Info, Folder, Open,
    Back, Left, Right, Shrink, Restore, Upload, Server, Update, Package, User, Lock, Send, Clock, Gear,
};
QPixmap icon(Icon kind, const QColor &color, int size);

// 等待中的小转圈（书卷橙）。页面「正在加载…」前面、按钮里都用它
class Spinner : public QWidget {
public:
    explicit Spinner(QWidget *parent = nullptr, int size = 16, const QColor &color = QColor());
    QSize sizeHint() const override { return {px, px}; }
    static QPixmap frame(int size, const QColor &color, int angle);   // 按钮图标用
protected:
    void paintEvent(QPaintEvent *) override;
    void showEvent(QShowEvent *) override;
    void hideEvent(QHideEvent *) override;
private:
    int px, angle = 0;
    QColor color;
    class QTimer *timer;
};

// 按钮进入「请求中」：变灰不能点、换字、图标转圈；idle 还原。重复点击靠变灰挡住
void busyButton(QPushButton *b, const QString &text);
void idleButton(QPushButton *b, const QString &text = QString());

// ---------------------------------------------------------------- 控件
QLabel *label(const QString &text, int px, bool bold = false, const QColor &color = QColor(),
              QWidget *parent = nullptr);
// kind：primary 主按钮（橙底白字）/ ghost 描边 / link 只有字 / light 白底（橙色横幅上用）
QPushButton *button(const QString &text, const QString &kind = QStringLiteral("primary"),
                    int height = 40, QWidget *parent = nullptr);
QFrame *card(QWidget *parent = nullptr, int radius = 12);
void shadow(QWidget *w, int blur = 24, int dy = 6, int alpha = 22);
QString appStyleSheet();

// 提示框（标题栏、按钮、字体都和程序一致）
void info(QWidget *parent, const QString &title, const QString &text);
void warn(QWidget *parent, const QString &title, const QString &text);
void error(QWidget *parent, const QString &title, const QString &text);
bool ask(QWidget *parent, const QString &title, const QString &text,
         const QString &yes = QStringLiteral("确定"), const QString &no = QStringLiteral("取消"));

} // namespace ui
