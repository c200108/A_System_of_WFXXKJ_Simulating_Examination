#include "core/slot.h"

#include <QFile>
#include <QRegularExpression>

namespace slot {

const int SIZE = 120;
static const QChar FILL = QLatin1Char('~');

QString mark()
{
    // 拆开写，免得 exe 里出现一份完整的 UTF-16 标记
    return QString::fromLatin1("WFXXKJ") + QString::fromLatin1("-SERVER=");
}

QString placeholder() { return mark() + QString(SIZE, FILL); }

static QByteArray utf16le(const QString &s)
{
    QByteArray out;
    out.reserve(s.size() * 2);
    for (QChar c : s) {
        out.append(char(c.unicode() & 0xFF));
        out.append(char(c.unicode() >> 8));
    }
    return out;
}

bool valid(const QString &addrIn)
{
    QString addr = addrIn.trimmed();
    static const QRegularExpression ADDR(QStringLiteral(
        "^(https?://)?(\\[[0-9A-Fa-f:.]+\\]|[A-Za-z0-9.-]+)(:\\d{1,5})?/?$"));
    return addr.size() > 0 && addr.size() <= SIZE && !addr.contains(FILL)
        && ADDR.match(addr).hasMatch();
}

QList<int> find(const QByteArray &data)
{
    QByteArray needle = utf16le(mark());
    QList<int> out;
    int at = data.indexOf(needle);
    while (at >= 0) {
        out << at;
        at = data.indexOf(needle, at + 1);
    }
    return out;
}

std::optional<QString> read(const QByteArray &data)
{
    auto hits = find(data);
    if (hits.size() != 1)
        return std::nullopt;
    int start = hits[0] + utf16le(mark()).size();
    QByteArray raw = data.mid(start, SIZE * 2);
    if (raw.size() < SIZE * 2)
        return std::nullopt;
    QString text;
    for (int i = 0; i < raw.size(); i += 2) {
        ushort u = ushort(uchar(raw[i]) | (uchar(raw[i + 1]) << 8));
        text.append(QChar(u));
    }
    // 严格的 utf-16-le：孤立的代理项算解不开
    for (int i = 0; i < text.size(); ++i) {
        if (QChar(text[i]).isHighSurrogate() && i + 1 < text.size() && QChar(text[i + 1]).isLowSurrogate()) {
            ++i;
            continue;
        }
        if (QChar(text[i]).isSurrogate())
            return std::nullopt;
    }
    while (text.endsWith(FILL))
        text.chop(1);
    if (text.isEmpty() || valid(text))
        return text;
    return std::nullopt;
}

QByteArray write(const QByteArray &data, const QString &addrIn, QString *err)
{
    QString addr = addrIn.trimmed();
    while (addr.endsWith(QLatin1Char('/')))
        addr.chop(1);
    if (!valid(addr)) {
        if (err)
            *err = QStringLiteral("地址「%1」不对：只能是域名或 IP，可带端口和 http:// / https://").arg(addr);
        return {};
    }
    auto hits = find(data);
    if (hits.size() != 1) {
        if (err)
            *err = QStringLiteral("这个 exe 里没有地址槽，只能用改文件名的办法");
        return {};
    }
    int start = hits[0] + utf16le(mark()).size();
    QByteArray body = utf16le(addr + QString(SIZE - addr.size(), FILL));
    QByteArray out = data;
    out.replace(start, body.size(), body);
    return out;
}

std::optional<QString> readFile(const QString &path)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return std::nullopt;
    return read(f.readAll());
}

} // namespace slot
