#pragma once
// 文本编码：记事本的三种存法（ANSI=GBK、UTF-8 可带 BOM、UTF-16 带 BOM）都要认，
// 考试记录.csv 要 GBK 落盘。对应 snapshot.read_text 和 store.log_sitting。
//
// 不用 QTextCodec：静态 Qt 里没编 CJK 编码表。走 Windows 自带的 936 / 54936 代码页。

#include <QByteArray>
#include <QString>
#include <optional>

namespace textio {

// 对应 snapshot.read_text 的解码顺序：UTF-8 BOM → UTF-16 BOM → utf-8 → gbk → gb18030。
// 都解不了返回空。
std::optional<QString> decodeText(const QByteArray &raw);
std::optional<QString> readText(const QString &path);

// 严格解码，有一个坏字节就失败
std::optional<QString> decodeUtf8Strict(const QByteArray &raw);
std::optional<QString> decodeCodePageStrict(const QByteArray &raw, unsigned codePage);

// 编码成 GBK，编不了的字换成 '?'（Python errors="replace"）
QByteArray encodeGbk(const QString &text);
// GBK 读回来，坏字节换成 U+FFFD
QString decodeGbkLoose(const QByteArray &raw);

// 这一段字能不能用 GBK 表示（Win7 字形规矩：界面上不出现 GBK 以外的字）
bool fitsGbk(const QString &text);

} // namespace textio
