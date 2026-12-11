#pragma once
// 一棵小小的 XML 树，接口照 Python xml.etree.ElementTree 来，docx.py 才能逐行照搬：
//
//   tag    "{命名空间}本名"，没有命名空间就是本名
//   attr   同上：w:val → "{…main}val"，不带前缀的 cx → "cx"
//   text   第一个子元素之前的文字（ET 的 .text）
//   find   只找直接子元素；支持 "a/b" 这种路径和 ".//x"（任意深度，不含自己）
//   iter   深度优先，含自己（ET 的 .iter(tag)）

#include <QByteArray>
#include <QHash>
#include <QString>
#include <memory>
#include <vector>

namespace xml {

struct Node {
    QString tag;
    QHash<QString, QString> attrs;
    QString text;
    bool hasText = false;                  // ET 里没有文字时 .text 是 None
    std::vector<std::unique_ptr<Node>> children;

    const Node *find(const QString &path) const;
    QString get(const QString &key, const QString &def = QString()) const;
    bool has(const QString &key) const { return attrs.contains(key); }
    std::vector<const Node *> iter(const QString &tag = QString()) const;
};

// 解析失败（不是合法 XML）返回空指针，对应 ET.ParseError
std::unique_ptr<Node> parse(const QByteArray &data);

} // namespace xml
