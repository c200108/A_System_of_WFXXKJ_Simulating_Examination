<script setup>
/**
 * 闯关游戏区（2.30.0）：把 typingGame/engine.js 挂到页面上，跟着打字页的状态走。
 * 只读不写：running、typed、target 这些都是打字页传进来的，游戏不改计分。
 * three.js 放在 public/typing-game/three.min.js，第一次打开游戏才下载；下载不到就用普通版（Canvas 2D）。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import markup from '../../typingGame/markup'
import { createTypingGame } from '../../typingGame/engine'
import '../../typingGame/fonts/fonts.css'
import '../../typingGame/game.css'
import { typingTier } from '../../typingThemes/tier'

const props = defineProps({
  running: { type: Boolean, default: false },
  mode: { type: String, default: 'english' },
  difficulty: { type: String, default: '简单' },
  limit: { type: Number, default: 3 },
  target: { type: String, default: '' },
  typed: { type: String, default: '' },
  games: { type: Array, default: () => [] },
  targetSpeed: { type: Number, default: 60 },
  starBase: { type: Number, default: 68 },
  skin: { type: String, default: 'fun' },
  quality: { type: String, default: 'auto' },
  // 学生姓名、性别（'男' / '女' / 空）：头顶姓名牌、专属配色和 3D 角色形象。性别空着时设置里可以自己选
  playerName: { type: String, default: '' },
  playerGender: { type: String, default: '' },
  // 画面右上角的「设置」（画质、界面风格；预览页另有「自动演示」）：测试阶段先开着，正式版可以关掉、只在后台配
  tools: { type: Boolean, default: true }
})

// ---------- 右上角工具：测试用，选的画质和风格只记在本机 ----------
const SKINS = [
  { id: 'fun', name: '趣味轻游' },
  { id: 'pixel', name: '像素街机' },
  { id: 'sticker', name: '卡通贴纸' },
  { id: 'hud', name: '电竞 HUD' }
]
const QUALITIES = [
  { id: 'auto', name: '自动' },
  { id: 'gl', name: '特效' },
  { id: '2d', name: '普通' }
]
const SIM_LEVELS = [
  { name: '新手', en: 50, zh: 14, err: 0.09 },
  { name: '熟练', en: 115, zh: 32, err: 0.03 },
  { name: '高手', en: 210, zh: 58, err: 0.008 }
]
const local = k => {
  try {
    return localStorage.getItem(k) || ''
  } catch (e) {
    return ''
  }
}
const keep = (k, v) => {
  try {
    localStorage.setItem(k, v)
  } catch (e) {
    /* 忽略 */
  }
}
const toolsEl = ref(null)
const popOpen = ref(false)
// 本机记过已删掉的风格（极简白、深色玻璃）时当作没选，回到默认
const savedSkin = local('typingGameSkin')
const mySkin = ref(SKINS.some(k => k.id === savedSkin) ? savedSkin : '')
const myQuality = ref(local('typingGameQuality'))
const skinNow = computed(() => mySkin.value || props.skin)
const qualityNow = computed(() => myQuality.value || props.quality)
const qualityNote = ref('检测中')
const QUALITY_NOTE = { gl: '现在是特效版', '2d': '现在是普通版', '3d-high': '现在是 3D 特效版', '3d-low': '现在是 3D 流畅版', vec: '现在是 2D 透视版' }
// 角色形象：学生资料里有性别就按资料；没有就在设置里选（只记在本机），默认是小熊
const AVATARS = [
  { id: 'boy', name: '男生' },
  { id: 'girl', name: '女生' },
  { id: '', name: '默认' }
]
const myAvatar = ref(local('typingGameAvatar'))
const hasGender = computed(() => props.playerGender === '男' || props.playerGender === '女' || props.playerGender === 'boy' || props.playerGender === 'girl')
const genderNow = computed(() => (hasGender.value ? props.playerGender : myAvatar.value))
function pickAvatar(id) {
  myAvatar.value = id
  keep('typingGameAvatar', id)
}
const simLv = ref(1)
const demo = ref(false)

function pickSkin(id) {
  mySkin.value = id
  keep('typingGameSkin', id)
  engine?.setSkin(id)
}
function pickQuality(id) {
  myQuality.value = id
  keep('typingGameQuality', id)
  if (!window.THREE) loadThree().then(T => T && engine?.upgradeGL(T))
  engine?.setQuality(id)
}

// 自动演示：只在游戏画面里自己打字给你看，不填打字框、不交成绩。
// 只给预览页用（构建时设 VITE_TYPING_DEMO=1 才有），正式网站没有播放键和「自动演示」设置
const DEMO_ON = import.meta.env.VITE_TYPING_DEMO === '1'
const DEMO_TEXT = {
  english: 'the small brown bird sang a simple song by the open window. we learn typing every day and practice makes perfect.',
  chinese: '信息技术让我们的学习和生活更加方便。打字的时候要坐端正，眼睛看屏幕，手指放在基准键上。'
}
let simTimer = null
let demoTarget = ''
let demoTyped = ''
function stopDemo(reset = true) {
  clearTimeout(simTimer)
  simTimer = null
  if (!demo.value) return
  demo.value = false
  if (reset) engine?.abort()
}
function demoStep() {
  if (!demo.value || !engine) return
  const p = SIM_LEVELS[simLv.value]
  const cpm = props.mode === 'chinese' ? p.zh : p.en
  const t = Array.from(demoTarget)
  const v = Array.from(demoTyped)
  // 有错字就像学生一样退格改对（偶尔先多敲一个字才发现）
  const bad = v.some((c, i) => c !== t[i])
  if (bad && Math.random() < 0.8) v.pop()
  else {
    const i = v.length
    let ch = t[i]
    if (Math.random() < p.err) {
      ch = props.mode === 'chinese' ? '的了是在我有他这'[(Math.random() * 9) | 0] : 'qwertyuiopasdfghjklzxcvbnm'[(Math.random() * 26) | 0]
    }
    v.push(ch)
  }
  demoTyped = v.join('')
  engine.input(demoTyped)
  if (demoTyped === demoTarget) {
    engine.end()
    stopDemo(false)
    return
  }
  simTimer = setTimeout(demoStep, (60000 / cpm) * (0.55 + Math.random() * 0.9))
}
function toggleDemo() {
  if (demo.value) return stopDemo()
  if (props.running || !engine) return
  demoTarget = props.target || DEMO_TEXT[props.mode] || DEMO_TEXT.english
  demoTyped = ''
  demo.value = true
  popOpen.value = false
  engine.start({ ...settings(), target: demoTarget })
  simTimer = setTimeout(demoStep, 400)
}

const host = ref(null)
const base = import.meta.env.BASE_URL + 'typing-game/'
let engine = null
let ro = null
let dead = false

function loadThree() {
  if (window.THREE) return Promise.resolve(window.THREE)
  return new Promise(resolve => {
    const s = document.createElement('script')
    s.src = base + 'three.min.js'
    s.onload = () => resolve(window.THREE || null)
    s.onerror = () => resolve(null)
    document.head.appendChild(s)
  })
}

const settings = () => ({
  mode: props.mode,
  diff: props.difficulty,
  limit: props.limit,
  targetSpeed: props.targetSpeed,
  starBase: props.starBase
})

onMounted(async () => {
  host.value.innerHTML = markup
  const root = host.value.firstElementChild
  // 不等 three.js：先用普通版画面马上能玩，three.js 在后台下完再无缝换成特效版
  engine = createTypingGame(root, { hi: typingTier() === 'plus',
    THREE: window.THREE || null,
    assetBase: base,
    skin: skinNow.value,
    quality: qualityNow.value,
    onQuality: (kind, why) => {
      qualityNote.value = (QUALITY_NOTE[kind] || '现在是普通版') + (why ? `（${why}）` : '')
    },
    playerName: props.playerName,
    playerGender: genderNow.value,
    // 画面版本：v1 贴图版 / v2 3D 版（默认），学生在画面左下角 ‹ › 切换，记在本机
    ver: local('typingGameVer') === 'v1' ? 'v1' : 'v2',
    onVer: v => keep('typingGameVer', v),
    games: props.games
  })
  engine.prepare(settings())
  if (props.running) engine.start({ ...settings(), target: props.target })
  ro = new ResizeObserver(() => engine?.resize())
  ro.observe(root.querySelector('[data-tg="gwrap"]'))
  toolsEl.value = root.querySelector('[data-tg="tools"]')
  // 三个 3D 游戏在任何画质下都要 three.js（「普通」只是 3D 低配），所以总是在后台下载
  if (!window.THREE) {
    // 等这个游戏的图先下完再下 three.js，不和图片抢带宽
    await engine.ready
    const THREE = await loadThree()
    if (!dead && THREE) engine.upgradeGL(THREE)
  }
})

onUnmounted(() => {
  dead = true
  clearTimeout(simTimer)
  clearTimeout(playerTimer)
  ro?.disconnect()
  engine?.destroy()
})

watch(
  () => props.running,
  r => {
    if (!engine) return
    if (r) stopDemo(false)
    if (r) engine.start({ ...settings(), target: props.target })
    else engine.end()
  }
)
watch(
  () => props.typed,
  v => engine?.input(v)
)
watch(
  () => [props.mode, props.difficulty, props.limit, props.targetSpeed],
  () => engine?.prepare(settings())
)
watch(
  () => props.games,
  g => engine?.setGames(g),
  { deep: true }
)
// 姓名框每敲一个字都会变：停手 0.4 秒再换（换姓名牌、配色要重建 3D 场景），不然边打名字边卡
let playerTimer = null
watch(
  () => [props.playerName, genderNow.value],
  ([n, g]) => {
    clearTimeout(playerTimer)
    playerTimer = setTimeout(() => engine?.setPlayer(n, g), 400)
  }
)
/** 页面上「结束，不记成绩」、练习作废时调用：这一局直接作废复位，不弹成绩框，四个游戏标签马上解锁 */
function discard() {
  stopDemo(false)
  engine?.abort()
}
defineExpose({ discard })
watch(
  () => props.skin,
  k => !mySkin.value && engine?.setSkin(k)
)
watch(
  () => props.quality,
  q => !myQuality.value && engine?.setQuality(q)
)
// 换模块、难度时演示停掉
watch(
  () => [props.mode, props.difficulty],
  () => stopDemo()
)
</script>

<template>
  <div class="tq-game-wrap">
    <div ref="host" class="tq-game" />
    <Teleport v-if="tools && toolsEl" :to="toolsEl">
      <button
        v-if="DEMO_ON"
        type="button"
        class="pnl ibtn"
        :class="{ on: demo }"
        :disabled="running"
        :title="demo ? '停止演示' : '自动演示（只在游戏里演示，不交成绩）'"
        :aria-label="demo ? '停止演示' : '自动演示'"
        @click="toggleDemo"
      >
        <svg v-if="demo" viewBox="0 0 24 24"><rect x="6.5" y="5.5" width="4" height="13" rx="1" /><rect x="13.5" y="5.5" width="4" height="13" rx="1" /></svg>
        <svg v-else viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" /></svg>
      </button>
      <button type="button" class="pnl ibtn gear" :class="{ on: popOpen }" title="设置" aria-label="设置" :aria-expanded="popOpen" @click="popOpen = !popOpen">
        <svg viewBox="0 0 24 24" stroke-width="1.8"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
      </button>
      <div v-if="popOpen" class="pnl gpop">
        <div class="prow"><span>画质</span>
          <div class="pseg">
            <button v-for="q in QUALITIES" :key="q.id" type="button" :class="{ on: qualityNow === q.id }" @click="pickQuality(q.id)">{{ q.name }}</button>
          </div>
        </div>
        <div class="pnote">{{ qualityNote }}</div>
        <div class="prow col"><span>界面风格</span>
          <div class="pseg">
            <button v-for="k in SKINS" :key="k.id" type="button" :class="{ on: skinNow === k.id }" @click="pickSkin(k.id)">{{ k.name }}</button>
          </div>
        </div>
        <div v-if="!hasGender" class="prow"><span>角色形象</span>
          <div class="pseg">
            <button v-for="a in AVATARS" :key="a.id" type="button" :class="{ on: myAvatar === a.id }" @click="pickAvatar(a.id)">{{ a.name }}</button>
          </div>
        </div>
        <div v-if="DEMO_ON" class="prow"><span>自动演示</span>
          <div class="pseg">
            <button v-for="(l, i) in SIM_LEVELS" :key="l.name" type="button" :class="{ on: simLv === i }" @click="simLv = i">{{ l.name }}</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
