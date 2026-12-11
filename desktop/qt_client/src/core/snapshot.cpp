#include "core/snapshot.h"

#include "core/pathutil.h"
#include "core/pyfmt.h"
#include "core/textio.h"

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QDirIterator>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QRegularExpression>
#include <QSet>

#include <windows.h>

namespace snapshot {

const char *const MARK = ".exam-root";

static const QSet<QString> TEXT_EXT = {".txt", ".log", ".csv", ".md", ".html", ".htm", ".css",
                                       ".js", ".bat", ".ini", ".xml", ".py", ".json"};
static const qint64 MAX_TEXT = 64 * 1024;
static const qint64 MAX_HASH = 32LL * 1024 * 1024;

QString norm(const QString &path)
{
    QString s = path.trimmed();
    s.replace(QLatin1Char('\\'), QLatin1Char('/'));
    static const QRegularExpression MULTI(QStringLiteral("/{2,}"));
    s.replace(MULTI, QStringLiteral("/"));
    while (s.endsWith(QLatin1Char('/')))
        s.chop(1);
    static const QRegularExpression DRIVE(QStringLiteral("^[a-zA-Z]:"));
    if (DRIVE.match(s).hasMatch())
        s = s.left(1).toUpper() + s.mid(1);
    return s;
}

static QString nowText()
{
    return QDateTime::currentDateTime().toString(QStringLiteral("yyyy-MM-dd HH:mm:ss"));
}

static QJsonObject winAttrs(const QString &path)
{
    QJsonObject out;
    DWORD a = GetFileAttributesW(reinterpret_cast<const wchar_t *>(QDir::toNativeSeparators(path).utf16()));
    if (a == INVALID_FILE_ATTRIBUTES)
        return out;
    if (a & FILE_ATTRIBUTE_READONLY)
        out["readonly"] = true;
    if (a & FILE_ATTRIBUTE_HIDDEN)
        out["hidden"] = true;
    return out;
}

static QString md5Of(const QString &path, qint64 size)
{
    if (size > MAX_HASH)
        return QString();
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return QString();
    QCryptographicHash h(QCryptographicHash::Md5);
    if (!h.addData(&f))
        return QString();
    return QString::fromLatin1(h.result().toHex());
}

QJsonObject fileNode(const QString &path)
{
    QJsonObject node{{"type", "file"}};
    QFileInfo fi(path);
    if (!fi.exists())
        return node;
    qint64 size = fi.size();
    node["size"] = size;
    node["mtime"] = fi.lastModified().toString(QStringLiteral("yyyy-MM-dd HH:mm:ss"));
    const QJsonObject attrs = winAttrs(path);
    for (auto k = attrs.begin(); k != attrs.end(); ++k)
        node[k.key()] = k.value();
    if (TEXT_EXT.contains(pathutil::suffix(fi.fileName()).toLower()) && size <= MAX_TEXT) {
        if (auto text = textio::readText(path))
            node["content"] = *text;
    }
    node["md5"] = md5Of(path, size);
    return node;
}

QJsonObject take(const QString &root)
{
    QElapsedTimer t;
    t.start();
    QJsonObject fs;
    QDir base(root);
    if (base.exists()) {
        QDirIterator it(root, QDir::AllEntries | QDir::Hidden | QDir::System | QDir::NoDotAndDotDot,
                        QDirIterator::Subdirectories);
        while (it.hasNext()) {
            QString p = it.next();
            QFileInfo fi = it.fileInfo();
            QString rel = norm(base.relativeFilePath(p));
            if (fi.isDir()) {
                QJsonObject node{{"type", "dir"}};
                QJsonObject a = winAttrs(p);
                for (auto k = a.begin(); k != a.end(); ++k)
                    node[k.key()] = k.value();
                fs[rel] = node;
            } else {
                if (fi.fileName() == QLatin1String(MARK))
                    continue;
                fs[rel] = fileNode(p);
            }
        }
    }
    QJsonObject meta{
        {"root", norm(root)},
        {"at", nowText()},
        {"count", fs.size()},
        {"seconds", py::round(t.nsecsElapsed() / 1e9, 3)},
        {"host", qEnvironmentVariable("COMPUTERNAME")},
    };
    return QJsonObject{{"fs", fs}, {"recycle", recycleBin(root)}, {"meta", meta}};
}

// ---------------------------------------------------------------- 回收站
struct RecycleInfo {
    QString path;
    qint64 size = 0;
    QString at;
};

static bool readRecycleInfo(const QString &path, RecycleInfo &info)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return false;
    QByteArray raw = f.readAll();
    if (raw.size() < 28)
        return false;
    auto q = [&](int off) {
        qint64 v = 0;
        memcpy(&v, raw.constData() + off, 8);
        return v;
    };
    qint64 ver = q(0), size = q(8), filetime = q(16);
    QByteArray blob;
    if (ver == 1) {
        blob = raw.mid(24, 520);
    } else if (ver == 2) {
        qint32 n = 0;
        memcpy(&n, raw.constData() + 24, 4);
        blob = n > 0 ? raw.mid(28, int(qMin<qint64>(qint64(n) * 2, raw.size()))) : QByteArray();
    } else {
        return false;
    }
    // utf-16-le，ignore：凑不成一个字的半截丢掉，取到第一个 \0 为止
    QString name;
    for (int i = 0; i + 1 < blob.size(); i += 2) {
        ushort u = ushort(uchar(blob[i]) | (uchar(blob[i + 1]) << 8));
        if (u == 0)
            break;
        name.append(QChar(u));
    }
    QString at;
    if (filetime > 0) {
        double secs = filetime / 10000000.0 - 11644473600.0;
        QDateTime dt = QDateTime::fromMSecsSinceEpoch(qint64(secs * 1000), Qt::UTC);
        if (dt.isValid())
            at = dt.toString(QStringLiteral("yyyy-MM-dd HH:mm:ss"));
    }
    info = {name, size, at};
    return true;
}

QJsonObject recycleBin(const QString &root)
{
    QJsonObject out;
    static const QRegularExpression DRIVE(QStringLiteral("^[a-zA-Z]:"));
    QString drive = DRIVE.match(root).hasMatch() ? root.left(2) : QStringLiteral("C:");
    QDir base(drive + QStringLiteral("\\$Recycle.Bin"));
    if (!base.exists())
        return out;
    QString want = norm(root) + QLatin1Char('/');
    const auto filters = QDir::AllEntries | QDir::Hidden | QDir::System | QDir::NoDotAndDotDot;
    for (const QFileInfo &sid : base.entryInfoList(filters)) {
        QDir sd(sid.filePath());
        for (const QFileInfo &item : sd.entryInfoList(filters)) {
            if (!item.fileName().startsWith(QLatin1String("$I")))
                continue;
            RecycleInfo info;
            if (!readRecycleInfo(item.filePath(), info))
                continue;
            QString p = norm(info.path);
            if (p.startsWith(want))
                out[p.mid(want.size())] = QJsonObject{
                    {"type", "file"}, {"size", info.size}, {"deleted_at", info.at}};
        }
    }
    return out;
}

// ---------------------------------------------------------------- 铺考场
static bool removeOne(const QString &p, bool dir)
{
    const wchar_t *w = reinterpret_cast<const wchar_t *>(QDir::toNativeSeparators(p).utf16());
    if (dir ? RemoveDirectoryW(w) : DeleteFileW(w))
        return true;
    SetFileAttributesW(w, FILE_ATTRIBUTE_NORMAL);       // 题目要求设只读，学生照做了
    return dir ? RemoveDirectoryW(w) : DeleteFileW(w);
}

bool rmtreeForce(const QString &path)
{
    QFileInfo top(path);
    if (!top.exists())
        return true;
    if (!top.isDir() || top.isSymLink())
        return removeOne(path, top.isDir());
    QDir d(path);
    bool ok = true;
    for (const QFileInfo &fi : d.entryInfoList(QDir::AllEntries | QDir::Hidden | QDir::System
                                               | QDir::NoDotAndDotDot)) {
        if (fi.isDir() && !fi.isSymLink())
            ok = rmtreeForce(fi.filePath()) && ok;
        else
            ok = removeOne(fi.filePath(), fi.isDir()) && ok;
    }
    return removeOne(path, true) && ok;
}

QString clearRoot(const QString &root, bool force)
{
    QString abs = QDir::cleanPath(QFileInfo(root).absoluteFilePath());
    QStringList parts = abs.split(QLatin1Char('/'), Qt::SkipEmptyParts);
    if (parts.size() < 2)
        return QStringLiteral("拒绝操作：%1 看起来是盘符根目录").arg(root);
    if (!QFileInfo::exists(root))
        return QString();
    if (!QFileInfo::exists(pathutil::join(root, MARK)) && !force)
        return QStringLiteral("%1 已经存在，而且不是考试程序建的（没有 %2 记号文件）。\n"
                              "确认里面没有要紧东西再重试。").arg(root, MARK);
    // 杀毒软件常会在文件刚写出来时短暂打开它，删除只是「挂起」，目录一时删不掉。
    // 稍等再试几次（Python 版遇到这种情况直接报错，这里多给几次机会）
    for (int i = 0; i < 6; ++i) {
        rmtreeForce(root);
        if (!QFileInfo::exists(root))
            break;
        Sleep(150);
    }
    if (QFileInfo::exists(root))
        return QStringLiteral("清不干净 %1，可能有文件被别的程序占着").arg(root);
    return QString();
}

void markRoot(const QString &root)
{
    QDir().mkpath(root);
    QFile f(pathutil::join(root, MARK));
    if (f.open(QIODevice::WriteOnly | QIODevice::Truncate))
        f.write(QStringLiteral("考试程序建的考试文件夹，考完可以整个删掉\r\n").toUtf8());
}

} // namespace snapshot
