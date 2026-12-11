#pragma once
// 学生端地址从哪来，对应 shell.py 的 server_from_name / slot_server / baked_server 和
// ui.py 的 default_server。优先级：
//
//   命令行 --server  >  exe 文件名「原名@地址.exe」 >  exe 里的地址槽
//                    >  本机上次保存的  >  打包时烤进去的

#include <QString>

namespace address {

// 从文件名（不带 .exe）里读地址：考试客户端@192.168.1.8_8080 → 192.168.1.8:8080
QString serverFromStem(const QString &stem);
QString serverFromName();          // 本 exe 的文件名
QString slotServer();              // 本 exe 里的地址槽（只读一次）
QString bakedServer();
bool bakedNameLogin();
QString buildStamp();
QString clientVersion();
QString defaultServer();           // 不含 --server，那个由启动参数盖

} // namespace address
