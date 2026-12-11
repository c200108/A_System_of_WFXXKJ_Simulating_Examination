#pragma once
// pathlib 的几处行为（后缀、rglob 后排序），照 Python 在 Windows 上的规矩来。

#include <QString>
#include <QStringList>

namespace pathutil {

// Path(name).suffix：最后一个点起，名字以点开头且只有这一个点的不算（".txt" 没后缀）
QString suffix(const QString &name);

// sorted(Path(root).rglob("*"))：root 下所有文件和文件夹（含隐藏的），返回相对路径
// （正斜杠），按 Windows 上 Path 的比较规则排：逐段比，每段先转小写。
QStringList rglobSorted(const QString &root);

// 对一组相对路径按上面的规则排序
void sortLikePath(QStringList &rels);

QString join(const QString &root, const QString &rel);

} // namespace pathutil
