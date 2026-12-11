#include "core/shuffle.h"

#include "core/pyrandom.h"

#include <vector>

namespace shuffle {

static const QString CHOICE = QStringLiteral("选择题");
static const QString JUDGE = QStringLiteral("判断题");

// Python 的 `a or b`：a 为假（None、空串、0、空列表）就取 b
static QJsonValue orElse(const QJsonValue &a, const QJsonValue &b)
{
    bool truthy = false;
    switch (a.type()) {
    case QJsonValue::Bool: truthy = a.toBool(); break;
    case QJsonValue::Double: truthy = a.toDouble() != 0; break;
    case QJsonValue::String: truthy = !a.toString().isEmpty(); break;
    case QJsonValue::Array: truthy = !a.toArray().isEmpty(); break;
    case QJsonValue::Object: truthy = !a.toObject().isEmpty(); break;
    default: truthy = false;
    }
    return truthy ? a : b;
}

static QJsonValue sectionOf(const QJsonObject &q)
{
    return orElse(q.value("section"), q.value("type"));
}

static QJsonObject options(const QJsonObject &q, py::Random &rnd)
{
    QJsonArray opts = orElse(q.value("options"), QJsonArray()).toArray();
    if (q.value("type").toString() != CHOICE || q.value("type").type() != QJsonValue::String
        || opts.size() < 2)
        return q;
    std::vector<QJsonValue> order(opts.begin(), opts.end());
    rnd.shuffle(order);
    QJsonArray out;
    for (int i = 0; i < int(order.size()); ++i) {
        QJsonObject o = order[size_t(i)].toObject();
        o.insert("show", opts[i].toObject().value("label"));
        out.append(o);
    }
    QJsonObject got = q;
    got.insert("options", out);
    return got;
}

QJsonArray shufflePaper(const QJsonArray &paper, const QString &seed)
{
    py::Random rnd(seed.toUtf8());
    std::vector<QJsonObject> out;
    for (const auto &v : paper)
        out.push_back(v.toObject());
    std::vector<QJsonValue> sections;
    for (const auto &q : out) {
        QJsonValue sec = sectionOf(q);
        bool seen = false;
        for (const auto &s : sections)
            if (s == sec) { seen = true; break; }
        if (!seen)
            sections.push_back(sec);
    }
    for (const auto &sec : sections) {
        for (const QString &kind : {CHOICE, JUDGE}) {
            std::vector<size_t> at;
            for (size_t i = 0; i < out.size(); ++i)
                if (sectionOf(out[i]) == sec && out[i].value("type") == QJsonValue(kind))
                    at.push_back(i);
            std::vector<QJsonObject> moved;
            for (size_t i : at)
                moved.push_back(out[i]);
            rnd.shuffle(moved);
            for (size_t n = 0; n < at.size(); ++n)
                out[at[n]] = moved[n];
        }
    }
    QJsonArray result;
    for (const auto &q : out)
        result.append(options(q, rnd));
    return result;
}

QString shownLabel(const QJsonObject &q, const QString &label)
{
    for (const auto &v : q.value("options").toArray()) {
        QJsonObject o = v.toObject();
        if (o.value("label").toString() == label) {
            QString show = o.value("show").toString();
            return show.isEmpty() ? label : show;
        }
    }
    return label;
}

} // namespace shuffle
