#include "core/api.h"

#include "core/http.h"
#include "core/pyfmt.h"
#include "core/states.h"
#include "core/store.h"

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QMutex>
#include <QRegularExpression>
#include <QUrl>

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <rpc.h>

#pragma comment(lib, "rpcrt4.lib")

namespace api {

const int TIMEOUT = 15;
const int PING_TIMEOUT = 4;
static const int DEAD_FOR = 30;

// ---------------------------------------------------------------- 设备号 / 机器名
static QString nodeName()
{
    // platform.node() 在 Windows 上就是 gethostname()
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

static quint64 macNode()
{
    // uuid.getnode() 在 Windows 上：UuidCreateSequential 生成的 UUID 的最后 6 个字节
    UUID u;
    RPC_STATUS st = UuidCreateSequential(&u);
    if (st == RPC_S_OK || st == RPC_S_UUID_LOCAL_ONLY) {
        quint64 n = 0;
        for (int i = 2; i < 8; ++i)
            n = (n << 8) | u.Data4[i];
        return n;
    }
    return 0;
}

QString deviceId()
{
    static const QString id = [] {
        QString raw = nodeName() + QStringLiteral("|%1").arg(macNode(), 12, 16, QLatin1Char('0'));
        return QStringLiteral("pc-")
             + QString::fromLatin1(QCryptographicHash::hash(raw.toUtf8(), QCryptographicHash::Sha1).toHex().left(24));
    }();
    return id;
}

QString hostName()
{
    static const QString h = nodeName().trimmed().left(64);
    return h;
}

// ---------------------------------------------------------------- 地址
QString norm(const QString &server)
{
    QString s = server.trimmed();
    while (s.endsWith(QLatin1Char('/')))
        s.chop(1);
    return s;
}

QString bare(const QString &server)
{
    QString s = norm(server);
    QString low = s.toLower();
    for (const char *head : {"http://", "https://"})
        if (low.startsWith(QLatin1String(head)))
            return s.mid(int(strlen(head)));
    return s;
}

static QString hostport(const QString &s)
{
    int slash = s.indexOf(QLatin1Char('/'));
    return slash < 0 ? s : s.left(slash);
}

bool isIpAddress(const QString &server)
{
    QString hp = hostport(bare(server)).toLower();
    if (hp.startsWith(QLatin1Char('[')))
        return true;
    int colons = hp.count(QLatin1Char(':'));
    if (colons > 1)
        return true;
    QString host = colons == 1 ? hp.left(hp.lastIndexOf(QLatin1Char(':'))) : hp;
    static const QRegularExpression IPV4(QStringLiteral("^\\d{1,3}(\\.\\d{1,3}){3}$"));
    return host == QLatin1String("localhost") || IPV4.match(host).hasMatch();
}

static QMutex schemesLock;
static QHash<QString, QString> schemes;
static bool schemesLoaded = false;
static QHash<QString, qint64> dead;           // 毫秒时间戳

static void loadSchemes()
{
    if (schemesLoaded)
        return;
    schemesLoaded = true;
    QJsonObject got = store::loadConfig().value("server_schemes").toObject();
    for (auto it = got.begin(); it != got.end(); ++it) {
        QString v = it.value().toString();
        if (v == "http" || v == "https")
            schemes.insert(it.key(), v);
    }
}

static void remember(const QString &host, const QString &scheme)
{
    QJsonObject snap;
    {
        QMutexLocker guard(&schemesLock);
        if (!scheme.isEmpty())
            schemes.insert(host, scheme);
        else
            schemes.remove(host);
        for (auto it = schemes.begin(); it != schemes.end(); ++it)
            snap.insert(it.key(), it.value());
    }
    store::saveConfig(QJsonObject{{"server_schemes", snap}});
}

static QString probe(const QString &s)
{
    for (const char *scheme : {"https", "http"}) {
        try {
            request(QStringLiteral("%1://%2/api/desk/ping").arg(QLatin1String(scheme), s), nullptr, PING_TIMEOUT);
            return QLatin1String(scheme);
        } catch (const ApiError &e) {
            if (e.net)
                continue;
            return QLatin1String(scheme);
        } catch (const NotModified &) {
            return QLatin1String(scheme);
        }
    }
    return QString();
}

QString base(const QString &server)
{
    QString s = norm(server);
    if (s.isEmpty() || s.contains(QLatin1String("://")))
        return s;
    if (isIpAddress(s))
        return QStringLiteral("http://") + s;
    QString host = hostport(s).toLower();
    QString known;
    {
        QMutexLocker guard(&schemesLock);
        loadSchemes();
        known = schemes.value(host);
    }
    if (!known.isEmpty())
        return known + QStringLiteral("://") + s;
    qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
    {
        QMutexLocker guard(&schemesLock);
        if (nowMs - dead.value(host, 0) < DEAD_FOR * 1000)
            return QStringLiteral("https://") + s;
    }
    QString scheme = probe(s);
    if (!scheme.isEmpty()) {
        {
            QMutexLocker guard(&schemesLock);
            dead.remove(host);
        }
        remember(host, scheme);
        return scheme + QStringLiteral("://") + s;
    }
    QMutexLocker guard(&schemesLock);
    dead.insert(host, QDateTime::currentMSecsSinceEpoch());
    return QStringLiteral("https://") + s;
}

void forget(const QString &server)
{
    QString s = norm(server);
    if (s.isEmpty() || s.contains(QLatin1String("://")) || isIpAddress(s))
        return;
    QString host = hostport(s).toLower();
    bool had;
    {
        QMutexLocker guard(&schemesLock);
        loadSchemes();
        had = schemes.contains(host);
    }
    if (had)
        remember(host, QString());
}

// ---------------------------------------------------------------- 请求
static ApiError fail(const http::Failure &f)
{
    ApiError e;
    e.net = true;
    QString up = f.text.toUpper();
    if (f.kind == http::Failure::Certificate || up.contains("CERTIFICATE") || up.contains("SSL"))
        e.message = QStringLiteral("教师端的 https 证书通不过校验（多半是学校自己签的）。"
                                   "请改用 http 地址，或者换成受信任的证书");
    else if (f.kind == http::Failure::Timeout)
        e.message = QStringLiteral("教师端响应超时");
    else
        e.message = QStringLiteral("连不上教师端（%1）").arg(f.text);
    return e;
}

QByteArray request(const QString &url, const QJsonValue *body, int timeout, const QString &token,
                   const QString &method, const QString &etag, QString *etagOut)
{
    QByteArray data;
    if (body)
        data = states::pyDumps(*body).toUtf8();
    QString verb = !method.isEmpty() ? method : (body ? QStringLiteral("POST") : QStringLiteral("GET"));
    QHash<QString, QString> headers{
        {"Accept", "application/json"},
        {"Accept-Encoding", "gzip"},
        {"Connection", "keep-alive"},
        {"X-Device-Id", deviceId()}};
    if (body)
        headers.insert("Content-Type", "application/json; charset=utf-8");
    if (!token.isEmpty())
        headers.insert("Authorization", "Bearer " + token);
    if (!etag.isEmpty())
        headers.insert("If-None-Match", "\"" + etag + "\"");

    http::Response resp;
    http::Failure f;
    if (!http::request(url, verb, data, headers, timeout, resp, f)) {
        QUrl u(url);
        QString hp = u.port() > 0 ? QStringLiteral("%1:%2").arg(u.host().toLower()).arg(u.port())
                                  : u.host().toLower();
        forget(hp);
        throw fail(f);
    }
    if (resp.status == 304)
        throw NotModified();
    if (resp.status >= 400) {
        QString detail;
        QJsonDocument d = QJsonDocument::fromJson(resp.body);
        if (d.isObject()) {
            QJsonValue v = d.object().value("detail");
            if (v.isString())
                detail = v.toString();
            else if (py::truthy(v))
                detail = states::pyDumps(v);
        }
        int wait = 0;
        if (resp.status == 429)
            wait = resp.header("retry-after").trimmed().toInt();
        ApiError e;
        e.message = detail.isEmpty() ? QStringLiteral("服务器拒绝了（%1）").arg(resp.status) : detail;
        e.retryAfter = wait;
        e.status = resp.status;
        throw e;
    }
    if (etagOut) {
        QString tag = resp.header("etag");
        while (tag.startsWith('"'))
            tag.remove(0, 1);
        while (tag.endsWith('"'))
            tag.chop(1);
        *etagOut = tag;
    }
    return resp.body;
}

QJsonValue json(const QString &url, const QJsonValue *body, int timeout, const QString &token,
                const QString &method)
{
    QByteArray raw = request(url, body, timeout, token, method);
    QString text = QString::fromUtf8(raw);
    if (text.isEmpty())
        text = QStringLiteral("{}");
    // Qt5 的 QJsonDocument 不认顶层的标量，套一层数组再取出来
    QJsonParseError e;
    QJsonDocument d = QJsonDocument::fromJson(("[" + text + "]").toUtf8(), &e);
    if (e.error || !d.isArray() || d.array().size() != 1) {
        ApiError err;
        err.message = QStringLiteral("教师端返回的内容看不懂，地址是不是填成别的网站了？");
        throw err;
    }
    return d.array().at(0);
}

static QString enc(const QString &s, const QByteArray &safe = "/")
{
    return QString::fromLatin1(QUrl::toPercentEncoding(s, safe));
}

// urllib.parse.urlencode：quote_plus（空格变 +，其余全转义）
static QString urlencode(const QList<QPair<QString, QString>> &params)
{
    QStringList out;
    for (const auto &p : params) {
        auto plus = [](const QString &s) {
            return QString::fromLatin1(QUrl::toPercentEncoding(s, " ")).replace(QLatin1Char(' '), QLatin1Char('+'));
        };
        out << plus(p.first) + QLatin1Char('=') + plus(p.second);
    }
    return out.join(QLatin1Char('&'));
}

// ---------------------------------------------------------------- 接口
bool ping(const QString &server, int timeout)
{
    if (server.isEmpty())
        return false;
    try {
        json(base(server) + "/api/desk/ping", nullptr, timeout);
        return true;
    } catch (const ApiError &) {
        return false;
    } catch (const NotModified &) {
        // Python 里 NotModified 不是 ApiError，会直接抛出去；ping 收到 304 不会发生
        return false;
    }
}

QJsonObject signin(const QString &server, const QString &no, const QString &name)
{
    QJsonValue body = QJsonObject{{"student_no", no.trimmed()}, {"name", name.trimmed()}};
    return json(base(server) + "/api/desk/signin", &body).toObject();
}

QJsonObject examLive(const QString &server, const QString &token)
{
    return json(base(server) + "/api/take/" + token + "/live", nullptr, 5).toObject();
}

QString fetchExam(const QString &server, const QString &token, const QString &saveTo)
{
    QString baseUrl = base(server);
    QString url = baseUrl + "/api/desk/exam/" + enc(token) + "?server=" + enc(baseUrl);
    QString stamp = saveTo + ".etag";
    QString old;
    if (QFileInfo::exists(saveTo)) {
        QFile f(stamp);
        if (f.open(QIODevice::ReadOnly))
            old = QString::fromUtf8(f.readAll()).trimmed();
    }
    QByteArray raw;
    QString etag;
    try {
        raw = request(url, nullptr, 120, QString(), QString(), old, &etag);
    } catch (const NotModified &) {
        return saveTo;
    }
    if (!raw.startsWith("PK")) {
        ApiError e;
        e.message = QStringLiteral("下下来的不是考试包，请让老师确认这场考试还开着");
        throw e;
    }
    QDir().mkpath(QFileInfo(saveTo).absolutePath());
    QString tmp = saveTo + ".part";
    {
        QFile f(tmp);
        if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate) || f.write(raw) != raw.size()) {
            ApiError e;
            e.net = false;
            e.message = QStringLiteral("考试包存不下来：%1").arg(tmp);
            throw e;
        }
    }
    if (!MoveFileExW(reinterpret_cast<const wchar_t *>(QDir::toNativeSeparators(tmp).utf16()),
                     reinterpret_cast<const wchar_t *>(QDir::toNativeSeparators(saveTo).utf16()),
                     MOVEFILE_REPLACE_EXISTING)) {
        ApiError e;
        e.message = QStringLiteral("考试包存不下来：%1").arg(saveTo);
        throw e;
    }
    if (!etag.isEmpty()) {
        QFile f(stamp);
        if (f.open(QIODevice::WriteOnly | QIODevice::Truncate))
            f.write(etag.toUtf8());
    }
    return saveTo;
}

SubmitResult submit(const QString &server, const QString &token, const QJsonObject &student,
                    const QJsonObject &answers, int timeout, int elapsed)
{
    if (server.isEmpty() || token.isEmpty())
        return {false, QStringLiteral("没有学生端地址，只能交到本地"), {}};
    QJsonObject body{
        {"student_name", student.contains("name") ? student.value("name") : QJsonValue("")},
        {"student_class", student.contains("cls") ? student.value("cls") : QJsonValue("")},
        {"student_no", student.contains("no") ? student.value("no") : QJsonValue("")},
        {"answers", answers}};
    if (elapsed >= 0)
        body["elapsed"] = elapsed;
    try {
        QString url = base(server) + "/api/take/" + enc(token) + "/submit";
        QJsonValue b = body;
        QJsonObject got = json(url, &b, timeout).toObject();
        QJsonValue m = got.value("message");
        return {true, py::truthy(m) ? py::str(m) : QStringLiteral("交卷成功"), got};
    } catch (const ApiError &e) {
        return {false, e.message, {}};
    } catch (const NotModified &) {
        return {false, QString(), {}};
    }
}

QJsonObject login(const QString &server, const QString &no, const QString &password)
{
    QString q = urlencode({{"student_no", no.trimmed()}, {"password", password}});
    QJsonValue empty = QJsonObject();
    return json(base(server) + "/api/student/login?" + q, &empty, TIMEOUT, QString(), "POST").toObject();
}

QJsonArray loginClasses(const QString &server)
{
    QJsonValue got = json(base(server) + "/api/student/classes");
    return got.isArray() ? got.toArray() : QJsonArray();
}

QJsonObject loginByName(const QString &server, const QString &name, const QString &password,
                        const QVariant &classId)
{
    QList<QPair<QString, QString>> params{{"name", name.trimmed()}, {"password", password}};
    if (classId.isValid() && !classId.isNull())
        params.append({"class_id", classId.toString()});
    QJsonValue empty = QJsonObject();
    return json(base(server) + "/api/student/login-by-name?" + urlencode(params), &empty, TIMEOUT,
                QString(), "POST").toObject();
}

QJsonObject me(const QString &server, const QString &token)
{
    return json(base(server) + "/api/student/me", nullptr, TIMEOUT, token).toObject();
}

QJsonObject home(const QString &server, const QString &token)
{
    return json(base(server) + "/api/student/home", nullptr, TIMEOUT, token).toObject();
}

QJsonObject changePassword(const QString &server, const QString &token, const QString &oldPwd,
                           const QString &newPwd)
{
    QJsonValue body = QJsonObject{{"old_password", oldPwd}, {"new_password", newPwd}};
    return json(base(server) + "/api/student/password", &body, TIMEOUT, token).toObject();
}

QJsonArray myExams(const QString &server, const QString &token)
{
    QJsonValue got = json(base(server) + "/api/student/exams", nullptr, TIMEOUT, token);
    return got.isArray() ? got.toArray() : QJsonArray();
}

QJsonObject review(const QString &server, const QString &token, const QString &examId)
{
    return json(base(server) + "/api/student/exams/" + examId + "/review", nullptr, TIMEOUT, token).toObject();
}

QJsonObject siteConfig(const QString &server)
{
    return json(base(server) + "/api/config", nullptr, PING_TIMEOUT * 2).toObject();
}

QByteArray fetchBytes(const QString &server, const QString &path)
{
    if (path.startsWith("http://") || path.startsWith("https://"))
        return request(path, nullptr, TIMEOUT);
    return request(base(server) + (path.startsWith('/') ? path : "/" + path), nullptr, TIMEOUT);
}

QJsonObject typingConfig(const QString &server)
{
    return json(base(server) + "/api/typing/config").toObject();
}

QJsonObject typingStart(const QString &server, const QString &module, const QString &difficulty,
                        const QJsonObject &student, const QString &token)
{
    QJsonValue cls = py::orElse(student.value("cls"), student.value("student_class"));
    QJsonValue body = QJsonObject{
        {"module", module}, {"difficulty", difficulty}, {"time_limit", 0},
        {"student_name", student.contains("name") ? student.value("name") : QJsonValue("")},
        {"student_class", py::truthy(cls) ? cls : QJsonValue("")}};
    return json(base(server) + "/api/typing/sessions", &body, TIMEOUT, token).toObject();
}

QString typingProgress(const QString &server, const QString &sessionId, const QString &answer,
                       const QString &token)
{
    try {
        QJsonValue body = QJsonObject{{"session_id", sessionId}, {"answer", answer}};
        json(base(server) + "/api/typing/sessions/progress", &body, 5, token);
    } catch (const ApiError &e) {
        if (e.status >= 400 && e.status < 500 && e.status != 429)
            return e.message;
    } catch (const NotModified &) {
    }
    return QString();
}

QJsonObject typingSubmit(const QString &server, const QString &sessionId, const QString &answer,
                         const QString &token)
{
    QJsonValue body = QJsonObject{{"session_id", sessionId}, {"answer", answer}};
    return json(base(server) + "/api/typing/records", &body, TIMEOUT, token).toObject();
}

// ---------------------------------------------------------------- 签到
QString lanIp(const QString &server)
{
    static QMutex lock;
    static QHash<QString, QString> cache;
    QString s = norm(server);
    {
        QMutexLocker guard(&lock);
        if (cache.contains(s))
            return cache.value(s);
    }
    QUrl u(s.contains("://") ? s : "http://" + s);
    QString host = u.host();
    QString ip;
    WSADATA wsa;
    if (!host.isEmpty() && WSAStartup(MAKEWORD(2, 2), &wsa) == 0) {
        addrinfo hints = {}, *res = nullptr;
        hints.ai_family = AF_INET;
        hints.ai_socktype = SOCK_DGRAM;
        if (getaddrinfo(host.toUtf8().constData(), "9", &hints, &res) == 0 && res) {
            SOCKET sock = socket(AF_INET, SOCK_DGRAM, 0);
            if (sock != INVALID_SOCKET) {
                if (::connect(sock, res->ai_addr, int(res->ai_addrlen)) == 0) {
                    sockaddr_in me = {};
                    int len = sizeof(me);
                    if (getsockname(sock, reinterpret_cast<sockaddr *>(&me), &len) == 0) {
                        char buf[64] = {};
                        inet_ntop(AF_INET, &me.sin_addr, buf, sizeof(buf));
                        ip = QString::fromLatin1(buf);
                    }
                }
                closesocket(sock);
            }
            freeaddrinfo(res);
        }
        WSACleanup();
    }
    if (ip.startsWith("127.") || ip.startsWith("0."))
        ip.clear();
    QMutexLocker guard(&lock);
    cache.insert(s, ip);
    return ip;
}

QJsonObject checkinStatus(const QString &server, const QString &token)
{
    QString q = urlencode({{"host", hostName()}, {"lan_ip", lanIp(server)}});
    return json(base(server) + "/api/student/checkin?" + q, nullptr, 8, token).toObject();
}

QJsonObject checkinSign(const QString &server, const QString &token, int checkinId, const QString &seat)
{
    QJsonValue body = QJsonObject{{"checkin_id", checkinId}, {"seat", seat},
                                  {"host", hostName()}, {"lan_ip", lanIp(server)}};
    return json(base(server) + "/api/student/checkin", &body, TIMEOUT, token).toObject();
}

QJsonObject seatBind(const QString &server, const QString &token, const QString &seat)
{
    QJsonValue body = QJsonObject{{"seat", seat}, {"host", hostName()}, {"lan_ip", lanIp(server)}};
    return json(base(server) + "/api/student/seat-bind", &body, TIMEOUT, token).toObject();
}

} // namespace api
