#include "ui/theme.h"

#include <QApplication>
#include <QFontDatabase>

namespace theme {

const QColor BG("#F4EFE6");
const QColor CARD("#FFFDF8");
const QColor LINE("#E6DDD0");
const QColor PRIMARY("#C2613F");
const QColor PRIMARY_HOVER("#A64E30");
const QColor PRIMARY_SOFT("#F8E9E1");
const QColor TEXT("#2B2520");
const QColor TEXT2("#6B5F53");
const QColor GREEN("#4E8A55");
const QColor RED("#B8432F");
const QColor AMBER("#B07A1E");
const QColor BRAND_FROM("#D9825B");
const QColor BRAND_TO("#B8553A");
const QColor BANNER_FROM("#E39A72");
const QColor BANNER_TO("#C2613F");

static QString g_family = QStringLiteral("Microsoft YaHei");

QString family() { return g_family; }

// 字体回退链：子集里没有的字（如班级名里的生僻字）按这个顺序找，避免系统默认退到宋体（衬线）
QStringList families()
{
    return {g_family, QStringLiteral("Microsoft YaHei UI"), QStringLiteral("Microsoft YaHei"),
            QStringLiteral("Segoe UI")};
}

void loadFonts()
{
    QString fam;
    for (const char *f : {":/fonts/SourceHanSansWF-Regular.otf", ":/fonts/SourceHanSansWF-Bold.otf"}) {
        int id = QFontDatabase::addApplicationFont(QString::fromLatin1(f));
        if (id >= 0 && fam.isEmpty()) {
            QStringList got = QFontDatabase::applicationFontFamilies(id);
            if (!got.isEmpty())
                fam = got.first();
        }
    }
    if (!fam.isEmpty())
        g_family = fam;
    // 子集里没有的字退到微软雅黑（Win7 起都有），再不行宋体
    QFont::insertSubstitutions(g_family, {QStringLiteral("Microsoft YaHei"), QStringLiteral("SimSun")});
    QFont base(g_family);
    base.setFamilies(families());
    base.setPixelSize(14);
    base.setHintingPreference(QFont::PreferNoHinting);
    QApplication::setFont(base);
}

QFont font(int px, bool bold)
{
    QFont f(g_family);
    f.setFamilies(families());
    f.setPixelSize(px);
    f.setBold(bold);
    f.setHintingPreference(QFont::PreferNoHinting);
    return f;
}

QLinearGradient diagonal(const QRectF &r, const QColor &from, const QColor &to)
{
    QLinearGradient g(r.topLeft(), r.bottomRight());
    g.setColorAt(0, from);
    g.setColorAt(1, to);
    return g;
}

QString hex(const QColor &c) { return c.name(QColor::HexRgb); }

} // namespace theme
