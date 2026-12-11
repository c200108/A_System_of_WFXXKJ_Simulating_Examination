#pragma once
// 无界面自动测试入口（不动系统鼠标、不截屏）：
//
//   StudentClient.exe --script 步骤.json [--shot-dir 目录] [其它参数照常]
//   StudentClient.exe --shot login --shot-dir 目录          只把起始页渲染成 PNG 就退出
//
// 每一步都在程序自己的事件循环里做：按钮直接 click()，别的控件发合成的鼠标 / 键盘事件
// （QApplication::sendEvent，效果同 QTest::mouseClick / keyClicks，但不链接 QtTest，
// 也不碰真实光标），截图用 QWidget::grab() 直接渲染。弹出的模态框照样能点：下一步在
// 动作之前就排好，模态框自己的事件循环里会接着跑。
//
// 步骤文件是一个 JSON 数组（或 {"steps": [...], "delay": 每步间隔毫秒, "timeout": 总超时秒}）：
//   {"click": "开始考试", "nth": 0, "in": "对象名"}   点按钮 / 选项 / 带这段字的控件；"optional": true 时找不到就跳过
//   {"type": "文字", "into": "占位提示或对象名", "nth": 0}  在输入框里逐字敲（不填 into 就敲给焦点控件）
//   {"key": "Enter"}                                  回车 / Tab / Esc / Backspace，发给焦点控件
//   {"combo": "九年级1班", "nth": 0}                   下拉框选这一项；"#2" 表示第 3 项
//   {"goto": "题干里的一段字"}                         答题页：按答题卡找到这道题（题序每人不同）
//   {"drag": "卡片上的字", "to": "热区编号 / id"}       拖拽题：卡片拖进热区
//   {"file": "路径"}                                  下一次「选文件」对话框直接返回这个路径
//   {"wait": 毫秒}
//   {"waitText": "交卷成功", "timeout": 秒}            等到界面上出现这段字（标签、按钮、输入框）
//   {"idle": 秒}                                       等后台请求都回来（页面先摆上次内容、后台更新完再断言）
//   {"expectText": "..."} / {"expectNoText": "..."}   断言，不满足就记日志并以 2 退出
//   {"resize": [宽, 高]} / {"maximize": true}
//   {"shot": "文件名"}                                 当前最上层窗口（有弹框就是弹框）存成 PNG
//   {"dump": "文件名"}                                 把界面上所有看得见的字写进文本文件（断言 / 排查用）
//   {"demoDone": {"result": {...}, "uploaded": true, "offline": false, "left": [], "msg": ""}}  直接摆出交卷完成页
//   {"quit": 退出码}
// 日志写在 shot-dir\script.log；出错退出码 2，超时 3。

#include <QJsonArray>
#include <QString>

class QWidget;

namespace script {

// main 里在主窗口 show() 之后调用。path 为空且 shotName 非空时，就是 --shot 模式
void start(const QString &path, const QString &shotDir, const QString &shotName, QWidget *mainWindow);

bool active();

// 「选文件」对话框之前先问一下：脚本给了路径就直接用，不弹系统对话框
QString takeFile();

// 脚本 demoExams 步给的考试列表：考试页拿它直接排版截图，不连服务器
QJsonArray demoExams();

} // namespace script
