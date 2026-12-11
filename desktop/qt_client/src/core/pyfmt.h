#pragma once
// 和 Python 行为逐位一致的几个数值小工具。
//
// 判分器拿到的是 JSON 里的数：C++ 版算出来的缩进、行距、尺寸，必须和 Python 版
// 一模一样，否则同一份文档两个客户端交上去判出两个分。所以这里不用 qRound 之类，
// 而是照 CPython 的做法来：round(x, n) = 先按十进制精确舍入（逢五取偶）成字符串，
// 再读回 double。

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>
#include <optional>

namespace py {

// round(x, ndigits)，ndigits >= 0
double round(double x, int ndigits);

// float(text)：接受首尾空白、正负号、小数、指数、inf/nan、下划线分组。失败返回空。
std::optional<double> toFloat(const QString &text);

// repr(float)：最短的能读回原值的写法，和 Python 一样（整数写成 "2.0"）。
QString floatRepr(double x);

// 是不是整数值（float.is_integer()）
bool isInteger(double x);

// str(值)：JSON 里的数按 Python 的写法（整数 7 → "7"，None → "None"）
QString str(const QJsonValue &v);
// 值的真假（Python 的 bool(x)）
bool truthy(const QJsonValue &v);
// Python 的 `a or b`
QJsonValue orElse(const QJsonValue &a, const QJsonValue &b);

} // namespace py
