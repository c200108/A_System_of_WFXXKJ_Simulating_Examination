#pragma once
// 界面要用、但和界面长相无关的几样东西，对应 client/shell.py：
//   openInSystem   「打开」按钮：文件夹进资源管理器，文件进 WPS / Office
//   aiReply        AI 工具题的本地模板回复（不联网）
//   optionText     「B．选项内容」

#include <QJsonArray>
#include <QString>

namespace desk {

extern const char *const NAME_LOGIN_PASSWORD;     // "123456"
extern const char *const APP_NAME;                // 信息技术考试系统

QString findOpener(const QString &path);
QString openInSystem(const QString &path);        // 出错返回给人看的原因，成功空串
QString aiReply(const QString &ask);
QString optionText(const QJsonArray &options, const QString &letters);

} // namespace desk
