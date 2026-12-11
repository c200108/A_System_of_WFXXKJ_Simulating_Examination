// 对照测试用的命令行：把核心层每个函数的结果打成 JSON，交给 compare_with_python.py
// 和 Python 版 client 的同名函数逐项比。
//
//   qt_core_cli <命令> <参数…> --out 结果.json
//
// 结果统一写成 {"ok": true, "result": …}；出错是 {"ok": false, "error": "…"}。

#include "core/address.h"
#include "core/api.h"
#include "core/docx.h"
#include "core/package.h"
#include "core/pathutil.h"
#include "core/pyfmt.h"
#include "core/shuffle.h"
#include "core/slot.h"
#include "core/snapshot.h"
#include "core/states.h"
#include "core/store.h"
#include "core/textio.h"
#include "core/zipio.h"

#include <QCoreApplication>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QStringList>

static QJsonValue loadJson(const QString &path)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return QJsonValue();
    QByteArray raw = f.readAll();
    QJsonDocument d = QJsonDocument::fromJson("[" + raw + "]");
    return d.array().at(0);
}

static QJsonValue run(const QString &cmd, const QStringList &a)
{
    if (cmd == "shuffle")
        return shuffle::shufflePaper(loadJson(a[0]).toArray(), a[1]);
    if (cmd == "docx")
        return docx::readDocx(a[0]);
    if (cmd == "find_docs") {
        QJsonArray out;
        for (const QString &p : docx::findDocs(a[0]))
            out.append(p);
        return out;
    }
    if (cmd == "style_name")
        return docx::styleName(a[0]);
    if (cmd == "snapshot")
        return snapshot::take(a[0]);
    if (cmd == "file_node")
        return snapshot::fileNode(a[0]);
    if (cmd == "norm")
        return snapshot::norm(a[0]);
    if (cmd == "read_text") {
        auto t = textio::readText(a[0]);
        return t ? QJsonValue(*t) : QJsonValue();
    }
    if (cmd == "state_for") {
        return states::stateFor(a[0], a[1], a[2], a[3]);
    }
    if (cmd == "collect") {
        QJsonObject chats = a.size() > 3 ? loadJson(a[3]).toObject() : QJsonObject();
        QJsonObject drags = a.size() > 4 ? loadJson(a[4]).toObject() : QJsonObject();
        return states::collect(loadJson(a[0]).toArray(), a[1], a[2], chats, drags);
    }
    if (cmd == "payload")
        return states::payload(loadJson(a[0]).toObject(), loadJson(a[1]).toObject());
    if (cmd == "local_ipv4")
        return QJsonArray::fromStringList(states::localIpv4());
    if (cmd == "round") {
        QJsonArray out;
        for (const auto &v : loadJson(a[0]).toArray()) {
            QJsonArray pair = v.toArray();
            out.append(py::round(pair[0].toDouble(), pair[1].toInt()));
        }
        return out;
    }
    if (cmd == "repr") {
        QJsonArray out;
        for (const auto &v : loadJson(a[0]).toArray())
            out.append(py::floatRepr(v.toDouble()));
        return out;
    }
    if (cmd == "package") {
        package::ExamPackage p(a[0]);
        if (!p.ok())
            return QJsonObject{{"error", p.error()}};
        return QJsonObject{{"title", p.title()}, {"duration_min", p.durationMin()},
                           {"early_submit", p.earlySubmit()}, {"shuffle", p.shuffle()},
                           {"exam_id", p.examId()}, {"server", p.server()}, {"token", p.token()},
                           {"logical_root", p.logicalRoot()}, {"tampered", p.tampered},
                           {"roster", p.roster()}, {"paper", p.paper}};
    }
    if (cmd == "deploy_files") {
        package::ExamPackage p(a[0]);
        return p.deployFiles(a[1]);
    }
    if (cmd == "deploy_images") {
        package::ExamPackage p(a[0]);
        QJsonObject out;
        auto got = p.deployImages(a[1]);
        for (auto it = got.begin(); it != got.end(); ++it)
            out[it.key()] = it.value();
        return out;
    }
    if (cmd == "write_answer") {
        package::ExamPackage p(a[1]);
        QJsonObject in = loadJson(a[2]).toObject();
        return package::writeAnswer(a[0], p, in["student"].toObject(), in["answers"].toObject(),
                                    in["snapshot"].toObject(), in["started"].toString(),
                                    in["client"].toString(), in["states"].toObject());
    }
    if (cmd == "read_answer") {
        QJsonObject ans, shot;
        if (!package::readAnswer(a[0], ans, shot))
            return QJsonValue();
        return QJsonObject{{"answer", ans}, {"snapshot", shot}, {"seconds", package::answerSeconds(ans)}};
    }
    if (cmd == "clear_root") {
        return snapshot::clearRoot(a[0], a.size() > 1 && a[1] == "force");
    }
    if (cmd == "mark_root") {
        snapshot::markRoot(a[0]);
        return true;
    }
    if (cmd == "slot_read") {
        auto got = slot::readFile(a[0]);
        return got ? QJsonValue(*got) : QJsonValue();
    }
    if (cmd == "slot_write") {
        QFile in(a[0]);
        in.open(QIODevice::ReadOnly);
        QString err;
        QByteArray out = slot::write(in.readAll(), a[2], &err);
        if (out.isEmpty())
            return QJsonObject{{"error", err}};
        QFile o(a[1]);
        o.open(QIODevice::WriteOnly | QIODevice::Truncate);
        o.write(out);
        return true;
    }
    if (cmd == "slot_valid")
        return slot::valid(a[0]);
    if (cmd == "server_from_stem")
        return address::serverFromStem(a[0]);
    if (cmd == "is_ip")
        return api::isIpAddress(a[0]);
    if (cmd == "bare")
        return api::bare(a[0]);
    if (cmd == "device_id")
        return api::deviceId();
    if (cmd == "host_name")
        return api::hostName();
    if (cmd == "draft_path")
        return store::draftPath(a[0], a[1]);
    if (cmd == "log_sitting") {
        QJsonObject in = loadJson(a[1]).toObject();
        store::logSitting(a[0], in["student"].toObject(), in["title"].toString(),
                          in["started"].toString(), in["file"].toString(), in["uploaded"].toBool());
        return QJsonArray::fromStringList(store::readLog(a[0]));
    }
    if (cmd == "mark_uploaded") {
        store::markUploaded(a[0], a[1], a[2] == "1", a[3]);
        QJsonArray out;
        for (const QString &p : store::pendingUploads(a[0]))
            out.append(p);
        return out;
    }
    if (cmd == "fits_gbk")
        return textio::fitsGbk(a[0]);
    // ---- 联网
    if (cmd == "ping")
        return api::ping(a[0]);
    if (cmd == "base")
        return api::base(a[0]);
    if (cmd == "fetch_exam")
        return api::fetchExam(a[0], a[1], a[2]);
    if (cmd == "submit") {
        QJsonObject in = loadJson(a[2]).toObject();
        auto r = api::submit(a[0], a[1], in["student"].toObject(), in["answers"].toObject(),
                             api::TIMEOUT, in.contains("elapsed") ? in["elapsed"].toInt() : -1);
        return QJsonObject{{"ok", r.ok}, {"msg", r.msg}, {"got", r.got}};
    }
    if (cmd == "login")
        return api::login(a[0], a[1], a[2]);
    if (cmd == "login_by_name")
        return api::loginByName(a[0], a[1], a[2], a.size() > 3 ? QVariant(a[3]) : QVariant());
    if (cmd == "login_classes")
        return api::loginClasses(a[0]);
    if (cmd == "my_exams")
        return api::myExams(a[0], a[1]);
    if (cmd == "home")
        return api::home(a[0], a[1]);
    if (cmd == "me")
        return api::me(a[0], a[1]);
    if (cmd == "review")
        return api::review(a[0], a[1], a[2]);
    if (cmd == "signin")
        return api::signin(a[0], a[1], a.size() > 2 ? a[2] : QString());
    if (cmd == "exam_live")
        return api::examLive(a[0], a[1]);
    if (cmd == "site_config")
        return api::siteConfig(a[0]);
    if (cmd == "change_password")
        return api::changePassword(a[0], a[1], a[2], a[3]);
    if (cmd == "typing_config")
        return api::typingConfig(a[0]);
    if (cmd == "checkin_status")
        return api::checkinStatus(a[0], a[1]);
    if (cmd == "lan_ip")
        return api::lanIp(a[0]);
    throw QStringLiteral("不认识的命令：") + cmd;
}

int main(int argc, char **argv)
{
    QCoreApplication app(argc, argv);
    QStringList args = app.arguments().mid(1);
    QString out;
    int at = args.indexOf("--out");
    if (at >= 0 && at + 1 < args.size()) {
        out = args[at + 1];
        args.erase(args.begin() + at, args.begin() + at + 2);
    }
    if (args.isEmpty())
        return 2;
    QString cmd = args.takeFirst();
    QJsonObject result;
    try {
        result = QJsonObject{{"ok", true}, {"result", run(cmd, args)}};
    } catch (const api::ApiError &e) {
        result = QJsonObject{{"ok", false}, {"error", e.message}, {"status", e.status},
                             {"net", e.net}, {"retry_after", e.retryAfter}};
    } catch (const api::NotModified &) {
        result = QJsonObject{{"ok", false}, {"error", "NotModified"}};
    } catch (const QString &e) {
        result = QJsonObject{{"ok", false}, {"error", e}};
    }
    QByteArray text = QJsonDocument(result).toJson(QJsonDocument::Compact);
    if (out.isEmpty()) {
        fwrite(text.constData(), 1, size_t(text.size()), stdout);
    } else {
        QFile f(out);
        f.open(QIODevice::WriteOnly | QIODevice::Truncate);
        f.write(text);
    }
    return 0;
}
