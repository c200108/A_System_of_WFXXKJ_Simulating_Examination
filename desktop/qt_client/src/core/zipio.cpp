#include "core/zipio.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <private/qzipwriter_p.h>

#include <QtZlib/zlib.h>

#include <windows.h>

// 读 zip 自己来，不用 QZipReader：它的 fileData(名字) 按本机代码页（中文系统是 GBK）
// 解文件名，而目录表是按 UTF-8 解的 —— 包里带中文名的文件（「files/职业教育.docx」）
// 列得出来、读出来却是空的。这里照 Python zipfile 的规矩：有 UTF-8 标记按 UTF-8，
// 没有按 cp437 解名字；只支持「不压缩」和 deflate 两种（考试包、docx 只用这两种）。

namespace zipio {

class ZipData {
public:
    QByteArray all;
    struct Item {
        QString name;
        quint16 method = 0;
        quint32 csize = 0, usize = 0, local = 0;
    };
    QList<Item> items;
};

static quint16 u16(const QByteArray &b, qint64 at)
{
    return quint16(uchar(b[int(at)]) | (uchar(b[int(at) + 1]) << 8));
}

static quint32 u32(const QByteArray &b, qint64 at)
{
    return quint32(u16(b, at)) | (quint32(u16(b, at + 2)) << 16);
}

static QString decodeName(const QByteArray &raw, bool utf8)
{
    UINT cp = utf8 ? CP_UTF8 : 437;
    int n = MultiByteToWideChar(cp, 0, raw.constData(), raw.size(), nullptr, 0);
    QString out(n, Qt::Uninitialized);
    MultiByteToWideChar(cp, 0, raw.constData(), raw.size(), reinterpret_cast<wchar_t *>(out.data()), n);
    return out;
}

static bool parse(ZipData &z)
{
    const QByteArray &b = z.all;
    if (b.size() < 22)
        return false;
    // 从尾巴往前找「目录结束」记录（后面可能跟着最多 64KB 的注释）
    qint64 eocd = -1;
    for (qint64 i = b.size() - 22; i >= 0 && i >= b.size() - 22 - 65535; --i) {
        if (u32(b, i) == 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0)
        return false;
    quint16 count = u16(b, eocd + 10);
    quint32 cdOffset = u32(b, eocd + 16);
    quint32 cdSize = u32(b, eocd + 12);
    // 前面拼了别的东西的（自解压包）：按目录实际位置修正
    qint64 shift = eocd - qint64(cdOffset) - qint64(cdSize);
    if (shift < 0)
        return false;
    qint64 at = qint64(cdOffset) + shift;
    for (int n = 0; n < count; ++n) {
        if (at + 46 > b.size() || u32(b, at) != 0x02014b50)
            return false;
        quint16 flags = u16(b, at + 8);
        ZipData::Item it;
        it.method = u16(b, at + 10);
        it.csize = u32(b, at + 20);
        it.usize = u32(b, at + 24);
        quint16 nlen = u16(b, at + 28), xlen = u16(b, at + 30), clen = u16(b, at + 32);
        it.local = quint32(u32(b, at + 42) + shift);
        if (at + 46 + nlen > b.size())
            return false;
        it.name = decodeName(b.mid(int(at + 46), nlen), flags & 0x800);
        z.items << it;
        at += 46 + nlen + xlen + clen;
    }
    return true;
}

static bool inflateRaw(const QByteArray &in, quint32 expect, QByteArray &out)
{
    z_stream zs = {};
    if (inflateInit2(&zs, -MAX_WBITS) != Z_OK)
        return false;
    out.resize(int(expect));
    zs.next_in = reinterpret_cast<Bytef *>(const_cast<char *>(in.constData()));
    zs.avail_in = uInt(in.size());
    zs.next_out = reinterpret_cast<Bytef *>(out.data());
    zs.avail_out = uInt(out.size());
    int ret = inflate(&zs, Z_FINISH);
    // 目录里记的大小不对时（少见），按实际解出来的长度
    while (ret == Z_BUF_ERROR && zs.avail_out == 0) {
        int done = out.size();
        out.resize(done * 2 + 65536);
        zs.next_out = reinterpret_cast<Bytef *>(out.data() + done);
        zs.avail_out = uInt(out.size() - done);
        ret = inflate(&zs, Z_FINISH);
    }
    out.resize(int(zs.total_out));
    inflateEnd(&zs);
    return ret == Z_STREAM_END;
}

Reader::Reader(const QString &path) : z(new ZipData)
{
    QFile f(path);
    if (f.open(QIODevice::ReadOnly))
        z->all = f.readAll();
    load();
}

Reader::Reader(const QByteArray &data) : z(new ZipData)
{
    z->all = data;
    load();
}

Reader::~Reader() = default;

void Reader::load()
{
    good = parse(*z);
    if (!good) {
        z->items.clear();
        return;
    }
    for (const auto &it : z->items)
        list << it.name;
}

bool Reader::ok() const { return good; }
QStringList Reader::names() const { return list; }
bool Reader::has(const QString &name) const { return list.contains(name); }

QByteArray Reader::read(const QString &name) const
{
    if (!good)
        return {};
    // 同名的取最后一个（zipfile.getinfo 也是后写的盖掉先写的）
    for (int i = z->items.size() - 1; i >= 0; --i) {
        const auto &it = z->items[i];
        if (it.name != name)
            continue;
        const QByteArray &b = z->all;
        qint64 at = it.local;
        if (at + 30 > b.size() || u32(b, at) != 0x04034b50)
            return {};
        qint64 start = at + 30 + u16(b, at + 26) + u16(b, at + 28);
        if (start + qint64(it.csize) > b.size())
            return {};
        QByteArray raw = b.mid(int(start), int(it.csize));
        if (it.method == 0)
            return raw;
        if (it.method == 8) {
            QByteArray out;
            return inflateRaw(raw, it.usize, out) ? out : QByteArray();
        }
        return {};
    }
    return {};
}

bool write(const QString &path, const QList<Entry> &entries)
{
    QDir().mkpath(QFileInfo(path).absolutePath());
    QZipWriter w(path);
    if (w.status() != QZipWriter::NoError)
        return false;
    w.setCompressionPolicy(QZipWriter::AlwaysCompress);
    for (const auto &e : entries)
        w.addFile(e.name, e.data);
    w.close();
    return w.status() == QZipWriter::NoError;
}

} // namespace zipio
