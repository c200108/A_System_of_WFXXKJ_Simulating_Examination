#include "core/store.h"

#include "core/pathutil.h"
#include "core/pyfmt.h"
#include "core/textio.h"

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>

#include <winsock2.h>
#include <windows.h>

namespace store {

static const QString CONFIG_NAME = QStringLiteral("客户端设置.json");
static const QString UPLOAD_NAME = QStringLiteral("上传状态.json");
static const QString LOG_NAME = QStringLiteral("考试记录.csv");
static const QString APP_DIR_NAME = QStringLiteral("信息技术考试客户端");
static const char LOG_HEAD[] = "机器,考号,姓名,班级,考试,开始时间,交卷时间,答案文件,上传\n";

QString here()
{
    QString p = QCoreApplication::applicationDirPath();
    if (p.isEmpty()) {
        wchar_t buf[MAX_PATH * 2] = {};
        GetModuleFileNameW(nullptr, buf, MAX_PATH * 2);
        p = QFileInfo(QString::fromWCharArray(buf)).absolutePath();
    }
    return p;
}

QString dataDir()
{
    for (const char *key : {"LOCALAPPDATA", "APPDATA"}) {
        QString base = qEnvironmentVariable(key);
        if (!base.isEmpty() && QFileInfo(base).isDir()) {
            QString got = pathutil::join(base, APP_DIR_NAME);
            if (QDir().mkpath(got))
                return got;
        }
    }
    QString temp = qEnvironmentVariable("TEMP", ".");
    QString got = pathutil::join(temp, APP_DIR_NAME);
    if (QDir().mkpath(got))
        return got;
    return here();
}

QString configPath()
{
    QString beside = pathutil::join(here(), CONFIG_NAME);
    return QFileInfo(beside).isFile() ? beside : pathutil::join(dataDir(), CONFIG_NAME);
}

QJsonObject readJson(const QString &path)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return {};
    QByteArray raw = f.readAll();
    // Python read_text(encoding="utf-8") 不吃 BOM：带 BOM 的读不出来，当空的
    QJsonParseError e;
    QJsonDocument d = QJsonDocument::fromJson(raw, &e);
    if (e.error || !d.isObject())
        return {};
    return d.object();
}

void writeJson(const QString &path, const QJsonObject &data)
{
    QDir().mkpath(QFileInfo(path).absolutePath());
    QFile f(path);
    if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate))
        return;
    // Python 的 write_text 在 Windows 上是文本模式，换行落盘是 \r\n
    QByteArray text = QJsonDocument(data).toJson(QJsonDocument::Indented);
    text.replace("\n", "\r\n");
    f.write(text);
}

QJsonObject loadConfig() { return readJson(configPath()); }

void saveConfig(const QJsonObject &changes)
{
    QJsonObject got = loadConfig();
    for (auto it = changes.begin(); it != changes.end(); ++it)
        if (!it.value().isNull() && !it.value().isUndefined())
            got[it.key()] = it.value();
    writeJson(configPath(), got);
}

QString rememberedServer()
{
    // 只认带 server_v = 2 的记录（和 Tkinter 版 4.19.1 一致）：4.14 及以前的 exe 内置过服务器地址，
    // 登录后存进了本机设置文件，没有这个标记 —— 那种老记录不填进地址栏，地址栏保持空白
    const QJsonObject cfg = loadConfig();
    if (cfg.value("server_v").toInt() != 2)
        return QString();
    QJsonValue v = cfg.value("server");
    return py::truthy(v) ? py::str(v) : QString();
}

// ---------------------------------------------------------------- 草稿
QString draftPath(const QString &examId, const QString &studentNo)
{
    QString safe;
    for (QChar c : examId + QLatin1Char('-') + studentNo)
        if (c.isLetterOrNumber() || c == QLatin1Char('-') || c == QLatin1Char('_'))
            safe += c;
    return pathutil::join(qEnvironmentVariable("TEMP", "."), QStringLiteral("exam-draft-%1.json").arg(safe));
}

void saveDraft(const QString &examId, const QString &studentNo, const QJsonObject &data)
{
    writeJson(draftPath(examId, studentNo), data);
}

QJsonObject loadDraft(const QString &examId, const QString &studentNo)
{
    return readJson(draftPath(examId, studentNo));
}

void dropDraft(const QString &examId, const QString &studentNo)
{
    QFile::remove(draftPath(examId, studentNo));
}

// ---------------------------------------------------------------- 补传
QJsonObject uploadState(const QString &outDir)
{
    return readJson(pathutil::join(outDir, UPLOAD_NAME));
}

static QString now()
{
    return QDateTime::currentDateTime().toString(QStringLiteral("yyyy-MM-dd HH:mm:ss"));
}

void markUploaded(const QString &outDir, const QString &name, bool ok, const QString &msg)
{
    QJsonObject got = uploadState(outDir);
    got[name] = QJsonObject{{"ok", ok}, {"msg", msg}, {"at", now()}};
    writeJson(pathutil::join(outDir, UPLOAD_NAME), got);
}

// ---------------------------------------------------------------- 考试记录
static QString csv(const QJsonValue &v)
{
    QString text = py::truthy(v) ? py::str(v) : QString();
    text.replace(QLatin1Char('"'), QLatin1Char('\''));
    if (text.contains(QLatin1Char(',')) || text.contains(QLatin1Char('\n')))
        return QLatin1Char('"') + text + QLatin1Char('"');
    return text;
}

static QString hostName()
{
    WSADATA wsa;
    QString out;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) == 0) {
        char name[256] = {};
        if (gethostname(name, sizeof(name)) == 0)
            out = QString::fromLocal8Bit(name);
        WSACleanup();
    }
    return out;
}

void logSitting(const QString &outDir, const QJsonObject &student, const QString &examTitle,
                const QString &started, const QString &answerFile, bool uploaded)
{
    QString path = pathutil::join(outDir, LOG_NAME);
    QStringList cells;
    for (const QJsonValue &v : {QJsonValue(hostName()), student.value("no"), student.value("name"),
                                student.value("cls"), QJsonValue(examTitle), QJsonValue(started),
                                QJsonValue(now()), QJsonValue(answerFile),
                                QJsonValue(uploaded ? QStringLiteral("已上传") : QStringLiteral("待补传"))})
        cells << csv(v);
    QDir().mkpath(outDir);
    bool fresh = !QFileInfo::exists(path);
    QFile f(path);
    if (!f.open(QIODevice::Append))
        return;
    if (fresh)
        f.write(textio::encodeGbk(QString::fromUtf8(LOG_HEAD)));
    f.write(textio::encodeGbk(cells.join(QLatin1Char(',')) + QLatin1Char('\n')));
}

QStringList readLog(const QString &outDir)
{
    QFile f(pathutil::join(outDir, LOG_NAME));
    if (!f.open(QIODevice::ReadOnly))
        return {};
    QString text = textio::decodeGbkLoose(f.readAll());
    // str.splitlines()：\r\n、\r、\n 都算一行结束，末尾不多出空行
    text.replace(QStringLiteral("\r\n"), QStringLiteral("\n"));
    text.replace(QLatin1Char('\r'), QLatin1Char('\n'));
    QStringList lines = text.split(QLatin1Char('\n'));
    if (!lines.isEmpty() && lines.last().isEmpty())
        lines.removeLast();
    return lines;
}

QStringList pendingUploads(const QString &outDir)
{
    QDir d(outDir);
    if (!d.exists())
        return {};
    QJsonObject got = uploadState(outDir);
    QStringList names = d.entryList(QStringList() << "*.ans", QDir::Files | QDir::Hidden | QDir::System);
    pathutil::sortLikePath(names);
    QStringList out;
    for (const QString &n : names)
        if (!got.value(n).toObject().value("ok").toBool())
            out << d.filePath(n);
    return out;
}

} // namespace store
