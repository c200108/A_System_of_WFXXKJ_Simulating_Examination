#include "core/http.h"

#include <QMutex>
#include <QUrl>

#include <QtZlib/zlib.h>

#include <windows.h>
#include <winhttp.h>

namespace http {

namespace {

HINTERNET session()
{
    static QMutex lock;
    static HINTERNET s = nullptr;
    QMutexLocker guard(&lock);
    if (!s) {
        s = WinHttpOpen(L"wfxxkj-exam-client", WINHTTP_ACCESS_TYPE_NO_PROXY,
                        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (s) {
            // Win7 默认只开 TLS 1.0；装了 KB3140245 的能开到 1.2，没装的这一句会失败，忽略
            DWORD protos = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_1
                         | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;
            if (!WinHttpSetOption(s, WINHTTP_OPTION_SECURE_PROTOCOLS, &protos, sizeof(protos))) {
                protos = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1;
                WinHttpSetOption(s, WINHTTP_OPTION_SECURE_PROTOCOLS, &protos, sizeof(protos));
            }
        }
    }
    return s;
}

QString systemText(DWORD code)
{
    wchar_t *msg = nullptr;
    HMODULE mod = GetModuleHandleW(L"winhttp.dll");
    DWORD n = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_HMODULE
                                 | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
                             mod, code, 0, reinterpret_cast<LPWSTR>(&msg), 0, nullptr);
    QString text;
    if (n && msg)
        text = QString::fromWCharArray(msg, int(n)).trimmed();
    if (msg)
        LocalFree(msg);
    if (text.isEmpty())
        text = QStringLiteral("错误 %1").arg(code);
    return QStringLiteral("[WinError %1] %2").arg(code).arg(text);
}

Failure failureOf(DWORD code)
{
    Failure f;
    f.text = systemText(code);
    if (code == ERROR_WINHTTP_TIMEOUT)
        f.kind = Failure::Timeout;
    else if (code == ERROR_WINHTTP_SECURE_FAILURE || code == ERROR_WINHTTP_SECURE_CERT_CN_INVALID
             || code == ERROR_WINHTTP_SECURE_CERT_DATE_INVALID || code == ERROR_WINHTTP_SECURE_INVALID_CA
             || code == ERROR_WINHTTP_SECURE_CERT_REV_FAILED || code == ERROR_WINHTTP_SECURE_CHANNEL_ERROR
             || code == ERROR_WINHTTP_SECURE_INVALID_CERT || code == ERROR_WINHTTP_SECURE_CERT_REVOKED
             || code == ERROR_WINHTTP_SECURE_CERT_WRONG_USAGE)
        f.kind = Failure::Certificate;
    return f;
}

struct Handle {
    HINTERNET h = nullptr;
    ~Handle() { if (h) WinHttpCloseHandle(h); }
};

// 一次尝试。返回 0 = 成功，否则是 WinHTTP 的错误码
DWORD once(const QUrl &url, const QString &method, const QByteArray &body,
           const QHash<QString, QString> &headers, int timeoutSec, bool keepAlive, Response &out)
{
    HINTERNET s = session();
    if (!s)
        return GetLastError();
    bool secure = url.scheme().toLower() == QLatin1String("https");
    int port = url.port(secure ? 443 : 80);
    Handle conn;
    conn.h = WinHttpConnect(s, reinterpret_cast<const wchar_t *>(url.host().utf16()), INTERNET_PORT(port), 0);
    if (!conn.h)
        return GetLastError();
    QString path = url.path(QUrl::FullyEncoded);
    if (path.isEmpty())
        path = QStringLiteral("/");
    if (url.hasQuery())
        path += QLatin1Char('?') + url.query(QUrl::FullyEncoded);
    Handle req;
    req.h = WinHttpOpenRequest(conn.h, reinterpret_cast<const wchar_t *>(method.utf16()),
                               reinterpret_cast<const wchar_t *>(path.utf16()), nullptr,
                               WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
                               secure ? WINHTTP_FLAG_SECURE : 0);
    if (!req.h)
        return GetLastError();
    int ms = timeoutSec * 1000;
    WinHttpSetTimeouts(req.h, ms, ms, ms, ms);
    DWORD redirect = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    WinHttpSetOption(req.h, WINHTTP_OPTION_REDIRECT_POLICY, &redirect, sizeof(redirect));
    if (!keepAlive) {
        DWORD off = WINHTTP_DISABLE_KEEP_ALIVE;
        WinHttpSetOption(req.h, WINHTTP_OPTION_DISABLE_FEATURE, &off, sizeof(off));
    }
    QString head;
    for (auto it = headers.begin(); it != headers.end(); ++it)
        head += it.key() + QStringLiteral(": ") + it.value() + QStringLiteral("\r\n");
    BOOL ok = WinHttpSendRequest(req.h, reinterpret_cast<const wchar_t *>(head.utf16()), DWORD(-1L),
                                 body.isEmpty() ? WINHTTP_NO_REQUEST_DATA : const_cast<char *>(body.constData()),
                                 DWORD(body.size()), DWORD(body.size()), 0);
    if (!ok || !WinHttpReceiveResponse(req.h, nullptr))
        return GetLastError();

    DWORD status = 0, size = sizeof(status);
    WinHttpQueryHeaders(req.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &size, WINHTTP_NO_HEADER_INDEX);
    out.status = int(status);

    DWORD len = 0;
    WinHttpQueryHeaders(req.h, WINHTTP_QUERY_RAW_HEADERS_CRLF, WINHTTP_HEADER_NAME_BY_INDEX,
                        nullptr, &len, WINHTTP_NO_HEADER_INDEX);
    if (len) {
        QVector<wchar_t> buf(int(len / sizeof(wchar_t)) + 1);
        if (WinHttpQueryHeaders(req.h, WINHTTP_QUERY_RAW_HEADERS_CRLF, WINHTTP_HEADER_NAME_BY_INDEX,
                                buf.data(), &len, WINHTTP_NO_HEADER_INDEX)) {
            const QStringList lines = QString::fromWCharArray(buf.data(), int(len / sizeof(wchar_t)))
                                          .split(QStringLiteral("\r\n"));
            for (int i = 1; i < lines.size(); ++i) {
                int c = lines[i].indexOf(QLatin1Char(':'));
                if (c > 0) {
                    QString k = lines[i].left(c).trimmed().toLower();
                    // 同名头只留第一个（http.client 的 headers.get 也是取第一个）
                    if (!out.headers.contains(k))
                        out.headers.insert(k, lines[i].mid(c + 1).trimmed());
                }
            }
        }
    }

    QByteArray data;
    for (;;) {
        DWORD avail = 0;
        if (!WinHttpQueryDataAvailable(req.h, &avail))
            return GetLastError();
        if (!avail)
            break;
        int old = data.size();
        data.resize(old + int(avail));
        DWORD read = 0;
        if (!WinHttpReadData(req.h, data.data() + old, avail, &read))
            return GetLastError();
        data.resize(old + int(read));
        if (!read)
            break;
    }
    out.body = data;
    return 0;
}

} // namespace

bool gunzip(const QByteArray &in, QByteArray &out)
{
    z_stream zs = {};
    if (inflateInit2(&zs, 16 + MAX_WBITS) != Z_OK)
        return false;
    out.clear();
    zs.next_in = reinterpret_cast<Bytef *>(const_cast<char *>(in.constData()));
    zs.avail_in = uInt(in.size());
    char buf[65536];
    int ret;
    do {
        zs.next_out = reinterpret_cast<Bytef *>(buf);
        zs.avail_out = sizeof(buf);
        ret = inflate(&zs, Z_NO_FLUSH);
        if (ret != Z_OK && ret != Z_STREAM_END) {
            inflateEnd(&zs);
            return false;
        }
        out.append(buf, int(sizeof(buf) - zs.avail_out));
        // 多段 gzip 拼在一起的（gzip.decompress 认），接着解下一段
        if (ret == Z_STREAM_END && zs.avail_in > 0)
            inflateReset(&zs);
        else if (ret == Z_STREAM_END)
            break;
    } while (zs.avail_in > 0 || ret == Z_OK);
    inflateEnd(&zs);
    return ret == Z_STREAM_END;
}

bool request(const QString &urlText, const QString &method, const QByteArray &body,
             const QHash<QString, QString> &headers, int timeoutSec, Response &out, Failure &fail)
{
    QUrl url(urlText, QUrl::StrictMode);
    if (!url.isValid() || url.host().isEmpty()) {
        fail = Failure{Failure::Other, QStringLiteral("地址不对：%1").arg(urlText)};
        return false;
    }
    bool get = method == QLatin1String("GET");
    for (int attempt = 1; attempt <= 2; ++attempt) {
        out = Response();
        DWORD err = once(url, method, body, headers, timeoutSec, get, out);
        if (!err) {
            if (out.header("content-encoding").toLower() == QLatin1String("gzip")) {
                QByteArray plain;
                if (!gunzip(out.body, plain)) {
                    fail = Failure{Failure::Other, QStringLiteral("压缩的响应解不开")};
                    return false;
                }
                out.body = plain;
            }
            return true;
        }
        // 池子里的旧连接被服务器悄悄关掉了：GET 换条新连接再来一次。POST 绝不重发
        if (get && attempt == 1
            && (err == ERROR_WINHTTP_CONNECTION_ERROR || err == ERROR_WINHTTP_INVALID_SERVER_RESPONSE))
            continue;
        fail = failureOf(err);
        return false;
    }
    return false;
}

} // namespace http
