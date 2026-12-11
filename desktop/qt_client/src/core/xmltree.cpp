#include "core/xmltree.h"

#include <QXmlStreamReader>

namespace xml {

static QString qualified(const QStringRef &ns, const QStringRef &name)
{
    if (ns.isEmpty())
        return name.toString();
    return QLatin1Char('{') + ns.toString() + QLatin1Char('}') + name.toString();
}

static void walkAll(const Node *n, const QString &tag, std::vector<const Node *> &out)
{
    if (tag.isEmpty() || n->tag == tag)
        out.push_back(n);
    for (const auto &c : n->children)
        walkAll(c.get(), tag, out);
}

std::vector<const Node *> Node::iter(const QString &t) const
{
    std::vector<const Node *> out;
    walkAll(this, t, out);
    return out;
}

QString Node::get(const QString &key, const QString &def) const
{
    auto it = attrs.constFind(key);
    return it == attrs.constEnd() ? def : it.value();
}

// 把 "{ns}a/{ns}b" 按 / 切开，花括号里的 / 不算
static QStringList splitPath(const QString &path)
{
    QStringList out;
    QString cur;
    int depth = 0;
    for (QChar c : path) {
        if (c == QLatin1Char('{'))
            ++depth;
        else if (c == QLatin1Char('}'))
            --depth;
        if (c == QLatin1Char('/') && depth == 0) {
            out << cur;
            cur.clear();
        } else {
            cur += c;
        }
    }
    out << cur;
    return out;
}

const Node *Node::find(const QString &path) const
{
    if (path.startsWith(QLatin1String(".//"))) {
        QString tag = path.mid(3);
        for (const auto &c : children) {
            auto all = c->iter(tag);
            if (!all.empty())
                return all.front();
        }
        return nullptr;
    }
    const Node *cur = this;
    for (const QString &step : splitPath(path)) {
        const Node *next = nullptr;
        for (const auto &c : cur->children) {
            if (c->tag == step) {
                next = c.get();
                break;
            }
        }
        if (!next)
            return nullptr;
        cur = next;
    }
    return cur;
}

std::unique_ptr<Node> parse(const QByteArray &data)
{
    QXmlStreamReader r(data);
    r.setNamespaceProcessing(true);
    std::unique_ptr<Node> root;
    std::vector<Node *> stack;
    while (!r.atEnd()) {
        auto tok = r.readNext();
        if (tok == QXmlStreamReader::StartElement) {
            auto node = std::make_unique<Node>();
            node->tag = qualified(r.namespaceUri(), r.name());
            for (const auto &a : r.attributes())
                node->attrs.insert(qualified(a.namespaceUri(), a.name()), a.value().toString());
            Node *raw = node.get();
            if (stack.empty()) {
                if (root)
                    return nullptr;
                root = std::move(node);
            } else {
                stack.back()->children.push_back(std::move(node));
            }
            stack.push_back(raw);
        } else if (tok == QXmlStreamReader::EndElement) {
            if (!stack.empty())
                stack.pop_back();
        } else if (tok == QXmlStreamReader::Characters || tok == QXmlStreamReader::EntityReference) {
            // ET 的 .text 只是第一个子元素之前的那段；之后的算子元素的 tail，docx 用不上
            if (!stack.empty() && stack.back()->children.empty()) {
                stack.back()->text += r.text();
                stack.back()->hasText = true;
            }
        }
    }
    if (r.hasError() || !root)
        return nullptr;
    return root;
}

} // namespace xml
