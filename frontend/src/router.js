import { createRouter, createWebHistory } from 'vue-router'
import { currentUser } from './auth'
import { isV2 } from './uiLayout'

/**
 * 两套平台共用一个单页应用，靠路径前缀分开：
 *
 *   /      学生实践平台（侧边栏布局）
 *   /js    教师后台（顶栏布局，js = 教师的首字母缩写）
 *
 * 两边的登录状态也分开存：学生令牌在 studentToken，教师令牌在 token。
 * 一台机器上老师和学生各自登录互不挤掉，机房里同一台电脑轮流用很常见。
 */

// 学生平台：侧边栏 + 主内容
const studentRoutes = {
  path: '/',
  component: () => import('./layouts/StudentShell.vue'),
  children: [
    { path: '', redirect: '/home' },
    { path: 'home', component: () => import('./views/student/Home.vue'), meta: { title: '首页' } },
    { path: 'exam', component: () => import('./views/student/Exams.vue'), meta: { title: '考试' } },
    {
      path: 'exam/:id',
      component: () => import('./views/student/ExamTake.vue'),
      meta: { title: '答题', full: true }
    },
    { path: 'typing', component: () => import('./views/student/Typing.vue'), meta: { title: '打字训练' } }
  ]
}

// 教师后台：原来那套顶栏界面，整体挪到 /js 下
const teacherRoutes = {
  path: '/js',
  component: () => import('./layouts/TeacherShell.vue'),
  children: [
    // v2 进来先到工作台；经典版仍是组卷
    { path: '', redirect: () => (isV2.value ? '/js/home' : '/js/paper') },
    { path: 'home', component: () => import('./views/Dashboard.vue'), meta: { title: '工作台' } },
    // v2：外壳里的成绩分析（选考试看分析）、系统设置（原「我的账号」里的系统项集中到一页）
    { path: 'scores', component: () => import('./views/Scores.vue'), meta: { title: '成绩分析' } },
    { path: 'settings', component: () => import('./views/Settings.vue'), meta: { title: '系统设置' } },
    { path: 'paper', component: () => import('./views/Paper.vue'), meta: { title: '组卷' } },
    // 题库 = 题库管理 + 批量导入 + 仿真操作题 + 练习文本；考试 = 考试 + 打字学情；
    // 学生 = 学生账号 + 班级。
    // 两个工作台页面用同一个折叠面板组件，加功能只改各自的 panels 数组。
    { path: 'bank', component: () => import('./views/BankHub.vue'), meta: { title: '题库' } },
    { path: 'exams', component: () => import('./views/ExamHub.vue'), meta: { title: '考试' } },
    { path: 'students', component: () => import('./views/StudentHub.vue'), meta: { title: '学生' } },
    // 学生学情：学生名单「学情」一列点进来
    {
      path: 'students/:id/insight',
      component: () => import('./views/StudentInsight.vue'),
      meta: { title: '学生学情' }
    },
    // API：老师建接口收第三方教学网页的数据
    { path: 'api', component: () => import('./views/DataApis.vue'), meta: { title: 'API' } },
    { path: 'api/:id', component: () => import('./views/DataApiDetail.vue'), meta: { title: 'API 数据' } },

    // 合并前的老地址：重定向到新位置，并带上要展开哪个面板。
    // 老师收藏夹里存的链接不会失效。
    { path: 'import', redirect: { path: '/js/bank', query: { panel: 'import' } } },
    // v2：班级单独一页（侧栏「班级」）；经典版仍是「学生」页里的「班级管理」面板
    {
      path: 'classes',
      component: () => import('./views/Classes.vue'),
      meta: { title: '班级' },
      beforeEnter: () => (isV2.value ? true : { path: '/js/students', query: { panel: 'classes' } })
    },
    // v2：打字学情单独一页（侧栏「打字学情」）；经典版仍是「考试」页里的面板
    {
      path: 'typing',
      component: () => import('./views/TypingAdmin.vue'),
      meta: { title: '打字学情' },
      beforeEnter: () => (isV2.value ? true : { path: '/js/exams', query: { panel: 'typing' } })
    },
    {
      path: 'typing-texts',
      redirect: { path: '/js/bank', query: { panel: 'typing-texts' } }
    },
    // v2（2.36.1）：「我的账号」并进「账号」页上方，老地址转过去；回收站仍去「系统设置」
    {
      path: 'profile',
      component: () => import('./views/Profile.vue'),
      meta: { title: '我的账号' },
      beforeEnter: to => {
        if (!isV2.value) return true
        if (to.query.panel === 'recycle') return { path: '/js/settings', query: { panel: 'recycle' } }
        return '/js/users'
      }
    },
    // 2.36.0 聊天：入口在 v2 侧栏「数据」下
    { path: 'chat', component: () => import('./views/Chat.vue'), meta: { title: '聊天' } },
    // 经典版只给管理员；v2 人人可进，老师只看到自己的账号资料
    { path: 'users', component: () => import('./views/Users.vue'), meta: { title: '账号', admin: 'v1' } },
    // 反馈公开可看，登录的老师多出管理操作
    {
      path: 'feedback',
      component: () => import('./views/Feedback.vue'),
      meta: { title: '反馈', public: true }
    },
    // 更新日志只给管理员：讲的是系统这次改了什么，是维护者之间的事
    {
      path: 'changelog',
      component: () => import('./views/Changelog.vue'),
      meta: { title: '更新日志', admin: true }
    }
  ]
}

const routes = [
  // 两个登录页，各管各的
  { path: '/login', component: () => import('./views/student/Login.vue'), meta: { public: true } },
  { path: '/js/login', component: () => import('./views/Login.vue'), meta: { public: true } },

  // 免登录的公开页：凭链接答题、公开打字练习。不套任何平台的框。
  {
    path: '/take/:token',
    component: () => import('./views/Take.vue'),
    meta: { public: true, bare: true }
  },
  {
    path: '/dazi',
    component: () => import('./views/Typing.vue'),
    meta: { public: true, bare: true }
  },

  // 成绩分析：从成绩页新开一个标签页，整页铺开看图，不套后台的顶栏。
  // 放在 /js 下面 —— 请求带哪个令牌是按路径前缀认的（见 api.js 的 pickToken）
  {
    path: '/js/analysis/:id',
    component: () => import('./views/ExamAnalysis.vue'),
    meta: { title: '成绩分析' }
  },
  // API 数据大图投屏：新开标签页整屏看，不套顶栏
  {
    path: '/js/api-board/:id',
    component: () => import('./views/DataApiBoardPage.vue'),
    meta: { title: '数据大图' }
  },
  // 打字学情分析：从「打字成绩」页新开标签页，同上
  {
    path: '/js/typing-analysis',
    component: () => import('./views/TypingAnalysis.vue'),
    meta: { title: '打字学情分析' }
  },

  teacherRoutes,
  studentRoutes,

  // 兜底：老书签可能还指着改版前的教师端地址
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

const router = createRouter({ history: createWebHistory(), routes })

router.beforeEach(to => {
  const isTeacherSide = to.path === '/js' || to.path.startsWith('/js/')

  if (isTeacherSide) {
    if (to.meta.public) return true
    if (!localStorage.getItem('token')) return '/js/login'
    // meta.admin 的页面以前只靠菜单 v-if 藏着，手敲地址照样进得去
    // （虽然接口会 403，但页面会先闪一下再报错）。这里真的拦住。
    if (to.meta.admin && !(to.meta.admin === 'v1' && isV2.value) && currentUser.value?.role !== 'admin') return '/js/paper'
    return true
  }

  // 学生侧
  if (to.meta.public) return true
  return localStorage.getItem('studentToken') ? true : '/login'
})

export default router
