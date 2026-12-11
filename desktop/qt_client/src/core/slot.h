#pragma once
// exe 里的「地址槽」，对应 client/slot.py 和服务端 backend/app/services/client_exe.py。
//
// 版本信息资源里「备注」一栏留一段固定长度的占位：标记 + 120 个 '~'，UTF-16LE。
// 网站导出时把占位换成地址（不够长的补 '~'，总长不变），exe 别的字节一个不动。
// 三边（Python 客户端、服务端、这里）的标记、长度、填充字符必须一致。
//
// **整段标记不能以 UTF-16 的形式出现在 exe 的别处**，否则 find 会找到两处、当没有槽。
// 所以这里的标记用窄字符拆开写，运行时再拼。

#include <QByteArray>
#include <QString>
#include <optional>

namespace slot {

extern const int SIZE;      // 120

QString mark();             // 拼好的标记文本
QString placeholder();      // 标记 + 120 个 ~
bool valid(const QString &addr);
QList<int> find(const QByteArray &data);
// 没有槽 → nullopt；有槽没写（还是占位）→ 空串
std::optional<QString> read(const QByteArray &data);
// 写进去，失败时 err 给原因、返回空
QByteArray write(const QByteArray &data, const QString &addr, QString *err = nullptr);
std::optional<QString> readFile(const QString &path);

} // namespace slot
