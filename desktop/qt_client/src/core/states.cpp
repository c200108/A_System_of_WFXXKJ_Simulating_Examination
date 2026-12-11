#include "core/states.h"

#include "core/docx.h"
#include "core/pathutil.h"
#include "core/pyfmt.h"
#include "core/snapshot.h"
#include "core/textio.h"

#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <QProcess>
#include <QRegularExpression>
#include <QSet>

#include <winsock2.h>
#include <windows.h>

#include <cmath>

namespace states {

static const QSet<QString> WEB_EXT = {".html", ".htm", ".css", ".js", ".txt"};
static const qint64 MAX_WEB_BYTES = 512 * 1024;

QJsonObject prefixSnapshot(const QJsonObject &shot, const QString &logicalRoot)
{
    QString root = logicalRoot;
    root.replace(QLatin1Char('\\'), QLatin1Char('/'));
    while (root.endsWith(QLatin1Char('/')))
        root.chop(1);
    if (root.isEmpty())
        return shot;
    QJsonObject out{{"meta", shot.contains("meta") ? shot.value("meta") : QJsonValue(QJsonObject())}};
    for (const char *section : {"fs", "recycle"}) {
        QJsonObject got;
        const QJsonObject src = shot.value(section).toObject();
        for (auto it = src.begin(); it != src.end(); ++it)
            got[root + QLatin1Char('/') + it.key()] = it.value();
        out[section] = got;
    }
    return out;
}

QJsonObject webFiles(const QString &folder)
{
    QJsonObject out;
    QFileInfo fi(folder);
    if (!fi.exists())
        return out;
    QString base = fi.isDir() ? folder : fi.absolutePath();
    for (const QString &rel : pathutil::rglobSorted(base)) {
        QFileInfo p(pathutil::join(base, rel));
        if (!p.isFile() || !WEB_EXT.contains(pathutil::suffix(p.fileName()).toLower()))
            continue;
        if (p.size() > MAX_WEB_BYTES)
            continue;
        auto text = textio::readText(p.filePath());
        out[rel] = text ? QJsonValue(*text) : QJsonValue();
    }
    return out;
}

QStringList fileNames(const QString &root, int limit)
{
    QStringList out;
    for (const QString &rel : pathutil::rglobSorted(root)) {
        QFileInfo p(pathutil::join(root, rel));
        if (p.isFile() && !p.fileName().startsWith(QLatin1String("~$"))) {
            out << rel;
            if (out.size() >= limit)
                break;
        }
    }
    return out;
}

QJsonObject stateFor(const QString &kind, const QString &root, const QString &openRel,
                     const QString &logicalRoot, const QJsonObject *shot)
{
    if (kind == "win")
        return prefixSnapshot(shot ? *shot : snapshot::take(root), logicalRoot);
    if (kind == "wps") {
        QString target = openRel.isEmpty() ? root : pathutil::join(root, openRel);
        QFileInfo t(target);
        QJsonObject got = t.isFile() ? docx::readDocx(target) : QJsonObject();
        if (got.isEmpty()) {
            QStringList found = docx::findDocs(t.isDir() ? target : root);
            got = found.isEmpty() ? QJsonObject() : docx::readDocx(found.first());
        }
        got["files"] = QJsonArray::fromStringList(fileNames(root));
        return got;
    }
    if (kind == "html") {
        QString target = openRel.isEmpty() ? root : pathutil::join(root, openRel);
        QFileInfo t(target);
        QString folder = pathutil::suffix(t.fileName()).isEmpty() ? target : t.absolutePath();
        return QJsonObject{{"files", webFiles(folder)}};
    }
    return {};
}

static bool pyTruthy(const QJsonValue &v)
{
    switch (v.type()) {
    case QJsonValue::Bool: return v.toBool();
    case QJsonValue::Double: return v.toDouble() != 0;
    case QJsonValue::String: return !v.toString().isEmpty();
    case QJsonValue::Array: return !v.toArray().isEmpty();
    case QJsonValue::Object: return !v.toObject().isEmpty();
    default: return false;
    }
}

QJsonArray autoGraded(const QJsonArray &paper)
{
    QJsonArray out;
    for (const auto &v : paper) {
        QJsonObject sim = v.toObject().value("sim").toObject();
        if (pyTruthy(sim.value("kind")) && !pyTruthy(sim.value("manual")))
            out.append(v);
    }
    return out;
}

QStringList localIpv4()
{
    QStringList got;
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) == 0) {
        char name[256] = {};
        if (gethostname(name, sizeof(name)) == 0) {
#pragma warning(suppress : 4996)
            hostent *h = gethostbyname(name);
            if (h && h->h_addrtype == AF_INET) {
                for (char **p = h->h_addr_list; *p; ++p) {
                    const uchar *b = reinterpret_cast<const uchar *>(*p);
                    got << QStringLiteral("%1.%2.%3.%4").arg(b[0]).arg(b[1]).arg(b[2]).arg(b[3]);
                }
            }
        }
        WSACleanup();
    }
    QProcess proc;
    proc.setCreateProcessArgumentsModifier([](QProcess::CreateProcessArguments *a) {
        a->flags |= CREATE_NO_WINDOW;
    });
    proc.start(QStringLiteral("ipconfig"), QStringList());
    if (proc.waitForFinished(5000)) {
        QString text = textio::decodeGbkLoose(proc.readAllStandardOutput());
        static const QRegularExpression RE(QStringLiteral("IPv4[^:：]*[:：]\\s*([\\d.]+)"));
        auto it = RE.globalMatch(text);
        while (it.hasNext())
            got << it.next().captured(1);
    } else {
        proc.kill();
        proc.waitForFinished(1000);
    }
    QStringList seen;
    for (const QString &ip : got)
        if (!ip.isEmpty() && !ip.startsWith(QLatin1String("127.")) && !seen.contains(ip))
            seen << ip;
    return seen;
}

static QString idText(const QJsonValue &id)
{
    // Python str(q["id"])：整数 7 → "7"
    if (id.isDouble()) {
        double d = id.toDouble();
        if (py::isInteger(d))
            return QString::number(qint64(d));
        return py::floatRepr(d);
    }
    return id.toString();
}

QJsonObject collect(const QJsonArray &paper, const QString &root, const QString &logicalRoot,
                    const QJsonObject &chats, const QJsonObject &drags)
{
    const QJsonArray graded = autoGraded(paper);
    bool needShot = false;
    for (const auto &v : graded)
        if (v.toObject().value("sim").toObject().value("kind").toString() == "win")
            needShot = true;
    QJsonObject shot;
    if (needShot)
        shot = snapshot::take(root);
    QJsonObject out;
    for (const auto &v : graded) {
        QJsonObject q = v.toObject();
        QJsonObject sim = q.value("sim").toObject();
        QString qid = idText(q.value("id"));
        QString kind = sim.value("kind").toString();
        if (kind == "ai") {
            out[qid] = QJsonObject{{"messages", chats.value(qid).toArray()}};
        } else if (kind == "drag") {
            QJsonObject got = drags.value(qid).toObject();
            if (!got.contains("placed"))
                got["placed"] = QJsonObject();
            if (sim.value("env").toObject().value("mode").toString() == "ip")
                got["real_ips"] = QJsonArray::fromStringList(localIpv4());
            out[qid] = got;
        } else {
            out[qid] = stateFor(kind, root, sim.value("open").toString(), logicalRoot,
                                needShot ? &shot : nullptr);
        }
    }
    return out;
}

// ---------------------------------------------------------------- json.dumps
static void dumpString(const QString &s, QString &out)
{
    out += QLatin1Char('"');
    for (QChar c : s) {
        ushort u = c.unicode();
        switch (u) {
        case '"': out += QLatin1String("\\\""); break;
        case '\\': out += QLatin1String("\\\\"); break;
        case '\n': out += QLatin1String("\\n"); break;
        case '\r': out += QLatin1String("\\r"); break;
        case '\t': out += QLatin1String("\\t"); break;
        case '\b': out += QLatin1String("\\b"); break;
        case '\f': out += QLatin1String("\\f"); break;
        default:
            if (u < 0x20)
                out += QStringLiteral("\\u%1").arg(u, 4, 16, QLatin1Char('0'));
            else
                out += c;
        }
    }
    out += QLatin1Char('"');
}

static void dump(const QJsonValue &v, QString &out)
{
    switch (v.type()) {
    case QJsonValue::Null:
    case QJsonValue::Undefined: out += QLatin1String("null"); break;
    case QJsonValue::Bool: out += v.toBool() ? QLatin1String("true") : QLatin1String("false"); break;
    case QJsonValue::Double: {
        double d = v.toDouble();
        if (std::isnan(d))
            out += QLatin1String("NaN");
        else if (std::isinf(d))
            out += d > 0 ? QLatin1String("Infinity") : QLatin1String("-Infinity");
        else if (py::isInteger(d) && std::fabs(d) < 9007199254740992.0)
            out += QString::number(qint64(d));
        else
            out += py::floatRepr(d);
        break;
    }
    case QJsonValue::String: dumpString(v.toString(), out); break;
    case QJsonValue::Array: {
        out += QLatin1Char('[');
        bool first = true;
        for (const auto &x : v.toArray()) {
            if (!first)
                out += QLatin1String(", ");
            first = false;
            dump(x, out);
        }
        out += QLatin1Char(']');
        break;
    }
    case QJsonValue::Object: {
        out += QLatin1Char('{');
        const QJsonObject o = v.toObject();
        bool first = true;
        for (auto it = o.begin(); it != o.end(); ++it) {
            if (!first)
                out += QLatin1String(", ");
            first = false;
            dumpString(it.key(), out);
            out += QLatin1String(": ");
            dump(it.value(), out);
        }
        out += QLatin1Char('}');
        break;
    }
    }
}

QString pyDumps(const QJsonValue &v)
{
    QString out;
    dump(v, out);
    return out;
}

QJsonObject payload(const QJsonObject &answers, const QJsonObject &st)
{
    QJsonObject out = answers;
    for (auto it = st.begin(); it != st.end(); ++it)
        out[it.key()] = pyDumps(QJsonObject{{"state", it.value()}});
    return out;
}

} // namespace states
