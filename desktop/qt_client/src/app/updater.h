#pragma once
// 检查更新，对应 client/update.py。规矩照搬：
//   · 只在登录页点按钮时联网，考试中不查、不弹窗；两次至少隔 60 秒；
//   · 一次检查整次 5 秒封顶；更新源打包时烤进去（默认 GitHub Releases），几个按顺序试；
//   · 升级：新版下到同目录 <原名>.download → 校验大小 / sha256 / MZ → 自己改名 .old →
//     新版放回原名 → 启动新版、自己退出；新版启动时删掉 .old。
//   · 网站导出时写进 exe 的地址，原样写进新版的地址槽（写不进就补进文件名）。
//
// Qt 版在 Release 里的附件名：StudentClient-<版本>-x64.exe / -x86.exe / -NameLogin-x64.exe / -NameLogin-x86.exe，
// 机房版 StudentClient-lan-<版本>-…。变体就是 x64 / x86 / namelogin-x64 / namelogin-x86
// （和 Python 版的 win32-runtime 之类互不相认）。

#include <QHash>
#include <QString>
#include <QStringList>

class QPushButton;
class QWidget;

namespace updater {

struct Asset {
    QString url, sha256;
    qint64 size = 0;
};

struct Release {
    QString version, notes, page, source;
    QHash<QString, Asset> assets;
    QStringList fallbacks;
};

QString currentVersion();
QStringList sources();
QString source();                 // 给人看的一行：主源 → 备用源
QString channel();                // online / lan
QString variant(bool nameLogin);
bool isNewer(const QString &latest, const QString &current);

// 解析更新源返回的 JSON（GitHub Release 列表 / 单个 Release / 自建清单）。出错 err 非空
Release parse(const QByteArray &json, const QString &baseUrl, const QString &chan, QString *err);

// 界面：登录页的按钮
void coolDown(QPushButton *btn);                 // 按钮上倒数「N 秒后可再查」
void checkFromLogin(QWidget *page, QPushButton *btn);
void cleanupOld();                               // 程序一开始调：删上次升级留下的 .old

} // namespace updater
