/**
 * v2 教师后台的侧栏菜单与页头文案（2.35.0）。
 *
 * 菜单项和 v1 顶栏一一对应，没有增减功能；只是把「题库 / 考试 / 学生」工作台里的
 * 子功能（打字学情、班级）在侧栏上也单独露出来，点进去就是对应的标签页（?panel=）。
 */

/** need: 'user' 登录才显示；'admin' 只给管理员；空 = 谁都能看（反馈） */
export const NAV = [
  {
    group: '',
    items: [{ key: 'home', icon: 'home', label: '工作台', to: '/js/home', need: 'user' }]
  },
  {
    group: '教学',
    items: [
      { key: 'paper', icon: 'paper', label: '组卷', to: '/js/paper', need: 'user' },
      { key: 'bank', icon: 'bank', label: '题库', to: '/js/bank', need: 'user' },
      { key: 'exams', icon: 'exam', label: '考试', to: '/js/exams', need: 'user' },
      { key: 'typing', icon: 'key', label: '打字学情', to: '/js/typing', need: 'user' },
      // 2.36.0 实时通讯：教师之间私聊、群聊、只读频道，互传文件
      { key: 'chat', icon: 'msg', label: '实时通讯', to: '/js/chat', need: 'user' }
    ]
  },
  {
    group: '班级与学生',
    items: [
      { key: 'students', icon: 'stu', label: '学生', to: '/js/students', need: 'user' },
      { key: 'classes', icon: 'cls', label: '班级', to: '/js/classes', need: 'user' }
    ]
  },
  {
    group: '数据',
    items: [
      { key: 'scores', icon: 'chart', label: '成绩分析', to: '/js/scores', need: 'user' },
      { key: 'api', icon: 'api', label: 'API 数据', to: '/js/api', need: 'user' }
    ]
  },
  {
    group: '系统',
    items: [
      { key: 'feedback', icon: 'chat', label: '反馈', to: '/js/feedback' },
      { key: 'changelog', icon: 'log', label: '更新日志', to: '/js/changelog', need: 'admin' },
      { key: 'users', icon: 'user', label: '账号', to: '/js/users', need: 'admin' },
      { key: 'profile', icon: 'user', label: '我的账号', to: '/js/profile', need: 'user' },
      { key: 'settings', icon: 'set', label: '系统设置', to: '/js/settings', need: 'user' }
    ]
  }
]

/** 页头：标题、所属分组、一句说明。按路径前缀匹配，越长越优先 */
const HEADS = [
  ['/js/home', '', '工作台', ''],
  ['/js/scores', '数据', '成绩分析', '按考试查看分数分布、知识掌握和每题得分率。'],
  ['/js/settings', '系统', '系统设置', '界面与字体、数据备份、系统更新、学生客户端、本机界面和数据回收站。'],
  ['/js/paper', '教学', '组卷', '按大题设好题量和分值，抽题生成试卷，可存档、导出。'],
  ['/js/bank', '教学', '题库', '全校共用的题目：筛选、编辑、停用，组卷时从这里抽题。'],
  ['/js/typing', '教学', '打字学情', '学生打字练习的成绩排名和正确率分布。'],
  ['/js/chat', '教学', '实时通讯', '教师之间私聊、群聊和只读频道，可互传文件；文件存入个人云盘空间，随时下载。'],
  ['/js/exams', '教学', '考试', '把存档的试卷发布成考试，学生打开链接直接答题，判分在服务器上做，成绩自动汇总。'],
  ['/js/classes', '班级与学生', '班级', '班级决定谁能给谁发考试：老师只能给自己名下的班发，管理员发的考试全体学生都收得到。'],
  ['/js/students/', '班级与学生', '学生学情', '这名学生的考试和打字记录。'],
  ['/js/students', '班级与学生', '学生', '管理学生账号；学生用「班级 + 姓名」登录，初始密码 123456。'],
  ['/js/api/', '数据', 'API 数据', '这个接口收到的数据、统计和导出。'],
  ['/js/api', '数据', 'API 数据', '给第三方教学网页建接口，收集学生提交的数据。'],
  ['/js/feedback', '系统', '反馈', '需求和问题反馈，管理员可以回复、置顶。'],
  ['/js/changelog', '系统', '更新日志', '系统各版本的改动记录。'],
  ['/js/users', '系统', '账号', '教师和管理员账号，以及个人云盘空间分配。'],
  ['/js/profile', '系统', '我的账号', '个人资料、密码、登录记录和个人云盘。']
]

/** 工作台里的子标签单独有标题（侧栏上也是单独一项） */
const PANEL_HEADS = {
  'import@/js/bank': ['教学', '题库', '上传 Excel 或 CSV 模板文件，批量导入题目；重复的题自动跳过。'],
  'sims@/js/bank': ['教学', '题库', 'Windows、WPS、网页、AI 工具等仿真环境和判分规则。'],
  'typing-texts@/js/bank': ['教学', '题库', '打字练习用的文章，按模式、难度和主题管理。']
}

export function pageHead(path, panel = '') {
  const sub = PANEL_HEADS[`${panel}@${path}`]
  if (sub) return { group: sub[0], title: sub[1], desc: sub[2] }
  const hit = HEADS.find(h => path === h[0] || path.startsWith(h[0].endsWith('/') ? h[0] : h[0] + '/'))
  return hit ? { group: hit[1], title: hit[2], desc: hit[3] } : null
}
