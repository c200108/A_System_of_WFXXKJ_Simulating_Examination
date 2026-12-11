#pragma once
// 交卷之后清场，对应 client/cleanup.py：先关掉还开着的考试文件（按窗口标题匹配考试
// 文件名 / 文件夹名），再把考试文件夹抹干净。explorer 之类只礼貌关、绝不结束进程。
// 关不掉也不能崩：交卷已经完成了，这里只报「还剩什么」。

#include <QSet>
#include <QString>
#include <QStringList>

namespace cleanup {

QSet<QString> targetNames(const QString &root);
QStringList closeExamWindows(const QString &root, int waitMs = 1500);
// 干净了返回 true；left 是还剩下的（最多 8 个名字）
bool wipe(const QString &root, QStringList *left = nullptr, int tries = 3);

} // namespace cleanup
