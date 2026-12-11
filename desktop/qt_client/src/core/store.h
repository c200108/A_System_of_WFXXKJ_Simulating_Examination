#pragma once
// 这台机器上存的那点东西，对应 client/store.py：
//
//   设置   客户端设置.json（exe 旁边那份优先，否则 %LOCALAPPDATA%\信息技术考试客户端\）
//   草稿   %TEMP%\exam-draft-<考试-学号>.json
//   补传   答案包目录下的 上传状态.json
//   记录   答案包目录下的 考试记录.csv（GBK，Excel 双击能看）
//
// 文件名、位置、格式和 Python 版完全一样：两个版本可以在同一台机器上轮换着用。
// 读写一律吞掉异常 —— 写不了草稿不该让学生考不成试。

#include <QJsonObject>
#include <QString>
#include <QStringList>

namespace store {

QString here();          // exe 所在目录
QString dataDir();
QString configPath();

QJsonObject loadConfig();
void saveConfig(const QJsonObject &changes);     // 只覆盖给了的键（值为 null 的不写）
QString rememberedServer();

QString draftPath(const QString &examId, const QString &studentNo);
void saveDraft(const QString &examId, const QString &studentNo, const QJsonObject &data);
QJsonObject loadDraft(const QString &examId, const QString &studentNo);
void dropDraft(const QString &examId, const QString &studentNo);

QJsonObject uploadState(const QString &outDir);
void markUploaded(const QString &outDir, const QString &name, bool ok, const QString &msg);

void logSitting(const QString &outDir, const QJsonObject &student, const QString &examTitle,
                const QString &started, const QString &answerFile, bool uploaded);
QStringList readLog(const QString &outDir);
QStringList pendingUploads(const QString &outDir);      // 完整路径

// 读 / 写一个 JSON 文件（Python 的 _read / _write：indent=1、UTF-8、不转义中文）
QJsonObject readJson(const QString &path);
void writeJson(const QString &path, const QJsonObject &data);

} // namespace store
