#pragma once
// 考试包 .ekb 和答案包 .ans 的读写，对应 client/package.py。两种都是 zip：
//
//   .ekb  manifest.json + paper.json（没有答案、没有检查点）+ files/ + images/
//   .ans  answer.json（作答、每道操作题的终态、口令、考生、时间）+ snapshot.json（存档）
//
// 客户端不判分：分数在教师端算，这是根本的那道防线。

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QString>

namespace package {

class ExamPackage {
public:
    // 打不开（不是 zip、缺 manifest/paper、JSON 坏了）时 ok() 为假，error() 说原因
    explicit ExamPackage(const QString &path);
    bool ok() const { return good; }
    QString error() const { return err; }

    QString path;
    QJsonObject manifest;
    QJsonArray paper;
    bool tampered = false;

    QString title() const;
    int durationMin() const;
    bool earlySubmit() const;
    bool shuffle() const;
    QString examId() const;
    QString server() const;
    QString token() const;
    QString logicalRoot() const;
    QJsonArray roster() const;

    QHash<QString, QString> deployImages(const QString &dest) const;   // {包里的名字: 本地路径}
    int deployFiles(const QString &dest) const;

private:
    bool good = false;
    QString err;
};

// 写本机那份备份，返回写到哪了（out 的扩展名换成 .ans）。写不了返回空串。
QString writeAnswer(const QString &out, const ExamPackage &pack, const QJsonObject &student,
                    const QJsonObject &answers, const QJsonObject &snapshot,
                    const QString &started, const QString &client,
                    const QJsonObject &states = {});

// 答卷用时（秒）= 交卷时刻 - 开考时刻；对不上返回 -1（Python 里是 None）
int answerSeconds(const QJsonObject &answer);

// (answer.json, snapshot.json)。读不了 ok=false
bool readAnswer(const QString &path, QJsonObject &answer, QJsonObject &shot);

} // namespace package
