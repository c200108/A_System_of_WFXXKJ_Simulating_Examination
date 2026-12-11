#pragma once
// 和教师端网站说话，对应 client/api.py。接口、请求头、错误文字、地址的协议选择
// （IP 走 http；域名先试 https 再试 http，试出来的记进设置；两边都不通的 30 秒内不再试）
// 全部照搬。都是阻塞调用，界面要放到后台线程里叫。

#include <QJsonArray>
#include <QJsonObject>
#include <QString>
#include <QVariant>

namespace api {

extern const int TIMEOUT;           // 15
extern const int PING_TIMEOUT;      // 4

// 服务器明确拒绝了。message 可以原样显示给学生
struct ApiError {
    QString message;
    int retryAfter = 0;
    int status = 0;
    bool net = false;               // NetError：根本没连上
};
struct NotModified {};

QString deviceId();
QString hostName();

QString norm(const QString &server);
QString bare(const QString &server);
bool isIpAddress(const QString &server);
QString base(const QString &server);
void forget(const QString &server);

// 底层：发请求，返回已解压的正文。失败抛 ApiError / NotModified
QByteArray request(const QString &url, const QJsonValue *body = nullptr, int timeout = TIMEOUT,
                   const QString &token = QString(), const QString &method = QString(),
                   const QString &etag = QString(), QString *etagOut = nullptr);
QJsonValue json(const QString &url, const QJsonValue *body = nullptr, int timeout = TIMEOUT,
                const QString &token = QString(), const QString &method = QString());

bool ping(const QString &server, int timeout = PING_TIMEOUT);
QJsonObject signin(const QString &server, const QString &no, const QString &name = QString());
QJsonObject examLive(const QString &server, const QString &token);
QString fetchExam(const QString &server, const QString &token, const QString &saveTo);

struct SubmitResult {
    bool ok = false;
    QString msg;
    QJsonObject got;
};
// 不抛异常。elapsed < 0 表示不传
SubmitResult submit(const QString &server, const QString &token, const QJsonObject &student,
                    const QJsonObject &answers, int timeout = TIMEOUT, int elapsed = -1);

QJsonObject login(const QString &server, const QString &no, const QString &password);
QJsonArray loginClasses(const QString &server);
QJsonObject loginByName(const QString &server, const QString &name, const QString &password,
                        const QVariant &classId = QVariant());
QJsonObject me(const QString &server, const QString &token);
QJsonObject home(const QString &server, const QString &token);
QJsonObject changePassword(const QString &server, const QString &token, const QString &oldPwd,
                           const QString &newPwd);
QJsonArray myExams(const QString &server, const QString &token);
QJsonObject review(const QString &server, const QString &token, const QString &examId);
QJsonObject siteConfig(const QString &server);       // /api/config（登录页的校名、标题、校徽）
QByteArray fetchBytes(const QString &server, const QString &path);   // 校徽图片之类

QJsonObject typingConfig(const QString &server);
QJsonObject typingStart(const QString &server, const QString &module, const QString &difficulty,
                        const QJsonObject &student, const QString &token = QString());
QString typingProgress(const QString &server, const QString &sessionId, const QString &answer,
                       const QString &token = QString());
QJsonObject typingSubmit(const QString &server, const QString &sessionId, const QString &answer,
                         const QString &token = QString());

QString lanIp(const QString &server);
QJsonObject checkinStatus(const QString &server, const QString &token);
QJsonObject checkinSign(const QString &server, const QString &token, int checkinId, const QString &seat);
QJsonObject seatBind(const QString &server, const QString &token, const QString &seat);

} // namespace api
