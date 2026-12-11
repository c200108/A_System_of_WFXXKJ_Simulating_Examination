#include "core/address.h"

#include "build_info.h"
#include "core/slot.h"
#include "core/store.h"

#include <QCoreApplication>
#include <QFileInfo>
#include <QMutex>

#include <windows.h>

namespace address {

static QString exePath()
{
    wchar_t buf[32768] = {};
    DWORD n = GetModuleFileNameW(nullptr, buf, 32768);
    return QString::fromWCharArray(buf, int(n));
}

QString serverFromStem(const QString &stem)
{
    int at = stem.indexOf(QLatin1Char('@'));
    if (at < 0)
        return QString();
    QString tail = stem.mid(at + 1).trimmed();
    if (tail.isEmpty())
        return QString();
    if (tail.contains(QLatin1Char('_')) && !tail.contains(QLatin1Char(':'))) {
        int us = tail.lastIndexOf(QLatin1Char('_'));
        QString host = tail.left(us), port = tail.mid(us + 1);
        bool digits = !port.isEmpty();
        for (QChar c : port)
            if (!c.isDigit())
                digits = false;
        if (digits) {
            tail = host + QLatin1Char(':') + port;
        } else {
            tail.replace(QLatin1Char('_'), QLatin1Char('.'));
        }
    }
    return tail;
}

QString serverFromName()
{
    // Path.stem：去掉最后一个后缀
    QString name = QFileInfo(exePath()).fileName();
    int dot = name.lastIndexOf(QLatin1Char('.'));
    QString stem = (dot > 0 && dot < name.size() - 1) ? name.left(dot) : name;
    return serverFromStem(stem);
}

QString slotServer()
{
    static QMutex lock;
    static bool done = false;
    static QString got;
    QMutexLocker guard(&lock);
    if (!done) {
        done = true;
        got = slot::readFile(exePath()).value_or(QString());
    }
    return got;
}

QString bakedServer() { return QString::fromUtf8(BAKED_SERVER_TEXT); }
bool bakedNameLogin() { return NAME_LOGIN != 0; }

QString buildStamp()
{
    QString s = QString::fromUtf8(BUILD_STAMP_TEXT);
    return s.isEmpty() ? QStringLiteral("开发版") : s;
}

QString clientVersion() { return QString::fromUtf8(CLIENT_VERSION); }

QString defaultServer()
{
    for (const QString &s : {serverFromName(), slotServer(), store::rememberedServer(), bakedServer()})
        if (!s.isEmpty())
            return s;
    return QString();
}

} // namespace address
