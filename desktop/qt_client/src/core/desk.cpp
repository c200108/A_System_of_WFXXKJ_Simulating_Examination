#include "core/desk.h"

#include "core/pathutil.h"

#include <QDir>
#include <QFileInfo>
#include <QHash>
#include <QJsonObject>
#include <QProcess>
#include <QRegularExpression>
#include <QStandardPaths>

#include <windows.h>
#include <shellapi.h>

namespace desk {

const char *const NAME_LOGIN_PASSWORD = "123456";
const char *const APP_NAME = "信息技术考试系统";

static const QHash<QString, QStringList> &openers()
{
    static const QHash<QString, QStringList> m = {
        {".docx", {"wps.exe", "winword.exe"}}, {".doc", {"wps.exe", "winword.exe"}},
        {".wps", {"wps.exe"}}, {".rtf", {"wps.exe", "winword.exe"}},
        {".xlsx", {"et.exe", "excel.exe"}}, {".xls", {"et.exe", "excel.exe"}}, {".et", {"et.exe"}},
        {".pptx", {"wpp.exe", "powerpnt.exe"}}, {".ppt", {"wpp.exe", "powerpnt.exe"}}, {".dps", {"wpp.exe"}},
        {".txt", {"notepad.exe"}}, {".htm", {"notepad.exe"}}, {".html", {"notepad.exe"}},
    };
    return m;
}

// 注册表 App Paths 里登记的程序路径（WPS、Office 安装时都会写）
static QString appPath(const QString &exe)
{
    const std::wstring key = (L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe.toStdWString());
    for (HKEY hive : {HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE}) {
        for (REGSAM flag : {REGSAM(0), REGSAM(KEY_WOW64_32KEY), REGSAM(KEY_WOW64_64KEY)}) {
            HKEY k = nullptr;
            if (RegOpenKeyExW(hive, key.c_str(), 0, KEY_READ | flag, &k) != ERROR_SUCCESS)
                continue;
            wchar_t buf[1024];
            DWORD size = sizeof(buf), type = 0;
            LONG r = RegQueryValueExW(k, nullptr, nullptr, &type, reinterpret_cast<BYTE *>(buf), &size);
            RegCloseKey(k);
            if (r != ERROR_SUCCESS || (type != REG_SZ && type != REG_EXPAND_SZ))
                continue;
            QString got = QString::fromWCharArray(buf, int(size / sizeof(wchar_t))).trimmed();
            while (got.endsWith(QChar(0)))
                got.chop(1);
            got = got.trimmed();
            if (got.startsWith('"'))
                got = got.mid(1);
            if (got.endsWith('"'))
                got.chop(1);
            if (!got.isEmpty() && QFileInfo::exists(got))
                return got;
        }
    }
    return {};
}

QString findOpener(const QString &path)
{
    QString ext = pathutil::suffix(path).toLower();
    for (const QString &exe : openers().value(ext)) {
        QString got = appPath(exe);
        if (!got.isEmpty())
            return got;
        if (exe.startsWith("wps") || exe.startsWith("et.") || exe.startsWith("wpp")) {
            // WPS 个人版装在用户目录下，版本号是一层子目录：…\WPS Office\11.1.0.xxxx\office6\wps.exe
            for (const char *env : {"LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)", "APPDATA"}) {
                QString base = qEnvironmentVariable(env);
                if (base.isEmpty())
                    continue;
                for (const QString &root : {base + "/Kingsoft/WPS Office", base + "/WPS Office"}) {
                    QDir d(root);
                    if (!d.exists())
                        continue;
                    QStringList vers = d.entryList(QDir::Dirs | QDir::NoDotAndDotDot, QDir::Name | QDir::Reversed);
                    for (const QString &v : vers) {
                        QString hit = root + "/" + v + "/office6/" + exe;
                        if (QFileInfo::exists(hit))
                            return QDir::toNativeSeparators(hit);
                    }
                }
            }
        } else {
            QString got2 = QStandardPaths::findExecutable(exe);
            if (!got2.isEmpty())
                return QDir::toNativeSeparators(got2);
        }
    }
    return {};
}

static QString winError(DWORD code)
{
    wchar_t *buf = nullptr;
    FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
                   nullptr, code, 0, reinterpret_cast<LPWSTR>(&buf), 0, nullptr);
    QString msg = buf ? QString::fromWCharArray(buf).trimmed() : QString();
    if (buf)
        LocalFree(buf);
    return QStringLiteral("[WinError %1] %2").arg(code).arg(msg);
}

QString openInSystem(const QString &raw)
{
    QString path = QDir::toNativeSeparators(raw);
    QFileInfo fi(path);
    if (!fi.exists())
        return QStringLiteral("找不到：%1").arg(path);
    HINSTANCE r = ShellExecuteW(nullptr, nullptr, reinterpret_cast<LPCWSTR>(path.utf16()), nullptr, nullptr,
                                SW_SHOWNORMAL);
    if (reinterpret_cast<INT_PTR>(r) > 32)
        return {};
    DWORD code = GetLastError();
    if (!code)
        code = DWORD(reinterpret_cast<INT_PTR>(r));
    QString first = winError(code);
    if (fi.isDir())
        return QStringLiteral("打不开：%1").arg(first);
    // 默认关联打不开（Win7 上 WPS 没抢关联时的 WinError 1155）：自己找 WPS / Office，
    // 还找不到就弹系统的「打开方式」
    QString exe = findOpener(path);
    bool ok = exe.isEmpty()
        ? QProcess::startDetached(QStringLiteral("rundll32.exe"), {QStringLiteral("shell32.dll,OpenAs_RunDLL"), path})
        : QProcess::startDetached(exe, {path});
    if (ok)
        return {};
    return QStringLiteral("打不开：%1\n\n这台电脑没有给 %2 文件设置默认打开程序。"
                          "请点「打开考试主文件夹」，在文件上右键 →「打开方式」选 WPS。")
        .arg(first, pathutil::suffix(path));
}

QString aiReply(const QString &ask)
{
    static const QString head = QStringLiteral("好的，我来帮你完成。以下是根据你的要求生成的内容：");
    static const QString tail = QStringLiteral("\n\n以上内容由考试环境按模板生成，仅用于演示 AI 工具的使用流程。");
    const QString &t = ask;
    QString body;
    auto has = [&](const char *re, bool ci = false) {
        return QRegularExpression(QString::fromUtf8(re),
                                  ci ? QRegularExpression::CaseInsensitiveOption : QRegularExpression::NoPatternOption)
            .match(t)
            .hasMatch();
    };
    if (has("代码|程序|python|编程|函数", true)) {
        body = QStringLiteral("\n\n# 参考代码\nfor i in range(1, 11):\n    print(i)\n\n"
                              "说明：上面的程序按你的要求输出结果，可按需修改变量和范围。");
    } else if (has("表格|统计|清单|列出")) {
        body = QStringLiteral("\n\n序号 | 项目 | 说明\n1 | 第一项 | 按你的要求整理\n"
                              "2 | 第二项 | 可继续补充\n3 | 第三项 | 可继续补充");
    } else if (has("图|海报|封面|设计|宣传画")) {
        body = QStringLiteral("\n\n已按你的描述给出设计思路：主体元素、配色、版式各一条，可据此再细化提示词。");
    } else if (has("翻译")) {
        body = QStringLiteral("\n\n（译文）这里是按你提供的原文生成的译文，语序与用词已按中文习惯调整。");
    } else if (has("鉴赏|赏析|诗|词")) {
        body = QStringLiteral("\n\n可以从三个角度展开：一是字面意象与画面，二是手法与语言特色，"
                              "三是情感与意境。结合具体词句逐层说明，最后落到整体感受。");
    } else {
        QString compact = t;
        compact.remove(QRegularExpression(QStringLiteral("\\s+")));
        int n = 0;   // Python len() 数码位
        for (int i = 0; i < compact.size(); ++i, ++n)
            if (compact.at(i).isHighSurrogate() && i + 1 < compact.size() && compact.at(i + 1).isLowSurrogate())
                ++i;
        body = QStringLiteral("\n\n围绕你提出的要求，可以从三个方面展开：一是背景与意义，"
                              "二是具体内容与做法，三是总结与延伸。"
                              "你的要求共 %1 个字，其中的关键信息我已经全部采纳。")
                   .arg(n);
    }
    return head + body + tail;
}

QString optionText(const QJsonArray &options, const QString &letters)
{
    QString raw = letters.trimmed();
    if (raw.isEmpty() || options.isEmpty())
        return raw;
    QHash<QString, QJsonObject> by;
    for (const auto &v : options)
        if (v.isObject())
            by.insert(v.toObject().value("label").toVariant().toString().toUpper(), v.toObject());
    QString picked = raw;
    picked.remove(QRegularExpression(QStringLiteral("[\\s,，、]")));
    picked = picked.toUpper();
    QStringList out;
    for (QChar ch : picked) {
        if (!by.contains(QString(ch)))
            return raw;
        const QJsonObject &o = by[QString(ch)];
        out << o.value("label").toVariant().toString() + QStringLiteral("．") + o.value("content").toVariant().toString();
    }
    return out.join(QStringLiteral("；"));
}

} // namespace desk
