#pragma once
// 拖拽题的作答区，对应 client/dragboard.py：流程图补全、结构图热区、设备归类、
// 程序填空 / 排序、本机 IP 查询。图是服务端按原题重画的结构（框、线、热区、素材卡片），
// 这里照着画。状态就是一份映射 {"placed": {热区: [卡片]}}，每次松手改映射、整块重画。

#include <QFont>
#include <QHash>
#include <QJsonObject>
#include <QRectF>
#include <QStringList>
#include <QWidget>

#include <functional>

class QLabel;
class QLineEdit;

class DragBoard : public QWidget {
public:
    using Changed = std::function<void(const QJsonObject &)>;
    DragBoard(const QJsonObject &env, const QJsonObject &state, Changed onChange, QWidget *parent = nullptr);
    QSize sizeHint() const override;

    QString where(const QString &iid) const;
    void place(const QString &iid, const QString &sid);
    QString slotAt(const QPointF &p) const;

    // 自动测试（--script）用：按卡片上的字找卡片中心；按热区 id / 编号 / 框里的字找热区中心。找不到返回 (-1,-1)
    QPointF chipCenter(const QString &text) const;
    QPointF slotCenter(const QString &key) const;
    QStringList describe() const;          // 「卡片：…」「热区：id / 编号 / 里面放了什么」，dump 用

protected:
    void paintEvent(QPaintEvent *) override;
    void mousePressEvent(QMouseEvent *e) override;
    void mouseMoveEvent(QMouseEvent *e) override;
    void mouseReleaseEvent(QMouseEvent *e) override;

private:
    struct Chip {
        QString iid;
        QRectF r;
    };
    void layoutAll();                      // 算出所有卡片、热区的位置（不画）
    QSizeF chipSize(const QJsonObject &it) const;
    qreal palette();                       // 素材区，返回素材区的底
    void slotAreas(qreal top);
    qreal codeRows(qreal top);
    void putSlot(const QString &sid, const QRectF &r);
    void drawShape(QPainter &p, const QString &shape, const QRectF &r) const;
    void drawChip(QPainter &p, const Chip &c, const QPointF &offset = {}) const;

    QJsonObject env;
    QString mode;
    QHash<QString, QStringList> placed;
    Changed onChange;
    QHash<QString, QJsonObject> items, slotMap;
    QStringList itemOrder, slotOrder;
    QFont font, codeFont;
    qreal top = 0, boardH = 400, boardW = 720;
    QList<Chip> chips;
    QHash<QString, QRectF> slotBox;
    QString dragIid, dragFrom;
    QPointF dragStart, dragNow;
    bool dragging = false;
    QLabel *tipLabel = nullptr;
};

class IpBox : public QWidget {
public:
    IpBox(const QJsonObject &env, const QJsonObject &state, DragBoard::Changed onChange, QWidget *parent = nullptr);

private:
    void changed(bool first);
    DragBoard::Changed onChange;
    QLineEdit *edit;
    QLabel *hint;
};
