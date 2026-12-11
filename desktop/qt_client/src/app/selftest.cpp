#include "app/selftest.h"

#include "core/address.h"
#include "core/api.h"
#include "core/pathutil.h"
#include "core/snapshot.h"
#include "core/store.h"
#include "core/textio.h"
#include "core/zipio.h"

#include <QDir>
#include <QFile>
#include <QFontDatabase>
#include <QJsonObject>
#include <QTemporaryDir>
#include <QWidget>

#include "ui/theme.h"

#include <windows.h>

namespace selftest {

static QString orNone(const QString &s) { return s.isEmpty() ? QStringLiteral("无") : s; }

Result run(const QString &server, bool nameLogin)
{
    Result r;
    QStringList &lines = r.lines;

    // ① 真建一次窗口再关掉：平台插件没链进来的话，这里就过不去
    {
        QWidget w;
        w.setAttribute(Qt::WA_DontShowOnScreen);
        w.show();
        w.close();
    }
    lines << QStringLiteral("√ 能建窗口");

    // ② 字体：思源黑体子集嵌在 exe 里
    if (theme::family().contains(QLatin1String("SourceHanSans")))
        lines << QStringLiteral("√ 思源黑体已载入（%1）").arg(theme::family());
    else
        lines << QStringLiteral("※ 没载入嵌入的思源黑体，界面会用 %1").arg(theme::family());

    // ③ 真发一次 HTTP：要的是"能走到连不上"
    api::ping(QStringLiteral("http://127.0.0.1:9"));
    lines << QStringLiteral("√ 网络那条路走得通");

    // ④ 拍一次真快照 + 写一次 zip
    QTemporaryDir tmp;
    QString box = pathutil::join(tmp.path(), QStringLiteral("考场"));
    QDir().mkpath(pathutil::join(box, QStringLiteral("子目录")));
    {
        QFile f(pathutil::join(box, QStringLiteral("子目录/a.txt")));
        f.open(QIODevice::WriteOnly);
        f.write(textio::encodeGbk(QStringLiteral("测试")));
    }
    QJsonObject shot = snapshot::take(box);
    QJsonObject fs = shot.value("fs").toObject();
    if (fs.isEmpty() || !fs.contains(QStringLiteral("子目录/a.txt"))
        || fs.value(QStringLiteral("子目录/a.txt")).toObject().value("content").toString() != QStringLiteral("测试")) {
        lines << QStringLiteral("") << QStringLiteral("自检失败：快照没看见文件，或者 GBK 文本读错了");
        r.code = 1;
        return r;
    }
    lines << QStringLiteral("√ 快照能拍（%1 个对象）").arg(shot.value("meta").toObject().value("count").toInt());
    if (!zipio::write(pathutil::join(tmp.path(), "t.zip"), {{"a.json", "{}"}})
        || zipio::Reader(pathutil::join(tmp.path(), "t.zip")).read("a.json") != "{}") {
        lines << QStringLiteral("") << QStringLiteral("自检失败：压缩包写不了或读不回来");
        r.code = 1;
        return r;
    }
    lines << QStringLiteral("√ 能写压缩包");

    // ⑤ 图标资源
    lines << (LoadIconW(GetModuleHandleW(nullptr), L"IDI_ICON1") ? QStringLiteral("√ 窗口图标带上了")
                                                                 : QStringLiteral("※ 没找到窗口图标"));

    // ⑥ 这台机器会连哪儿：四个来源都写出来，谁盖住谁一目了然
    QString picked = server.isEmpty() ? address::defaultServer() : server;
    lines << QString();
    lines << QStringLiteral("学生端地址：%1").arg(picked.isEmpty() ? QStringLiteral("没有（学生要自己输）") : api::norm(picked));
    lines << QStringLiteral("    文件名 %1　｜　网站写入 %2　｜　本机记录 %3　｜　打包内置 %4")
                 .arg(orNone(address::serverFromName()), orNone(address::slotServer()),
                      orNone(store::rememberedServer()), orNone(address::bakedServer()));
    lines << QStringLiteral("登录方式：") + (nameLogin ? QStringLiteral("姓名 + 密码（初始 123456）")
                                                      : QStringLiteral("学号 + 密码（初始 123456）"));
    lines << QStringLiteral("版本：%1（C++ Qt 版 · %3）　打包时间：%2")
                 .arg(address::clientVersion(), address::buildStamp(),
                      sizeof(void *) == 8 ? QStringLiteral("64 位") : QStringLiteral("32 位"));
    lines << QString() << QStringLiteral("自检通过");

    // ⑦ 给了地址就真去连一次。连不上不算自检失败
    if (!server.isEmpty()) {
        QString line = api::ping(server)
            ? QStringLiteral("√ 连得上教师端 %1").arg(api::norm(server))
            : QStringLiteral("× 连不上教师端 %1（地址写错了？教师机没开？防火墙？）").arg(api::norm(server));
        lines.insert(lines.size() - 2, line);
    }
    return r;
}

int writeReport(const QString &path, const Result &r)
{
    QString text = r.lines.join(QLatin1Char('\n'));
    QFile f(path);
    if (f.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        // GBK 落盘：机房的中文 Windows 上记事本双击打开不乱码。换行和 Python 一样是 \r\n
        QString crlf = text;
        crlf.replace(QLatin1Char('\n'), QStringLiteral("\r\n"));
        f.write(textio::encodeGbk(crlf));
    }
    // 从命令行跑的时候顺便打到控制台（窗口程序没有控制台就跳过）
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    if (out && out != INVALID_HANDLE_VALUE) {
        QByteArray utf8 = (text + QLatin1Char('\n')).toUtf8();
        DWORD n = 0;
        WriteFile(out, utf8.constData(), DWORD(utf8.size()), &n, nullptr);
    }
    return r.code;
}

} // namespace selftest
