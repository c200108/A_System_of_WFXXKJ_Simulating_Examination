#include "app/scriptrun.h"
#include "ui/common.h"

#include "app/app.h"
#include "ui/donepage.h"
#include "ui/dragboard.h"

#include <QAbstractButton>
#include <QApplication>
#include <QComboBox>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QKeyEvent>
#include <QLabel>
#include <QLineEdit>
#include <QMouseEvent>
#include <QPlainTextEdit>
#include <QPointer>
#include <QRegularExpression>
#include <QTextEdit>
#include <QTimer>

#include <algorithm>
#include <cstdlib>

namespace script {

namespace {

QPointer<QWidget> g_main;
QString g_dir, g_file;
QJsonArray g_demoExams;
QFile g_log;
QJsonArray g_steps;
int g_at = 0, g_delay = 120;
bool g_active = false;
QPointer<QWidget> g_lastEdit;

void log(const QString &line)
{
    if (!g_log.isOpen())
        return;
    g_log.write((QDateTime::currentDateTime().toString(QStringLiteral("HH:mm:ss.zzz ")) + line + "\n").toUtf8());
    g_log.flush();
}

[[noreturn]] void finish(int code, const QString &why = QString())
{
    log(code == 0 ? QStringLiteral("[end] 正常结束") : QStringLiteral("[end] 退出码 %1：%2").arg(code).arg(why));
    g_log.close();
    // 直接结束进程：可能正停在模态框自己的事件循环里，走正常退出会先弹「确定退出考试吗」之类的框
    std::_Exit(code);
}

QString norm(QString s)
{
    s.remove(QRegularExpression(QStringLiteral("<[^>]*>")));
    s.replace(QStringLiteral("&nbsp;"), QStringLiteral(" "));
    s.remove(QRegularExpression(QStringLiteral("[\\s\\x{3000}&]")));
    return s;
}

QString textOf(QWidget *w)
{
    if (auto *b = qobject_cast<QAbstractButton *>(w))
        return b->text().isEmpty() ? b->accessibleName() : b->text();   // 只有图标的按钮（齿轮）按无障碍名找
    if (auto *l = qobject_cast<QLabel *>(w))
        return l->text();
    if (auto *e = qobject_cast<QLineEdit *>(w))
        return e->text().isEmpty() ? e->placeholderText() : e->text();
    if (auto *e = qobject_cast<QPlainTextEdit *>(w))
        return e->toPlainText().isEmpty() ? e->placeholderText() : e->toPlainText();
    if (auto *e = qobject_cast<QTextEdit *>(w))
        return e->toPlainText();
    if (auto *c = qobject_cast<QComboBox *>(w))
        return c->currentText();
    return QString();
}

// 搜索范围：有模态框时只在模态框里找（和人一样，只能点得到它），否则所有看得见的顶层窗口
QList<QWidget *> roots(const QJsonObject &st)
{
    QList<QWidget *> out;
    QWidget *modal = QApplication::activeModalWidget();
    if (modal && !st.contains("in"))
        return {modal};
    if (g_main && g_main->isVisible())
        out << g_main;
    for (QWidget *w : QApplication::topLevelWidgets())
        if (w->isVisible() && w != g_main && !out.contains(w))
            out << w;
    if (st.contains("in")) {
        QString name = st.value("in").toString();
        QList<QWidget *> scoped;
        for (QWidget *r : out) {
            if (r->objectName() == name)
                scoped << r;
            for (QWidget *c : r->findChildren<QWidget *>(name))
                if (c->isVisible())
                    scoped << c;
        }
        return scoped;
    }
    return out;
}

QList<QWidget *> visibleUnder(const QList<QWidget *> &rs)
{
    QList<QWidget *> all;
    for (QWidget *r : rs) {
        all << r;
        for (QWidget *c : r->findChildren<QWidget *>())
            if (c->isVisible())
                all << c;
    }
    return all;
}

QStringList allTexts()
{
    QStringList got;
    for (QWidget *w : visibleUnder(roots({})))
        if (!textOf(w).isEmpty())
            got << textOf(w);
    if (QWidget *modal = QApplication::activeModalWidget())
        for (QWidget *w : visibleUnder({modal}))
            if (!textOf(w).isEmpty() && !got.contains(textOf(w)))
                got << textOf(w);
    return got;
}

bool hasText(const QString &want)
{
    QString n = norm(want);
    for (const QString &t : allTexts())
        if (norm(t).contains(n))
            return true;
    return false;
}

// 找「字是 want 的控件」：先找完全相同的，没有再找包含的；同字多个时按 nth 取
QWidget *findByText(const QJsonObject &st, const QString &want)
{
    QString n = norm(want);
    int nth = st.value("nth").toInt(0);
    QList<QWidget *> exact, part;
    for (QWidget *w : visibleUnder(roots(st))) {
        QString t = norm(textOf(w));
        if (t.isEmpty() || qobject_cast<QLineEdit *>(w) || qobject_cast<QPlainTextEdit *>(w))
            continue;
        if (t == n)
            exact << w;
        else if (t.contains(n))
            part << w;
    }
    QList<QWidget *> &use = exact.isEmpty() ? part : exact;
    return nth < use.size() ? use.at(nth) : nullptr;
}

void sendMouse(QWidget *w, QEvent::Type type, const QPointF &local, Qt::MouseButtons held)
{
    QPointF global = w->mapToGlobal(local.toPoint());
    QPointF win = w->window()->mapFromGlobal(global.toPoint());
    QMouseEvent e(type, local, win, global, type == QEvent::MouseMove ? Qt::NoButton : Qt::LeftButton, held,
                  Qt::NoModifier);
    QApplication::sendEvent(w, &e);
}

void sendKey(QWidget *w, int key, const QString &text)
{
    QKeyEvent down(QEvent::KeyPress, key, Qt::NoModifier, text);
    QApplication::sendEvent(w, &down);
    QKeyEvent up(QEvent::KeyRelease, key, Qt::NoModifier, text);
    QApplication::sendEvent(w, &up);
}

QWidget *findEdit(const QJsonObject &st)
{
    QList<QWidget *> edits, labels;
    for (QWidget *w : visibleUnder(roots(st))) {
        if ((qobject_cast<QLineEdit *>(w) && !qobject_cast<QComboBox *>(w->parentWidget()))
            || qobject_cast<QPlainTextEdit *>(w) || qobject_cast<QTextEdit *>(w))
            edits << w;
        else if (qobject_cast<QLabel *>(w))
            labels << w;
    }
    int nth = st.value("nth").toInt(0);
    if (!st.contains("into"))
        return nth < edits.size() ? edits.at(nth) : nullptr;
    QString want = norm(st.value("into").toString());
    QList<QWidget *> hit;
    for (QWidget *e : edits) {
        QString ph;
        if (auto *l = qobject_cast<QLineEdit *>(e))
            ph = l->placeholderText();
        else if (auto *p = qobject_cast<QPlainTextEdit *>(e))
            ph = p->placeholderText();
        if (e->objectName() == st.value("into").toString() || (!ph.isEmpty() && norm(ph).contains(want)))
            hit << e;
    }
    if (hit.isEmpty()) {
        // 按旁边的标签找：标签右边同一行、或者正下方最近的输入框
        for (QWidget *l : labels) {
            if (norm(textOf(l)) != want)
                continue;
            QRect lr(l->mapToGlobal(QPoint()), l->size());
            QWidget *best = nullptr;
            int bestD = INT_MAX;
            for (QWidget *e : edits) {
                QRect er(e->mapToGlobal(QPoint()), e->size());
                int dy = er.center().y() - lr.center().y(), dx = er.left() - lr.right();
                int d = (qAbs(dy) < er.height() / 2 + 4 && dx >= -4) ? dx : (dy > 0 ? 10000 + dy : INT_MAX);
                if (d < bestD) {
                    bestD = d;
                    best = e;
                }
            }
            if (best)
                hit << best;
        }
    }
    return nth < hit.size() ? hit.at(nth) : nullptr;
}

int keyCode(const QString &name, QString *text)
{
    QString k = name.toLower();
    if (k == "enter" || k == "return") { *text = "\r"; return Qt::Key_Return; }
    if (k == "tab") { *text = "\t"; return Qt::Key_Tab; }
    if (k == "esc" || k == "escape") return Qt::Key_Escape;
    if (k == "backspace") { *text = "\b"; return Qt::Key_Backspace; }
    if (k == "space") { *text = " "; return Qt::Key_Space; }
    return 0;
}

QWidget *topForShot()
{
    if (QWidget *m = QApplication::activeModalWidget())
        return m;
    if (QWidget *p = QApplication::activePopupWidget())
        return p;
    return g_main;
}

void saveShot(const QString &name)
{
    QWidget *w = topForShot();
    QString file = QDir(g_dir).filePath(name.endsWith(".png", Qt::CaseInsensitive) ? name : name + ".png");
    QPixmap px = w ? w->grab() : QPixmap();
    if (px.isNull() || !px.save(file))
        finish(2, QStringLiteral("截图失败：") + file);
    log(QStringLiteral("      → %1 (%2x%3)").arg(QFileInfo(file).fileName()).arg(px.width()).arg(px.height()));
}

void next(int after);

void runStep()
{
    if (g_at >= g_steps.size())
        finish(0);
    const QJsonObject st = g_steps.at(g_at).toObject();
    const int no = ++g_at;
    const QString brief = QString::fromUtf8(QJsonDocument(st).toJson(QJsonDocument::Compact));
    log(QStringLiteral("[%1] %2").arg(no).arg(brief));
    auto fail = [no, brief](const QString &why) { finish(2, QStringLiteral("第 %1 步 %2：%3").arg(no).arg(brief, why)); };

    if (st.contains("wait")) {
        next(st.value("wait").toInt());
        return;
    }
    if (st.contains("waitText")) {
        // 轮询，不阻塞事件循环
        QString want = st.value("waitText").toString();
        qint64 until = QDateTime::currentMSecsSinceEpoch() + qint64(st.value("timeout").toDouble(15) * 1000);
        auto *t = new QTimer;
        t->setInterval(100);
        QObject::connect(t, &QTimer::timeout, [t, want, until, fail]() {
            if (hasText(want)) {
                t->stop();
                t->deleteLater();
                next(g_delay);
            } else if (QDateTime::currentMSecsSinceEpoch() > until) {
                t->stop();
                fail(QStringLiteral("等不到这段字"));
            }
        });
        t->start();
        return;
    }
    if (st.contains("idle")) {
        // 等后台请求全回来（连续两次看都是 0 个）：页面先摆上次的内容、后台再更新时，断言前用它
        qint64 until = QDateTime::currentMSecsSinceEpoch() + qint64(st.value("idle").toDouble(15) * 1000);
        auto *t = new QTimer;
        t->setInterval(100);
        auto quiet = std::make_shared<int>(0);
        QObject::connect(t, &QTimer::timeout, [t, until, fail, quiet]() {
            *quiet = ui::busyCount() == 0 ? *quiet + 1 : 0;
            if (*quiet >= 2) {
                t->stop();
                t->deleteLater();
                next(g_delay);
            } else if (QDateTime::currentMSecsSinceEpoch() > until) {
                t->stop();
                fail(QStringLiteral("后台请求一直没回来"));
            }
        });
        t->start();
        return;
    }
    if (st.contains("expectText")) {
        if (!hasText(st.value("expectText").toString()))
            fail(QStringLiteral("界面上没有这段字"));
        next(g_delay);
        return;
    }
    if (st.contains("expectNoText")) {
        if (hasText(st.value("expectNoText").toString()))
            fail(QStringLiteral("界面上不该有这段字"));
        next(g_delay);
        return;
    }
    if (st.contains("shot")) {
        saveShot(st.value("shot").toString());
        next(g_delay);
        return;
    }
    if (st.contains("dump")) {
        QFile f(QDir(g_dir).filePath(st.value("dump").toString()));
        if (f.open(QIODevice::WriteOnly | QIODevice::Truncate))
        {
            QStringList lines = allTexts();
            for (QWidget *w : visibleUnder(roots({})))
                if (auto *b = dynamic_cast<DragBoard *>(w))
                    lines << b->describe();
            f.write(lines.join("\n").toUtf8());
        }
        next(g_delay);
        return;
    }
    if (st.contains("quit"))
        finish(st.value("quit").toInt());
    if (st.contains("demoExams")) {
        // 「旧试卷」列表的各种排版（有名次 / 前三 / 旧服务端没名次 / 不给看分 / 长标题），不连服务器
        auto *app = qobject_cast<App *>(g_main);
        if (!app)
            return fail(QStringLiteral("主窗口不是 App"));
        g_demoExams = st.value("demoExams").toArray();
        app->server = QStringLiteral("203.0.113.10:8080");
        app->student = {{"no", "26070101"}, {"name", QStringLiteral("测试甲")}, {"cls", QStringLiteral("九年级1班")}};
        app->enterShell(QStringLiteral("exam"));
        next(g_delay * 2);
        return;
    }
    if (st.contains("demoDone")) {
        // 交卷完成页的各种情况直接摆出来截图（满分 / 中间名次 / 低分 / 不给分 / 上传失败 / 离线），
        // 不用真去考一场。result 就是交卷接口的回复
        QJsonObject d = st.value("demoDone").toObject();
        auto *app = qobject_cast<App *>(g_main);
        if (!app)
            return fail(QStringLiteral("主窗口不是 App"));
        app->server = d.value("offline").toBool() ? QString() : QStringLiteral("203.0.113.10:8080");
        app->student = {{"no", "26070101"}, {"name", d.value("name").toString(QStringLiteral("测试甲"))},
                        {"cls", d.value("cls").toString(QStringLiteral("九年级1班"))}};
        QJsonObject shot{{"meta", QJsonObject{{"count", 21}}}};
        QStringList left;
        for (const auto &v : d.value("left").toArray())
            left << v.toString();
        app->swap(new DonePage(app, QDir(g_dir).filePath(QStringLiteral("26070101-测试甲.ans")), shot,
                               d.value("autoSubmit").toBool(), d.value("uploaded").toBool(true),
                               d.value("msg").toString(), left.isEmpty(), left, d.value("result").toObject()));
        next(g_delay);
        return;
    }
    if (st.contains("file")) {
        g_file = st.value("file").toString();
        next(g_delay);
        return;
    }
    if (st.contains("resize")) {
        QJsonArray wh = st.value("resize").toArray();
        g_main->showNormal();
        g_main->resize(wh.at(0).toInt(), wh.at(1).toInt());
        next(g_delay * 2);
        return;
    }
    if (st.contains("maximize")) {
        g_main->showMaximized();
        next(g_delay * 2);
        return;
    }
    if (st.contains("click")) {
        QWidget *w = findByText(st, st.value("click").toString());
        if (!w && st.value("optional").toBool()) {
            log(QStringLiteral("      → 没有，跳过"));
            next(g_delay);
            return;
        }
        if (!w)
            fail(QStringLiteral("找不到这个控件"));
        // 字在按钮里面的标签上时，往上找到按钮本身
        QWidget *btn = w;
        while (btn && !qobject_cast<QAbstractButton *>(btn) && btn != btn->window())
            btn = btn->parentWidget();
        next(g_delay);                     // 先排好下一步：点了可能弹模态框，在它的事件循环里接着跑
        if (auto *b = qobject_cast<QAbstractButton *>(btn)) {
            if (!b->isEnabled())
                fail(QStringLiteral("按钮是灰的，点不了"));
            b->click();
        } else {
            QPointF c = QRectF(w->rect()).center();
            sendMouse(w, QEvent::MouseButtonPress, c, Qt::LeftButton);
            sendMouse(w, QEvent::MouseButtonRelease, c, Qt::NoButton);
        }
        return;
    }
    if (st.contains("type")) {
        QWidget *e = st.contains("into") || st.contains("nth") ? findEdit(st) : QApplication::focusWidget();
        if (!e)
            e = g_lastEdit;
        if (!e)
            fail(QStringLiteral("找不到输入框"));
        e->setFocus(Qt::OtherFocusReason);
        g_lastEdit = e;
        for (const QChar &ch : st.value("type").toString())
            sendKey(e, ch.isLetterOrNumber() && ch.unicode() < 128 ? ch.toUpper().unicode() : 0, QString(ch));
        next(g_delay);
        return;
    }
    if (st.contains("key")) {
        QWidget *e = QApplication::focusWidget();
        if (!e)
            e = g_lastEdit;
        if (!e)
            fail(QStringLiteral("没有焦点控件"));
        QString text;
        int k = keyCode(st.value("key").toString(), &text);
        if (!k)
            fail(QStringLiteral("不认识的键"));
        next(g_delay);
        sendKey(e, k, text);
        return;
    }
    if (st.contains("combo")) {
        QString want = st.value("combo").toString();
        QList<QComboBox *> boxes;
        for (QWidget *w : visibleUnder(roots(st)))
            if (auto *c = qobject_cast<QComboBox *>(w))
                boxes << c;
        {
            // 记一下下拉框里有哪些项，写脚本时好对照
            for (QComboBox *c : boxes) {
                QStringList all;
                for (int k = 0; k < c->count(); ++k)
                    all << c->itemText(k);
                log(QStringLiteral("      下拉框：") + all.join(QStringLiteral(" | ")));
            }
        }
        int nth = st.value("nth").toInt(0);
        QComboBox *c = nth < boxes.size() ? boxes.at(nth) : nullptr;
        // "#2" 表示第 3 项（不知道具体有哪些选项时用，比如签到的座号）
        int i = !c ? -1 : want.startsWith('#') ? want.mid(1).toInt() : c->findText(want);
        if (c && (i >= c->count()))
            i = -1;
        if (i < 0)
            fail(QStringLiteral("下拉框里没有这一项"));
        c->setCurrentIndex(i);
        QMetaObject::invokeMethod(c, "activated", Qt::DirectConnection, Q_ARG(int, i));
        next(g_delay);
        return;
    }
    if (st.contains("goto")) {
        // 每个学生题序是打乱的：按答题卡挨个点，直到题干里出现这段字
        QWidget *grid = g_main ? g_main->findChild<QWidget *>(QStringLiteral("gridw")) : nullptr;
        if (!grid)
            fail(QStringLiteral("不在答题页"));
        QList<QAbstractButton *> nums = grid->findChildren<QAbstractButton *>();
        std::sort(nums.begin(), nums.end(),
                  [](QAbstractButton *a, QAbstractButton *b) { return a->text().toInt() < b->text().toInt(); });
        QString want = st.value("goto").toString();
        for (QAbstractButton *b : nums) {
            b->click();
            QApplication::processEvents();
            if (hasText(want)) {
                log(QStringLiteral("      → 第 %1 题").arg(b->text()));
                next(g_delay);
                return;
            }
        }
        fail(QStringLiteral("哪道题的题干里都没有这段字"));
    }
    if (st.contains("drag")) {
        DragBoard *board = nullptr;
        for (QWidget *w : visibleUnder(roots(st)))
            if ((board = dynamic_cast<DragBoard *>(w)))
                break;
        if (!board)
            fail(QStringLiteral("这一页没有拖拽区"));
        QPointF from = board->chipCenter(st.value("drag").toString());
        QPointF to = board->slotCenter(st.value("to").toString());
        if (from.x() < 0)
            fail(QStringLiteral("素材区里没有这张卡片"));
        if (to.x() < 0)
            fail(QStringLiteral("图里没有这个热区"));
        sendMouse(board, QEvent::MouseButtonPress, from, Qt::LeftButton);
        for (int k = 1; k <= 8; ++k)
            sendMouse(board, QEvent::MouseMove, from + (to - from) * (k / 8.0), Qt::LeftButton);
        sendMouse(board, QEvent::MouseButtonRelease, to, Qt::NoButton);
        next(g_delay);
        return;
    }
    fail(QStringLiteral("不认识的步骤"));
}

void next(int after)
{
    QTimer::singleShot(qMax(0, after), [] { runStep(); });
}

} // namespace

bool active() { return g_active; }

QJsonArray demoExams() { return g_demoExams; }

QString takeFile()
{
    QString f = g_file;
    g_file.clear();
    return f;
}

void start(const QString &path, const QString &shotDir, const QString &shotName, QWidget *mainWindow)
{
    g_active = true;
    g_main = mainWindow;
    g_dir = shotDir.isEmpty() ? QDir::currentPath() : shotDir;
    QDir().mkpath(g_dir);
    g_log.setFileName(QDir(g_dir).filePath(QStringLiteral("script.log")));
    g_log.open(QIODevice::WriteOnly | QIODevice::Truncate);
    int timeout = 300;
    if (path.isEmpty()) {
        g_steps = QJsonArray{QJsonObject{{"wait", 800}}, QJsonObject{{"shot", shotName}}, QJsonObject{{"quit", 0}}};
    } else {
        QFile f(path);
        if (!f.open(QIODevice::ReadOnly))
            finish(2, QStringLiteral("打不开步骤文件：") + path);
        QJsonParseError err;
        QByteArray raw = f.readAll();
        if (raw.startsWith(QByteArray::fromHex("EFBBBF")))   // PowerShell 写的文件常带 BOM
            raw.remove(0, 3);
        QJsonDocument doc = QJsonDocument::fromJson(raw, &err);
        if (err.error != QJsonParseError::NoError)
            finish(2, QStringLiteral("步骤文件不是合法 JSON：") + err.errorString());
        if (doc.isArray()) {
            g_steps = doc.array();
        } else {
            g_steps = doc.object().value("steps").toArray();
            g_delay = doc.object().value("delay").toInt(g_delay);
            timeout = doc.object().value("timeout").toInt(timeout);
        }
    }
    log(QStringLiteral("[start] %1 步，平台 %2").arg(g_steps.size()).arg(QGuiApplication::platformName()));
    QTimer::singleShot(timeout * 1000, [] { finish(3, QStringLiteral("整体超时")); });
    next(300);
}

} // namespace script
