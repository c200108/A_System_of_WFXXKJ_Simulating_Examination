#pragma once
// 自检（对应 exam_client.py 的 --selftest）：不开主界面，把该跑的跑一小段，结果写成
// GBK 的文本报告（机房老师用记事本打开），退出码 0 = 通过。
//
//   StudentClient.exe --selftest 结果.txt --server 192.168.1.8:8000

#include <QString>
#include <QStringList>

namespace selftest {

struct Result {
    int code = 0;
    QStringList lines;
};

Result run(const QString &server, bool nameLogin);
int writeReport(const QString &path, const Result &r);   // 返回退出码

} // namespace selftest
