from datetime import date, datetime
from typing import Literal, Union

from pydantic import BaseModel, ConfigDict, Field

from .siteconfig import PaperSectionConf, site

# 分数：整数照旧是整数，按题型卷子平均赋分后可能带小数（2.29.0，40 题每题 2.5 分）
Num = Union[int, float]


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- 用户 ----------
class UserOut(ORMModel):
    id: int
    username: str
    name: str
    role: str
    grade_class: str = ""
    contact: str = ""
    is_active: bool
    can_delete: bool = False           # 能否删除题库等公共资源
    class_ids: list[int] = []          # 名下的班，管理员分配
    class_names: list[str] = []
    created_at: datetime | None = None
    last_login_at: datetime | None = None
    # 部署时建的那个系统管理员（ADMIN_USERNAME）：只有它能备份还原、一键更新
    is_root: bool = False
    avatar: str = ""                   # 2.36.0：头像文件名（/uploads/avatars/ 下），空 = 姓名首字
    bio: str = ""


class UserCreate(BaseModel):
    """长度下限故意不写在这里。

    pydantic 的校验失败会返回 422，detail 是一串英文结构体（"String should have
    at least 3 characters"），界面上只能显示成"请求失败"。用户名和密码的规则改在
    接口里用中文判，返回 400 + 一句人话，老师一眼就知道该怎么改。
    """

    username: str = Field(max_length=64)
    password: str = Field(max_length=64)
    name: str = ""
    role: str = "teacher"


class UserUpdate(BaseModel):
    """管理员改教师资料。字段都可选，只传要改的那几个。

    password 用来重置密码——系统里没存邮箱，老师忘了密码只能管理员帮着重置。
    """

    name: str | None = None
    role: str | None = None
    is_active: bool | None = None
    grade_class: str | None = Field(default=None, max_length=128)
    contact: str | None = Field(default=None, max_length=64)
    can_delete: bool | None = None
    # 传了就整体替换这位老师名下的班级；不传则不动
    class_ids: list[int] | None = None
    password: str | None = Field(default=None, max_length=64)  # 长度在接口里用中文判


class ProfileUpdate(BaseModel):
    """老师改自己的资料。只有这几项 —— 用户名、角色、启停都得管理员来。"""

    name: str | None = Field(default=None, max_length=64)
    grade_class: str | None = Field(default=None, max_length=128)
    contact: str | None = Field(default=None, max_length=64)
    bio: str | None = Field(default=None, max_length=255)      # 2.36.0 个人简介（通讯录里显示）


class PasswordChange(BaseModel):
    old_password: str
    new_password: str = Field(max_length=64)  # 长度在接口里用中文判


class UserBulkIn(BaseModel):
    """管理员批量处理勾选的账号。delete 是真删，不可恢复。"""

    ids: list[int] = Field(default_factory=list)
    action: Literal["delete", "disable", "enable"]


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


# ---------- 班级 ----------
class ClassOut(ORMModel):
    id: int
    grade: str
    name: str
    display: str = ""          # 「七年级1班」，界面和历史数据里用这个
    owner_id: int | None = None
    owner_name: str = ""
    is_active: bool = True
    student_count: int = 0
    # 上机座次表：image 图片（seat_url 直接打开）/ sheet 表格（走下载接口）/ 空串没传
    seat_kind: str = ""
    seat_name: str = ""
    seat_url: str = ""
    has_seat_sheet: bool = False   # 做过「在线座次」没有


class SeatSheetIn(BaseModel):
    """在线座次的表格 JSON：data / mergeCells / style / colWidths / rowHeights /
    seatRanges / zoneRanges ……由前端组织，服务端只管存、管大小。"""

    sheet: dict


class ClassLogIn(BaseModel):
    """课堂情况日志的一条：哪天上的课、标题（可空）、正文。"""

    lesson_date: date
    title: str = Field(default="", max_length=64)
    content: str = Field(default="", max_length=20000)


class ClassLogOut(BaseModel):
    id: int
    class_id: int
    lesson_date: date
    title: str
    content: str
    author_name: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class PointIn(BaseModel):
    """右键学生加分 / 减分：一次 -100 ~ 100，不能是 0。"""

    student_id: int
    delta: int = Field(ge=-100, le=100)
    reason: str = Field(default="", max_length=64)


class PointBulkIn(BaseModel):
    """座次表框选几位学生，一起加减分。"""

    student_ids: list[int] = Field(min_length=1, max_length=200)
    delta: int = Field(ge=-100, le=100)
    reason: str = Field(default="", max_length=64)


class PointOut(BaseModel):
    id: int
    student_id: int
    delta: int
    reason: str
    author_name: str
    created_at: datetime

    model_config = {"from_attributes": True}


class SeatPlanIn(BaseModel):
    """一键导入本班学生：在哪些格子排、怎么排。"""

    ranges: str = Field(max_length=2000)            # B2:B15, A4:H4, A1:D5
    zone: str = Field(default="", max_length=2000)  # 学困生区域
    alternate_gender: bool = False
    struggling_zone: bool = False
    shuffle: bool = True                            # False = 按学号顺序
    content: Literal["name", "no_name"] = "name"    # 格子里写姓名 / 学号 + 姓名
    skip: list[str] = Field(default_factory=list, max_length=20000)  # 合并单元格里的非左上角格
    seed: str | None = Field(default=None, max_length=64)


class ClassIn(BaseModel):
    grade: str = Field(max_length=16)
    name: str = Field(max_length=32)
    owner_id: int | None = None
    sort_order: int = 0


class ClassUpdate(BaseModel):
    grade: str | None = Field(default=None, max_length=16)
    name: str | None = Field(default=None, max_length=32)
    owner_id: int | None = None
    is_active: bool | None = None
    sort_order: int | None = None


class ClassBulkIn(BaseModel):
    """管理员批量删除班级。force 之前会先告诉你哪几个班里还有人。"""

    ids: list[int] = Field(default_factory=list)
    force: bool = False


class ClassBulkOwnerIn(BaseModel):
    """管理员批量分配班主任。owner_id 留空 = 批量取消分配。"""

    ids: list[int] = Field(default_factory=list)
    owner_id: int | None = None


class ClassBatchIn(BaseModel):
    """按年级批量建班：七年级 1~12 班一次建完。"""

    grade: str = Field(max_length=16)
    start: int = Field(default=1, ge=1, le=99)
    end: int = Field(default=12, ge=1, le=99)
    suffix: str = Field(default="班", max_length=8)


# ---------- 学生账号 ----------
class StudentOut(ORMModel):
    id: int
    student_no: str
    name: str
    class_id: int | None = None
    student_class: str = ""
    gender: str = ""                 # 男 / 女 / 空（选填）
    class_role: str = ""             # 班长 / 组长 / 空
    is_active: bool
    created_at: datetime | None = None


class StudentAdminOut(StudentOut):
    """老师 / 管理员看到的学生。多一个学困生标记 —— 那是学生隐私，学生自己的接口
    （登录、/api/student/me、首页）只给 StudentOut，看不到这一项。"""

    struggling: bool = False
    last_login_at: datetime | None = None   # 2.35.0 最近登录
    pwd_initial: bool | None = None         # 2.35.0 还在用初始密码；空 = 还没核对


class StudentCreate(BaseModel):
    """学号和密码的规则在接口里用中文判，这里只卡住结构上的长度上限。"""

    student_no: str = Field(max_length=32)
    name: str = Field(max_length=64)
    class_id: int | None = None  # 从下拉里选，不再手打班级名
    gender: str = Field(default="", max_length=8)     # 男 / 女，选填
    password: str = Field(default="", max_length=64)  # 留空则用初始密码 123456
    struggling: bool = False                          # 学困生（只老师看得到）


class StudentUpdate(BaseModel):
    """老师改学生资料。学号不在里面 —— 学号是身份，要换只能删了重建。"""

    name: str | None = Field(default=None, max_length=64)
    class_id: int | None = None
    gender: str | None = Field(default=None, max_length=8)
    class_role: str | None = Field(default=None, max_length=8)   # 班长 / 组长 / 空
    is_active: bool | None = None
    password: str | None = Field(default=None, max_length=64)
    struggling: bool | None = None                     # 学困生标记


class StudentBulkIn(BaseModel):
    ids: list[int] = Field(default_factory=list)
    # mark/unmark_struggling：批量设 / 取消学困生；set_male / set_female：批量设性别
    action: Literal["delete", "disable", "enable", "reset_password",
                    "mark_struggling", "unmark_struggling", "set_male", "set_female",
                    "move_class"]
    # move_class（2.35.0 批量调班）：调到哪个班
    class_id: int | None = None


class StudentBatchIn(BaseModel):
    """按班级粘一批学生进来，一行一个「学号 姓名」。"""

    class_id: int | None = None
    text: str = Field(max_length=100_000)


class StudentTokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    student: StudentOut


class StudentPasswordChange(BaseModel):
    old_password: str
    new_password: str = Field(max_length=64)


class StudentExamOut(BaseModel):
    """学生平台考试列表里的一场考试。没有 token 以外的任何答案线索。"""

    id: int
    title: str
    token: str
    total: int = 0
    submitted: bool = False
    score: Num | None = None          # 没交或老师关了看分数就是 None
    objective_score: Num | None = None
    subjective_score: Num | None = None
    full_score: Num | None = None     # 卷面总分；老卷子是 None，按百分制看
    pending_manual: bool = False      # 还有题等着老师批阅
    pending_count: int = 0            # 等老师批的题数（学生端「有 N 道题等老师批阅」）
    show_score: bool = True
    allow_retake: bool = False
    submitted_at: datetime | None = None
    created_at: datetime | None = None
    # 2.35.0 v2 学生端考试卡片：时长、发布老师、开考 / 截止、班内名次
    duration: str = ""
    owner_name: str = ""
    early_submit: bool = False
    open_at: datetime | None = None
    close_at: datetime | None = None
    state: str = "open"               # pending / open
    class_rank: int | None = None     # 只在给看分数时有
    # 全部交卷同学里的当前名次（和交卷页同一口径：每人取最高分）；只在给看分数时有
    rank: int | None = None
    rank_total: int | None = None
    class_count: int | None = None


class StudentHomeOut(BaseModel):
    """学生首页要的一小把数字，省得前端串好几个接口。"""

    student: StudentOut
    exam_total: int = 0
    exam_done: int = 0
    # 已出分的那几场考试的平均分，**折成百分制**：卷面总分各场不一样
    # （100 分的期末和 50 分的小测），直接平均出来的数没有意义。
    # 一场都没考、或者老师都关了"交卷后看分数"时是 None。
    exam_avg_score: Num | None = None
    typing_count: int = 0
    typing_best_speed: int = 0
    typing_avg_accuracy: int = 0
    pwd_initial: bool = False         # 2.35.0 还在用初始密码，首页提醒去改


# ---------- 题目 ----------
class OptionIn(BaseModel):
    label: str
    content: str


class OptionOut(ORMModel):
    label: str
    content: str


class QuestionBase(BaseModel):
    type: str
    stem: str
    answer: str = ""
    scope: str
    source: str = "自定义"
    image_url: str | None = None
    # 难度只用数字 1~5。不填就按题型和题干自动估一个（services/difficulty.py），
    # 省得老师为了加一道题先纠结难度该填几。
    difficulty: int | None = Field(default=None, ge=1, le=5)
    is_pinned: bool = False
    # 操作题可以挂一个仿真任务，挂上之后学生在网页里做、服务端自动判分
    sim_task_id: int | None = None


class QuestionCreate(QuestionBase):
    options: list[OptionIn] = []


class QuestionUpdate(BaseModel):
    type: str | None = None
    stem: str | None = None
    answer: str | None = None
    scope: str | None = None
    source: str | None = None
    image_url: str | None = None
    difficulty: int | None = Field(default=None, ge=1, le=5)
    is_pinned: bool | None = None
    sim_task_id: int | None = None
    options: list[OptionIn] | None = None


class QuestionOut(ORMModel):
    id: int
    code: str | None = None
    type: str
    stem: str
    answer: str
    scope: str
    source: str
    image_url: str | None = None
    difficulty: int = 3
    is_pinned: bool
    is_disabled: bool = False             # 停用的题组卷抽不到（2.27.0）
    # 挂着的仿真任务（只有操作题用）。sim_task 只带题型和标题，
    # 检查点不在这里 —— 那是答案
    sim_task_id: int | None = None
    sim_task: "SimBrief | None" = None
    options: list[OptionOut] = []
    created_at: datetime | None = None


class QuestionPage(BaseModel):
    total: int
    page: int
    page_size: int
    items: list[QuestionOut]


# ---------- 组卷 ----------
class PaperGenerateIn(BaseModel):
    title: str = Field(default_factory=lambda: site.paper.default_title)
    school: str = Field(default_factory=lambda: site.school.name)
    duration: str = Field(default_factory=lambda: site.paper.default_duration)
    counts: dict[str, int] = Field(default_factory=lambda: dict(site.paper.default_counts))
    # True = 按卷面结构出六个大题并给每题赋分（默认）；
    # False = 老的按题型自由组卷，不设分值，判分仍按正确率折百分制。
    by_sections: bool = True
    # 改过的题量，键是 "大题名/第几组"，只传改动过的那几个
    section_counts: dict[str, int] = Field(default_factory=dict)
    # 改过的大题分值，键是大题名；不传就用 config.yaml 里的
    section_scores: dict[str, int] = Field(default_factory=dict)
    # 2.35.0：页面上临时调过的卷面结构（加大题、删大题、调顺序、改每组题量和范围）。
    # 传了就整个替代 config.yaml 的 paper.sections，只管这一次组卷，不写回配置；
    # 题量就在各组的 count 里，section_counts 对它不起作用
    custom_sections: list[PaperSectionConf] | None = Field(default=None, max_length=20)
    scopes: list[str] | None = None       # 为空表示全部知识范围
    use_pinned: bool = Field(default_factory=lambda: site.paper.use_pinned)
    require_answer: bool = Field(default_factory=lambda: site.paper.require_answer)
    # 选择判断题乱序（含选项乱序）。不传就用 config.yaml 的 paper.shuffle_objective
    shuffle_objective: bool | None = None
    # 老字段：原来的「打乱选择题的选项顺序」。老版本教师端 APP 还会传它，
    # 只传了它的按它算（见 wants_shuffle）
    shuffle_options: bool | None = None
    seed: str | None = None               # 填了就可复现同一套卷子

    def wants_shuffle(self) -> bool:
        if self.shuffle_objective is not None:
            return self.shuffle_objective
        if self.shuffle_options is not None:
            return self.shuffle_options
        return site.paper.shuffle_objective
    save: bool = False


class PaperItemOut(BaseModel):
    """卷子里的一道题：选项和答案是打乱之后的最终样子。"""

    id: int
    code: str | None = None
    type: str
    stem: str
    answer: str = ""
    scope: str
    source: str = ""
    image_url: str | None = None
    difficulty: int = 3
    section: str = ""                     # 归属大题
    score: Num = 0                        # 本题分值，0 = 这份卷子没设分
    options: list[OptionOut] = []


class PaperGroupOut(BaseModel):
    # name 是大题名（「物联网实践与探索」），可能和题型不一样；
    # type 留着是为了不打断老前端，值和 name 相同。
    name: str = ""
    type: str
    score: Num = 0                        # 本大题总分
    items: list[PaperItemOut]


class PaperGenerateOut(BaseModel):
    paper_id: int | None = None
    title: str
    school: str = ""
    duration: str = ""
    code: str = ""                        # 卷号 NO.12345
    seed: str = ""
    total: int
    full_score: Num = 0                   # 卷面总分，0 = 这份卷子没设分
    by_sections: bool = False
    shuffle: bool = False                 # 选择判断题乱序：学生取卷时各自打乱
    tally: dict[str, int]                 # 各知识范围实际抽了几题
    warnings: list[str] = []
    groups: list[PaperGroupOut] = []      # 按大题分组，前端照着排版
    questions: list[PaperItemOut] = []    # 同样的题，拉平的顺序


class PaperOut(ORMModel):
    id: int
    title: str
    code: str = ""
    school: str = ""
    created_at: datetime | None = None
    question_count: int = 0
    exam_count: int = 0  # 用这份卷发过几场考试（删卷会连考试一起删，批量删前要提醒）


class PaperExportIn(BaseModel):
    """批量导出勾选的历史试卷：xlsx = 每份一个 Excel，html = 每份一个学生答题网页，both = 两种都要。"""

    ids: list[int] = Field(default_factory=list, max_length=100)
    fmt: Literal["xlsx", "html", "both"] = "xlsx"


# ---------- 考试 ----------
class ExamCreate(BaseModel):
    paper_id: int
    title: str | None = None              # 不填就用试卷标题
    # 发给哪些班。老师只能填自己名下的班；留空时：
    # 管理员 = 全体学生，老师 = 自己名下的全部班。
    target_class_ids: list[int] = Field(default_factory=list)
    is_open: bool = Field(default_factory=lambda: site.exam.defaults.is_open)
    allow_retake: bool = Field(default_factory=lambda: site.exam.defaults.allow_retake)
    show_score: bool = Field(default_factory=lambda: site.exam.defaults.show_score)
    show_answer: bool = Field(default_factory=lambda: site.exam.defaults.show_answer)
    early_submit: bool = False      # 允许提前交卷（不受一半门槛限制）
    # 2.28.0：考试时长（分钟，空 = 用试卷上的）、重考次数（0 = 不限）、交卷频率（分钟窗口 + 次数，0 = 不限）
    duration: str | None = Field(default=None, max_length=16)
    max_attempts: int | None = Field(default=None, ge=0, le=99)
    rate_window: int | None = Field(default=None, ge=0, le=1440)
    rate_max: int | None = Field(default=None, ge=0, le=99)
    # 2.35.0：开考 / 截止时间，空 = 不限
    open_at: datetime | None = None
    close_at: datetime | None = None


class ExamUpdate(BaseModel):
    title: str | None = None
    target_class_ids: list[int] | None = None
    is_open: bool | None = None
    allow_retake: bool | None = None
    show_score: bool | None = None
    show_answer: bool | None = None
    early_submit: bool | None = None
    # 2.28.0：考试时长（分钟，空 = 用试卷上的）、重考次数（0 = 不限）、交卷频率（分钟窗口 + 次数，0 = 不限）
    duration: str | None = Field(default=None, max_length=16)
    max_attempts: int | None = Field(default=None, ge=0, le=99)
    rate_window: int | None = Field(default=None, ge=0, le=1440)
    rate_max: int | None = Field(default=None, ge=0, le=99)
    open_at: datetime | None = None
    close_at: datetime | None = None


class ExamOut(ORMModel):
    id: int
    paper_id: int
    title: str
    token: str
    is_open: bool
    allow_retake: bool
    show_score: bool
    show_answer: bool
    early_submit: bool = False
    duration: str = ""             # 这场考试单独设的时长，空 = 用试卷上的
    paper_duration: str = ""       # 试卷上的时长（界面上提示「不改就用它」）
    max_attempts: int = 0
    rate_window: int = 0
    rate_max: int = 0
    target_classes: str = ""       # 班级名，逗号分隔；空串表示全体学生
    target_class_ids: list[int] = []
    created_at: datetime | None = None
    open_at: datetime | None = None   # 2.35.0 开考时间
    close_at: datetime | None = None  # 2.35.0 截止时间
    state: str = "open"               # closed / pending / ended / open
    submission_count: int = 0
    student_count: int = 0         # 交卷人数（一个人交几次算一个）
    avg_score: float | None = None
    full_score: Num = 0            # 卷面总分，0 = 老卷子（百分制）
    ungraded_count: int = 0        # 还有几份卷子的操作题没批完
    owner_name: str = ""
    # 能不能改设置／删除。老师看得到管理员发的考试，但只能查成绩
    can_edit: bool = True


class TakeQuestionOut(BaseModel):
    """发给学生的题目——没有 answer 字段，这是刻意的。"""

    id: int
    code: str | None = None
    type: str
    stem: str
    scope: str
    image_url: str | None = None
    score: Num = 0                        # 本题分值。卷面上本来就印着，不是答案线索
    options: list[OptionOut] = []
    # 2.27.0：多选题（画复选框）、填空题有几个空（画几个输入框）。只有形状，不是答案
    multi: bool = False
    blanks: int = 0
    # 仿真操作题的**初始环境**：学生得拿到它才有东西可操作。
    # 里面只有 id/kind/title/env，检查点（等同于答案）由 sim.sim_for_student()
    # 和 exam.strip_answers() 两道关卡挡在服务端，见 test_checks_never_reach_the_student。
    sim: dict | None = None


class TakeGroupOut(BaseModel):
    name: str = ""
    type: str
    score: Num = 0
    items: list[TakeQuestionOut]


class TakePaperOut(BaseModel):
    """学生打开链接看到的东西。"""

    title: str
    school: str = ""
    duration: str = ""
    code: str = ""
    total: int
    full_score: Num = 0
    early_submit: bool = False      # 老师开了「允许提前交卷」：前端不拦交卷
    # 选择判断题乱序：答题页按「考试 + 学生」各自打乱（题号顺序、选择题选项），
    # 交上来的仍是原选项字母
    shuffle: bool = False
    # 2.28.0：这一次取卷重抽出来的那一套的编号（没重抽是空串）；临时保存、交卷都带着它
    draw: str = ""
    groups: list[TakeGroupOut]


class SubmitIn(BaseModel):
    student_name: str = Field(default="", max_length=64)
    student_class: str = Field(default="", max_length=64)
    student_no: str = Field(default="", max_length=64)
    # 网页答题页（2.27.0）：从下拉里选的班级。交卷时核对姓名在不在这个班的名单里
    class_id: int | None = None
    # 2.28.0：答的是哪一份重抽的卷子（取卷时给的 draw），没有就是原卷
    draw: str = Field(default="", max_length=24)
    # 2.31.1：从开考到交卷用了多少秒（答题页、exe 报上来）。老页面不传就是空
    elapsed: int | None = None
    answers: dict[str, str] = {}


class SubmitOut(BaseModel):
    submitted: bool = True
    message: str = ""
    score: Num | None = None              # show_score 关掉时为 None
    right_count: int | None = None
    objective_count: int | None = None
    # 主客观分开报：操作题要老师看，学生先拿到客观题这一段
    objective_score: Num | None = None
    objective_total: Num | None = None
    subjective_total: Num | None = None
    full_score: Num | None = None
    pending_manual: int = 0               # 还有几道题等着老师评阅
    detail: list[dict] = []               # show_answer 关掉时为空
    # 2.28.0：这份成绩在全部交卷同学里排第几（每人取最高分），show_score 关掉时不给
    rank: int | None = None
    rank_total: int | None = None


class SubmissionOut(ORMModel):
    id: int
    student_name: str
    student_class: str
    student_no: str
    right_count: int
    objective_count: int
    score: Num
    objective_score: Num = 0
    objective_total: Num = 0
    subjective_score: Num = 0
    subjective_total: Num = 0
    full_score: Num = 0                   # 客观 + 主观满分，0 = 老卷子（百分制）
    pending_manual: int = 0               # 还有几道主观题没批
    graded_by_name: str = ""              # 谁批的
    can_grade: bool = True                # 当前这位老师批不批得了（只批自己带的班）
    graded_at: datetime | None = None
    submitted_at: datetime | None = None
    duration_sec: int | None = None       # 答卷用时（秒），老答卷为空


class IdsIn(BaseModel):
    """勾选的一批 id（批量删答卷等）。"""

    ids: list[int] = Field(default_factory=list, max_length=5000)


class ManualGradeIn(BaseModel):
    """老师给一份答卷的主观题赋分。键是题目 id，值是得分，超过本题满分按满分算。"""

    scores: dict[str, float] = Field(default_factory=dict)


# ---------- 导入 ----------
class ImportRowError(BaseModel):
    sheet: str
    row: int
    reason: str


class ImportResult(BaseModel):
    filename: str
    total: int
    success: int
    failed: int
    skipped: int
    by_type: dict[str, int]
    errors: list[ImportRowError]


class ImportLogOut(ORMModel):
    id: int
    filename: str
    total: int
    success: int
    failed: int
    skipped: int
    created_at: datetime | None = None
    operator: str = ""


# ---------- 字典 ----------
class DictItemOut(ORMModel):
    id: int
    category: str
    name: str
    sort_order: int
    is_active: bool


class DictItemIn(BaseModel):
    category: str
    name: str
    sort_order: int = 0


class StatsOut(BaseModel):
    total: int
    by_type: dict[str, int]
    by_scope: dict[str, int]
    by_difficulty: dict[str, int] = {}    # {"1": 12, "2": 40, ...}
    with_image: int
    pinned: int = 0
    disabled: int = 0                     # 停用的题数（2.27.0）
    sources: list[str] = []               # 题库里出现过的「来源」，供筛选下拉用


# ---------- 打字训练 ----------
class TypingConfigOut(BaseModel):
    """学生页开局要的配置。不含文本，文本按需从 /passage 取。"""

    school: str = ""
    difficulties: list[str] = []
    time_limits: list[int] = []
    default_difficulty: str = "简单"
    default_limit: int = 0
    # 2.24.0：各难度默认限时 {难度: 分钟}，选了难度就带出来
    default_limits: dict[str, int] = {}
    # 防刷规则，客户端拿来提前提示（真正把关的是服务端）
    min_done_ratio: float = 0
    submit_interval_sec: int = 0
    passage_per_minute: int = 0
    # 2.23.1：练习中多久同步一次输入内容（秒）。旧服务端没有这一项
    sync_interval_sec: float = 1.5
    # 2.37.3：教师端开了趣味打字游戏才有闯关游戏；旧服务端没有这一项，前端当作关
    games_enabled: bool = False


TYPING_ANSWER_MAX = 20000


class TypingSessionIn(BaseModel):
    """开始一次计分练习（2.23.1）。登录了的（学生平台、exe）班级姓名以账号为准，这两项不看。"""

    module: str = Field(max_length=16)          # 键盘 / 英文 / 中文
    difficulty: str = Field(default="", max_length=16)
    time_limit: int = Field(default=0, ge=0)    # 分钟；0 = 不限时（exe）
    student_name: str = Field(default="", max_length=64)
    student_class: str = Field(default="", max_length=64)
    lesson: str = Field(default="", max_length=16)  # 打字入门（键盘模块）练哪一课，见 services/keyboard_lessons.py
    article_id: int = Field(default=0, ge=0)        # 中文打字点名练的篇目（2.38.0）；0 = 随机拼段


class TypingSessionOut(BaseModel):
    session_id: str
    text: str
    time_limit: int = 0
    sync_interval_sec: float = 1.5
    # 打字入门（2.25.3）：[{text: 显示的字, keys: 要按的键}]，拼音短句那课 text 是汉字、keys 是拼音
    units: list[dict] = []
    lesson: str = ""
    difficulty: str = ""   # 实际难度：点名练篇目时以那一篇为准
    article: str = ""      # 篇目标题，随机拼段为空


class TypingProgressIn(BaseModel):
    """练习中途同步：输入框里现在的全部内容（键盘模块是按过的键依次排成的串）。"""

    session_id: str = Field(max_length=64)
    answer: str = Field(default="", max_length=TYPING_ANSWER_MAX)


class TypingRecordIn(BaseModel):
    """交成绩（2.23.1 起）：只交会话 id 和最终输入内容，速度、正确率、用时全由服务端算。

    2.23 及以前的客户端报的是 typed_chars / correct_chars / duration 这些统计数，
    一个 POST 就能造出任意成绩 —— 这些字段现在照收不误（免得旧客户端报 422 看不懂），
    但一律不看，没带 session_id 的直接回「请刷新网页或更新学生端」。
    """

    model_config = ConfigDict(extra="ignore")

    session_id: str = Field(default="", max_length=64)
    answer: str = Field(default="", max_length=TYPING_ANSWER_MAX)
    # 网页端带：这次练习在输入框里按了几次键（2.22.1）。None = exe，不查
    keystrokes: int | None = Field(default=None, ge=0)


class TypingResultOut(BaseModel):
    module: str
    difficulty: str = ""
    speed: int
    accuracy: int
    duration: int
    stars: int
    # 全校排名（同模块 + 同难度，每人只算最好的一次）；键盘模块没有，为空
    rank: int | None = None
    rank_total: int | None = None
    best_speed: int | None = None
    best_rank: int | None = None
    # 2.25.2：正确率太低（typing.min_accuracy）的不计成绩 —— counted=False，速度记 0，note 说原因
    counted: bool = True
    note: str = ""
    practice: bool = False   # 2.25.4：打字入门的练习结果，不交给老师
    # 2.37.4：本人同模块同难度最近 30 次成绩 [{at: 交卷时间, speed}]，按时间先后，含这次
    history: list[dict] = []


class TypingRecordOut(ORMModel):
    id: int
    student_name: str
    student_class: str
    module: str
    difficulty: str
    speed: int
    accuracy: int
    duration: int
    typed_chars: int
    stars: int
    article: str = ""
    created_at: datetime | None = None


class TypingRecordPage(BaseModel):
    """成绩页一页：总条数（筛选后）+ 这一页的行。"""

    total: int = 0
    items: list[TypingRecordOut] = []


class TypingStatsOut(BaseModel):
    total: int = 0
    students: int = 0
    avg_accuracy: int = 0
    avg_speed: int = 0
    avg_duration: int = 0
    by_module: dict[str, int] = {}
    accuracy_buckets: dict[str, int] = {}
    by_class: list[dict] = []


class TypingThemeIn(BaseModel):
    name: str = Field(min_length=1, max_length=32)


class TypingThemeUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=32)
    is_enabled: bool | None = None
    sort_order: int | None = None


class TypingThemeOut(ORMModel):
    id: int
    name: str
    is_enabled: bool
    sort_order: int
    is_builtin: bool
    # 各语言、各难度启用的文本有几段：{"chinese": {"简单": 12}, ...}
    counts: dict = Field(default_factory=dict)
    total: int = 0


class TypingTextIn(BaseModel):
    mode: str = Field(pattern="^(english|chinese)$")
    difficulty: str
    content: str
    theme_id: int | None = None  # 不给就归内置的「信息生活」


class TypingTextUpdate(BaseModel):
    difficulty: str | None = None
    content: str | None = None
    is_active: bool | None = None
    theme_id: int | None = None


class TypingTextOut(ORMModel):
    id: int
    mode: str
    difficulty: str
    content: str
    source: str
    is_active: bool
    theme_id: int | None = None
    title: str = ""
    author: str = ""
    origin: str = ""
    created_at: datetime | None = None


class TypingTextBulkIn(BaseModel):
    """批量处理勾选的文本。action 限死这几个，别的一律拒绝。theme：改到 theme_id 那个主题。"""

    ids: list[int] = Field(default_factory=list)
    action: Literal["delete", "enable", "disable", "theme"]
    theme_id: int | None = None


# ---------- 需求反馈 ----------
class FeedbackIn(BaseModel):
    author: str = Field(max_length=64)
    contact: str = Field(default="", max_length=64)
    category: str = "建议"
    content: str = Field(max_length=2000)
    # 配图：本地上传返回的 /uploads/... 路径，或者 http(s) 外链
    images: list[str] = Field(default_factory=list)


class FeedbackReplyOut(ORMModel):
    """一条回复。is_admin 用来在界面上给管理员的回复加个标记。"""

    id: int
    author: str
    is_admin: bool = False
    content: str
    created_at: datetime | None = None


class FeedbackOut(ORMModel):
    """公开展示用。**故意不含 contact** —— 联系方式只给管理端看。"""

    id: int
    author: str
    category: str
    content: str
    images: list[str] = []
    replies: list[FeedbackReplyOut] = []
    like_count: int = 0
    liked_by_me: bool = False
    # 只在管理端的列表里有值；公开列表永远是 approved，不必看
    status: str = "approved"
    created_at: datetime | None = None
    # 置顶（2.24.0）：现在是否置顶中、置顶到什么时候（空 = 不限期）
    pinned: bool = False
    pinned_until: datetime | None = None


class FeedbackPinIn(BaseModel):
    """置顶多久：0 = 不限期，1～30 天。"""

    days: int = Field(default=0, ge=0, le=30)


class FeedbackReplyIn(BaseModel):
    reply: str = Field(default="", max_length=2000)


class FeedbackReviewIn(BaseModel):
    """管理员审核一条反馈。拒绝时可以写个原因，只给管理端看。"""

    status: Literal["approved", "rejected", "pending"]
    note: str = Field(default="", max_length=255)


class FeedbackReviewBulkIn(BaseModel):
    ids: list[int] = Field(default_factory=list)
    status: Literal["approved", "rejected"]


# ---------- 更新日志 ----------
class ChangelogEntryIn(BaseModel):
    version: str = Field(max_length=32)
    released_on: date | None = None
    change_type: str                 # Added / Changed / Deprecated / Removed / Fixed / Security
    content: str = Field(max_length=1000)
    sort_order: int = 0


class ChangelogEntryOut(ORMModel):
    id: int
    version: str
    released_on: date
    change_type: str
    content: str
    sort_order: int


class ChangelogVersionOut(BaseModel):
    """一个版本一组，组内再按变动类型分。"""

    version: str
    released_on: date
    groups: list[dict] = []


# ---------- 仿真操作题 ----------
class SimBrief(ORMModel):
    """题库列表里显示用：这道题挂着哪个仿真任务。不含检查点。"""

    id: int
    kind: str
    title: str = ""


class SimTaskOut(ORMModel):
    """给老师的完整版，**含检查点**。学生那边走 sim.sim_for_student()。"""

    id: int
    kind: str
    title: str = ""
    env: dict = {}
    checks: list[dict] = []
    question_count: int = 0
    created_at: datetime | None = None


class SimTaskIn(BaseModel):
    kind: str = Field(pattern="^(win|wps|html|ai)$")
    title: str = Field(default="", max_length=128)
    env: dict = Field(default_factory=dict)
    checks: list[dict] = Field(default_factory=list)


class SimTaskUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=128)
    env: dict | None = None
    checks: list[dict] | None = None


class SimProposeIn(BaseModel):
    """老师把题做一遍，拿初始环境和终态的差异换一份检查点草稿。"""

    kind: str = Field(pattern="^(win|wps|html|ai)$")
    env: dict = Field(default_factory=dict)
    state: dict = Field(default_factory=dict)


class SimTryIn(BaseModel):
    """试判：拿一份终态跑一遍检查点，看看得几分。"""

    state: dict = Field(default_factory=dict)
    checks: list[dict] | None = None      # 不传就用库里存的


# ==================================================== 桌面客户端（desktop/）
class SignInIn(BaseModel):
    """学生端开机第一件事：报考号和姓名。没有密码 —— 学号不是秘密，
    这一步要挡的是"把卷子发给不该考的人"，不是身份认证。"""

    student_no: str = Field(max_length=32)
    name: str = Field(default="", max_length=64)


class StudentBrief(BaseModel):
    no: str
    name: str
    cls: str = ""


class ExamBrief(BaseModel):
    """给学生端列的那一行：够它显示和取卷，不含任何题目内容。"""

    id: int
    title: str
    token: str
    duration_min: int = 45
    submitted: bool = False
    can_take: bool = True


class SignInOut(BaseModel):
    student: StudentBrief
    exams: list[ExamBrief] = Field(default_factory=list)


# QuestionOut 里引用了下面才定义的 SimBrief，这里补一次解析。
# 不补的话某些 FastAPI 版本在生成 OpenAPI 时会报 "class not fully defined"。
QuestionOut.model_rebuild()
