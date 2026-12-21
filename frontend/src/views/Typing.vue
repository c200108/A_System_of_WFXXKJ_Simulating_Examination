<script setup>
/**
 * 学生打字训练页（/dazi，免登录）。
 *
 * 四个模块：打字入门（指法教程，2.25.3）、英文打字、中文打字、自由打字。
 * 前三个计时评分；自由打字是个练手的空板子 —— 不限时、不计分、不上报，
 * 敲什么键就在键盘图上亮什么键，用来熟悉键位和输入法。
 *
 * 速度/正确率/星级/用时都由后端算（2.23.1 起连原始量也不报了）：开练向服务端领会话，
 * 练习中隔一两秒同步输入内容，交成绩只交会话 id 和最终内容。见 typingSession.js。
 */
import { computed, defineAsyncComponent, onMounted, onUnmounted, reactive, ref, nextTick, watch } from 'vue'
// 弹窗和提示走主题包装（用法与 element-plus 相同，只是带上当前主题的样子）
import { ElMessage, ElMessageBox } from '../typingThemes/dialogs'
import { api } from '../api'
import { createTypingGuard, devtoolsOpen } from '../typingGuard'
import { createTypingSession } from '../typingSession'
import KeyboardTutor from '../components/KeyboardTutor.vue'
// 界面（2.30.0）：展示组件 + 主题，换主题只动 typingThemes/，这页的逻辑不用改
import TqHeader from '../components/typing/TqHeader.vue'
import TqSeg from '../components/typing/TqSeg.vue'
import TqArticle from '../components/typing/TqArticle.vue'
import TqStats from '../components/typing/TqStats.vue'
import TqKeyboard from '../components/typing/TqKeyboard.vue'
import TqPinyinHint from '../components/typing/TqPinyinHint.vue'
import TqResult from '../components/typing/TqResult.vue'
import TqCombo from '../components/typing/TqCombo.vue'
import TqSplit from '../components/typing/TqSplit.vue'
import { gameSettings } from '../typingGame/config'
import { typingTheme } from '../typingThemes'
import { createTypingFx } from '../typingFx'

const LS_KEY = 'typingStudent'

const conf = ref(null)
// 中文打字点名练的篇目（2.38.0）：null = 随机文本
const article = ref(null)
const targetArticle = ref('') // 眼下这段原文是哪一篇（开练时服务端回的）
const mode = ref('keyboard') // keyboard | english | chinese | free
const me = reactive({ student_name: '', student_class: '', difficulty: '简单', limit: 3 })
// 性别不用学生自己填：点「开始」对名单时，服务端顺带回名单里登记的性别（男 / 女 / 空），
// 小游戏按它定角色形象。记在本机，下次打开页面先用上，班级姓名改了就作废
const myGender = ref('')
let genderWho = ''
function saveWho() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ n: me.student_name, c: me.student_class, g: myGender.value, gw: genderWho }))
  } catch {
    /* 存不了就算了 */
  }
}
function whoKey() {
  return me.student_class.trim() + '\n' + me.student_name.trim()
}
// 改了班级或姓名：上一个人的性别不能再用
watch(whoKey, k => {
  if (k !== genderWho) myGender.value = ''
})
// 名单里查这个人的性别。打字入门不对名单，这里查不到也不拦着练
async function lookupGender() {
  const k = whoKey()
  if (k === genderWho || !me.student_class.trim() || !me.student_name.trim()) return
  try {
    const chk = await api.typingCheckStudent(me.student_class.trim(), me.student_name.trim())
    genderWho = k
    myGender.value = chk.ok && (chk.gender === '男' || chk.gender === '女') ? chk.gender : ''
    if (chk.ok) checkedWho = k
    saveWho()
  } catch {
    /* 查不到就用默认形象 */
  }
}
// 班级从名单里选（2.12.0）：手敲的「七(3)班」「7.3班」对不上名单，练完交不上
const rosterClasses = ref([])

const MODE_TABS = [
  { k: 'keyboard', t: '打字入门' },
  { k: 'english', t: '英文打字' },
  { k: 'chinese', t: '中文打字' },
  { k: 'free', t: '自由打字' }
]

// 自由打字不计时不评分，所以班级姓名、难度、限时这些对它都没意义
const isFree = computed(() => mode.value === 'free')

const running = ref(false)
const result = ref(null)
const elapsed = ref(0)
const leftSec = ref(0)
let timer = null
let startedAt = 0
// 同一台电脑每分钟只能交一次成绩（2.11.0）：被挡回来的那次先扣着，倒数完自动再交
const waitLeft = ref(0)
let waitTimer = null

// ---------- 打字入门（2.25.3，components/KeyboardTutor.vue）----------
// 一课一课练指法：课程和原文由服务端出，组件负责提示和按键，按过的键依次排成的串交给服务端算正确率
const tutor = ref(null)
const lessons = ref([])
const lesson = ref('home')
const tutorKeys = () => tutor.value?.st.keys || ''
const tutorStat = computed(() => tutor.value?.st || { total: 0, correct: 0, pos: 0 })

// ---------- 自由打字 ----------
// 空板子：敲什么键就在键盘图上亮什么键，敲的内容原样显示出来。
// 不计时、不评分、不上报成绩，纯粹用来熟悉键位和输入法。
const free = reactive({ text: '', keys: 0, lastKey: '', lastCode: '' })
const freeLit = ref('') // 当前亮着的那个键，松开就灭
const freeRef = ref(null)
let freeLitTimer = null

/** 键盘事件里的 key 换算成键盘图上的那一格 */
function keyToCell(e) {
  if (e.key === ' ' || e.code === 'Space') return ' '
  return e.key.length === 1 ? e.key.toLowerCase() : ''
}

function freeKeydown(e) {
  const cell = keyToCell(e)
  free.keys++
  free.lastKey = e.key === ' ' ? '空格' : e.key
  free.lastCode = e.code

  if (cell) {
    freeLit.value = cell
    clearTimeout(freeLitTimer)
    // 松开事件不一定收得到（比如按住不放又切了窗口），定时熄灯更稳
    freeLitTimer = setTimeout(() => (freeLit.value = ''), 180)
  }
}

function clearFree() {
  free.text = ''
  free.keys = 0
  free.lastKey = ''
  free.lastCode = ''
  freeRef.value?.focus()
}

// ---------- 文本打字 ----------
const target = ref('')
const typed = ref('')
const inputRef = ref(null)
// 右边的闯关小游戏（结束不记成绩时让它这一局作废复位）
const gameRef = ref(null)

const chars = computed(() => {
  const t = target.value
  const v = typed.value
  return Array.from(t).map((ch, i) => ({
    ch,
    cls: i < v.length ? (v[i] === ch ? 'ok' : 'bad') : i === v.length ? 'todo cur' : 'todo'
  }))
})

const correctCount = computed(() => {
  const t = target.value
  const v = typed.value
  let c = 0
  for (let i = 0; i < Math.min(v.length, t.length); i++) if (v[i] === t[i]) c++
  return c
})

const liveAcc = computed(() =>
  typed.value.length ? Math.round((correctCount.value / typed.value.length) * 100) : 100
)
const liveSpeed = computed(() => {
  const mins = elapsed.value / 60
  return mins > 0 ? Math.round(correctCount.value / mins) : 0
})
const progress = computed(() =>
  target.value ? Math.round((typed.value.length / target.value.length) * 100) : 0
)

// ---------- 防作弊（2.22.1）：拦粘贴 / 拖放 / 复制快捷键 / 开发者工具，数按键 ----------
const guard = createTypingGuard({
  isRunning: () => running.value && mode.value !== 'free',
  onBlocked: msg => ElMessage.warning(msg),
  onDevtools: () => abortRun('检测到打开了开发者工具（F12）。这次练习作废，不记成绩；关掉开发者工具后重新开始。')
})
// ---------- 计分会话（2.23.1）：服务端出文本、记时间，练习中同步输入内容 ----------
const session = createTypingSession({
  getAnswer: () => (mode.value === 'keyboard' ? tutorKeys() : typed.value),
  onFatal: msg => abortRun(msg)
})

// 上一次输入后框里的内容：来路不明的一大段字直接退回到这里
let lastTyped = ''

/** 作废这次练习（不交成绩） */
function abortRun(msg) {
  if (!running.value) return
  gameRef.value?.discard()
  running.value = false
  clearInterval(timer)
  guard.stopProbe()
  session.stop()
  ElMessageBox.alert(msg, '这次练习不算数', { type: 'error' })
}

function onInput() {
  if (!running.value) return
  const added = typed.value.length - lastTyped.length
  if (!guard.checkGrowth(added, mode.value)) {
    typed.value = lastTyped
    return
  }
  lastTyped = typed.value
  if (typed.value.length >= target.value.length) finish()
}

// ---------- 计时 ----------
function tick() {
  elapsed.value = (Date.now() - startedAt) / 1000
  if (me.limit) {
    leftSec.value = Math.max(0, me.limit * 60 - elapsed.value)
    if (leftSec.value <= 0) finish()
  }
}

function fmt(s) {
  s = Math.max(0, Math.floor(s))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

// ---------- 开始 / 结束 ----------
// 点了「开始」正在向服务端领文本：按钮马上转圈、不能连点（网慢时不再像没反应）
const starting = ref(false)
let checkedWho = ''
async function start() {
  if (starting.value || running.value) return
  starting.value = true
  try {
    await startInner()
  } finally {
    starting.value = false
  }
}
async function startInner() {
  if (devtoolsOpen()) {
    return ElMessageBox.alert('请先关掉开发者工具（F12）再开始练习。', '不能开始', { type: 'warning' })
  }
  // 打字入门只是自己练（2.25.4），不交给老师：不用填班级姓名、不对名单
  if (mode.value !== 'keyboard') {
    if (!me.student_class.trim() || !me.student_name.trim()) {
      whoOpen.value = true
      return ElMessage.warning('请先填写班级和姓名')
    }
    // 开练之前先对名单：班级姓名对不上的，练完也交不上，别让学生白练
    // 同一个班级姓名对过一次就记住，再点「开始」不用再等一次网络
    const who = me.student_class.trim() + '\n' + me.student_name.trim()
    if (who !== checkedWho) {
      try {
        const chk = await api.typingCheckStudent(me.student_class.trim(), me.student_name.trim())
        if (!chk.ok) return ElMessageBox.alert(chk.tip, '名单里没有你', { type: 'warning' })
        checkedWho = who
        genderWho = who
        myGender.value = chk.gender === '男' || chk.gender === '女' ? chk.gender : ''
      } catch {
        return
      }
    }
    saveWho()
  } else {
    // 打字入门不拦人，填了班级姓名就顺手查一下名单里的性别，好给小游戏换形象
    await lookupGender()
  }

  // 开练向服务端领会话：文本是服务端出的，开始时间也记在服务端
  const module = mode.value === 'keyboard' ? '键盘' : mode.value === 'english' ? '英文' : '中文'
  try {
    const res = await session.begin({
      module,
      difficulty: me.difficulty,
      time_limit: me.limit,
      article_id: (mode.value === 'chinese' || mode.value === 'english') && article.value ? article.value.id : 0,
      lesson: lesson.value,
      student_name: me.student_name.trim(),
      student_class: me.student_class.trim()
    })
    if (mode.value !== 'keyboard') target.value = res.text
    else tutor.value?.load(res.units, res.text)
    targetArticle.value = mode.value !== 'keyboard' && res.article ? `《${res.article}》${article.value && article.value.title === res.article ? '　' + article.value.author : ''}` : ''
  } catch {
    // 换文本太勤被挡（每分钟最多三次）、名单对不上之类：拦截器已经弹了原因，上一次的成绩卡片留着
    return
  }
  if (mode.value !== 'keyboard') {
    typed.value = ''
    lastTyped = ''
    await nextTick()
    guard.attach(inputRef.value)
    inputRef.value?.focus()
    inputInView()
  }

  result.value = null
  elapsed.value = 0
  leftSec.value = me.limit * 60
  running.value = true
  fx.resetRun()
  guard.resetRun()
  startedAt = Date.now()
  clearInterval(timer)
  timer = setInterval(tick, 300)
}

/**
 * 中文英文要打完一半（min_done_ratio）才能交；限时练习练满一半时间也算。
 * 服务端也判，这里先判是为了在点「结束」的时候就说清楚，别白交一次。够了返回空串。
 */
function shortOf(secs) {
  const ratio = conf.value?.min_done_ratio || 0
  if (mode.value === 'keyboard' || ratio <= 0) return ''
  const need = Math.ceil(target.value.length * ratio)
  if (typed.value.length >= need) return ''
  if (me.limit && secs >= me.limit * 60 * ratio) return ''
  const mins = Math.ceil(me.limit * ratio * 10) / 10
  return `还没打完 ${Math.round(ratio * 100)}%：这段 ${target.value.length} 字，已敲 ${typed.value.length} 字，` +
    `至少要 ${need} 字${me.limit ? `（或者练满 ${mins} 分钟）` : ''}`
}

// manual：学生自己点的「结束并交成绩」。到时间、敲完了自动结束的不走确认
async function finish(manual = false) {
  if (!running.value) return
  if (manual === true) {
    const short = shortOf((Date.now() - startedAt) / 1000)
    if (short) {
      try {
        await ElMessageBox.confirm(`${short}。现在结束的话这次不记成绩，确定结束吗？`, '还不能交成绩', {
          confirmButtonText: '结束，不记成绩',
          cancelButtonText: '接着练',
          type: 'warning'
        })
      } catch {
        return inputRef.value?.focus()
      }
      // 对话框开着的时候可能已经到点自动交了
      if (!running.value) return
      // 不记成绩：计时器停、会话作废、小游戏这局作废复位（不弹成绩框，四个游戏标签马上解锁），页面回到没开始的样子
      gameRef.value?.discard()
      running.value = false
      clearInterval(timer)
      guard.stopProbe()
      session.stop()
      elapsed.value = 0
      leftSec.value = 0
      typed.value = ''
      lastTyped = ''
      target.value = ''
      return
    }
  }
  running.value = false
  clearInterval(timer)
  guard.stopProbe()
  // 只交会话 id 和最终内容；速度、正确率、用时都由服务端按它自己存的原文和钟算
  const answer = mode.value === 'keyboard' ? tutorKeys() : typed.value
  // 这次在输入框里按了多少次键（含输入法打拼音的键）：服务端拿它和字数比，字比键多出一大截的是粘贴的
  const extra = mode.value === 'keyboard' ? {} : { keystrokes: guard.state.keys }
  await send(answer, extra)
}

async function send(answer, extra) {
  try {
    result.value = await session.submit(answer, extra)
  } catch (err) {
    const st = err?.response?.status
    if (st === 429) {
      // 同一台电脑一分钟只能交一次：这次的成绩留着，倒数完自动再交，不用重练
      waitLeft.value = Number(err.response.headers?.['retry-after']) || 60
      clearInterval(waitTimer)
      waitTimer = setInterval(() => {
        waitLeft.value -= 1
        if (waitLeft.value <= 0) {
          clearInterval(waitTimer)
          send(answer, extra)
        }
      }, 1000)
    } else if (!st || st >= 500) {
      ElMessage.error('成绩上传失败，请截图保存后告诉老师')
    }
    // 其余（没打完一半、学生端太旧）拦截器已经把后端写好的原因弹出来了
  }
}

// 选了难度就带出这个难度的默认限时（2.24.0：简单 5、中等 10、困难 20 分钟），学生还能再改
function limitFor(d) {
  const c = conf.value || {}
  return c.default_limits?.[d] || c.default_limit || me.limit
}
watch(
  () => me.difficulty,
  d => {
    if (conf.value && !running.value) me.limit = limitFor(d)
  }
)

function switchMode(m) {
  if (running.value) return ElMessage.warning('练习进行中，先完成或等计时结束')
  if (m !== mode.value) article.value = null   // 中英文篇目各是各的，换语种回到随机
  mode.value = m
  result.value = null
  if (m === 'free') nextTick(() => freeRef.value?.focus())
}

// ---------- 界面（只读上面的状态，不改计分）----------
const theme = typingTheme()
const fx = createTypingFx()
// 闯关小游戏的代码、样式、字体按需下载（2.37.3）：教师端没开趣味打字游戏、或学生开着专注模式时一点都不取
const TqGame = defineAsyncComponent(() => import('../components/typing/TqGame.vue'))
// 专注模式（只在英文、中文打字出现）：默认开；关掉后右边出闯关小游戏，记在本机。练习中不能切。
// 教师端「系统设置」没开趣味打字游戏时一直是专注模式，学生点开关只提示老师没开
const FOCUS_KEY = 'typingFocus'
let focusSaved = true
try {
  focusSaved = localStorage.getItem(FOCUS_KEY) !== '0'
} catch (e) {
  /* 本机存储不可用就默认专注 */
}
const focusMode = ref(focusSaved)
const game = computed(() => gameSettings(conf.value, mode.value, me.difficulty))
const gameMode = computed(() => mode.value === 'english' || mode.value === 'chinese')
const canGame = computed(() => gameMode.value && game.value.enabled)
const focusOn = computed(() => focusMode.value || !game.value.enabled)
const splitOn = computed(() => canGame.value && !focusMode.value)
// 键盘提示（英文、中文打字）：默认关，开了在输入框下面显示键盘——英文提示下一个字母，中文提示下一个字的拼音按键。记在本机
const KB_KEY = 'typingKbHint'
let kbSaved = false
try {
  kbSaved = localStorage.getItem(KB_KEY) === '1'
} catch (e) {
  /* 本机存储不可用就默认关 */
}
const kbHint = ref(kbSaved)
function toggleKbHint() {
  kbHint.value = !kbHint.value
  try {
    localStorage.setItem(KB_KEY, kbHint.value ? '1' : '0')
  } catch (e) {
    /* 忽略 */
  }
}
// 输入法里正在拼的字母，给中文拼音提示用
const pyComp = ref('')
function toggleFocus() {
  if (running.value) return
  if (!game.value.enabled) return ElMessage.warning('老师没有开启趣味打字游戏，现在只能用专注模式')
  focusMode.value = !focusMode.value
  try {
    localStorage.setItem(FOCUS_KEY, focusMode.value ? '1' : '0')
  } catch (e) {
    /* 忽略 */
  }
}
// 拖完分栏按钮把光标还给输入框
function backToInput() {
  if (running.value) nextTick(() => inputRef.value?.focus())
}
const whoOpen = ref(false)
const nameRef = ref(null)
// 选好班级就收起来；姓名还没填的话跳到姓名框，填完回车收起
function onPickClass() {
  if (me.student_name.trim()) whoOpen.value = false
  // 下拉收起时会把焦点抢回班级框，等它收完再跳到姓名框
  else setTimeout(() => nameRef.value?.focus(), 250)
}
// 开始练了也收起来
watch(running, r => {
  if (r) whoOpen.value = false
})
const displayRef = ref(null)
const whoReady = computed(() => !!(me.student_class.trim() && me.student_name.trim()))

const statItems = computed(() => {
  if (isFree.value) {
    return [
      { label: '已敲', value: free.keys, unit: '次' },
      { label: '输入', value: free.text.length, unit: '字' },
      { label: '最后按键', value: free.lastKey || '—', mono: true }
    ]
  }
  const left = { label: '剩余', value: fmt(leftSec.value), warn: running.value && leftSec.value <= 20 }
  if (mode.value === 'keyboard') {
    const st = tutorStat.value
    return [
      { label: '状态', value: running.value ? '进行中' : result.value ? '已完成' : '未开始' },
      { label: '已按对', value: st.correct, unit: '键' },
      { label: '正确率', value: st.total ? Math.round((st.correct / st.total) * 100) + '%' : '—' },
      left
    ]
  }
  return [
    { label: '速度', value: liveSpeed.value, unit: '字/分' },
    { label: '正确率', value: liveAcc.value + '%' },
    { label: '进度', value: progress.value + '%' },
    left
  ]
})
const timeFrac = computed(() =>
  !isFree.value && running.value && me.limit ? leftSec.value / (me.limit * 60) : null
)
// 英文打字提示下一个键
const nextKey = computed(() =>
  mode.value === 'english' && running.value ? (target.value[typed.value.length] || '').toLowerCase() : ''
)
const chart = computed(() =>
  result.value && mode.value !== 'keyboard' && fx.samples.value.length >= 2 ? fx.chart({ avg: result.value.speed, t: result.value.duration, c: correctCount.value }) : null
)

// 每两秒记一次打对的字数，成绩卡上的曲线按它算瞬时速度
watch(
  () => Math.floor(elapsed.value / 2),
  n => {
    if (running.value && n > 0 && mode.value !== 'keyboard') fx.samples.value.push({ t: elapsed.value, c: correctCount.value })
  }
)
// 多打了一个字：音效、连击；当前字滚到看得见的地方
watch(typed, (v, old) => {
  if (!running.value) return
  if (v.length > old.length) {
    const i = v.length - 1
    fx.hit(v[i] === target.value[i])
  }
  nextTick(() => {
    inputInView()
    const box = displayRef.value
    const cur = box?.querySelector('.cur')
    if (!box || !cur) return
    const y = cur.offsetTop - box.offsetTop
    if (y > box.scrollTop + box.clientHeight - 50 || y < box.scrollTop) box.scrollTop = y - 40
  })
})
// 输入框整个露在窗口里（2.39.2）：开了键盘提示页面变长，输入框下沿常在窗口外，
// 浏览器为了让光标看得见，每打一行就把整页往下推一点，最后滚到底。开练和每次输入时先把输入框完整露出来，
// 已经完整可见就什么都不做
function inputInView() {
  const ta = inputRef.value?.textarea || inputRef.value?.$el
  if (!ta || !ta.getBoundingClientRect) return
  const r = ta.getBoundingClientRect()
  if (r.top >= 0 && r.bottom + 8 <= window.innerHeight) return
  ta.scrollIntoView({ block: 'nearest' })
}
// 成绩出来：两星以上撒彩带（经典主题不撒）
const resultRef = ref(null)
watch(result, r => {
  if (!r) return
  if (r.counted !== false && r.stars >= 2 && theme !== 'classic') fx.confetti()
  // 成绩卡在键盘图下面，自动滚过去
  nextTick(() => resultRef.value?.$el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }))
})

onMounted(async () => {
  guard.install()
  try {
    conf.value = await api.typingConfig()
    me.difficulty = conf.value.default_difficulty
    me.limit = limitFor(me.difficulty)
  } catch {
    return
  }
  try {
    rosterClasses.value = await api.typingRosterClasses()
  } catch {
    /* 取不到就是空下拉，点开始时后端会说清楚 */
  }
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null')
    if (saved) {
      me.student_name = saved.n || ''
      me.student_class = saved.c || ''
      // 只认对名单查回来的性别（旧版学生自己点的不算）
      if (saved.gw && saved.gw === whoKey() && (saved.g === '男' || saved.g === '女')) {
        myGender.value = saved.g
        genderWho = saved.gw
      }
    }
  } catch {
    /* 存过脏值就当没有 */
  }
  try {
    lessons.value = await api.typingKeyboardLessons()
  } catch {
    /* 老服务端没有这个接口：就只有默认那一课 */
  }
})

onUnmounted(() => {
  guard.uninstall()
  session.stop()
  clearInterval(timer)
  clearTimeout(freeLitTimer)
  fx.dispose()
})
</script>

<template>
  <div class="tq tq-full" :class="{ split: splitOn }" :data-tq-theme="theme">
    <div class="tq-wrap">
      <!-- 顶栏：模块切换 + 班级姓名胶囊 -->
      <TqHeader :modes="MODE_TABS" :mode="mode" @switch="switchMode">
        <template #who>
          <el-popover v-model:visible="whoOpen" :popper-class="`tq-pop tq-pop--${theme}`" trigger="click" placement="bottom-end" :width="300">
            <template #reference>
              <button type="button" class="tq-pill" :class="{ need: !whoReady && mode !== 'keyboard' && !isFree, empty: !whoReady }">
                <span class="av"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg></span>
                <span>{{ whoReady ? `${me.student_class} · ${me.student_name}` : '填写班级和姓名' }}</span>
                <span class="dot" />
                <svg class="pen" viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
              </button>
            </template>
            <div class="tq-popform">
              <label><span>班级 <i>*</i></span>
                <el-select
                  v-model="me.student_class"
                  filterable
                  :teleported="false"
                  placeholder="选择班级"
                  no-match-text="没有这个班，请找老师"
                  @change="onPickClass"
                >
                  <el-option v-for="c in rosterClasses" :key="c" :label="c" :value="c" />
                </el-select>
              </label>
              <label><span>姓名 <i>*</i></span>
                <el-input ref="nameRef" v-model="me.student_name" placeholder="学生姓名" @keyup.enter="whoOpen = false" />
              </label>
              <p>班级、姓名要和老师的学生名单一致（名单里没有的交不了成绩）。</p>
            </div>
          </el-popover>
        </template>
      </TqHeader>

      <TqSplit :on="splitOn" @done="backToInput">
      <!-- 设置条：课程 / 难度、限时、音效 -->
      <div class="tq-tools">
        <div v-if="mode === 'keyboard'" class="tq-field">
          <span class="tq-lbl">课程</span>
          <el-select v-model="lesson" :disabled="running" style="width: 170px">
            <el-option v-for="(l, i) in lessons" :key="l.id" :label="`第${i + 1}课 ${l.title}`" :value="l.id" />
          </el-select>
        </div>
        <TqSeg v-else v-model="me.difficulty" label="难度" :options="conf?.difficulties || []" :disabled="isFree || running" />
        <TqSeg
          v-model="me.limit"
          label="限时"
          :options="conf?.time_limits || []"
          :format="t => `${t} 分钟`"
          :disabled="isFree || running"
        />
        <div class="tq-grow" />
        <label v-if="gameMode" class="tq-switch" :title="running ? '练习中不能切换' : canGame ? '关掉专注模式，右边会出现闯关小游戏' : '老师没有开启趣味打字游戏'">
          <button type="button" role="switch" :aria-checked="focusOn" :disabled="running" @click="toggleFocus" />
          专注模式
        </label>
        <label v-if="mode === 'english' || mode === 'chinese'" class="tq-switch" title="打开后输入框下面显示键盘，提示下一个该按的键">
          <button type="button" role="switch" :aria-checked="kbHint" @click="toggleKbHint" />
          键盘提示
        </label>
        <button type="button" class="tq-chip" :class="{ on: fx.sound.value }" :aria-pressed="fx.sound.value" @click="fx.toggleSound()">
          <svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z" /><path v-if="fx.sound.value" d="M16.5 8.5a5 5 0 0 1 0 7" /></svg>
          音效
        </button>
      </div>
      <!-- 选文章（中文 2.38.0，英文 2.39.0），单独一行放在设置条下、开始按钮上方；换语种重新拉篇目 -->
      <TqArticle
        v-if="mode === 'chinese' || mode === 'english'"
        :key="mode"
        :mode="mode"
        v-model="article"
        v-model:difficulty="me.difficulty"
        :difficulties="conf?.difficulties || []"
        :disabled="running"
      />
      <p v-if="isFree" class="tq-note">
        自由打字<b>不限时、不计分、也不会提交成绩</b>，随便敲，敲到的键会在下面的键盘上亮起来。
      </p>
      <p v-else-if="mode === 'keyboard'" class="tq-note">
        打字入门是自己练指法：<b>不用填班级姓名、不交给老师</b>，练完马上能再练。
      </p>

      <!-- 实时数据 + 开始/结束 -->
      <TqStats :items="statItems" :time-frac="timeFrac">
        <el-button v-if="isFree" @click="clearFree">清空重来</el-button>
        <template v-else>
          <el-button type="primary" :disabled="running || waitLeft > 0" :loading="starting" @click="start">
            {{ result ? '再练一次' : '开始' }}
          </el-button>
          <el-button v-if="running" @click="finish(true)">结束并交成绩</el-button>
        </template>
      </TqStats>

      <section class="tq-card tq-stage">
        <!-- 自由打字：不限时的空板子，敲到的键会亮 -->
        <template v-if="isFree">
          <el-input
            ref="freeRef"
            v-model="free.text"
            type="textarea"
            :rows="4"
            class="tq-ta"
            placeholder="点这里开始随便敲。中英文都行，想练输入法就切到中文输入法。"
            @keydown="freeKeydown"
          />
          <TqKeyboard :lit="freeLit" idle-dim :legend="false" />
          <div class="tq-tip">
            <template v-if="free.lastCode">
              刚才按的是 <b>{{ free.lastKey }}</b>
              <span class="code">（{{ free.lastCode }}）</span>
            </template>
            <template v-else>按任意键试试 —— 键盘图上对应的那一格会亮一下。</template>
          </div>
        </template>

        <!-- 打字入门 -->
        <KeyboardTutor
          v-else-if="mode === 'keyboard'"
          ref="tutor"
          :running="running"
          :lessons="lessons"
          :lesson="lesson"
          @done="finish()"
        />

        <!-- 文本打字 -->
        <template v-else>
          <div v-if="!target" class="tq-placeholder">
            <template v-if="(mode === 'chinese' || mode === 'english') && article">已选《{{ article.title }}》，点上方「开始」开始练</template>
            <template v-else>点上方「开始」加载练习文本</template>
          </div>
          <template v-else>
            <p v-if="(mode === 'chinese' || mode === 'english') && targetArticle" class="tq-art-cap">{{ targetArticle }}</p>
            <div ref="displayRef" class="tq-display">
              <span v-for="(c, i) in chars" :key="i" class="c" :class="c.cls">{{ c.ch }}</span>
            </div>
            <el-input
              ref="inputRef"
              v-model="typed"
              type="textarea"
              :rows="3"
              :disabled="!running"
              :placeholder="mode === 'english' ? '在此输入上方英文' : '在此用输入法输入上方中文'"
              class="tq-ta"
              @input="onInput"
              @compositionstart="session.setComposing(true)"
              @compositionupdate="e => (pyComp = e.data || '')"
              @compositionend="session.setComposing(false); pyComp = ''"
            />
            <div class="tq-meta">
              <span>看上方文字逐字输入，错的会标红</span>
              <span>已输入 {{ typed.length }} / {{ target.length }} 字</span>
            </div>
            <template v-if="kbHint">
              <TqKeyboard v-if="mode === 'english'" :next="nextKey" />
              <TqPinyinHint v-else-if="mode === 'chinese'" :text="target" :pos="typed.length" :comp="pyComp" :active="kbHint" />
            </template>
          </template>
        </template>
      </section>

      <!-- 成绩 -->
      <div v-if="waitLeft > 0" class="tq-waitbar">
        同一台电脑每分钟只能交一次成绩。这次的成绩已经留好，<b>{{ waitLeft }}</b> 秒后自动交，不用重练，也别关这个页面。
      </div>
      <TqResult v-if="result" ref="resultRef" :result="result" :tutor-total="tutorStat.total" :chart="chart" />
        <template #side>
          <TqGame
            ref="gameRef"
            :running="running"
            :mode="mode"
            :difficulty="me.difficulty"
            :limit="me.limit"
            :target="target"
            :typed="typed"
            :games="game.games"
            :target-speed="game.targetSpeed"
            :star-base="game.starBase"
            :skin="game.skin"
            :quality="game.quality"
            :player-name="me.student_name"
            :player-gender="myGender"
          />
        </template>
      </TqSplit>
    </div>
    <TqCombo :combo="fx.combo" />
  </div>
</template>

<style scoped>
/* 样式都在 typingThemes/（base.css 管布局，每套主题一个文件），这里不再写 */
</style>
