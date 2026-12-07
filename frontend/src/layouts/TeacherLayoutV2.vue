<script setup>
/**
 * 教师后台 v2 外壳（2.35.0）：左侧分组导航 + 吸顶顶栏 + 页头。
 *
 * 和 v1（TeacherLayout.vue）放的是同一套页面，顶栏上的东西一样不少：
 * 个人云盘、深浅色、我的账号 / 个人云盘 / 数据回收站 / 退出登录、置顶反馈、页脚版本号。
 * 多出来的只有「切换到经典版」。
 *
 * 侧栏：
 * - 宽度跟着屏幕走：屏宽的 15%，最窄 192px、最宽 248px，菜单文字永不换行；
 * - 可以收起成只露图标（64px），收起状态记在本机；屏宽不到 1280 时自动收起；
 * - 屏宽不到 760（手机）时变成抽屉，盖在内容上。
 * 顶栏 position: sticky 吸在最上面，上下滚动都不动。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import { api } from '../api'
import { clearAuth, currentUser, setUser } from '../auth'
import { siteConfig, year } from '../siteConfig'
import { openCloud } from '../cloud'
import { toggleLocalLayout } from '../uiLayout'
import BrandLogo from '../components/BrandLogo.vue'
import FeedbackNews from '../components/FeedbackNews.vue'
import V2Icon from '../v2/V2Icon.vue'
import V2Bell from '../v2/V2Bell.vue'
import V2Search from '../v2/V2Search.vue'
import { NAV, pageHead } from '../v2/nav'
import { v2 } from '../v2/store'
import '../v2/v2.css'

const route = useRoute()
const router = useRouter()
const user = currentUser

const title = computed(() => siteConfig.site?.title || '信息科技教学平台')
const brand = computed(() => siteConfig.site?.brand || title.value)
const footer = computed(() => siteConfig.site?.footer || '')
const version = ref('')

// ---------------------------------------------------------------- 菜单
const nav = computed(() =>
  NAV.map(g => ({
    group: g.group,
    items: g.items.filter(it => {
      if (it.need === 'admin') return user.value?.role === 'admin'
      if (it.need === 'user') return !!user.value
      return true
    })
  })).filter(g => g.items.length)
)

// 工作台默认打开的标签：和 PanelGroup 记在本机的一致
const HUB_DEFAULT = { '/js/exams': 'exams', '/js/students': 'students', '/js/bank': 'bank' }
const HUB_KEY = { '/js/exams': 'exam-hub', '/js/students': 'student-hub', '/js/bank': 'bank-hub' }
function hubPanel(path) {
  const q = String(route.query.panel || '')
  if (q) return q
  try {
    const saved = localStorage.getItem(`tab:${HUB_KEY[path]}`)
    if (saved) return saved
  } catch {
    /* 读不到就用默认 */
  }
  return HUB_DEFAULT[path]
}

function isOn(it) {
  const base = it.to.split('?')[0]
  const p = route.path
  // 学生学情（/js/students/:id/insight）算在「学生」下面
  if (it.key === 'students' && p.startsWith('/js/students/')) return true
  if (it.panel) return p === base && hubPanel(base) === it.panel
  return p === base || p.startsWith(base + '/')
}

// ---------------------------------------------------------------- 页头
const baseHead = computed(() => pageHead(route.path, HUB_DEFAULT[route.path] ? hubPanel(route.path) : '') || { group: '', title: route.meta.title || '', desc: '' })
// 页面可以自己换页头（工作台问候语、学情页名片），面包屑仍按菜单走
const head = computed(() => ({ ...baseHead.value, ...(v2.head || {}) }))

// 反馈待审核数：侧栏「反馈」上的红点，只给管理员
const fbPending = ref(0)
async function loadPending() {
  if (user.value?.role !== 'admin') return
  try {
    fbPending.value = (await api.feedbackPendingCount()).pending || 0
  } catch {
    /* 拿不到就不显示 */
  }
}
watch(() => route.path, p => {
  if (p === '/js/feedback') setTimeout(loadPending, 1500)
})
const search = ref()

// ---------------------------------------------------------------- 侧栏收起
const FOLD_KEY = 'v2SideFolded'
const folded = ref(false)
const narrow = ref(false) // < 760：抽屉
const auto = ref(false) // 760~1279：自动收起
const drawer = ref(false)

function readFold() {
  try {
    return localStorage.getItem(FOLD_KEY) === '1'
  } catch {
    return false
  }
}
function syncWidth() {
  const w = window.innerWidth
  narrow.value = w < 760
  const wasAuto = auto.value
  auto.value = w >= 760 && w < 1280
  if (auto.value && !wasAuto) folded.value = true
  if (!auto.value && wasAuto) folded.value = readFold()
}
function toggleSide() {
  if (narrow.value) {
    drawer.value = !drawer.value
    return
  }
  folded.value = !folded.value
  if (!auto.value) {
    try {
      localStorage.setItem(FOLD_KEY, folded.value ? '1' : '0')
    } catch {
      /* 写不了就只管这一次 */
    }
  }
}
watch(
  () => route.fullPath,
  () => {
    drawer.value = false
  }
)
const showLabels = computed(() => narrow.value || !folded.value)

// ---------------------------------------------------------------- 深浅色
const dark = ref(false)
function toggleTheme() {
  dark.value = !dark.value
  document.documentElement.classList.toggle('dark', dark.value)
  localStorage.setItem('theme', dark.value ? 'dark' : 'light')
}

onMounted(async () => {
  document.documentElement.classList.add('ui-v2')
  folded.value = readFold()
  syncWidth()
  window.addEventListener('resize', syncWidth)
  dark.value = localStorage.getItem('theme') === 'dark'
  document.documentElement.classList.toggle('dark', dark.value)

  try {
    version.value = (await api.changelogLatest()).version || ''
  } catch {
    /* 没有更新日志就不显示版本号 */
  }
  if (localStorage.getItem('token')) {
    try {
      setUser(await api.me())
    } catch {
      // 令牌失效时 api.js 的拦截器会跳登录页
    }
  }
  loadPending()
})
onUnmounted(() => {
  document.documentElement.classList.remove('ui-v2')
  window.removeEventListener('resize', syncWidth)
})

// ---------------------------------------------------------------- 账号菜单
const initial = computed(() => (user.value?.name || user.value?.username || '?').slice(0, 1))

async function logout() {
  await ElMessageBox.confirm('确定要退出登录吗？', '提示', { type: 'warning' })
  clearAuth()
  router.push('/js/login')
}
function onUserCommand(cmd) {
  if (cmd === 'profile') router.push('/js/profile')
  if (cmd === 'cloud') openCloud()
  if (cmd === 'recycle') router.push({ path: '/js/profile', query: { panel: 'recycle' } })
  if (cmd === 'layout') toggleLocalLayout()
  if (cmd === 'logout') logout()
}
</script>

<template>
  <div class="v2app v2t" :class="{ folded: folded && !narrow, narrow, drawer }">
    <div v-if="narrow && drawer" class="v2-mask" @click="drawer = false" />

    <aside class="v2-side">
      <div class="v2-brand" :title="brand">
        <BrandLogo :size="32" :radius="0.27" />
        <span v-show="showLabels" class="v2-bname">{{ brand }}</span>
      </div>

      <nav class="v2-nav">
        <div v-for="g in nav" :key="g.group" class="v2-grp">
          <template v-if="g.group">
            <div v-if="showLabels" class="v2-gl">{{ g.group }}</div>
            <div v-else class="v2-gsep" />
          </template>
          <router-link
            v-for="it in g.items"
            :key="it.key"
            :to="it.to"
            class="v2-ni"
            :class="{ on: isOn(it) }"
            :title="showLabels ? '' : it.label"
          >
            <V2Icon :name="it.icon" />
            <span v-show="showLabels" class="v2-nl">{{ it.label }}</span>
            <i v-if="it.key === 'feedback' && fbPending" :class="showLabels ? 'v2-nb' : 'v2-ndot'">{{ showLabels ? fbPending : '' }}</i>
          </router-link>
        </div>
      </nav>

      <div class="v2-sfoot">
        <button type="button" class="v2-ni" :title="showLabels ? '' : '展开导航'" @click="toggleSide">
          <V2Icon :name="folded && !narrow ? 'unfold' : 'fold'" />
          <span v-show="showLabels" class="v2-nl">收起导航</span>
        </button>
        <div v-show="showLabels" class="v2-ver">
          <span>{{ siteConfig.school || '' }}</span>
          <template v-if="version">
            <span v-if="siteConfig.school"> · </span>
            <router-link v-if="user?.role === 'admin'" to="/js/changelog" title="查看更新日志">v{{ version }}</router-link>
            <span v-else>v{{ version }}</span>
          </template>
        </div>
      </div>
    </aside>

    <div class="v2-body">
      <header class="v2-top">
        <button type="button" class="v2-ib" :title="narrow ? '菜单' : folded ? '展开导航' : '收起导航'" @click="toggleSide">
          <V2Icon :name="narrow ? 'menu' : folded ? 'unfold' : 'fold'" />
        </button>
        <div class="v2-crumb">
          <template v-if="head.group">
            <span class="c1">{{ head.group }}</span>
            <span class="cs">/</span>
          </template>
          <b>{{ baseHead.title }}</b>
        </div>
        <button v-if="user" type="button" class="v2-sbox hide-sm" @click="search?.show()">
          <V2Icon name="search" :size="17" /><span>搜索学生、试卷、考试…</span><kbd>Ctrl K</kbd>
        </button>
        <span class="v2-grow" />
        <!-- 个人云盘（2.25.0）：免登录打开 /cloud/ -->
        <button v-if="user" type="button" class="v2-tb hide-sm" title="打开我的个人云盘（新标签页）" @click="openCloud">
          <V2Icon name="cloud" :size="19" /><span>个人云盘</span>
        </button>
        <V2Bell v-if="user" />
        <button type="button" class="v2-ib" :title="dark ? '切换到浅色' : '切换到深色'" @click="toggleTheme">
          <V2Icon :name="dark ? 'sun' : 'moon'" :size="19" />
        </button>
        <span class="v2-vsep" />
        <el-dropdown v-if="user" trigger="click" @command="onUserCommand">
          <span class="v2-who">
            <span class="av">{{ initial }}</span>
            <span class="nm hide-sm">
              <b>{{ user.name || user.username }}</b>
              <i>{{ user.role === 'admin' ? '管理员' : '教师' }}</i>
            </span>
            <V2Icon name="caret" :size="16" class="cr" />
          </span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="profile">我的账号</el-dropdown-item>
              <el-dropdown-item command="cloud">个人云盘</el-dropdown-item>
              <el-dropdown-item command="recycle">数据回收站</el-dropdown-item>
              <el-dropdown-item command="layout" divided>切换到经典版界面</el-dropdown-item>
              <el-dropdown-item command="logout" divided>退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button v-else type="primary" @click="router.push('/js/login')">教师登录</el-button>
      </header>

      <main class="v2-content">
        <div v-show="head.title && !head.hide" class="v2-ph">
          <div class="v2-ph-l">
            <h1>{{ head.title }}</h1>
            <p v-if="head.desc" :title="head.desc">{{ head.desc }}</p>
          </div>
          <div id="v2-ph-act" class="v2-ph-r" />
        </div>
        <!-- 置顶的需求反馈（2.24.0）：每个页面顶上都有，登录了才显示 -->
        <FeedbackNews v-if="user" />
        <router-view />
      </main>

      <V2Search ref="search" />
      <footer class="v2-foot">
        <span>© {{ year }} {{ title }}</span>
        <span v-if="version">v{{ version }}</span>
        <span v-if="footer">{{ footer }}</span>
      </footer>
    </div>
  </div>
</template>
