#pragma once
// 真实文件夹的快照 —— 客户端拍，服务器判。对应 client/snapshot.py，结构和网页版
// 仿真器交上来的完全一致：{"fs": {相对路径: 节点}, "recycle": {...}, "meta": {...}}。

#include <QJsonObject>
#include <QString>

namespace snapshot {

extern const char *const MARK;             // ".exam-root"

QString norm(const QString &path);
QJsonObject fileNode(const QString &path);
QJsonObject take(const QString &root);    // snapshot.snapshot(root)
QJsonObject recycleBin(const QString &root);

// 清空考试文件夹（两道闸：不能是盘符根目录；里面要有记号文件，否则要 force）。
// 出错返回给人看的原因，成功返回空串。
QString clearRoot(const QString &root, bool force = false);
void markRoot(const QString &root);
bool rmtreeForce(const QString &path);

} // namespace snapshot
