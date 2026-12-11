#include "core/pathutil.h"

#include <QDir>
#include <QDirIterator>

#include <algorithm>

namespace pathutil {

QString suffix(const QString &name)
{
    int i = name.lastIndexOf(QLatin1Char('.'));
    if (0 < i && i < name.size() - 1)
        return name.mid(i);
    return QString();
}

static int comparePath(const QString &a, const QString &b)
{
    const QStringList pa = a.toLower().split(QLatin1Char('/'));
    const QStringList pb = b.toLower().split(QLatin1Char('/'));
    for (int i = 0; i < qMin(pa.size(), pb.size()); ++i) {
        // Python 按码位比；这里按 UTF-16 码元比，BMP 以内两者一样
        int c = QString::compare(pa[i], pb[i], Qt::CaseSensitive);
        if (c)
            return c;
    }
    return pa.size() - pb.size();
}

void sortLikePath(QStringList &rels)
{
    std::stable_sort(rels.begin(), rels.end(),
                     [](const QString &a, const QString &b) { return comparePath(a, b) < 0; });
}

QStringList rglobSorted(const QString &root)
{
    QStringList out;
    QDir base(root);
    if (!base.exists())
        return out;
    QDirIterator it(root, QDir::AllEntries | QDir::Hidden | QDir::System | QDir::NoDotAndDotDot,
                    QDirIterator::Subdirectories);
    while (it.hasNext()) {
        it.next();
        out << base.relativeFilePath(it.filePath());
    }
    sortLikePath(out);
    return out;
}

QString join(const QString &root, const QString &rel)
{
    if (rel.isEmpty())
        return root;
    QString r = root;
    if (!r.endsWith(QLatin1Char('/')) && !r.endsWith(QLatin1Char('\\')))
        r += QLatin1Char('/');
    return r + rel;
}

} // namespace pathutil
