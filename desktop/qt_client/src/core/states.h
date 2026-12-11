#pragma once
// 把真实机器上的成果变成服务器判分器认识的"终态"。对应 client/states.py。
//
//   win   文件夹快照（加 logical_root 前缀）
//   wps   docx 段落模型 + 考试文件夹里的文件名
//   html  网页源码 {"files": {...}}
//   ai    对话记录 {"messages": [...]}
//   drag  摆放结果 {"placed": {...}}（IP 题加 real_ips）

#include <QJsonArray>
#include <QJsonObject>
#include <QString>
#include <QStringList>

namespace states {

QJsonObject prefixSnapshot(const QJsonObject &shot, const QString &logicalRoot);
QJsonObject webFiles(const QString &folder);
QStringList fileNames(const QString &root, int limit = 300);
QJsonObject stateFor(const QString &kind, const QString &root, const QString &openRel,
                     const QString &logicalRoot, const QJsonObject *shot = nullptr);
QJsonArray autoGraded(const QJsonArray &paper);
QStringList localIpv4();
QJsonObject collect(const QJsonArray &paper, const QString &root, const QString &logicalRoot,
                    const QJsonObject &chats = {}, const QJsonObject &drags = {});
// 交给服务器的那份：客观题原样，操作题换成 json.dumps({"state": 终态})
QJsonObject payload(const QJsonObject &answers, const QJsonObject &states);

// 和 Python json.dumps(obj, ensure_ascii=False) 一样的紧凑写法（", " 和 ": " 分隔）
QString pyDumps(const QJsonValue &v);

} // namespace states
