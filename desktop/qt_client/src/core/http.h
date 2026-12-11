#pragma once
// HTTP 走 Windows 自带的 WinHTTP：静态 Qt 没编 SSL，而 WinHTTP 在 Win7 上就有，
// https 证书校验也交给系统做。只做 api.py 用得到的那一点：
//
//   · GET 复用连接（WinHTTP 自己有连接池），池里的旧连接被服务器关掉时重发一次；
//   · POST 一律用新连接、绝不重发（交卷那一下重发就成了交两次卷）；
//   · 不跟随重定向（http.client 也不跟）；
//   · 主动要 gzip，自己解。

#include <QByteArray>
#include <QHash>
#include <QString>

namespace http {

struct Response {
    int status = 0;
    QByteArray body;                       // 已经解过 gzip
    QHash<QString, QString> headers;       // 键一律小写
    QString header(const QString &name) const { return headers.value(name.toLower()); }
};

struct Failure {
    enum Kind { Other, Timeout, Certificate } kind = Other;
    QString text;                          // 系统给的那句原因
};

// 发一个请求。连不上（断网、超时、证书不过）返回 false 并填 fail
bool request(const QString &url, const QString &method, const QByteArray &body,
             const QHash<QString, QString> &headers, int timeoutSec,
             Response &out, Failure &fail);

// 把 gzip 数据解开；坏了返回 false
bool gunzip(const QByteArray &in, QByteArray &out);

} // namespace http
