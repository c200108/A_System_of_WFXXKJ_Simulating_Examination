#pragma once
// 界面的公共件：后台跑慢活儿、QPainter 画的图标、几种按钮 / 卡片 / 提示框。
// 对应 Python 版 client/shell.py 里界面用的那部分（in_thread、配色、字体）。

#include "core/api.h"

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

// 慢活儿丢到后台线程，结果回主线程交给 then。ctx 没了（页面换掉了）就不回调。
// 网络不通时要等好几秒，卡在主线程上窗口会「未响应」，学生以为程序挂了会去点关闭。
template <class T>
void run(QObject *ctx, std::function<T()> work, std::function<void(T, Why)> then)
{
    QPointer<QObject> guard(ctx);
    std::thread([guard, work = std::move(work), then = std::move(then)]() mutable {
        T got{};
        Why why;
        try {
            got = work();
        } catch (const api::ApiError &e) {
            why = {e.message, e.retryAfter, e.net, e.status};
        } catch (const std::exception &e) {
            why.text = QStringLiteral("出错了：%1").arg(QString::fromLocal8Bit(e.what()));
        } catch (...) {
            why.text = QStringLiteral("出错了");
        }
        if (!guard)
            return;
        postToMain(guard.data(), [guard, then, got, why]() {
            if (guard)
                then(got, why);
        });
    }).detach();
}

// ---------------------------------------------------------------- 图标（不用图片、不用 emoji）
enum class Icon {
    Exam, Key, Chart, Home, Typing, Logout, Refresh, Check, Cross, Warn, Info, Folder, Open,
    Back, Left, Right, Shrink, Restore, Upload, Server, Update, Package, User, Lock, Send, Clock, Gear,
};
QPixmap icon(Icon kind, const QColor &color, int size);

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
