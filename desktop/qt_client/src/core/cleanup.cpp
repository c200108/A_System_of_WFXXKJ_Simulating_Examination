#include "core/cleanup.h"

#include "core/snapshot.h"

#include <QDir>
#include <QDirIterator>
#include <QFileInfo>

#include <windows.h>

namespace cleanup {

static bool distinctive(const QString &name)
{
    for (QChar ch : name)
        if (ch.unicode() >= 0x4E00 && ch.unicode() <= 0x9FFF)
            return name.size() >= 2;
    return name.size() >= 4;
}

QSet<QString> targetNames(const QString &root)
{
    QSet<QString> names;
    QFileInfo rf(root);
    names.insert(rf.fileName());
    if (rf.exists()) {
        QDirIterator it(root, QDir::AllEntries | QDir::NoDotAndDotDot | QDir::Hidden | QDir::System,
                        QDirIterator::Subdirectories);
        while (it.hasNext()) {
            it.next();
            QString n = it.fileName();
            names.insert(n);
            int dot = n.lastIndexOf('.');
            if (dot > 0 && dot < n.size() - 1)       // Path.stem：有后缀才去掉
                names.insert(n.left(dot));
        }
    }
    QSet<QString> out;
    for (const QString &n : names)
        if (distinctive(n))
            out.insert(n);
    return out;
}

struct Hit {
    HWND hwnd;
    QString title;
    DWORD pid;
};

struct EnumCtx {
    const QSet<QString> *names;
    QList<Hit> found;
};

static BOOL CALLBACK onWindow(HWND hwnd, LPARAM lp)
{
    auto *ctx = reinterpret_cast<EnumCtx *>(lp);
    if (!IsWindowVisible(hwnd))
        return TRUE;
    int len = GetWindowTextLengthW(hwnd);
    if (len <= 0)
        return TRUE;
    std::wstring buf(size_t(len) + 1, L'\0');
    GetWindowTextW(hwnd, buf.data(), len + 1);
    QString title = QString::fromWCharArray(buf.c_str());
    bool hit = false;
    for (const QString &n : *ctx->names)
        if (title.contains(n)) {
            hit = true;
            break;
        }
    if (!hit)
        return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid && pid != GetCurrentProcessId())
        ctx->found << Hit{hwnd, title, pid};
    return TRUE;
}

static QList<Hit> matched(const QSet<QString> &names)
{
    EnumCtx ctx{&names, {}};
    if (!names.isEmpty())
        EnumWindows(onWindow, reinterpret_cast<LPARAM>(&ctx));
    return ctx.found;
}

static QString processName(DWORD pid)
{
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!h)
        return {};
    wchar_t buf[MAX_PATH];
    DWORD size = MAX_PATH;
    QString out;
    if (QueryFullProcessImageNameW(h, 0, buf, &size))
        out = QFileInfo(QString::fromWCharArray(buf, int(size))).fileName().toLower();
    CloseHandle(h);
    return out;
}

QStringList closeExamWindows(const QString &root, int waitMs)
{
    static const QSet<QString> neverKill = {"explorer.exe", "dwm.exe", "csrss.exe", "winlogon.exe", "svchost.exe"};
    QSet<QString> names = targetNames(root);
    QStringList closed;
    for (const Hit &h : matched(names))
        if (PostMessageW(h.hwnd, WM_CLOSE, 0, 0))
            closed << h.title;
    if (closed.isEmpty())
        return {};
    Sleep(DWORD(waitMs));
    for (const Hit &h : matched(names)) {
        if (neverKill.contains(processName(h.pid)))
            continue;                               // 杀 explorer 会把整个桌面带走
        HANDLE p = OpenProcess(PROCESS_TERMINATE, FALSE, h.pid);
        if (p) {
            TerminateProcess(p, 0);
            CloseHandle(p);
        }
    }
    return closed;
}

bool wipe(const QString &root, QStringList *left, int tries)
{
    if (left)
        left->clear();
    if (!QFileInfo::exists(root))
        return true;
    closeExamWindows(root);
    QStringList rest;
    for (int i = 0; i < qMax(1, tries); ++i) {
        snapshot::rmtreeForce(root);
        rest = QFileInfo::exists(root)
            ? QDir(root).entryList(QDir::AllEntries | QDir::NoDotAndDotDot | QDir::Hidden | QDir::System)
            : QStringList();
        if (rest.isEmpty())
            break;
        if (i < tries - 1)
            Sleep(600);
    }
    rest.clear();
    if (QFileInfo::exists(root)) {
        QDirIterator it(root, QDir::AllEntries | QDir::NoDotAndDotDot | QDir::Hidden | QDir::System,
                        QDirIterator::Subdirectories);
        while (it.hasNext()) {
            it.next();
            rest << it.fileName();
        }
    }
    if (rest.isEmpty() && QFileInfo::exists(root))
        QDir(root).removeRecursively();
    if (left)
        *left = rest.mid(0, 8);
    return rest.isEmpty();
}

} // namespace cleanup
