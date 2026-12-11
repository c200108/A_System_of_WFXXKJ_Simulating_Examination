// 学生端 C++ Qt 版入口，对应 exam_client.py。
//
//   StudentClient.exe [--server 地址] [--root C:\EXAM] [--out 目录] [--name-login]
//   StudentClient.exe --selftest 结果.txt [--server 地址]
//   StudentClient.exe --script 步骤.json [--shot-dir 目录] [-platform offscreen]   无界面自动测试，见 scriptrun.h
//   StudentClient.exe --shot login --shot-dir 目录                               起始页渲染成 PNG

#include "app/app.h"
#include "app/scriptrun.h"
#include "app/selftest.h"
#include "app/updater.h"
#include "core/address.h"
#include "core/pathutil.h"
#include "core/store.h"
#include "ui/common.h"
#include "ui/theme.h"

#include <QApplication>
#include <QDir>
#include <QStringList>
#include <QtPlugin>

#include "build_info.h"

Q_IMPORT_PLUGIN(QWindowsIntegrationPlugin)
Q_IMPORT_PLUGIN(QOffscreenIntegrationPlugin)   // 自动测试用：-platform offscreen 不开真窗口

struct Args {
    QString server, root = QStringLiteral("C:\\EXAM"), out, selftest, script, shot, shotDir;
    bool nameLogin = false;
};

static Args parseArgs(const QStringList &argv)
{
    Args a;
    for (int i = 1; i < argv.size(); ++i) {
        const QString &k = argv[i];
        auto next = [&]() { return i + 1 < argv.size() ? argv[++i] : QString(); };
        if (k == QLatin1String("--server"))
            a.server = next();
        else if (k == QLatin1String("--root"))
            a.root = next();
        else if (k == QLatin1String("--out"))
            a.out = next();
        else if (k == QLatin1String("--selftest"))
            a.selftest = next();
        else if (k == QLatin1String("--script"))
            a.script = next();
        else if (k == QLatin1String("--shot"))
            a.shot = next();
        else if (k == QLatin1String("--shot-dir"))
            a.shotDir = next();
        else if (k == QLatin1String("--name-login"))
            a.nameLogin = true;
    }
    return a;
}

int main(int argc, char **argv)
{
    QApplication::setAttribute(Qt::AA_EnableHighDpiScaling);
    QApplication::setAttribute(Qt::AA_UseHighDpiPixmaps);
    QApplication app(argc, argv);
    theme::loadFonts();
    Args args = parseArgs(QApplication::arguments());
    bool nameLogin = args.nameLogin || address::bakedNameLogin();

    if (!args.selftest.isEmpty())
        return selftest::writeReport(args.selftest, selftest::run(args.server, nameLogin));

    updater::cleanupOld();                 // 上次「检查更新」升级换下来的旧 exe
    app.setStyleSheet(ui::appStyleSheet());
    // 不往 exe 旁边写：答案包放到 %LOCALAPPDATA%\信息技术考试客户端\答案包
    QString out = args.out.isEmpty() ? pathutil::join(store::dataDir(), QStringLiteral("答案包")) : args.out;
    QDir().mkpath(out);
    ui::startStallWatch();
    App w(args.root, out, args.server, nameLogin);
    w.show();
    if (!args.script.isEmpty() || !args.shot.isEmpty())
        script::start(args.script, args.shotDir, args.shot, &w);
    return app.exec();
}
