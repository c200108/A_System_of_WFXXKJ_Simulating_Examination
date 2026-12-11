#include "core/textio.h"

#include <QFile>

#include <windows.h>

namespace textio {

static std::optional<QString> mbToWide(const QByteArray &raw, unsigned cp, DWORD flags)
{
    if (raw.isEmpty())
        return QString();
    int n = MultiByteToWideChar(cp, flags, raw.constData(), raw.size(), nullptr, 0);
    if (n <= 0)
        return std::nullopt;
    QString out(n, Qt::Uninitialized);
    MultiByteToWideChar(cp, flags, raw.constData(), raw.size(),
                        reinterpret_cast<wchar_t *>(out.data()), n);
    return out;
}

std::optional<QString> decodeUtf8Strict(const QByteArray &raw)
{
    return mbToWide(raw, CP_UTF8, MB_ERR_INVALID_CHARS);
}

std::optional<QString> decodeCodePageStrict(const QByteArray &raw, unsigned codePage)
{
    // 936 上 Windows 会把 0x80 解成欧元符号，Python 的 gbk 也是（cp936 是它的别名）
    return mbToWide(raw, codePage, MB_ERR_INVALID_CHARS);
}

// Python 的 utf-16 解码（errors="replace"）：认 BOM 定字节序，孤立的代理项和
// 多出来的半个字都换成 U+FFFD
static QString decodeUtf16Replace(const QByteArray &raw)
{
    bool le = uchar(raw[0]) == 0xFF;
    QString units;
    int i = 2;
    for (; i + 1 < raw.size(); i += 2) {
        ushort u = le ? ushort(uchar(raw[i]) | (uchar(raw[i + 1]) << 8))
                      : ushort((uchar(raw[i]) << 8) | uchar(raw[i + 1]));
        units.append(QChar(u));
    }
    QString out;
    for (int k = 0; k < units.size(); ++k) {
        QChar c = units[k];
        if (c.isHighSurrogate() && k + 1 < units.size() && QChar(units[k + 1]).isLowSurrogate()) {
            out.append(c);
            out.append(units[++k]);
        } else if (c.isSurrogate()) {
            out.append(QChar(0xFFFD));
        } else {
            out.append(c);
        }
    }
    if (i < raw.size())
        out.append(QChar(0xFFFD));
    return out;
}

std::optional<QString> decodeText(const QByteArray &raw)
{
    if (raw.isEmpty())
        return QString();
    if (raw.startsWith("\xEF\xBB\xBF"))
        return QString::fromUtf8(raw.mid(3));      // utf-8-sig, errors="replace"
    if (raw.size() >= 2 && ((uchar(raw[0]) == 0xFF && uchar(raw[1]) == 0xFE)
                            || (uchar(raw[0]) == 0xFE && uchar(raw[1]) == 0xFF)))
        return decodeUtf16Replace(raw);
    if (auto got = decodeUtf8Strict(raw))
        return got;
    if (auto got = decodeCodePageStrict(raw, 936))
        return got;
    if (auto got = decodeCodePageStrict(raw, 54936))
        return got;
    return std::nullopt;
}

std::optional<QString> readText(const QString &path)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly))
        return std::nullopt;
    return decodeText(f.readAll());
}

QByteArray encodeGbk(const QString &text)
{
    // 按字（码位）逐个编：Python 的 errors="replace" 一个编不了的字只换一个 '?'，
    // 而 WideCharToMultiByte 会把四字节的生僻字（代理对）换成两个
    QByteArray out;
    for (int i = 0; i < text.size(); ++i) {
        int len = (text[i].isHighSurrogate() && i + 1 < text.size() && text[i + 1].isLowSurrogate()) ? 2 : 1;
        const wchar_t *w = reinterpret_cast<const wchar_t *>(text.utf16()) + i;
        char buf[8];
        BOOL used = FALSE;
        int n = WideCharToMultiByte(936, WC_NO_BEST_FIT_CHARS, w, len, buf, sizeof(buf), nullptr, &used);
        if (n <= 0 || used)
            out.append('?');
        else
            out.append(buf, n);
        i += len - 1;
    }
    return out;
}

QString decodeGbkLoose(const QByteArray &raw)
{
    return mbToWide(raw, 936, 0).value_or(QString());
}

bool fitsGbk(const QString &text)
{
    if (text.isEmpty())
        return true;
    const wchar_t *w = reinterpret_cast<const wchar_t *>(text.utf16());
    BOOL used = FALSE;
    WideCharToMultiByte(936, WC_NO_BEST_FIT_CHARS, w, text.size(), nullptr, 0, nullptr, &used);
    return !used;
}

} // namespace textio
