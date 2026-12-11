#pragma once
// 把学生用真 WPS 改过的 .docx 读回成判分器认识的段落模型。逐行对应 client/docx.py，
// 那边的每一条规矩（段落级为准、run 只补空缺、eastAsia 优先、表格段落按先后、
// 分栏按节、图形只认 mc:Choice……）这里都照搬，改要两边一起改。

#include <QJsonObject>
#include <QString>
#include <QStringList>

namespace docx {

QJsonObject blankPara();
QString styleName(const QString &raw);

// 读不了返回空对象，绝不抛异常（交卷路上一个异常就会让整份卷子交不上去）
QJsonObject readDocx(const QString &path);

// 考试文件夹里所有能判的 .docx（跳过 ~$ 开头的锁文件），按 Python 的路径排序
QStringList findDocs(const QString &root);

} // namespace docx
