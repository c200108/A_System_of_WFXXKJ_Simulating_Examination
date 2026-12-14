<script setup>
/**
 * 系统设置（2.35.0，v2）：原来在「我的账号」里的系统项集中到一页，左边锚点目录，右边分卡片。
 *
 * - 界面与字体、数据备份、系统更新、学生客户端：只有部署时建的系统管理员（is_root）看得到，
 *   和经典版「我的账号」里一样，接口也只认这个账号；
 * - 趣味打字游戏：管理员都能开关（机房版没有「系统管理员」之分，也靠这个显示）；
 * - 数据回收站：人人都有，老师只看到自己删的。
 * 经典版「我的账号」不变，两边是同一组组件。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { currentUser } from '../auth'
import RecycleBin from '../components/RecycleBin.vue'
import SystemMaintenance from '../components/SystemMaintenance.vue'
import ThemePicker from '../components/ThemePicker.vue'
import TypingGamesSwitch from '../components/TypingGamesSwitch.vue'
import { localLayout, setLocalLayout, siteLayout } from '../uiLayout'

// 这台电脑自己用哪个界面（原来在右上角账号菜单里，2.35.0 起放这里）：跟全站 / 经典版 / v2
const mine = computed({
  get: () => localLayout.value || '',
  set: v => setLocalLayout(v)
})

const route = useRoute()
const root = computed(() => !!currentUser.value?.is_root)
const admin = computed(() => currentUser.value?.role === 'admin')

const MENU = computed(() => [
  ...(root.value
    ? [
        ['set-ui', '界面与字体'],
        ['set-backup', '数据备份'],
        ['set-update', '系统更新'],
        ['set-client', '学生客户端']
      ]
    : []),
  ...(admin.value ? [['set-games', '趣味打字游戏']] : []),
  ['set-local', '本机界面'],
  ['set-bin', '数据回收站']
])
const active = ref('')

function scrollParent() {
  return document.querySelector('.v2-main') || window
}
function jump(id) {
  const el = document.getElementById(id)
  if (!el) return
  active.value = id
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

// 滚动时高亮当前所在的卡
function onScroll() {
  let hit = MENU.value[0]?.[0]
  let last = -Infinity
  for (const [id] of MENU.value) {
    const el = document.getElementById(id)
    if (!el) continue
    const t = el.getBoundingClientRect().top
    // 左右并排的卡（数据备份 / 系统更新）顶边一样高，算前一张
    if (t < 160 && t > last + 2) hit = id
    last = Math.max(last, t)
  }
  active.value = hit
}
onMounted(() => {
  active.value = MENU.value[0][0]
  scrollParent().addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('scroll', onScroll, { passive: true })
  const want = route.query.panel === 'recycle' ? 'set-bin' : route.query.to
  if (want) setTimeout(() => jump(String(want)), 300)
})
onBeforeUnmount(() => {
  scrollParent().removeEventListener('scroll', onScroll)
  window.removeEventListener('scroll', onScroll)
})
</script>

<template>
  <div class="setp">
    <nav class="menu">
      <a v-for="m in MENU" :key="m[0]" :class="{ on: active === m[0] }" @click="jump(m[0])">{{ m[1] }}</a>
    </nav>
    <div class="body">
      <template v-if="root">
        <div id="set-ui" class="v2-card">
          <div class="v2-card-h">
            <h3>界面与字体</h3>
            <span class="sub">界面版本、主题、全站字体和字号；点一下先在你这里预览，确认后应用到全站</span>
          </div>
          <div class="v2-card-b"><ThemePicker /></div>
        </div>
        <SystemMaintenance v2 />
      </template>
      <div v-if="admin" id="set-games" class="v2-card">
        <div class="v2-card-h">
          <h3>趣味打字游戏</h3>
          <span class="sub">学生打字页（英文、中文）关掉专注模式后右边的闯关小游戏；关着时不加载游戏资源，机房集体打字更流畅</span>
        </div>
        <div class="v2-card-b"><TypingGamesSwitch /></div>
      </div>
      <div id="set-local" class="v2-card">
        <div class="v2-card-h">
          <h3>本机界面</h3>
          <span class="sub">只影响这台电脑这个浏览器；全站默认是{{ siteLayout === 'v2' ? '新版 v2' : '经典版' }}</span>
        </div>
        <div class="v2-card-b">
          <el-radio-group v-model="mine">
            <el-radio-button value="">跟全站</el-radio-button>
            <el-radio-button value="v1">经典版</el-radio-button>
            <el-radio-button value="v2">新版 v2</el-radio-button>
          </el-radio-group>
        </div>
      </div>
      <div id="set-bin" class="v2-card">
        <div class="v2-card-h">
          <h3>数据回收站</h3>
          <span class="sub">删掉的内容在这里保留 7 天，可以还原</span>
        </div>
        <div class="v2-card-b"><RecycleBin /></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.setp {
  display: flex;
  align-items: flex-start;
}
.menu {
  position: -webkit-sticky;
  position: sticky;
  top: 84px;
  flex: none;
  width: 176px;
  margin-right: 20px;
}
.menu a {
  display: block;
  padding: 9px 14px;
  margin-bottom: 4px;
  border-radius: 8px;
  font-size: 15px;
  color: var(--el-text-color-regular);
  cursor: pointer;
  white-space: nowrap;
}
.menu a:hover {
  background: var(--el-fill-color-light);
}
.menu a.on {
  background: var(--el-bg-color);
  color: var(--el-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06);
}
.body {
  flex: 1;
  min-width: 0;
}
.body .v2-card {
  scroll-margin-top: 80px;
}
</style>
