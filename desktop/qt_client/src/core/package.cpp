#include "core/package.h"

#include "core/pathutil.h"
#include "core/pyfmt.h"
#include "core/zipio.h"

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>

namespace package {

static QString digest(const QByteArray &data)
{
    return QString::fromLatin1(QCryptographicHash::hash(data, QCryptographicHash::Sha256).toHex().left(16));
}

ExamPackage::ExamPackage(const QString &p) : path(p)
{
    zipio::Reader z(path);
    if (!z.ok()) {
        err = QStringLiteral("考试包打不开（不是 zip）");
        return;
    }
    if (!z.has("manifest.json") || !z.has("paper.json")) {
        err = QStringLiteral("考试包里缺 manifest.json 或 paper.json");
        return;
    }
    QJsonParseError e1, e2;
    QJsonDocument m = QJsonDocument::fromJson(z.read("manifest.json"), &e1);
    QByteArray raw = z.read("paper.json");
    QJsonDocument pd = QJsonDocument::fromJson(raw, &e2);
    if (e1.error || e2.error || !m.isObject() || !pd.isArray()) {
        err = QStringLiteral("考试包里的内容读不懂");
        return;
    }
    manifest = m.object();
    paper = pd.array();
    QJsonValue want = manifest.value("paper_sha");
    tampered = py::truthy(want) && want.toString() != digest(raw);
    good = true;
}

QString ExamPackage::title() const
{
    return manifest.contains("title") ? py::str(manifest.value("title")) : QStringLiteral("考试");
}

int ExamPackage::durationMin() const
{
    QJsonValue v = py::orElse(manifest.value("duration_min"), 0);
    if (v.isString())
        return v.toString().trimmed().toInt();
    return int(v.toDouble());
}

bool ExamPackage::earlySubmit() const { return py::truthy(manifest.value("early_submit")); }
bool ExamPackage::shuffle() const { return py::truthy(manifest.value("shuffle")); }

QString ExamPackage::examId() const
{
    QJsonValue v = manifest.value("exam_id");
    return py::truthy(v) ? py::str(v) : QFileInfo(path).completeBaseName();
}

QString ExamPackage::server() const
{
    QJsonValue v = manifest.value("server");
    QString s = py::truthy(v) ? py::str(v) : QString();
    while (s.endsWith(QLatin1Char('/')))
        s.chop(1);
    return s;
}

QString ExamPackage::token() const
{
    QJsonValue v = manifest.value("token");
    return py::truthy(v) ? py::str(v) : QString();
}

QString ExamPackage::logicalRoot() const
{
    QJsonValue v = manifest.value("logical_root");
    return py::truthy(v) ? py::str(v) : QString();
}

QJsonArray ExamPackage::roster() const { return manifest.value("roster").toArray(); }

QHash<QString, QString> ExamPackage::deployImages(const QString &dest) const
{
    QHash<QString, QString> out;
    zipio::Reader z(path);
    for (const QString &name : z.names()) {
        if (!name.startsWith("images/") || name.endsWith('/'))
            continue;
        QString rel = name.mid(7);
        QString target = pathutil::join(dest, rel);
        QDir().mkpath(QFileInfo(target).absolutePath());
        QFile f(target);
        if (f.open(QIODevice::WriteOnly | QIODevice::Truncate))
            f.write(z.read(name));
        out.insert(rel, target);
    }
    return out;
}

int ExamPackage::deployFiles(const QString &dest) const
{
    int n = 0;
    zipio::Reader z(path);
    for (const QString &name : z.names()) {
        if (!name.startsWith("files/"))
            continue;
        QString rel = name.mid(6);
        if (rel.isEmpty())
            continue;
        QString target = pathutil::join(dest, rel);
        if (name.endsWith('/')) {
            QDir().mkpath(target);         // 空文件夹也要铺
            continue;
        }
        QDir().mkpath(QFileInfo(target).absolutePath());
        QFile f(target);
        if (f.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
            f.write(z.read(name));
            ++n;
        }
    }
    return n;
}

static QString now()
{
    return QDateTime::currentDateTime().toString(QStringLiteral("yyyy-MM-dd HH:mm:ss"));
}

QString writeAnswer(const QString &out, const ExamPackage &pack, const QJsonObject &student,
                    const QJsonObject &answers, const QJsonObject &snapshot,
                    const QString &started, const QString &client, const QJsonObject &states)
{
    QFileInfo fi(out);
    // Path.with_suffix(".ans")：换掉最后一个后缀
    QString name = fi.fileName();
    QString suf = pathutil::suffix(name);
    QString target = pathutil::join(fi.path(), name.left(name.size() - suf.size()) + ".ans");
    QJsonObject body{
        {"format", 1},
        {"exam_id", pack.examId()},
        {"title", pack.title()},
        {"token", pack.token()},
        {"logical_root", pack.logicalRoot()},
        {"states", states},
        {"student", student},
        {"answers", answers},
        {"started", started},
        {"submitted", now()},
        {"client", client},
    };
    QList<zipio::Entry> entries{
        {"answer.json", QJsonDocument(body).toJson(QJsonDocument::Indented)},
        {"snapshot.json", QJsonDocument(snapshot).toJson(QJsonDocument::Indented)}};
    if (!zipio::write(target, entries))
        return QString();
    return target;
}

int answerSeconds(const QJsonObject &answer)
{
    const QString fmt = QStringLiteral("yyyy-MM-dd HH:mm:ss");
    QDateTime a = QDateTime::fromString(py::str(py::orElse(answer.value("started"), "")), fmt);
    QDateTime b = QDateTime::fromString(py::str(py::orElse(answer.value("submitted"), "")), fmt);
    if (!a.isValid() || !b.isValid())
        return -1;
    // Python 的 naive datetime 相减不管夏令时，这里按 UTC 解释两边再减，结果一样
    a.setTimeSpec(Qt::UTC);
    b.setTimeSpec(Qt::UTC);
    qint64 sec = a.secsTo(b);
    return (sec >= 0 && sec <= 24 * 3600) ? int(sec) : -1;
}

bool readAnswer(const QString &path, QJsonObject &answer, QJsonObject &shot)
{
    zipio::Reader z(path);
    if (!z.ok() || !z.has("answer.json"))
        return false;
    QJsonParseError e;
    QJsonDocument d = QJsonDocument::fromJson(z.read("answer.json"), &e);
    if (e.error || !d.isObject())
        return false;
    answer = d.object();
    shot = z.has("snapshot.json") ? QJsonDocument::fromJson(z.read("snapshot.json")).object()
                                  : QJsonObject();
    return true;
}

} // namespace package
