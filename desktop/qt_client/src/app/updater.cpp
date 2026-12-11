#include "app/updater.h"

#include "core/address.h"
#include "core/slot.h"
#include "ui/common.h"

#include "build_info.h"

#include <QApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QProcess>
#include <QPushButton>
#include <QRegularExpression>
#include <QTimer>
#include <QUrl>

#include <atomic>
#include <memory>
#include <mutex>

#include <windows.h>
#include <winhttp.h>

namespace updater {

static const int INTERVAL = 60;
static const int QUERY_BUDGET = 5;
static const int DOWNLOAD_TIMEOUT = 30;
static const int MAX_MOVES = 2;
static const char *SLOW = "规定时间内没有拿到更新信息，请检查这台电脑能不能上网";

struct UpdateError {
    QString text;
    bool notWritable = false;
};

// ---------------------------------------------------------------- 烤进去的
QString currentVersion() { return QString::fromUtf8(CLIENT_VERSION); }

static QString expandSource(const QString &raw)
{
    QString s = raw.trimmed();
    if (QRegularExpression(QStringLiteral("^[\\w.-]+/[\\w.-]+$")).match(s).hasMatch())
        return QStringLiteral("https://api.github.com/repos/%1/releases?per_page=20").arg(s);
    return s;
}

QStringList sources()
{
    QStringList out;
    for (const QString &s : QString::fromUtf8(UPDATE_URL_TEXT).split(QRegularExpression(QStringLiteral("\\s+")),
                                                                      Qt::SkipEmptyParts))
        out << expandSource(s);
    return out;
}

QString source() { return sources().join(QStringLiteral(" → ")); }

QString channel() { return QString::fromUtf8(CHANNEL_TEXT).toLower() == QLatin1String("lan") ? "lan" : "online"; }

// 安装包变体：x64 / x86 / namelogin-x64 / namelogin-x86（和发布文件名的尾巴一样）。
// 32 位的 exe 只认 32 位的安装包，反过来也一样
QString variant(bool nameLogin)
{
    QString bits = sizeof(void *) == 4 ? QStringLiteral("x86") : QStringLiteral("x64");
    return nameLogin ? QStringLiteral("namelogin-") + bits : bits;
}

static QList<int> versionTuple(const QString &text)
{
    QList<int> out;
    auto m = QRegularExpression(QStringLiteral("\\d+(?:\\.\\d+)*")).match(text);
    if (m.hasMatch())
        for (const QString &x : m.captured(0).split('.'))
            out << x.toInt();
    return out;
}

bool isNewer(const QString &latest, const QString &current)
{
    QList<int> a = versionTuple(latest), b = versionTuple(current);
    if (a.isEmpty())
        return false;
    if (b.isEmpty())
        return true;
    while (a.size() < b.size())
        a << 0;
    while (b.size() < a.size())
        b << 0;
    return a > b;
}

// ---------------------------------------------------------------- 解析
static const QRegularExpression &studentTag()
{
    static const QRegularExpression re(QStringLiteral("^v\\d+(?:\\.\\d+)*$"));
    return re;
}

static QJsonObject pickRelease(const QJsonArray &items, QString *err)
{
    QJsonObject best;
    QList<int> bestV;
    for (const auto &v : items) {
        QJsonObject r = v.toObject();
        if (r.isEmpty() || r.value("draft").toBool() || r.value("prerelease").toBool())
            continue;
        QString tag = r.value("tag_name").toString();
        if (!studentTag().match(tag).hasMatch())
            continue;
        QList<int> ver = versionTuple(tag);
        if (ver > bestV) {
            best = r;
            bestV = ver;
        }
    }
    if (best.isEmpty())
        *err = QStringLiteral("更新源上还没有发布任何版本");
    return best;
}

Release parse(const QByteArray &json, const QString &baseUrl, const QString &chan, QString *err)
{
    Release rel;
    err->clear();
    QJsonParseError pe{};
    QJsonDocument doc = QJsonDocument::fromJson(json, &pe);
    if (pe.error != QJsonParseError::NoError) {
        *err = QStringLiteral("更新源返回的内容看不懂");
        return rel;
    }
    QJsonObject data;
    if (doc.isArray()) {
        data = pickRelease(doc.array(), err);
        if (!err->isEmpty())
            return rel;
    } else if (doc.isObject()) {
        data = doc.object();
    } else {
        *err = QStringLiteral("更新源返回的内容看不懂");
        return rel;
    }
    if (data.contains("tag_name")) {
        QString tag = data.value("tag_name").toString();
        if (!studentTag().match(tag).hasMatch()) {
            *err = QStringLiteral("更新源上最新的发布不是学生端的版本");
            return rel;
        }
        bool lan = chan == QLatin1String("lan");
        // StudentClient-4.20.0-x64.exe / StudentClient-4.20.0-NameLogin-x86.exe /
        // StudentClient-lan-4.20.0-x64.exe（机房版）
        static const QRegularExpression re(
            QStringLiteral("^studentclient-(lan-)?[\\d.]+-(namelogin-)?(x64|x86)\\.exe$"));
        for (const auto &v : data.value("assets").toArray()) {
            QJsonObject a = v.toObject();
            QString name = a.value("name").toString().toLower();
            auto m = re.match(name);
            if (!m.hasMatch() || a.value("browser_download_url").toString().isEmpty())
                continue;
            if (!m.captured(1).isEmpty() != lan)
                continue;
            QString digest = a.value("digest").toString();
            Asset as;
            as.url = a.value("browser_download_url").toString();
            as.size = qint64(a.value("size").toDouble());
            as.sha256 = digest.startsWith(QLatin1String("sha256:")) ? digest.mid(7) : QString();
            rel.assets.insert(m.captured(2) + m.captured(3), as);
        }
        rel.version = tag.mid(1);
        rel.notes = data.value("body").toString();
        rel.page = data.value("html_url").toString();
        return rel;
    }
    QString version = data.value("version").toVariant().toString().trimmed();
    if (versionTuple(version).isEmpty()) {
        *err = QStringLiteral("更新源里没写版本号（version）");
        return rel;
    }
    QUrl base(baseUrl);
    QJsonObject assets = data.value("assets").toObject();
    for (auto it = assets.begin(); it != assets.end(); ++it) {
        Asset as;
        if (it.value().isString()) {
            as.url = it.value().toString();
        } else {
            QJsonObject o = it.value().toObject();
            as.url = o.value("url").toString();
            as.size = qint64(o.value("size").toDouble());
            as.sha256 = o.value("sha256").toString().toLower();
        }
        if (as.url.isEmpty())
            continue;
        as.url = base.resolved(QUrl(as.url)).toString();
        rel.assets.insert(it.key().toLower(), as);
    }
    while (version.startsWith('v') || version.startsWith('V'))
        version = version.mid(1);
    rel.version = version;
    rel.notes = data.value("notes").toString();
    QString page = data.value("page").toString();
    rel.page = page.isEmpty() ? QString() : base.resolved(QUrl(page)).toString();
    return rel;
}

// ---------------------------------------------------------------- 网络（WinHTTP，跟随跳转、走系统代理）
struct Net {
    HINTERNET s = nullptr, c = nullptr, r = nullptr;
    ~Net()
    {
        if (r)
            WinHttpCloseHandle(r);
        if (c)
            WinHttpCloseHandle(c);
        if (s)
            WinHttpCloseHandle(s);
    }
};

// 打开一个请求并拿到状态码。timeoutMs 管解析、连接、收发每一步
static bool openUrl(const QString &url, int timeoutMs, Net &n, int &status, QString &why)
{
    // 和 urllib 一样用 IE（系统）里设的代理：学校出口常常要过代理
    WINHTTP_CURRENT_USER_IE_PROXY_CONFIG ie{};
    QString proxy;
    if (WinHttpGetIEProxyConfigForCurrentUser(&ie)) {
        if (ie.lpszProxy)
            proxy = QString::fromWCharArray(ie.lpszProxy);
        for (LPWSTR p : {ie.lpszProxy, ie.lpszProxyBypass, ie.lpszAutoConfigUrl})
            if (p)
                GlobalFree(p);
    }
    std::wstring wproxy = proxy.toStdWString();
    n.s = proxy.isEmpty() ? WinHttpOpen(L"wfxxkj-exam-client", WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME,
                                        WINHTTP_NO_PROXY_BYPASS, 0)
                          : WinHttpOpen(L"wfxxkj-exam-client", WINHTTP_ACCESS_TYPE_NAMED_PROXY, wproxy.c_str(),
                                        L"<local>", 0);
    if (!n.s) {
        why = QStringLiteral("连不上更新源，请检查这台电脑能不能上网");
        return false;
    }
    DWORD protos = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1 | 0x00000200 /*TLS1.1*/ | 0x00000800 /*TLS1.2*/;
    if (!WinHttpSetOption(n.s, WINHTTP_OPTION_SECURE_PROTOCOLS, &protos, sizeof(protos))) {
        protos = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1;
        WinHttpSetOption(n.s, WINHTTP_OPTION_SECURE_PROTOCOLS, &protos, sizeof(protos));
    }
    WinHttpSetTimeouts(n.s, timeoutMs, timeoutMs, timeoutMs, timeoutMs);
    QUrl u(url);
    bool https = u.scheme() == QLatin1String("https");
    std::wstring host = u.host().toStdWString();
    INTERNET_PORT port = INTERNET_PORT(u.port(https ? 443 : 80));
    n.c = WinHttpConnect(n.s, host.c_str(), port, 0);
    QString pathq = u.path(QUrl::FullyEncoded);
    if (pathq.isEmpty())
        pathq = "/";
    if (u.hasQuery())
        pathq += "?" + u.query(QUrl::FullyEncoded);
    std::wstring wpath = pathq.toStdWString();
    if (n.c)
        n.r = WinHttpOpenRequest(n.c, L"GET", wpath.c_str(), nullptr, WINHTTP_NO_REFERER,
                                 WINHTTP_DEFAULT_ACCEPT_TYPES, https ? WINHTTP_FLAG_SECURE : 0);
    if (!n.r) {
        why = QStringLiteral("连不上更新源，请检查这台电脑能不能上网");
        return false;
    }
    const wchar_t *hdr = L"Accept: application/vnd.github+json, application/json\r\n";
    BOOL ok = WinHttpSendRequest(n.r, hdr, DWORD(-1L), WINHTTP_NO_REQUEST_DATA, 0, 0, 0)
           && WinHttpReceiveResponse(n.r, nullptr);
    if (!ok) {
        DWORD e = GetLastError();
        why = e == ERROR_WINHTTP_TIMEOUT ? QString::fromUtf8(SLOW)
                                         : QStringLiteral("连不上更新源，请检查这台电脑能不能上网");
        return false;
    }
    DWORD code = 0, size = sizeof(code);
    WinHttpQueryHeaders(n.r, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                        &code, &size, WINHTTP_NO_HEADER_INDEX);
    status = int(code);
    return true;
}

static QByteArray fetchJson(const QString &url, qint64 deadlineMs, const QElapsedTimer &clock, UpdateError &err)
{
    qint64 left = deadlineMs - clock.elapsed();
    if (left <= 50) {
        err.text = QString::fromUtf8(SLOW);
        return {};
    }
    Net n;
    int status = 0;
    QString why;
    if (!openUrl(url, int(left), n, status, why)) {
        err.text = why;
        return {};
    }
    if (status == 404) {
        err.text = QStringLiteral("更新源上还没有发布任何版本");
        return {};
    }
    if (status == 403 || status == 429) {
        err.text = QStringLiteral("更新源暂时不让查（同一个网络查得太频繁），过一会儿再试");
        return {};
    }
    if (status >= 400) {
        err.text = QStringLiteral("更新源出错了（HTTP %1）").arg(status);
        return {};
    }
    QByteArray body;
    for (;;) {
        DWORD avail = 0;
        if (!WinHttpQueryDataAvailable(n.r, &avail)) {
            err.text = QString::fromUtf8(SLOW);
            return {};
        }
        if (!avail)
            break;
        QByteArray chunk(int(avail), Qt::Uninitialized);
        DWORD got = 0;
        if (!WinHttpReadData(n.r, chunk.data(), avail, &got)) {
            err.text = QString::fromUtf8(SLOW);
            return {};
        }
        body.append(chunk.constData(), int(got));
    }
    return body;
}

static Release checkOne(const QString &url0, qint64 deadlineMs, const QElapsedTimer &clock, UpdateError &err)
{
    QString url = url0;
    QByteArray data = fetchJson(url, deadlineMs, clock, err);
    if (!err.text.isEmpty())
        return {};
    for (int i = 0; i < MAX_MOVES; ++i) {
        QJsonObject o = QJsonDocument::fromJson(data).object();
        QString moved = o.value("moved_to").toString().trimmed();
        if (moved.isEmpty())
            break;
        QString nxt = QUrl(url).resolved(QUrl(moved)).toString();
        if (nxt == url)
            break;
        UpdateError e2;
        QByteArray got = fetchJson(nxt, deadlineMs, clock, e2);
        if (!e2.text.isEmpty()) {
            if (o.contains("version") || o.contains("tag_name"))
                break;
            err = e2;
            return {};
        }
        url = nxt;
        data = got;
        if (i == MAX_MOVES - 1) {
            QJsonObject last = QJsonDocument::fromJson(data).object();
            if (last.contains("moved_to") && !last.contains("version")) {
                err.text = QStringLiteral("更新源换了好几次地址还没找到清单，请联系管理员");
                return {};
            }
        }
    }
    QString why;
    Release rel = parse(data, url, channel(), &why);
    if (!why.isEmpty()) {
        err.text = why;
        return {};
    }
    rel.source = url;
    return rel;
}

static Release check(qint64 budgetMs, UpdateError &err)
{
    QElapsedTimer clock;
    clock.start();
    QStringList urls = sources();
    if (urls.isEmpty()) {
        err.text = QStringLiteral("这个客户端打包时没有设置更新源");
        return {};
    }
    QList<UpdateError> errors;
    for (int i = 0; i < urls.size(); ++i) {
        UpdateError e;
        Release rel = checkOne(urls[i], budgetMs, clock, e);
        if (!e.text.isEmpty()) {
            errors << e;
            continue;
        }
        rel.fallbacks = urls.mid(i + 1);
        return rel;
    }
    err = errors.first();
    if (errors.size() > 1)
        err.text += QStringLiteral("（%1 个备用更新源也没查通）").arg(errors.size() - 1);
    return {};
}

// 下载到 dest，校验大小、sha256 和 MZ
static void download(const Asset &asset, const QString &dest, std::function<void(qint64, qint64)> progress,
                     UpdateError &err)
{
    QFile out(dest);
    if (!out.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        err = {QStringLiteral("程序所在的文件夹不能写，没法自动升级：%1")
                   .arg(QDir::toNativeSeparators(QFileInfo(dest).absolutePath())),
               true};
        return;
    }
    Net n;
    int status = 0;
    QString why;
    QCryptographicHash sha(QCryptographicHash::Sha256);
    qint64 got = 0;
    bool fine = openUrl(asset.url, DOWNLOAD_TIMEOUT * 1000, n, status, why) && status < 400;
    if (fine) {
        wchar_t lenBuf[32] = {};
        DWORD size = sizeof(lenBuf);
        qint64 total = asset.size;
        if (WinHttpQueryHeaders(n.r, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX, lenBuf, &size,
                                WINHTTP_NO_HEADER_INDEX))
            total = QString::fromWCharArray(lenBuf).toLongLong();
        for (;;) {
            DWORD avail = 0;
            if (!WinHttpQueryDataAvailable(n.r, &avail)) {
                fine = false;
                break;
            }
            if (!avail)
                break;
            QByteArray chunk(int(avail), Qt::Uninitialized);
            DWORD rd = 0;
            if (!WinHttpReadData(n.r, chunk.data(), avail, &rd)) {
                fine = false;
                break;
            }
            out.write(chunk.constData(), rd);
            sha.addData(chunk.constData(), int(rd));
            got += rd;
            if (progress)
                progress(got, total);
        }
    }
    out.close();
    if (!fine) {
        QFile::remove(dest);
        err.text = QStringLiteral("下载中断了，请稍后再试");
        return;
    }
    QString bad;
    if (asset.size && got != asset.size) {
        bad = QStringLiteral("大小不对（应为 %1 字节，实际 %2）").arg(asset.size).arg(got);
    } else if (!asset.sha256.isEmpty() && QString::fromLatin1(sha.result().toHex()) != asset.sha256.toLower()) {
        bad = QStringLiteral("校验码不对");
    } else {
        QFile f(dest);
        if (!f.open(QIODevice::ReadOnly) || f.read(2) != "MZ")
            bad = QStringLiteral("不是 exe 文件");
    }
    if (!bad.isEmpty()) {
        QFile::remove(dest);
        err.text = QStringLiteral("下载的文件%1，已丢弃").arg(bad);
    }
}

static void downloadAny(const Release &rel, const QString &var, const QString &dest,
                        std::function<void(qint64, qint64)> progress, UpdateError &err)
{
    QList<Asset> cands;
    if (rel.assets.contains(var))
        cands << rel.assets[var];
    UpdateError last;
    bool tried = false;
    auto attempt = [&](const Asset &a) {
        tried = true;
        UpdateError e;
        download(a, dest, progress, e);
        if (e.text.isEmpty())
            return true;
        last = e;
        return false;
    };
    for (const Asset &a : cands) {
        if (attempt(a)) {
            err = {};
            return;
        }
        if (last.notWritable) {
            err = last;
            return;
        }
    }
    for (const QString &url : rel.fallbacks) {
        QElapsedTimer clock;
        clock.start();
        UpdateError e;
        Release other = checkOne(url, QUERY_BUDGET * 1000, clock, e);
        if (!e.text.isEmpty() || versionTuple(other.version) != versionTuple(rel.version) || !other.assets.contains(var))
            continue;
        if (attempt(other.assets[var])) {
            err = {};
            return;
        }
        if (last.notWritable) {
            err = last;
            return;
        }
    }
    err = tried ? last : UpdateError{QStringLiteral("更新源里没有这一版（%1）的安装包，没法自动升级。").arg(var)};
}

// ---------------------------------------------------------------- 换上新版
static QString exePath() { return QDir::toNativeSeparators(QCoreApplication::applicationFilePath()); }

// 新版叫什么：原来的名字；旧版把地址烤在 exe 里、文件名里没写时，把地址补进文件名
static QString targetName(const QString &exe, const QString &bakedServer)
{
    QFileInfo fi(exe);
    QString host = bakedServer.trimmed();
    while (host.endsWith('/'))
        host.chop(1);
    if (host.toLower().startsWith(QLatin1String("http://")))
        host = host.mid(7);
    if (fi.completeBaseName().contains('@') || host.isEmpty() || host.contains(QLatin1String("://")) || host.contains('/'))
        return exe;
    QString base = fi.fileName();
    base.chop(fi.suffix().size() + 1);
    return QDir::toNativeSeparators(fi.absolutePath() + "/" + base + "@" + QString(host).replace(':', '_') + "." + fi.suffix());
}

static bool carrySlot(const QString &newPath, const QString &addr)
{
    QFile f(newPath);
    if (!f.open(QIODevice::ReadOnly))
        return false;
    QByteArray data = f.readAll();
    f.close();
    QString why;
    QByteArray out = slot::write(data, addr, &why);
    if (out.isEmpty())
        return false;
    if (!f.open(QIODevice::WriteOnly | QIODevice::Truncate))
        return false;
    return f.write(out) == out.size();
}

static QString swapIn(const QString &newPath, const QString &exe, const QString &final)
{
    QString old = exe + ".old";
    QFile::remove(old);
    if (!MoveFileExW(reinterpret_cast<LPCWSTR>(exe.utf16()), reinterpret_cast<LPCWSTR>(old.utf16()), 0))
        return QStringLiteral("[WinError %1] 改不了旧版的名字").arg(GetLastError());
    if (!MoveFileExW(reinterpret_cast<LPCWSTR>(newPath.utf16()), reinterpret_cast<LPCWSTR>(final.utf16()),
                     MOVEFILE_REPLACE_EXISTING)) {
        DWORD e = GetLastError();
        MoveFileExW(reinterpret_cast<LPCWSTR>(old.utf16()), reinterpret_cast<LPCWSTR>(exe.utf16()), 0);
        return QStringLiteral("[WinError %1] 新版放不进去").arg(e);
    }
    QProcess::startDetached(final, {}, QFileInfo(final).absolutePath());
    return {};
}

void cleanupOld()
{
    QFileInfo me(exePath());
    QString stem = me.completeBaseName().section('@', 0, 0);
    for (const QFileInfo &p : QDir(me.absolutePath()).entryInfoList({QStringLiteral("*.exe.old")}, QDir::Files)) {
        if (p.fileName() == me.fileName() + ".old" || p.fileName().startsWith(stem))
            QFile::remove(p.absoluteFilePath());
    }
}

// ---------------------------------------------------------------- 界面
static qint64 g_last = -1;
static QElapsedTimer &clock()
{
    static QElapsedTimer c;
    if (!c.isValid())
        c.start();
    return c;
}

static int waitLeft()
{
    if (g_last < 0)
        return 0;
    qint64 left = INTERVAL * 1000 - (clock().elapsed() - g_last);
    return left <= 0 ? 0 : int((left + 999) / 1000);
}

void coolDown(QPushButton *btn)
{
    QPointer<QPushButton> b(btn);
    int left = waitLeft();
    if (!b)
        return;
    if (left) {
        b->setEnabled(false);
        b->setText(QStringLiteral("检查更新（%1 秒后可再查）").arg(left));
        QTimer::singleShot(1000, b, [b]() { coolDown(b); });
    } else {
        b->setEnabled(true);
        b->setText(QStringLiteral("检查更新"));
    }
}

static void doUpdate(QWidget *page, QPushButton *btn, const Release &rel, const QString &var);

void checkFromLogin(QWidget *page, QPushButton *btn)
{
    if (waitLeft()) {
        coolDown(btn);
        return;
    }
    g_last = clock().elapsed();
    btn->setEnabled(false);
    btn->setText(QStringLiteral("正在检查更新…"));
    QPointer<QPushButton> b(btn);
    // 整次 5 秒封顶：WinHTTP 的超时按剩下的时间给，DNS 解析也算在里面；
    // 万一还是卡住，界面这边到点就当没查到（后台那个线程自己慢慢结束）
    struct Box {
        std::mutex m;
        bool done = false;
        Release rel;
        UpdateError err;
    };
    auto box = std::make_shared<Box>();
    std::thread([box]() {
        UpdateError e;
        Release r = check(QUERY_BUDGET * 1000, e);
        std::lock_guard<std::mutex> g(box->m);
        box->rel = r;
        box->err = e;
        box->done = true;
    }).detach();
    auto waited = std::make_shared<int>(0);
    auto *timer = new QTimer(page);
    QObject::connect(timer, &QTimer::timeout, page, [=]() {
        *waited += 100;
        bool done;
        Release rel;
        UpdateError err;
        {
            std::lock_guard<std::mutex> g(box->m);
            done = box->done;
            rel = box->rel;
            err = box->err;
        }
        if (!done && *waited < QUERY_BUDGET * 1000 + 300)
            return;
        timer->stop();
        timer->deleteLater();
        if (b)
            coolDown(b);
        if (!done)
            err.text = QStringLiteral("%1 秒内没有拿到更新信息，请检查这台电脑能不能上网").arg(QUERY_BUDGET);
        if (!err.text.isEmpty()) {
            ui::warn(page, QStringLiteral("检查更新"), QStringLiteral("无法获取更新。\n\n%1").arg(err.text));
            return;
        }
        QString cur = currentVersion();
        if (!isNewer(rel.version, cur)) {
            ui::info(page, QStringLiteral("检查更新"),
                     QStringLiteral("已经是最新版本（%1）。").arg(cur.isEmpty() ? rel.version : cur));
            return;
        }
        QString notes = rel.notes.trimmed();
        if (notes.size() > 600)
            notes = notes.left(600) + QStringLiteral("…");
        QString head = QStringLiteral("发现新版本 %1").arg(rel.version)
                     + (cur.isEmpty() ? QString() : QStringLiteral("（当前 %1）").arg(cur));
        QString var = variant(address::bakedNameLogin());
        if (!rel.assets.contains(var) && rel.fallbacks.isEmpty()) {
            QString where = rel.page.isEmpty() ? QString() : QStringLiteral("\n\n请到这里下载：%1").arg(rel.page);
            ui::info(page, QStringLiteral("检查更新"),
                     QStringLiteral("%1\n\n%2\n\n更新源里没有这一版（%3）的安装包，没法自动升级。%4")
                         .arg(head, notes, var, where)
                         .trimmed());
            return;
        }
        if (!ui::ask(page, QStringLiteral("检查更新"),
                     QStringLiteral("%1\n\n%2\n\n现在升级吗？（下载完自动重启，文件名不变）").arg(head, notes),
                     QStringLiteral("升级"), QStringLiteral("以后再说")))
            return;
        if (b)
            doUpdate(page, b, rel, var);
    });
    timer->start(100);
}

static void doUpdate(QWidget *page, QPushButton *btn, const Release &rel, const QString &var)
{
    QString exe = exePath();
    QString dest = exe + ".download";
    auto got = std::make_shared<std::atomic<qint64>>(0);
    auto total = std::make_shared<std::atomic<qint64>>(rel.assets.value(var).size);
    QPointer<QPushButton> b(btn);
    auto *timer = new QTimer(btn);
    QObject::connect(timer, &QTimer::timeout, btn, [b, got, total]() {
        if (!b)
            return;
        qint64 t = *total;
        b->setEnabled(false);
        b->setText(t ? QStringLiteral("正在下载新版 %1%…").arg(*got * 100 / t) : QStringLiteral("正在下载新版…"));
    });
    timer->start(300);
    struct Out {
        UpdateError err;
    };
    ui::run<QString>(
        page,
        [rel, var, dest, got, total]() {
            UpdateError e;
            downloadAny(rel, var, dest, [got, total](qint64 g, qint64 t) {
                *got = g;
                if (t)
                    *total = t;
            }, e);
            return e.text;
        },
        [page, b, timer, dest, exe, rel](QString why, ui::Why) {
            timer->stop();
            timer->deleteLater();
            if (b)
                coolDown(b);
            if (!why.isEmpty()) {
                ui::warn(page, QStringLiteral("检查更新"), why);
                return;
            }
            // 新版要接着连原来那台教师端：网站写进 exe 的地址，原样写进新版的地址槽；
            // 新版没有槽就退回把地址补进文件名
            QString site = address::slotServer();
            QString final = targetName(exe, site.isEmpty() ? address::bakedServer() : QString());
            if (!site.isEmpty() && !carrySlot(dest, site))
                final = targetName(exe, site);
            QString err = swapIn(dest, exe, final);
            if (!err.isEmpty()) {
                ui::warn(page, QStringLiteral("检查更新"), QStringLiteral("新版下载好了，但换不上去：%1").arg(err));
                return;
            }
            ui::info(page, QStringLiteral("检查更新"), QStringLiteral("已升级到 %1，马上用新版重新打开。").arg(rel.version));
            qApp->exit(0);
        });
}

} // namespace updater
