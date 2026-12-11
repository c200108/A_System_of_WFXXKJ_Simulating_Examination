#include "app/app.h"

#include "core/address.h"
#include "core/api.h"
#include "core/cleanup.h"
#include "core/desk.h"
#include "core/pathutil.h"
#include "core/snapshot.h"
#include "core/states.h"
#include "core/store.h"
#include "ui/common.h"
#include "ui/exampage.h"
#include "ui/login.h"
#include "ui/shellpage.h"
#include "ui/theme.h"

#include <QCloseEvent>
#include <QFileInfo>
#include <QIcon>
#include <QVBoxLayout>

App::App(const QString &root, const QString &out, const QString &srv, bool byName)
    : examRoot(root), outDir(out), server(api::norm(srv)), nameLogin(byName)
{
    setWindowTitle(QString::fromUtf8(desk::APP_NAME));
    setAttribute(Qt::WA_StyledBackground);
    setStyleSheet(QStringLiteral("App{background:%1;}").arg(theme::hex(theme::BG)));
    lay = new QVBoxLayout(this);
    lay->setContentsMargins(0, 0, 0, 0);
    lay->setSpacing(0);
    resize(1180, 760);
    setMinimumSize(900, 620);
    showLogin();
}

void App::swap(QWidget *page)
{
    ui::TraceScope ts(QStringLiteral("换页 ") + QString::fromLatin1(page->metaObject()->className()));
    if (frame) {
        lay->removeWidget(frame);
        frame->hide();
        frame->deleteLater();
    }
    frame = page;
    lay->addWidget(page);
    page->show();
}

void App::showLogin() { swap(new LoginPage(this)); }

void App::enterShell(const QString &page) { swap(new ShellPage(this, page)); }

void App::signOut()
{
    token.clear();
    student = {};
    pageCache.clear();
    typingCache.clear();
    showLogin();
}

void App::startExam(std::shared_ptr<package::ExamPackage> p)
{
    // 每场考试都是全新环境：先把上一场留下的东西连窗口一起清掉，再铺
    pack = std::move(p);
    // 考完回来考试列表、首页的数字都会变：上次的不能再先摆出来
    pageCache.remove(QStringLiteral("exams"));
    pageCache.remove(QStringLiteral("home"));
    if (server.isEmpty())
        server = pack->server();
    QString why;
    ui::TraceScope ts(QStringLiteral("进入考试（清场+铺素材+建考试页）"));
    { ui::TraceScope t1(QStringLiteral("cleanup::wipe")); cleanup::wipe(examRoot); }
    { ui::TraceScope t1(QStringLiteral("snapshot::clearRoot")); why = snapshot::clearRoot(examRoot, true); }
    if (why.isEmpty()) {
        ui::TraceScope t1(QStringLiteral("铺素材+配图"));
        snapshot::markRoot(examRoot);
        pack->deployFiles(examRoot);
        // 配图摊到临时目录：它不是考场素材，混进考试文件夹会被快照拍进去
        pictures = pack->deployImages(pathutil::join(outDir, QStringLiteral("配图")));
    }
    if (!why.isEmpty()) {
        ui::error(this, QStringLiteral("准备考场失败"),
                  QStringLiteral("%1\n\n考试文件夹：%2\n请叫监考老师处理。").arg(why, examRoot));
        return;
    }
    swap(new ExamPage(this));
}

void App::backToShell()
{
    // 登录过就回主界面；离线开考的只能退出程序
    if (!token.isEmpty())
        enterShell(QStringLiteral("exam"));
    else
        close();
}

App::UploadJob App::uploadJob(const QString &serverOverride) const
{
    UploadJob j;
    j.outDir = outDir;
    j.server = api::norm(serverOverride).isEmpty() ? server : api::norm(serverOverride);
    j.token = pack ? pack->token() : QString();
    j.student = student;
    return j;
}

QPair<bool, QString> App::upload(const UploadJob &job, const QString &path, const QJsonObject *answersIn,
                                 const QJsonObject &gotIn, QJsonObject *result)
{
    if (job.server.isEmpty())
        return {false, QStringLiteral("没有学生端地址")};
    QJsonObject student = job.student, answers, got = gotIn;
    QString token = job.token;
    QJsonObject answer, shot;
    bool haveAnswer = package::readAnswer(path, answer, shot);
    if (!answersIn) {
        if (!haveAnswer)
            return {false, QStringLiteral("读不了本地答案包：%1").arg(QFileInfo(path).fileName())};
        answers = answer.value("answers").toObject();
        if (answer.contains("student") && !answer.value("student").toObject().isEmpty())
            student = answer.value("student").toObject();
        if (!answer.value("token").toString().isEmpty())
            token = answer.value("token").toString();
        got = answer.value("states").toObject();
    } else {
        answers = *answersIn;
    }
    if (token.isEmpty())
        return {false, QStringLiteral("这份答卷里没有考试口令，只能由老师手工收取")};
    // 答卷用时按 .ans 里记的开考、交卷时刻算（补传也一样）
    int elapsed = haveAnswer ? package::answerSeconds(answer) : -1;
    api::SubmitResult r = api::submit(job.server, token, student, states::payload(answers, got), api::TIMEOUT, elapsed);
    store::markUploaded(job.outDir, QFileInfo(path).fileName(), r.ok, r.msg);
    if (result)
        *result = r.got;
    return {r.ok, r.msg};
}

QPair<int, int> App::retryPending(const UploadJob &job)
{
    QStringList todo = store::pendingUploads(job.outDir);
    int done = 0;
    for (const QString &p : todo)
        done += upload(job, p, nullptr).first ? 1 : 0;
    return {done, int(todo.size())};
}

void App::closeEvent(QCloseEvent *e)
{
    auto *exam = qobject_cast<ExamPage *>(frame);
    if (exam && !exam->submitted()) {
        exam->unshrink();         // 缩着的置顶小窗口会把确认框挡在后面
        if (!ui::ask(this, QStringLiteral("退出"),
                     QStringLiteral("考试还没交卷，确定要退出吗？\n（答案已存草稿，重开可以接着考）"),
                     QStringLiteral("退出"), QStringLiteral("继续考试"))) {
            e->ignore();
            return;
        }
    }
    e->accept();
}
