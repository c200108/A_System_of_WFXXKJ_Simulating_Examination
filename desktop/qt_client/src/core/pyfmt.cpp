#include "core/pyfmt.h"

#include <charconv>
#include <cmath>
#include <cstdlib>
#include <string>

namespace py {

double round(double x, int ndigits)
{
    if (!std::isfinite(x))
        return x;
    // std::to_chars(fixed, precision) 是精确的十进制舍入（逢五取偶），和 CPython
    // 的 _Py_dg_dtoa(mode 3) 是同一个结果；再用 strtod 正确读回。
    char buf[512];
    auto res = std::to_chars(buf, buf + sizeof(buf) - 1, x, std::chars_format::fixed, ndigits);
    if (res.ec != std::errc())
        return x;
    *res.ptr = '\0';
    double y = std::strtod(buf, nullptr);
    if (y == 0.0)
        y = std::copysign(0.0, x); // Python: round(-0.001, 2) == -0.0
    return y;
}

std::optional<double> toFloat(const QString &text)
{
    QString s = text.trimmed();
    if (s.isEmpty())
        return std::nullopt;
    // Python 的 float() 认下划线分组（1_000.5），但下划线必须夹在两个数字中间
    if (s.contains(QLatin1Char('_'))) {
        for (int i = 0; i < s.size(); ++i) {
            if (s[i] != QLatin1Char('_'))
                continue;
            if (i == 0 || i == s.size() - 1 || !s[i - 1].isDigit() || !s[i + 1].isDigit())
                return std::nullopt;
        }
        s.remove(QLatin1Char('_'));
    }
    QString low = s.toLower();
    QString body = low;
    int sign = 1;
    if (body.startsWith(QLatin1Char('+')) || body.startsWith(QLatin1Char('-'))) {
        if (body[0] == QLatin1Char('-'))
            sign = -1;
        body = body.mid(1);
    }
    if (body == QLatin1String("inf") || body == QLatin1String("infinity"))
        return sign * INFINITY;
    if (body == QLatin1String("nan"))
        return NAN;
    // 只许 ASCII：数字、一个点、一个指数
    QByteArray a = s.toLatin1();
    if (QString::fromLatin1(a) != s)
        return std::nullopt;
    const char *p = a.constData();
    const char *q = p;
    if (*q == '+' || *q == '-')
        ++q;
    bool digits = false;
    while (*q >= '0' && *q <= '9') { ++q; digits = true; }
    if (*q == '.') {
        ++q;
        while (*q >= '0' && *q <= '9') { ++q; digits = true; }
    }
    if (!digits)
        return std::nullopt;
    if (*q == 'e' || *q == 'E') {
        ++q;
        if (*q == '+' || *q == '-')
            ++q;
        if (!(*q >= '0' && *q <= '9'))
            return std::nullopt;
        while (*q >= '0' && *q <= '9')
            ++q;
    }
    if (*q != '\0')
        return std::nullopt;
    return std::strtod(p, nullptr);
}

bool isInteger(double x)
{
    return std::isfinite(x) && std::floor(x) == x;
}

QString str(const QJsonValue &v)
{
    switch (v.type()) {
    case QJsonValue::Null:
    case QJsonValue::Undefined: return QStringLiteral("None");
    case QJsonValue::Bool: return v.toBool() ? QStringLiteral("True") : QStringLiteral("False");
    case QJsonValue::Double: {
        double d = v.toDouble();
        // JSON 里写成整数的，Python 读出来是 int
        if (isInteger(d) && std::fabs(d) < 9007199254740992.0)
            return QString::number(qint64(d));
        return floatRepr(d);
    }
    case QJsonValue::String: return v.toString();
    default: return QString();
    }
}

bool truthy(const QJsonValue &v)
{
    switch (v.type()) {
    case QJsonValue::Bool: return v.toBool();
    case QJsonValue::Double: return v.toDouble() != 0;
    case QJsonValue::String: return !v.toString().isEmpty();
    case QJsonValue::Array: return !v.toArray().isEmpty();
    case QJsonValue::Object: return !v.toObject().isEmpty();
    default: return false;
    }
}

QJsonValue orElse(const QJsonValue &a, const QJsonValue &b)
{
    return truthy(a) ? a : b;
}

QString floatRepr(double x)
{
    if (std::isnan(x))
        return QStringLiteral("nan");
    if (std::isinf(x))
        return x > 0 ? QStringLiteral("inf") : QStringLiteral("-inf");
    // 最短往返的有效数字和指数，再按 Python repr 的规矩排版：
    // 指数 < -4 或 >= 16 用科学计数法，否则定点，且至少带一位小数
    char buf[64];
    auto res = std::to_chars(buf, buf + sizeof(buf) - 1, x, std::chars_format::scientific);
    *res.ptr = '\0';
    std::string sci(buf);                  // 形如 -1.2345e+01
    auto epos = sci.find('e');
    int exp = std::atoi(sci.c_str() + epos + 1);
    std::string mant = sci.substr(0, epos);
    bool neg = !mant.empty() && mant[0] == '-';
    if (neg)
        mant = mant.substr(1);
    std::string digits;
    for (char c : mant)
        if (c != '.')
            digits += c;
    while (digits.size() > 1 && digits.back() == '0')
        digits.pop_back();
    std::string out;
    if (exp < -4 || exp >= 16) {
        out = digits.substr(0, 1);
        if (digits.size() > 1)
            out += "." + digits.substr(1);
        char e[16];
        std::snprintf(e, sizeof(e), "e%c%02d", exp < 0 ? '-' : '+', std::abs(exp));
        out += e;
    } else if (exp < 0) {
        out = "0." + std::string(size_t(-exp - 1), '0') + digits;
    } else {
        int point = exp + 1;
        if (int(digits.size()) <= point) {
            out = digits + std::string(size_t(point - int(digits.size())), '0') + ".0";
        } else {
            out = digits.substr(0, size_t(point)) + "." + digits.substr(size_t(point));
        }
    }
    if (neg)
        out = "-" + out;
    return QString::fromStdString(out);
}

} // namespace py
