#pragma once
// 界面配色和字体。全局只用「书卷」这一套颜色，不出现蓝色：
//
//   底色 #F4EFE6   卡片 #FFFDF8   描边 #E6DDD0
//   主色 #C2613F   主色悬停 #A64E30   主色浅底 #F8E9E1
//   正文 #2B2520   次要文字 #6B5F53
//
// 登录页左侧品牌区、首页欢迎横幅用柔和橙色斜向渐变（左上 → 右下），白字。
// 字体一律思源黑体（嵌在 exe 里的子集），缺字自动退到系统的微软雅黑。

#include <QColor>
#include <QFont>
#include <QLinearGradient>
#include <QString>
#include <QStringList>

namespace theme {

extern const QColor BG, CARD, LINE, PRIMARY, PRIMARY_HOVER, PRIMARY_SOFT, TEXT, TEXT2;
extern const QColor GREEN, RED, AMBER;
extern const QColor BRAND_FROM, BRAND_TO;       // 登录页品牌区 #D9825B → #B8553A
extern const QColor BANNER_FROM, BANNER_TO;     // 首页横幅 #E39A72 → #C2613F

QString family();                               // 嵌入字体的族名
QStringList families();                         // 回退链：思源黑体 → 微软雅黑
void loadFonts();                               // 程序一开始调一次
QFont font(int px, bool bold = false);
QLinearGradient diagonal(const QRectF &r, const QColor &from, const QColor &to);
QString hex(const QColor &c);

} // namespace theme
