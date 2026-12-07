<script setup>
/**
 * 学生平台 v2 外壳（2.35.0）：吸顶顶部导航（首页 / 考试 / 打字训练）+ 居中内容。
 *
 * 和 v1（StudentLayout.vue）放的是同一套页面：深浅色、姓名和班级、退出登录都在。
 * 答题页（meta.full）照旧整页沉浸，不显示导航，只多套一层 v2 的字号。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import { api } from '../api'
import { clearStudentAuth, currentStudent, setStudent } from '../auth'
import { siteConfig, year } from '../siteConfig'
import BrandLogo from '../components/BrandLogo.vue'
import V2Icon from '../v2/V2Icon.vue'
import { v2 } from '../v2/store'
import '../v2/v2.css'

const route = useRoute()
const router = useRouter()
const me = currentStudent

const title = computed(() => siteConfig.site?.student_title || '信息科技学生实践平台')
const shortTitle = computed(() => siteConfig.site?.student_brand || '学生实践平台')

const MENU = [
  { path: '/home', icon: 'home', label: '首页' },
  { path: '/exam', icon: 'exam', label: '考试' },
  { path: '/typing', icon: 'key', label: '打字训练' }
]
const DESC = {
  '/home': '你的考试、打字成绩和账号都在这里。',
  '/exam': '老师发布给你班级的考试，点进去开始答题。',
  '/typing': '完成后成绩自动记到你名下，不用另外交，老师那边能看到。'
}

const isFull = computed(() => route.meta.full === true)
// 页面可以用 useV2Head 换掉标题说明（首页的问候语）或整个藏起来
const head = computed(() => ({ title: route.meta.title || '', desc: DESC[route.path] || '', ...(v2.head || {}) }))
const isOn = m => route.path === m.path || route.path.startsWith(m.path + '/')

const dark = ref(false)
function toggleTheme() {
  dark.value = !dark.value
  document.documentElement.classList.toggle('dark', dark.value)
  localStorage.setItem('theme', dark.value ? 'dark' : 'light')
}

onMounted(async () => {
  document.documentElement.classList.add('ui-v2')
  dark.value = localStorage.getItem('theme') === 'dark'
  document.documentElement.classList.toggle('dark', dark.value)
  if (localStorage.getItem('studentToken')) {
    try {
      setStudent(await api.studentMe())
    } catch {
      // 令牌失效时拦截器会跳登录页
    }
  }
})
onUnmounted(() => document.documentElement.classList.remove('ui-v2'))

async function logout() {
  await ElMessageBox.confirm('确定要退出登录吗？', '提示', { type: 'warning' })
  clearStudentAuth()
  router.push('/login')
}
</script>

<template>
  <!-- 答题中：整页只留卷子 -->
  <div v-if="isFull" class="v2app v2s v2s-full">
    <router-view />
  </div>

  <div v-else class="v2app v2s">
    <header class="v2s-top">
      <div class="v2s-in">
        <div class="v2s-brand" :title="title">
          <BrandLogo :size="34" :radius="0.27" />
          <span>{{ shortTitle }}</span>
        </div>
        <nav class="v2s-nav">
          <router-link v-for="m in MENU" :key="m.path" :to="m.path" class="v2s-ni" :class="{ on: isOn(m) }">
            <V2Icon :name="m.icon" :size="19" />{{ m.label }}
          </router-link>
        </nav>
        <span class="v2-grow" />
        <button type="button" class="v2-ib" :title="dark ? '切换到浅色' : '切换到深色'" @click="toggleTheme">
          <V2Icon :name="dark ? 'sun' : 'moon'" :size="19" />
        </button>
        <span v-if="me" class="v2s-me">
          <b class="nmx">{{ me.name }}</b>
          <i>{{ me.student_class || '未分班' }}</i>
        </span>
        <button type="button" class="v2-tb" title="退出登录" @click="logout">
          <V2Icon name="logout" :size="18" /><span class="hide-sm">退出</span>
        </button>
      </div>
    </header>

    <main class="v2s-main">
      <div v-if="head.title && !head.hide" class="v2-ph">
        <div class="v2-ph-l">
          <h1>{{ head.title }}</h1>
          <p v-if="head.desc">{{ head.desc }}</p>
        </div>
      </div>
      <router-view />
    </main>

    <footer class="v2-foot">© {{ year }} {{ title }}</footer>
  </div>
</template>
