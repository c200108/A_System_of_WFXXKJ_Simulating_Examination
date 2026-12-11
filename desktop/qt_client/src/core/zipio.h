#pragma once
// zip 读写（考试包 .ekb、答案包 .ans、.docx 都是 zip）。读自己解析（文件名的编码规矩和
// Python zipfile 一样），写用 Qt 自带的 QZipWriter。

#include <QByteArray>
#include <QString>
#include <QStringList>
#include <memory>

namespace zipio {

class ZipData;

class Reader {
public:
    explicit Reader(const QString &path);
    explicit Reader(const QByteArray &data);
    ~Reader();
    bool ok() const;                       // 是不是一个读得开的 zip
    QStringList names() const;             // 按包里记的先后（zipfile.namelist()）
    bool has(const QString &name) const;
    QByteArray read(const QString &name) const;   // 没有这一项返回空

private:
    void load();
    std::unique_ptr<ZipData> z;
    QStringList list;
    bool good = false;
};

struct Entry {
    QString name;
    QByteArray data;
};

// 写一个 deflate 压缩的 zip。返回成没成功。
bool write(const QString &path, const QList<Entry> &entries);

} // namespace zipio
