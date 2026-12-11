#pragma once
// 选择判断题乱序，对应 client/shuffle.py。规矩见那边的说明：只在同一大题里换、
// 操作题不动、选择题选项也换（交原字母 label，显示新字母 show）、种子「考试-学号」。

#include <QJsonArray>
#include <QJsonObject>
#include <QString>

namespace shuffle {

QJsonArray shufflePaper(const QJsonArray &paper, const QString &seed);
QString shownLabel(const QJsonObject &q, const QString &label);

} // namespace shuffle
