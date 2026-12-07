<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { siteConfig } from '../siteConfig'
import { api, download, safeName } from '../api'
import { blankCount, isMulti, judge } from '../answerRules'
import ObjectiveAnswer from '../components/ObjectiveAnswer.vue'
import { perQuestion } from '../scoreNote'
import { useRouter } from 'vue-router'
import { isV2 } from '../uiLayout'
import V2Act from '../v2/V2Act.vue'
import V2Icon from '../v2/V2Icon.vue'

const CN = siteConfig.paper.section_numerals

/** 卷面结构（六个大题）来自 config.yaml，学校改了配置这里跟着变，不用改代码。 */
const sections = computed(() => siteConfig.paper.sections || [])
/** 改题量用的键：大题名 + 第几组。用名字而不是下标，配置调顺序也对得上。 */
const slotKey = (sec, i) => `${sec.name}/${i}`
/** 操作题的类别标签（config.yaml 里的 sim_kinds）。 */
const KIND = {
  win: 'Windows 操作',
  wps: 'WPS 文字',
  html: '网页文件',
  ai: 'AI 工具',
  drag: '拖拽 / 热区 / 流程图',
}

const scopes = ref([])
const types = ref([])

// ---------- 人工智能通识教育测评题（2.27.0） ----------
// 两个范围（七、八年级）不进六大题，只在「按题型」里单独选；和其他知识范围互斥，两个年级之间也互斥
const isExamScope = s => String(s).startsWith('人工智能通识教育测评题')
const examScopes = computed(() => scopes.value.filter(isExamScope))
const normalScopes = computed(() => scopes.value.filter(s => !isExamScope(s)))
const EXAM_TOTAL = 40 // 选了测评题：选择题 + 判断题一共 40 道
// 按题型组卷时题目从哪来：'' = 平常的十类；否则就是那个测评范围
const source = ref('')
const examMode = computed(() => !form.by_sections && !!source.value)

/** 选择题占大多数，比例每次随机（选择题 24~34 道，剩下的是判断题） */
function rollSplit() {
  const pick = 24 + Math.floor(Math.random() * 11)
  form.counts['选择题'] = pick
  form.counts['判断题'] = EXAM_TOTAL - pick
}
function chooseSource(v) {
  source.value = v
  if (v) {
    form.scopes = [v]
    form.counts['操作题'] = 0
    form.counts['填空题'] = 0
    rollSplit()
  } else {
    form.scopes = []
    form.counts = { ...siteConfig.paper.default_counts }
    for (const t of types.value) if (form.counts[t] === undefined) form.counts[t] = 0
  }
}
/** 测评题模式下改了选择题，判断题跟着补齐 40；改判断题同理 */
function onCount(t, v) {
  if (!examMode.value) return
  const n = Math.max(0, Math.min(EXAM_TOTAL, Number(v) || 0))
  if (t === '选择题') form.counts['判断题'] = EXAM_TOTAL - n
  if (t === '判断题') form.counts['选择题'] = EXAM_TOTAL - n
}
const examWarn = computed(() => {
  if (!examMode.value) return ''
  const p = Number(form.counts['选择题']) || 0
  const j = Number(form.counts['判断题']) || 0
  if (p + j !== EXAM_TOTAL) return `选择题 + 判断题要正好 ${EXAM_TOTAL} 道（现在 ${p + j}）`
  if (p <= j) return '选择题要占大多数（比判断题多）'
  return ''
})
const plan = ref(null)
const paper = ref(null)
const history = ref([])
const loading = ref(false)

const mode = ref('paper') // paper 试卷 / key 答案卷 / quiz 在线自测
const resp = reactive({}) // 学生作答 {题目id: 选项或文本}
const graded = ref(false)
// right/obj 是答对题数；got/full 是客观题得分与满分；manual 是等人工评阅的分
const score = reactive({ right: 0, obj: 0, got: 0, full: 0, manual: 0 })

// 卷头、题量、三个开关的默认值都来自 config.yaml，改配置这里就跟着变
const form = reactive({
  title: siteConfig.paper.default_title,
  school: siteConfig.school,
  duration: siteConfig.paper.default_duration,
  // true = 按卷面结构出六个大题并给每题赋分；false = 老的按题型自由组卷
  by_sections: true,
  section_counts: {},
  section_scores: {},
  counts: { ...siteConfig.paper.default_counts },
  scopes: [],
  use_pinned: siteConfig.paper.use_pinned,
  require_answer: siteConfig.paper.require_answer,
  // 选择判断题乱序（含选项乱序）。老服务端只回 shuffle_options，退回读它
  shuffle_objective: siteConfig.paper.shuffle_objective ?? siteConfig.paper.shuffle_options ?? true,
  seed: '',
  save: false
})

/** 把配置里的题量和分值填进表单，「恢复默认」也走这里。 */
function resetBlueprint() {
  form.section_counts = {}
  form.section_scores = {}
  sections.value.forEach(sec => {
    form.section_scores[sec.name] = sec.score
    sec.slots.forEach((slot, i) => (form.section_counts[slotKey(sec, i)] = slot.count))
  })
  v2secs.value = sections.value.map(sec => ({
    name: sec.name,
    score: sec.score,
    weight_by_difficulty: sec.weight_by_difficulty ?? true,
    slots: sec.slots.map(sl => ({ ...sl, scopes: [...(sl.scopes || [])], sim_kinds: [...(sl.sim_kinds || [])] }))
  }))
  customized.value = false
}

/** 卷面总分：各大题分值之和。改了某个大题的分，这里立刻跟着变。 */
const plannedFull = computed(() =>
  customized.value
    ? v2secs.value.reduce((a, sec) => a + (Number(sec.score) || 0), 0)
    : sections.value.reduce((a, sec) => a + (Number(form.section_scores[sec.name]) || 0), 0)
)
const plannedCount = computed(() =>
  customized.value
    ? v2secs.value.reduce((a, sec) => a + sec.slots.reduce((b, sl) => b + (Number(sl.count) || 0), 0), 0)
    : Object.values(form.section_counts).reduce((a, n) => a + (Number(n) || 0), 0)
)

// ---------- v2：可增删、改名、拖动排序的大题（2.35.0） ----------
// 没动过结构时照旧传 section_counts / section_scores；增删改名排序之后改传 custom_sections（后端早已支持）
const v2secs = ref([])
const customized = ref(false)

function payload(overrides = {}) {
  return {
    ...form,
    scopes: form.scopes.length ? form.scopes : null,
    seed: form.seed || null,
    custom_sections: form.by_sections && customized.value ? v2secs.value : null,
    ...overrides
  }
}

/** 这个大题预览时凑齐了没有，用来在卡片上标红 */
function secPlan(name) {
  return (plan.value?.sections || []).find(s => s.name === name)
}

/** 连续题号：第几大题的第几题在整卷里排第几 */
const numbering = computed(() => {
  const map = {}
  let n = 0
  ;(paper.value?.groups || []).forEach(g => g.items.forEach(q => (map[q.id] = ++n)))
  return map
})

/** 判断题的「正确/错误」在答题界面上对应 A / B */
function rightLetter(q) {
  const a = (q.answer || '').trim()
  if (q.type === '判断题') return a === '正确' ? 'A' : a === '错误' ? 'B' : a
  return a
}

async function refreshPlan() {
  plan.value = await api.previewPlan(payload())
}

// v2 卡片改题量、分值：没改结构时回写到 form（经典版看到的是同一份数据）
watch(
  v2secs,
  list => {
    if (customized.value) return
    list.forEach(sec => {
      form.section_scores[sec.name] = sec.score
      sec.slots.forEach((sl, i) => (form.section_counts[`${sec.name}/${i}`] = sl.count))
    })
  },
  { deep: true }
)
// 经典版里改了，v2 卡片跟上
watch(
  () => [JSON.stringify(form.section_counts), JSON.stringify(form.section_scores)],
  () => {
    if (customized.value) return
    v2secs.value.forEach(sec => {
      const sc = form.section_scores[sec.name]
      if (sc !== undefined && sc !== sec.score) sec.score = sc
      sec.slots.forEach((sl, i) => {
        const n = form.section_counts[`${sec.name}/${i}`]
        if (n !== undefined && n !== sl.count) sl.count = n
      })
    })
  }
)
const v2mode = computed(() => (form.by_sections ? 'sec' : source.value ? 'exam' : 'type'))
function setV2mode(m) {
  if (m === 'sec') form.by_sections = true
  else {
    form.by_sections = false
    if (m === 'type') chooseSource('')
    else if (!source.value && examScopes.value.length) chooseSource(examScopes.value[0])
  }
}
function markCustom() {
  customized.value = true
}
function secAvg(sec) {
  const n = sec.slots.reduce((a, sl) => a + (Number(sl.count) || 0), 0)
  if (!n) return '—'
  const v = (Number(sec.score) || 0) / n
  return Number.isInteger(v) ? v : v.toFixed(2).replace(/0$/, '')
}
function secShort(si) {
  const p = plan.value?.sections?.[si]
  return p && p.have < p.want ? p : null
}
function slotHave(si, li) {
  return plan.value?.sections?.[si]?.slots?.[li]
}
async function secCmd(cmd, si) {
  const list = v2secs.value
  const sec = list[si]
  if (cmd === 'rename') {
    const { value } = await ElMessageBox.prompt('大题名称', '重命名', {
      inputValue: sec.name,
      inputValidator: v => (!!(v || '').trim() && !list.some((x, i) => i !== si && x.name === v.trim())) || '名称不能为空、不能和别的大题重复'
    })
    sec.name = value.trim()
  } else if (cmd === 'up' && si > 0) list.splice(si - 1, 0, list.splice(si, 1)[0])
  else if (cmd === 'down' && si < list.length - 1) list.splice(si + 1, 0, list.splice(si, 1)[0])
  else if (cmd === 'slot') sec.slots.push({ type: types.value[0] || '选择题', count: 5, scopes: [], prefer: '', sim_kinds: [] })
  else if (cmd === 'del') {
    await ElMessageBox.confirm(`删除大题「${sec.name}」？只影响这次组卷，点「恢复默认」可找回。`, '删除大题', { type: 'warning' })
    list.splice(si, 1)
  } else return
  markCustom()
}
function delSlot(si, li) {
  v2secs.value[si].slots.splice(li, 1)
  markCustom()
}
// 添加大题
const addDlg = reactive({ show: false, name: '', type: '选择题', count: 10, score: 10, scopes: [] })
function openAdd() {
  let name = '新大题'
  for (let i = 2; v2secs.value.some(s => s.name === name); i++) name = '新大题' + i
  Object.assign(addDlg, { show: true, name, type: types.value.includes('选择题') ? '选择题' : types.value[0], count: 10, score: 10, scopes: [] })
}
function doAdd() {
  const name = addDlg.name.trim()
  if (!name || v2secs.value.some(s => s.name === name)) return ElMessage.warning('名称不能为空、不能和别的大题重复')
  v2secs.value.push({
    name,
    score: addDlg.score,
    weight_by_difficulty: true,
    slots: [{ type: addDlg.type, count: addDlg.count, scopes: [...addDlg.scopes], prefer: '', sim_kinds: [] }]
  })
  addDlg.show = false
  markCustom()
}
// 拖动大题卡片调整顺序（HTML5 拖放，Chrome 69 可用）
const dragFrom = ref(-1)
const dragArm = ref(-1) // 只有在卡片空白处按下才能拖，免得在输入框里选字时把卡片拖走
function armDrag(e, si) {
  dragArm.value = e.target.closest('input, .el-input-number, .el-select, .el-dropdown, a') ? -1 : si
}
const dragOver = ref(-1)
function onDrop(si) {
  const from = dragFrom.value
  dragFrom.value = dragOver.value = -1
  if (from < 0 || from === si) return
  const list = v2secs.value
  list.splice(si, 0, list.splice(from, 1)[0])
  markCustom()
}
const v2full = computed(() => (form.by_sections ? plannedFull.value : 100))
const v2count = computed(() => (form.by_sections ? plannedCount.value : Object.values(form.counts).reduce((a, n) => a + (Number(n) || 0), 0)))
const histDlg = ref(false)
const lastGen = ref(null) // { at: Date, payload }
const lastGenText = computed(() => {
  if (!lastGen.value) return ''
  const d = lastGen.value.at
  const p2 = n => String(n).padStart(2, '0')
  return `今天 ${p2(d.getHours())}:${p2(d.getMinutes())} · ${lastGen.value.n} 题`
})
const router = useRouter()
/** 发布成考试：考试要用存档的卷子；没存档就用同一随机种子存一份（题目不变） */
async function publishExam() {
  if (!paper.value) return
  let pid = paper.value.paper_id
  if (!pid) {
    await ElMessageBox.confirm('发布考试要用存档的卷子。现在把这份卷子存档（题目不变）并去发布？', '发布成考试', {
      confirmButtonText: '存档并发布'
    })
    const base = lastGen.value?.payload || payload()
    const saved = await api.generate({ ...base, seed: paper.value.seed, save: true })
    pid = saved.paper_id
    paper.value.paper_id = pid
    history.value = await api.papers()
  }
  router.push({ path: '/js/exams', query: { publish: 1, paper: pid } })
}

onMounted(async () => {
  const dicts = await api.dicts()
  scopes.value = dicts.filter(d => d.category === 'scope').map(d => d.name)
  types.value = dicts.filter(d => d.category === 'qtype').map(d => d.name)
  for (const t of types.value) if (form.counts[t] === undefined) form.counts[t] = 0
  resetBlueprint()
  await refreshPlan()
  history.value = await api.papers()
})

watch(
  () => form.by_sections,
  v => {
    if (v && source.value) chooseSource('')
  }
)

watch(
  () => [
    form.by_sections,
    JSON.stringify(form.counts),
    JSON.stringify(form.section_counts),
    JSON.stringify(form.section_scores),
    customized.value && JSON.stringify(v2secs.value),
    form.scopes,
    form.require_answer
  ],
  refreshPlan,
  { deep: true }
)

function resetQuiz() {
  Object.keys(resp).forEach(k => delete resp[k])
  graded.value = false
  Object.assign(score, { right: 0, obj: 0, got: 0, full: 0, manual: 0 })
}

async function generate(fresh = false) {
  loading.value = true
  try {
    // 「换一批」总是换个新种子，所以不带 seed
    const body = payload(fresh ? { seed: null } : {})
    paper.value = await api.generate(body)
    lastGen.value = { at: new Date(), n: paper.value.total, payload: body }
    resetQuiz()
    if (paper.value.warnings.length) ElMessage.warning(paper.value.warnings.join('；'))
    else ElMessage.success(`抽到 ${paper.value.total} 道题`)
    if (form.save) history.value = await api.papers()
  } finally {
    loading.value = false
  }
}

async function openPaper(id) {
  paper.value = await api.paper(id)
  resetQuiz()
  mode.value = 'paper'
  histDlg.value = false
}

// ---------- 历史试卷多选 ----------
const picked = ref([])
const historyTable = ref(null)
const FMT_LABEL = { xlsx: 'Excel', html: '学生答题网页', both: 'Excel 和学生答题网页' }

function pickAll() {
  history.value.forEach(r => historyTable.value?.toggleRowSelection(r, true))
}

async function bulkExport(fmt) {
  const ids = picked.value.map(r => r.id)
  if (!ids.length) return
  await download(api.bulkExportPapers(ids, fmt), `历史试卷_${ids.length}份.zip`)
  ElMessage.success(`已导出 ${ids.length} 份（${FMT_LABEL[fmt]}），打包成一个 zip`)
}

async function bulkRemove() {
  const rows = picked.value
  if (!rows.length) return
  const exams = rows.reduce((n, r) => n + (r.exam_count || 0), 0)
  const withExam = rows.filter(r => r.exam_count).length
  await ElMessageBox.confirm(
    `确定删除选中的 ${rows.length} 份试卷？` +
      (exams
        ? `其中 ${withExam} 份发过考试：考试和答卷都不受影响，照常能考、能看成绩（只是这几份卷子从历史试卷里拿掉）。`
        : '') +
      '没发过考试的卷子进回收站，7 天内可以还原。',
    '批量删除',
    { type: 'warning', confirmButtonText: `删除 ${rows.length} 份`, confirmButtonClass: 'el-button--danger' }
  )
  const res = await api.bulkDeletePapers(rows.map(r => r.id))
  if (paper.value && res.deleted.includes(paper.value.paper_id)) paper.value = null
  history.value = await api.papers()
  picked.value = []
  const extra = res.failed.length ? `，${res.failed.length} 份已经不在了` : ''
  ElMessage.success(`已删除 ${res.deleted.length} 份${res.exams ? `（${res.exams} 场考试照常保留）` : ''}${extra}`)
}

async function removePaper(row) {
  await ElMessageBox.confirm(
    `确定删除《${row.title}》？` +
      (row.exam_count ? `用它发的 ${row.exam_count} 场考试不受影响，照常能考、能看成绩。` : ''),
    '提示',
    { type: 'warning' }
  )
  await api.deletePaper(row.id)
  history.value = await api.papers()
  ElMessage.success('已删除')
}

/** 操作题靠自评；原卷没给答案的题不计分，否则「没作答」会被当成答对 */
function scorable(q) {
  return q.type !== '操作题' && !!(q.answer || '').trim()
}

function submitQuiz() {
  let right = 0
  let obj = 0
  let got = 0
  let full = 0
  let manual = 0
  paper.value.groups.forEach(g =>
    g.items.forEach(q => {
      if (q.type === '操作题') return (manual += q.score || 0)
      if (!scorable(q)) return
      obj++
      full += q.score || 0
      const r = judge(q, resp[q.id], rightLetter(q))
      if (r.ok) right++
      got += r.ok ? q.score || 0 : Math.round((q.score || 0) * r.part)
    })
  )
  score.right = right
  score.obj = obj
  score.got = got
  score.full = full
  score.manual = manual
  graded.value = true
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

/** 大题下面那行小字。一个大题里可能两种题型都有，按实际内容说，别写死。 */
function sectionHint(g) {
  const hasOp = g.items.some(q => q.type === '操作题')
  const hasPick = g.items.some(q => q.type !== '操作题')
  if (mode.value === 'quiz') {
    if (hasOp && hasPick) return '选择题自动判分；操作题写下步骤，交卷后对照答案要点自评。'
    return hasOp ? '写下操作步骤，交卷后对照答案要点自评。' : '直接在下面选择，交卷后自动判分。'
  }
  if (hasOp && hasPick) return '选择题把答案写在题号前的括号里；操作题在计算机上完成。'
  return hasOp ? '按题目要求在计算机上完成操作。' : '把答案写在题号前的括号里。'
}

/** 自测用：给作答组件的题目带上「多选」「几个空」（教师这边有答案，直接算） */
function quizQ(q) {
  return { ...q, multi: isMulti(q), blanks: q.type === '填空题' ? blankCount(q) : 0 }
}
const quizOk = q => judge(q, resp[q.id], rightLetter(q)).ok

// ---------- 导出 ----------
async function exportXlsx() {
  await download(api.exportPaperXlsx(paper.value), safeName(paper.value.title) + '.xlsx')
  ElMessage.success('已下载本卷 Excel')
}

async function exportStudent() {
  await download(
    api.exportStudentHtml(paper.value),
    safeName(paper.value.title) + '_学生答题.html'
  )
  ElMessage.success('已下载学生答题网页，可直接发给学生或传到网站上')
}

function printPaper() {
  window.print()
}
</script>

<template>
  <div class="paper-root">
  <!-- ============ v2（2.35.0）：上方横排设置，下方样卷 ============ -->
  <template v-if="isV2">
    <V2Act>
      <el-button @click="histDlg = true">
        <V2Icon name="folder" :size="15" />载入存档<span class="v2-cnt">{{ history.length }}</span>
      </el-button>
      <el-button @click="resetBlueprint"><V2Icon name="refresh" :size="15" />恢复默认</el-button>
    </V2Act>

    <div class="v2-card pv2 no-print">
      <!-- 基本信息一行 -->
      <div class="pv2-info">
        <label class="f-t"><span>试卷标题</span><el-input v-model="form.title" /></label>
        <label class="f-s"><span>学校</span><el-input v-model="form.school" placeholder="印在卷头，可留空" /></label>
        <label class="f-d">
          <span>考试时长</span>
          <el-input v-model="form.duration"><template #suffix>分钟</template></el-input>
        </label>
        <div class="f-m">
          <span>组卷方式</span>
          <div class="pv2-seg">
            <a :class="{ on: v2mode === 'sec' }" @click="setV2mode('sec')">六大题</a>
            <a :class="{ on: v2mode === 'type' }" @click="setV2mode('type')">按题型</a>
            <a
              v-if="examScopes.length"
              :class="{ on: v2mode === 'exam' }"
              @click="setV2mode('exam')"
            >测评范围</a>
          </div>
        </div>
      </div>

      <div class="pv2-body">
        <!-- 左：卷面结构 -->
        <div class="pv2-main">
          <div class="pv2-h">
            <h3>卷面结构</h3>
            <span v-if="form.by_sections" class="sub">
              {{ v2secs.length }} 个大题 · 拖动卡片可调整顺序<template v-if="customized"> · 已自定义</template>
            </span>
            <span v-else-if="examMode" class="sub">选择题 + 判断题共 {{ EXAM_TOTAL }} 道，选择题占多数</span>
            <span v-else class="sub">整卷 100 分按题数平分</span>
            <span class="grow" />
            <el-select
              v-if="!examMode"
              v-model="form.scopes"
              multiple
              collapse-tags
              placeholder="知识范围：全部"
              class="pv2-scope"
            >
              <el-option v-for="s in normalScopes" :key="s" :label="s" :value="s" />
            </el-select>
            <el-select
              v-else
              :model-value="source"
              class="pv2-scope"
              @change="chooseSource"
            >
              <el-option v-for="s in examScopes" :key="s" :label="s" :value="s" />
            </el-select>
            <a v-if="form.by_sections" class="v2-link pv2-add" @click="openAdd">＋ 添加大题</a>
            <a v-else-if="examMode" class="v2-link pv2-add" @click="rollSplit">🎲 换个比例</a>
          </div>

          <!-- 六大题 -->
          <div v-if="form.by_sections" class="pv2-secs">
            <div
              v-for="(sec, si) in v2secs"
              :key="si + sec.name"
              class="pv2-sec"
              :class="{ bad: secShort(si), over: dragOver === si && dragFrom !== si }"
              :draggable="dragArm === si"
              @mousedown="armDrag($event, si)"
              @dragstart="dragFrom = si"
              @dragover.prevent="dragOver = si"
              @dragleave="dragOver === si && (dragOver = -1)"
              @drop.prevent="onDrop(si)"
              @dragend="dragFrom = dragOver = dragArm = -1"
            >
              <div class="sh">
                <span class="no">{{ CN[si] || si + 1 }}</span>
                <b class="nm" :title="sec.name">{{ sec.name }}</b>
                <el-dropdown trigger="click" @command="c => secCmd(c, si)">
                  <a class="more">···</a>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="rename">重命名</el-dropdown-item>
                      <el-dropdown-item command="slot">添加一组题</el-dropdown-item>
                      <el-dropdown-item command="up" :disabled="si === 0">上移</el-dropdown-item>
                      <el-dropdown-item command="down" :disabled="si === v2secs.length - 1">下移</el-dropdown-item>
                      <el-dropdown-item command="del" divided class="danger-item">删除大题</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
                <span class="grow" />
                <el-input-number
                  v-model="sec.score"
                  :min="0"
                  :max="1000"
                  controls-position="right"
                  class="stp"
                />
                <span class="u">分</span>
              </div>
              <div v-for="(slot, li) in sec.slots" :key="li" class="sl">
                <div class="what">
                  <template v-if="customized">
                    <el-select v-model="slot.type" class="ty" @change="markCustom">
                      <el-option v-for="t in types" :key="t" :label="t" :value="t" />
                    </el-select>
                  </template>
                  <span v-else class="tg t">{{ slot.type }}</span>
                  <span v-for="k in slot.scopes" :key="k" class="tg k">{{ k }}</span>
                  <span v-if="slot.prefer === 'long_or_image'" class="tg p">长题干或带图</span>
                  <span v-for="k in slot.sim_kinds || []" :key="k" class="tg k">{{ KIND[k] || k }}</span>
                </div>
                <el-tooltip
                  v-if="slotHave(si, li)"
                  :content="`题库里符合条件的有 ${slotHave(si, li).pool} 道`"
                  placement="top"
                >
                  <el-input-number
                    v-model="slot.count"
                    :min="0"
                    :max="300"
                    controls-position="right"
                    class="stp"
                  />
                </el-tooltip>
                <el-input-number v-else v-model="slot.count" :min="0" :max="300" controls-position="right" class="stp" />
                <span class="u">道</span>
                <a v-if="sec.slots.length > 1" class="x" title="删除这一组" @click="delSlot(si, li)">×</a>
              </div>
              <div class="sf">
                <span>共 <b>{{ sec.slots.reduce((a, x) => a + (Number(x.count) || 0), 0) }}</b> 道 · 平均每道 <b>{{ secAvg(sec) }}</b> 分</span>
                <span v-if="secShort(si)" class="bad-t">题库只凑得出 {{ secShort(si).have }} 道</span>
              </div>
            </div>
          </div>

          <!-- 按题型 / 测评范围 -->
          <div v-else class="pv2-types">
            <div v-for="t in types" :key="t" class="pv2-ty" :class="{ off: examMode && t === '操作题' }">
              <b>{{ t }}</b>
              <span class="grow" />
              <el-input-number
                v-model="form.counts[t]"
                :min="0"
                :max="examMode && t !== '填空题' ? EXAM_TOTAL : 300"
                :disabled="examMode && t === '操作题'"
                controls-position="right"
                class="stp"
                @change="onCount(t, $event)"
              />
              <span class="u">道</span>
            </div>
          </div>
          <p v-if="examWarn" class="pv2-warn">{{ examWarn }}</p>
          <p v-if="!form.by_sections" class="pv2-note">
            按题型组卷整卷 100 分，按题数平分给每题（除不尽的前面的题多 1 分）。
            <template v-if="examMode">测评题和其他知识范围互斥、七八年级互斥；操作题固定 0 道，填空题默认 0、可以改。</template>
          </p>
          <p v-else class="pv2-note">
            每个大题的分按题目难度摊到题上，同一大题里操作题的分最高；知识范围只作用于没限定范围的那几组。
          </p>
        </div>

        <!-- 右：合计 -->
        <div class="pv2-side">
          <div class="lb">合计</div>
          <div class="big">
            <b>{{ v2count }}</b><small>题</small>
            <i class="sep" />
            <b>{{ v2full }}</b><small>/ 100 分</small>
          </div>
          <div class="bar"><i :class="{ warn: v2full !== 100 }" :style="{ width: Math.min(100, v2full) + '%' }" /></div>
          <div class="ok" :class="{ warn: v2full !== 100 }">
            {{ v2full === 100 ? '正好 100 分' : v2full > 100 ? `超出 ${v2full - 100} 分，确认一下` : `还差 ${100 - v2full} 分，确认一下` }}
          </div>
          <el-popover v-if="plan" trigger="click" :width="320" placement="left">
            <template #reference><a class="v2-link sm">本次抽题的知识范围分布 ›</a></template>
            <div class="chips">
              <span v-for="(v, k) in plan.tally" :key="k" class="chip" :class="{ hot: v > 0 }">{{ k }}<b>{{ v }}</b></span>
            </div>
            <p class="note">抽题在各知识范围之间轮流分配名额，某个范围题目不够时名额自动让给其他范围。</p>
          </el-popover>
          <ul v-if="plan && plan.shortfall.length" class="sf-list">
            <li v-for="(w, i) in plan.shortfall.slice(0, 2)" :key="i">{{ w }}</li>
          </ul>
          <el-popover v-if="plan && plan.shortfall.length > 2" trigger="click" :width="340" placement="left">
            <template #reference><a class="v2-link sm">还有 {{ plan.shortfall.length - 2 }} 条题量不足</a></template>
            <ul class="sf-list">
              <li v-for="(w, i) in plan.shortfall.slice(2)" :key="i">{{ w }}</li>
            </ul>
          </el-popover>
          <div class="hr" />
          <div class="ck">
            <el-checkbox v-model="form.shuffle_objective">选择、判断题乱序</el-checkbox>
            <el-tooltip placement="left" :content="`每个学生拿到的卷子，选择题、判断题先后各不相同，选项顺序也打乱（答案自动跟随）；只在同一${form.by_sections ? '大题' : '题型'}里换，操作题不动。`">
              <span class="q2tip">?</span>
            </el-tooltip>
          </div>
          <div class="ck"><el-checkbox v-model="form.use_pinned">优先放入必出题</el-checkbox></div>
          <div class="ck"><el-checkbox v-model="form.require_answer">跳过未给答案的题</el-checkbox></div>
          <div class="ck"><el-checkbox v-model="form.save">生成后存档</el-checkbox></div>
          <div class="seed">
            <span>随机种子</span>
            <el-input v-model="form.seed" placeholder="留空则每次不同" />
          </div>
          <el-button type="primary" class="gen" :loading="loading" :disabled="!!examWarn" @click="generate(false)">
            生成试卷
          </el-button>
        </div>
      </div>
    </div>

    <!-- 载入存档 -->
    <el-dialog v-model="histDlg" title="载入存档" width="760px" append-to-body>
      <el-empty v-if="!history.length" description="勾选「生成后存档」后会出现在这里" :image-size="60" />
      <div v-if="picked.length" class="v2-batch">
        <span>已选 <b>{{ picked.length }}</b> 份</span>
        <a @click="pickAll">全选 {{ history.length }} 份</a>
        <a @click="historyTable?.clearSelection()">取消</a>
        <span class="grow" />
        <el-dropdown trigger="click" @command="bulkExport">
          <a>批量导出 ▾</a>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="xlsx">每份一个 Excel</el-dropdown-item>
              <el-dropdown-item command="html">每份一个学生答题网页</el-dropdown-item>
              <el-dropdown-item command="both">两种都要</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <a class="danger" @click="bulkRemove">批量删除</a>
      </div>
      <el-table
        v-if="history.length"
        ref="historyTable"
        :data="history"
        row-key="id"
        max-height="480"
        @selection-change="picked = $event"
      >
        <el-table-column type="selection" width="40" />
        <el-table-column label="标题" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.title }}
            <el-tag v-if="row.exam_count" size="small" type="warning" class="exam-tag">{{ row.exam_count }} 场考试</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="code" label="卷号" width="100" />
        <el-table-column prop="question_count" label="题数" width="70" />
        <el-table-column label="操作" width="110">
          <template #default="{ row }">
            <div class="v2-ops">
              <a @click="openPaper(row.id)">打开</a>
              <a class="danger" @click="removePaper(row)">删除</a>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>

    <!-- 添加大题 -->
    <el-dialog v-model="addDlg.show" title="添加大题" width="460px" append-to-body>
      <el-form label-width="86px">
        <el-form-item label="大题名称"><el-input v-model="addDlg.name" maxlength="30" /></el-form-item>
        <el-form-item label="题型">
          <el-select v-model="addDlg.type" style="width: 100%">
            <el-option v-for="t in types" :key="t" :label="t" :value="t" />
          </el-select>
        </el-form-item>
        <el-form-item label="知识范围">
          <el-select v-model="addDlg.scopes" multiple collapse-tags placeholder="不限" style="width: 100%">
            <el-option v-for="s in normalScopes" :key="s" :label="s" :value="s" />
          </el-select>
        </el-form-item>
        <el-form-item label="题量"><el-input-number v-model="addDlg.count" :min="1" :max="300" /> 道</el-form-item>
        <el-form-item label="分值"><el-input-number v-model="addDlg.score" :min="0" :max="1000" /> 分</el-form-item>
      </el-form>
      <p class="pv2-note">添加后可在卡片的「···」里再加几组题、改名、调整顺序；点「恢复默认」回到配置里的六大题。</p>
      <template #footer>
        <el-button @click="addDlg.show = false">取消</el-button>
        <el-button type="primary" @click="doAdd">添加</el-button>
      </template>
    </el-dialog>
  </template>

  <el-row :gutter="16" class="paper-page">
    <!-- ============ 左：设置 ============ -->
    <el-col v-if="!isV2" :xs="24" :sm="24" :md="10" :lg="8" class="no-print setting-col">
      <el-card shadow="never" class="page-card">
        <template #header>组卷设置</template>
        <el-form label-width="76px" size="default" class="pv-form">
          <el-form-item label="试卷标题" class="pv-t"><el-input v-model="form.title" /></el-form-item>
          <el-form-item label="学校" class="pv-s">
            <el-input v-model="form.school" placeholder="印在卷头，可留空" />
          </el-form-item>
          <el-form-item label="考试时长" class="pv-d">
            <el-input v-model="form.duration" style="width: 110px">
              <template #append>分钟</template>
            </el-input>
          </el-form-item>

          <el-divider content-position="left">卷面结构</el-divider>
          <el-form-item label="组卷方式">
            <el-radio-group v-model="form.by_sections" size="small">
              <el-radio-button :value="true">六大题</el-radio-button>
              <el-radio-button :value="false">按题型</el-radio-button>
            </el-radio-group>
          </el-form-item>

          <!-- ===== 六大题：每个大题一张卡，题量和分值都能临时改 ===== -->
          <template v-if="form.by_sections">
            <div v-for="(sec, si) in sections" :key="sec.name" class="sec-card">
              <div class="sec-head">
                <span class="sec-no">{{ CN[si] || si + 1 }}</span>
                <b class="sec-name">{{ sec.name }}</b>
                <el-input-number
                  v-model="form.section_scores[sec.name]"
                  :min="0"
                  :max="200"
                  size="small"
                  controls-position="right"
                  class="sec-score"
                />
                <span class="unit">分</span>
              </div>
              <div v-for="(slot, li) in sec.slots" :key="li" class="slot">
                <div class="slot-what">
                  <span class="tag t">{{ slot.type }}</span>
                  <span v-if="slot.scopes.length" class="tag k">{{ slot.scopes.join(' / ') }}</span>
                  <span v-if="slot.prefer === 'long_or_image'" class="tag p">长题干或带图</span>
                  <span v-for="k in slot.sim_kinds || []" :key="k" class="tag s">
                    {{ KIND[k] || k }}
                  </span>
                </div>
                <el-input-number
                  v-model="form.section_counts[slotKey(sec, li)]"
                  :min="0"
                  :max="300"
                  size="small"
                  controls-position="right"
                  class="slot-n"
                />
              </div>
              <div v-if="secPlan(sec.name) && secPlan(sec.name).have < secPlan(sec.name).want" class="short">
                题库只凑得出 {{ secPlan(sec.name).have }} 道
              </div>
            </div>

            <div class="sec-total" :class="{ warn: plannedFull !== 100 }">
              全卷 <b>{{ plannedCount }}</b> 题 ·
              <b>{{ plannedFull }}</b> 分
              <span v-if="plannedFull !== 100" class="warn-text">（不是 100 分，确认一下）</span>
              <el-button link type="primary" size="small" @click="resetBlueprint">恢复默认</el-button>
            </div>
            <p class="note">
              每个大题的分按题目难度摊到题上，同一大题里<b>操作题的分最高</b>；
              操作题要老师在成绩页逐题给分，学生交卷先拿到客观题得分。
            </p>
          </template>

          <!-- ===== 按题型：老的自由组卷，不设分值 ===== -->
          <template v-else>
            <el-form-item label="题目来源">
              <el-radio-group :model-value="source" class="srcs" @change="chooseSource">
                <el-radio value="">十类知识范围（平常组卷）</el-radio>
                <el-radio v-for="s in examScopes" :key="s" :value="s">{{ s }}</el-radio>
              </el-radio-group>
              <span class="sub">
                测评题和其他知识范围互斥、七八年级互斥，只能按题型组卷；选它时操作题固定 0 道，
                选择题 + 判断题共 {{ EXAM_TOTAL }} 道（选择题占多数，点 🎲 换个比例），填空题默认 0、可以改。
              </span>
            </el-form-item>
            <el-form-item v-for="t in types" :key="t" :label="t" class="pv-q">
              <el-input-number
                v-model="form.counts[t]"
                :min="0"
                :max="examMode && t !== '填空题' ? EXAM_TOTAL : 300"
                :disabled="examMode && t === '操作题'"
                size="small"
                @change="onCount(t, $event)"
              />
              <el-button v-if="examMode && t === '选择题'" link type="primary" class="roll" @click="rollSplit">
                🎲 换个比例
              </el-button>
              <span v-if="examMode && t === '操作题'" class="sub inline">测评题不出操作题</span>
            </el-form-item>
            <p v-if="examWarn" class="short">{{ examWarn }}</p>
            <p class="note">按题型组卷整卷 100 分，按题数平分给每题（除不尽的前面的题多 1 分），大题标题后面写着每题几分。</p>
          </template>

          <el-form-item v-if="!examMode" label="知识范围" class="pv-h">
            <el-select v-model="form.scopes" multiple collapse-tags placeholder="不选表示全部十类" style="width: 100%">
              <el-option v-for="s in normalScopes" :key="s" :label="s" :value="s" />
            </el-select>
            <span v-if="form.by_sections" class="sub">
              只作用于上面没限定范围的那几组；限定了范围的组仍按各自的范围抽。
            </span>
          </el-form-item>
          <el-form-item label="随机种子" class="pv-h">
            <el-input v-model="form.seed" placeholder="填了可复现同一套卷子" />
          </el-form-item>

          <el-form-item label="选项" class="pv-opts">
            <div class="checks">
              <el-checkbox v-model="form.shuffle_objective">选择判断题乱序</el-checkbox>
              <span class="sub check-sub">
                开启后每个学生拿到的卷子，选择题、判断题的先后顺序各不相同，选择题的选项顺序也打乱（答案自动跟随）。
                只在同一大题{{ form.by_sections ? '' : '（同一题型）' }}里换，不会跑到别的大题；操作题不动。
              </span>
              <el-checkbox v-model="form.require_answer">跳过原卷未给答案的题目</el-checkbox>
              <el-checkbox v-model="form.use_pinned">优先放入题库里的必出题</el-checkbox>
              <el-checkbox v-model="form.save">把这套卷子存档</el-checkbox>
            </div>
          </el-form-item>

          <el-button
            type="primary"
            :loading="loading"
            :disabled="!!examWarn"
            class="pv-gen"
            style="width: 100%"
            @click="generate(false)"
          >
            生成试卷
          </el-button>
        </el-form>
      </el-card>

      <el-card v-if="plan" shadow="never" class="page-card pv-plan">
        <template #header>本次抽题的知识范围分布</template>
        <div class="chips">
          <span v-for="(v, k) in plan.tally" :key="k" class="chip" :class="{ hot: v > 0 }">
            {{ k }}<b>{{ v }}</b>
          </span>
        </div>
        <p class="note">
          {{ plan.total ? `共 ${plan.total} 题` : '把题量调大于 0' }}
          <template v-if="plan.full_score">，满分 {{ plan.full_score }} 分</template>
        </p>
        <ul v-if="plan.shortfall.length" class="short-list">
          <li v-for="(w, i) in plan.shortfall" :key="i">{{ w }}</li>
        </ul>
        <p class="note">抽题在各知识范围之间轮流分配名额，某个范围题目不够时名额自动让给其他范围。</p>
      </el-card>

      <el-card shadow="never" class="pv-hist" :class="{ 'pv-wide': !plan }">
        <template #header>历史试卷</template>
        <el-empty v-if="!history.length" description="勾选「把这套卷子存档」后会出现在这里" :image-size="60" />
        <!-- 勾选后浮出来的批量操作条，没勾就不占地方 -->
        <div v-if="picked.length" class="hbulk no-print">
          <span class="hcount">已选 <b>{{ picked.length }}</b> 份</span>
          <el-button link size="small" @click="pickAll">全选 {{ history.length }} 份</el-button>
          <el-button link size="small" @click="historyTable?.clearSelection()">取消</el-button>
          <span class="grow" />
          <el-dropdown trigger="click" @command="bulkExport">
            <el-button size="small">批量导出</el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="xlsx">每份一个 Excel</el-dropdown-item>
                <el-dropdown-item command="html">每份一个学生答题网页</el-dropdown-item>
                <el-dropdown-item command="both">两种都要</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-button size="small" type="danger" @click="bulkRemove">批量删除</el-button>
        </div>
        <div v-else-if="history.length > 1" class="hhint no-print">勾选左侧方框可批量导出、删除</div>
        <el-table
          v-if="history.length"
          ref="historyTable"
          :data="history"
          size="small"
          border
          row-key="id"
          @selection-change="picked = $event"
        >
          <el-table-column type="selection" width="34" />
          <el-table-column label="标题" show-overflow-tooltip>
            <template #default="{ row }">
              {{ row.title }}
              <el-tag v-if="row.exam_count" size="small" type="warning" class="exam-tag">{{ row.exam_count }} 场考试</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="code" label="卷号" width="86" />
          <el-table-column prop="question_count" label="题数" width="60" />
          <el-table-column label="" width="88">
            <template #default="{ row }">
              <el-button link type="primary" @click="openPaper(row.id)">打开</el-button>
              <el-button link type="danger" @click="removePaper(row)">删</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-card>
    </el-col>

    <!-- ============ 右：试卷 ============ -->
    <el-col :xs="24" :sm="24" :md="14" :lg="16" class="paper-col">
      <el-card shadow="never">
        <template #header>
          <div v-if="isV2" class="pv2-tb no-print">
            <div class="pv2-seg">
              <a :class="{ on: mode === 'paper', dis: !paper }" @click="paper && (mode = 'paper')">试卷</a>
              <a :class="{ on: mode === 'key', dis: !paper }" @click="paper && (mode = 'key')">答案卷</a>
              <a :class="{ on: mode === 'quiz', dis: !paper }" @click="paper && (mode = 'quiz')">在线自测</a>
            </div>
            <span v-if="lastGenText" class="last">上次生成：<b>{{ lastGenText }}</b></span>
            <span v-else-if="paper" class="last">已打开存档：<b>{{ paper.code }}</b></span>
            <span class="grow" />
            <el-button text :disabled="!paper" @click="generate(true)"><V2Icon name="refresh" :size="15" />换一批</el-button>
            <el-button :disabled="!paper" @click="printPaper">打印 / PDF</el-button>
            <el-button :disabled="!paper" @click="exportStudent">导出学生答题网页</el-button>
            <el-button :disabled="!paper" @click="exportXlsx">导出 Excel</el-button>
            <el-button type="primary" :disabled="!paper" @click="publishExam">发布成考试</el-button>
          </div>
          <div v-else class="card-head no-print">
            <el-radio-group v-model="mode" size="small" :disabled="!paper">
              <el-radio-button value="paper">试卷</el-radio-button>
              <el-radio-button value="key">答案卷</el-radio-button>
              <el-radio-button value="quiz">在线自测</el-radio-button>
            </el-radio-group>
            <div class="acts">
              <el-button size="small" :disabled="!paper" @click="generate(true)">换一批</el-button>
              <el-button size="small" :disabled="!paper" @click="printPaper">打印 / 存 PDF</el-button>
              <el-button size="small" :disabled="!paper" @click="exportStudent">导出学生答题网页</el-button>
              <el-button size="small" :disabled="!paper" @click="exportXlsx">导出本卷 Excel</el-button>
            </div>
          </div>
        </template>

        <el-empty v-if="!paper" :description="isV2 ? '上面设好题量，点「生成试卷」' : '左边设好题量，点「生成试卷」'" />

        <div v-else class="paper">
          <!-- 卷头 -->
          <div class="paper-head">
            <h1>{{ paper.title }}</h1>
            <div class="meta">
              <span v-if="paper.school">{{ paper.school }}　·　</span>
              <span v-if="paper.duration">考试时长 {{ paper.duration }} 分钟　·　</span>
              <span v-if="paper.full_score">满分 {{ paper.full_score }} 分　·　</span>
              <span>{{ paper.code }}</span>
            </div>
          </div>
          <div v-if="mode !== 'quiz'" class="paper-fill">
            <span>班级：<u></u></span><span>姓名：<u></u></span>
            <span>学号：<u></u></span><span>得分：<u></u></span>
          </div>

          <!-- 自测计分条 -->
          <div v-if="mode === 'quiz'" class="scorebar no-print">
            <div v-if="!graded">
              <div class="sb-t">在线自测</div>
              <div class="note">选择题、判断题自动判分；操作题交卷后对照答案要点自评。</div>
            </div>
            <div v-else-if="score.full">
              <div class="sb-t">客观题得分 <b>{{ score.got }} / {{ score.full }}</b> 分</div>
              <div class="note">
                答对 {{ score.right }} / {{ score.obj }} 题　·　
                <template v-if="score.manual">还有 {{ score.manual }} 分的操作题，请对照答案要点自评</template>
                <template v-else>这份卷子没有操作题</template>
              </div>
            </div>
            <div v-else>
              <div class="sb-t">客观题得分 <b>{{ score.right }} / {{ score.obj }}</b></div>
              <div class="note">
                正确率 {{ score.obj ? Math.round((score.right / score.obj) * 100) : 0 }}%　·　操作题请对照答案要点自评
              </div>
            </div>
            <div class="flex-1" />
            <el-button v-if="!graded" type="primary" @click="submitQuiz">交卷判分</el-button>
            <el-button v-else @click="resetQuiz">重新作答</el-button>
          </div>

          <!-- ===== 答案卷 ===== -->
          <template v-if="mode === 'key'">
            <div class="sect"><h2>参考答案</h2><div class="sd">{{ paper.title }}　{{ paper.code }}</div></div>
            <template v-for="(g, gi) in paper.groups" :key="'k' + gi">
              <div class="sect"><h2>{{ CN[gi] || gi + 1 }}、{{ g.name || g.type }}</h2></div>
              <div v-if="g.items.every(q => q.type === '操作题')" class="alist">
                <div v-for="q in g.items" :key="q.id" class="ai">
                  <div class="ah">第 {{ numbering[q.id] }} 题　{{ q.scope }}</div>
                  <div v-if="q.answer">{{ q.answer }}</div>
                  <div v-else class="na">原卷未给答案</div>
                </div>
              </div>
              <div v-else class="akey">
                <div v-for="q in g.items" :key="q.id">
                  <span>{{ numbering[q.id] }}</span>
                  <b v-if="q.type === '操作题'" class="na">人工阅</b>
                  <b v-else-if="q.answer">{{ q.answer }}</b><span v-else class="na">—</span>
                </div>
              </div>
            </template>
          </template>

          <!-- ===== 试卷 / 在线自测 ===== -->
          <template v-else>
            <template v-for="(g, gi) in paper.groups" :key="gi">
              <div class="sect">
                <h2>
                  {{ CN[gi] || gi + 1 }}、{{ g.name || g.type }}（共 {{ g.items.length }} 题<template
                    v-if="g.score"
                  >，{{ perQuestion(g.items) }}，共 {{ g.score }} 分</template>）
                </h2>
                <div class="sd">{{ sectionHint(g) }}</div>
              </div>

              <div v-for="q in g.items" :key="q.id" class="q">
                <div class="q-stem">
                  <span class="q-no">{{ numbering[q.id] }}.</span>{{ q.stem }}
                  <span v-if="q.score" class="pt">（{{ q.score }} 分）</span>
                  <span v-if="mode === 'quiz' && graded && !scorable(q)" class="mark na">
                    {{ q.type === '操作题' ? '自评' : '不计分' }}
                  </span>
                  <span
                    v-else-if="mode === 'quiz' && graded"
                    class="mark"
                    :class="quizOk(q) ? 'ok' : 'no'"
                  >{{ quizOk(q) ? '✓ 正确' : '✕ 错误' }}</span>
                </div>

                <el-image
                  v-if="q.image_url"
                  :src="q.image_url"
                  :preview-src-list="[q.image_url]"
                  fit="contain"
                  class="q-img"
                />

                <!-- 自测：可选 -->
                <div v-if="mode === 'quiz' && q.type !== '操作题'" class="opts">
                  <!-- 单选 / 多选 / 判断 / 填空，和学生答题页同一个组件 -->
                  <ObjectiveAnswer v-model="resp[q.id]" :q="quizQ(q)" :disabled="graded" />
                </div>
                <div v-else-if="mode === 'quiz'" class="opts">
                  <el-input
                    v-model="resp[q.id]"
                    type="textarea"
                    :rows="3"
                    :disabled="graded"
                    placeholder="写下你的操作步骤，交卷后对照答案要点自评"
                  />
                </div>

                <!-- 试卷：纯展示 -->
                <div v-else-if="q.options.length" class="opts flat">
                  <span v-for="o in q.options" :key="o.label" class="op-flat">
                    <span class="L">{{ o.label }}</span>{{ o.content }}
                  </span>
                </div>

                <div v-if="mode === 'quiz' && graded" class="ans">
                  <template v-if="q.answer">答案：<b>{{ q.answer }}</b></template>
                  <template v-else>这道题原卷未给答案，不计分。</template>
                </div>
                <div class="q-tag no-print">
                  <span class="tag k">{{ q.scope }}</span>
                  <span v-if="q.difficulty" class="tag">难度 {{ q.difficulty }}</span>
                  <span class="tag">{{ q.source }}</span>
                  <span class="tag">{{ q.code }}</span>
                </div>
              </div>
            </template>
          </template>
        </div>
      </el-card>
    </el-col>
  </el-row>
  </div>
</template>

<style scoped>
.srcs {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.roll {
  margin-left: 10px;
}
.sub.inline {
  margin-left: 10px;
}
.checks {
  display: flex;
  flex-direction: column;
  line-height: 1.9;
}
.check-sub {
  margin: -4px 0 4px 24px;
  line-height: 1.5;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  border: 1px solid var(--el-border-color);
  border-radius: 12px;
  padding: 2px 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.chip.hot {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.chip b {
  margin-left: 6px;
}
.note {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.7;
  margin: 10px 0 0;
}
.sub {
  display: block;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
  margin-top: 4px;
}
.short-list {
  margin: 8px 0 0;
  padding-left: 18px;
  color: var(--el-color-warning);
  font-size: 12px;
  line-height: 1.7;
}

/* ---- 六大题的设置卡 ---- */
.sec-card {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 8px;
  background: var(--el-fill-color-blank);
}
.sec-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.sec-no {
  width: 18px;
  height: 18px;
  line-height: 18px;
  text-align: center;
  border-radius: 4px;
  font-size: 12px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  flex: none;
}
.sec-name {
  flex: 1;
  font-size: 13.5px;
  /* 大题名可能很长（「互联网原理与创新」），窄屏上让它换行而不是把输入框挤出去 */
  min-width: 0;
  word-break: break-all;
}
.sec-score {
  width: 78px;
  flex: none;
}
.unit {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  flex: none;
}
.slot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  padding-left: 24px;
}
.slot-what {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.slot-n {
  width: 78px;
  flex: none;
}
.short {
  margin: 6px 0 0 24px;
  font-size: 12px;
  color: var(--el-color-warning);
}
.sec-total {
  display: flex;
  align-items: center;
  gap: 6px;
  border-top: 1px dashed var(--el-border-color);
  padding-top: 8px;
  font-size: 13px;
}
.sec-total.warn {
  color: var(--el-color-warning);
}
.warn-text {
  font-size: 12px;
}
.tag.t {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-7);
}
.tag.p {
  color: var(--el-color-warning);
  border-color: var(--el-color-warning-light-7);
}
.tag.s {
  color: var(--el-color-success);
  border-color: var(--el-color-success-light-7);
}
.pt {
  color: var(--el-text-color-secondary);
  font-size: 12.5px;
  white-space: nowrap;
}
.card-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.acts {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-left: auto;
}
.flex-1 {
  flex: 1;
}

/* 卷面 */
.paper-head {
  text-align: center;
  margin: 4px 0 10px;
}
.paper-head h1 {
  margin: 0 0 6px;
  font-size: 21px;
  font-family: 'Heiti SC', 'SimHei', 'Microsoft YaHei', sans-serif;
  letter-spacing: 0.05em;
}
.meta {
  color: var(--el-text-color-secondary);
  font-size: 12.5px;
}
.paper-fill {
  display: flex;
  gap: 24px;
  justify-content: center;
  flex-wrap: wrap;
  border-top: 1px dashed var(--el-border-color);
  border-bottom: 1px dashed var(--el-border-color);
  padding: 8px 0;
  margin-bottom: 16px;
  font-size: 13px;
}
.paper-fill u {
  display: inline-block;
  width: 68px;
}
.scorebar {
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: 8px;
  padding: 10px 14px;
  margin-bottom: 16px;
}
.sb-t {
  font-weight: 600;
}
.sb-t b {
  font-size: 18px;
  color: var(--el-color-primary);
}
.sect {
  margin: 22px 0 10px;
}
.sect h2 {
  margin: 0;
  font-size: 16px;
  font-family: 'Heiti SC', 'SimHei', 'Microsoft YaHei', sans-serif;
}
.sd {
  color: var(--el-text-color-secondary);
  font-size: 12.5px;
  margin-top: 3px;
}
.q {
  margin-bottom: 14px;
  line-height: 1.85;
}
.q-no {
  font-weight: 600;
  margin-right: 5px;
}
.q-stem {
  white-space: pre-wrap;
}
.q-img {
  display: block;
  max-width: 360px;
  margin: 8px 0 4px 20px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  cursor: zoom-in;
}
.opts {
  margin: 4px 0 0 20px;
}
.opts.flat {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
}
.op-flat {
  min-width: 42%;
}
.L {
  font-family: ui-monospace, Consolas, monospace;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  margin-right: 6px;
}
label.op {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid transparent;
  cursor: pointer;
}
label.op:hover {
  background: var(--el-fill-color-light);
}
.op-ok {
  background: var(--el-color-success-light-9);
  border-color: var(--el-color-success);
}
.op-no {
  background: var(--el-color-danger-light-9);
  border-color: var(--el-color-danger);
}
.ans {
  margin: 6px 0 0 20px;
  color: var(--el-color-danger);
  font-size: 13.5px;
}
.mark {
  font-size: 12px;
  border-radius: 5px;
  padding: 1px 8px;
  margin-left: 8px;
}
.mark.ok {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
}
.mark.no {
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}
.mark.na {
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
}
.q-tag {
  margin: 4px 0 0 20px;
  display: flex;
  gap: 6px;
}
.tag {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  padding: 0 6px;
}
.tag.k {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-7);
}
/* 答案卷 */
.akey {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.akey > div {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  padding: 3px 10px;
  min-width: 62px;
  text-align: center;
}
.akey span {
  color: var(--el-text-color-secondary);
  margin-right: 6px;
}
.alist .ai {
  border-left: 3px solid var(--el-color-primary-light-5);
  padding: 4px 0 4px 10px;
  margin-bottom: 10px;
  white-space: pre-wrap;
}
.ah {
  font-weight: 600;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.na {
  color: var(--el-color-warning);
}

@media print {
  .no-print,
  .el-header,
  .el-card__header {
    display: none !important;
  }
  .el-card {
    border: none !important;
    box-shadow: none !important;
  }
  /* 打印时只留卷面。原来按 .el-col-8 / .el-col-16 选，改成响应式之后
     这两个类名就不一定在了（窄屏是 el-col-xs-24），所以改用自己的类名。 */
  .setting-col {
    display: none !important;
  }
  .paper-col {
    max-width: 100% !important;
    flex: 0 0 100% !important;
  }
}
.hbulk {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
}
.hbulk .grow {
  flex: 1;
}
.hcount {
  font-size: 12px;
  color: var(--el-color-primary);
}
.hhint {
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.exam-tag {
  margin-left: 4px;
}
</style>

<style>
/*
 * v2 界面（2.35.0）的组卷页：设置整块放上方（基本信息一行 + 大题卡 + 右侧合计），样卷放下方整宽。
 * v2 的设置是单独一块模板，经典版不受影响；打印规则（只留卷面）照旧。
 * 用 CSS 网格 / margin 排版，不用 flex gap（Chrome 69）。
 */
html.ui-v2 .paper-page > .paper-col {
  max-width: 100%;
  flex: 0 0 100%;
}
.pv2 {
  padding: 0;
  margin-bottom: 16px;
  overflow: hidden;
}
.pv2-info {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 3fr) 160px auto;
  grid-column-gap: 16px;
  align-items: end;
  padding: 18px 22px;
  border-bottom: 1px solid var(--v2-line, #e8ebf0);
}
.pv2-info label > span,
.pv2-info .f-m > span {
  display: block;
  margin-bottom: 6px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}
.pv2-seg {
  display: inline-flex;
  padding: 3px;
  border-radius: 8px;
  background: #f1f3f7;
  white-space: nowrap;
}
.pv2-seg > a {
  padding: 0 16px;
  height: 32px;
  line-height: 32px;
  border-radius: 6px;
  font-size: 15px;
  color: var(--el-text-color-regular);
  cursor: pointer;
}
.pv2-seg > a + a {
  margin-left: 2px;
}
.pv2-seg > a.on {
  background: #fff;
  color: var(--el-text-color-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.12);
}
.pv2-seg > a.dis {
  color: var(--el-text-color-placeholder);
  cursor: not-allowed;
}
.pv2-body {
  display: flex;
  align-items: stretch;
}
.pv2-main {
  flex: 1;
  min-width: 0;
  padding: 16px 22px 18px;
}
.pv2-h {
  display: flex;
  align-items: center;
  margin-bottom: 12px;
  white-space: nowrap;
}
.pv2-h h3 {
  margin: 0;
  font-size: 17px;
}
.pv2-h .sub {
  margin-left: 10px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
}
.pv2-h .grow,
.pv2-tb .grow,
.pv2-sec .grow,
.pv2-ty .grow {
  flex: 1;
}
.pv2-scope {
  width: 200px;
}
.pv2-add {
  margin-left: 16px;
  font-size: 15px;
}
.pv2-secs {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  grid-gap: 12px;
}
@media (min-width: 1800px) {
  .pv2-secs {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.pv2-sec {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--v2-line, #e3e7ee);
  border-radius: 10px;
  background: #fff;
  overflow: hidden;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.pv2-sec:hover {
  border-color: var(--el-color-primary-light-5);
}
.pv2-sec.bad {
  border-color: #f3b4b4;
}
.pv2-sec.over {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 3px var(--el-color-primary-light-8);
}
.pv2-sec .sh {
  display: flex;
  align-items: center;
  padding: 10px 12px;
  border-bottom: 1px solid #f0f2f5;
  cursor: grab;
  white-space: nowrap;
}
.pv2-sec .no {
  flex: none;
  width: 26px;
  height: 26px;
  line-height: 26px;
  text-align: center;
  border-radius: 6px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 700;
  font-size: 15px;
}
.pv2-sec .nm {
  margin-left: 10px;
  font-size: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.pv2-sec .more {
  margin-left: 6px;
  padding: 0 4px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  letter-spacing: -1px;
}
.pv2-sec .stp,
.pv2-ty .stp {
  width: 96px;
  flex: none;
}
.pv2-sec .u,
.pv2-ty .u {
  flex: none;
  margin-left: 6px;
  color: var(--el-text-color-secondary);
}
.pv2-sec .sl {
  display: flex;
  align-items: center;
  padding: 8px 12px;
}
.pv2-sec .sl .what {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}
.pv2-sec .sl .x {
  margin-left: 6px;
  width: 16px;
  color: var(--el-text-color-placeholder);
  cursor: pointer;
  visibility: hidden;
}
.pv2-sec .sl:hover .x {
  visibility: visible;
}
.pv2-sec .sl .x:hover {
  color: var(--el-color-danger);
}
.pv2-sec .ty {
  width: 110px;
  margin: 2px 6px 2px 0;
}
.pv2-sec .tg {
  margin: 2px 6px 2px 0;
  padding: 0 8px;
  height: 24px;
  line-height: 24px;
  border-radius: 4px;
  font-size: 13px;
  white-space: nowrap;
  background: #f3f4f6;
  color: #4b5563;
}
.pv2-sec .tg.t {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}
.pv2-sec .tg.p {
  background: #fff4e5;
  color: #c2620a;
}
.pv2-sec .sf {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  padding: 8px 12px;
  background: #f8f9fb;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}
.pv2-sec .sf b {
  color: var(--el-text-color-primary);
}
.pv2-sec .bad-t {
  margin-left: 8px;
  color: var(--el-color-danger);
}
.pv2-types {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-gap: 12px;
}
.pv2-ty {
  display: flex;
  align-items: center;
  padding: 12px 14px;
  border: 1px solid var(--v2-line, #e3e7ee);
  border-radius: 10px;
  font-size: 16px;
}
.pv2-ty.off {
  background: #f8f9fb;
  color: var(--el-text-color-placeholder);
}
.pv2-warn {
  margin: 10px 0 0;
  color: var(--el-color-danger);
}
.pv2-note {
  margin: 12px 0 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.pv2-side {
  flex: none;
  width: 250px;
  padding: 16px 20px 20px;
  border-left: 1px solid var(--v2-line, #e8ebf0);
  background: #fbfcfd;
}
.pv2-side .lb {
  font-size: 14px;
  color: var(--el-text-color-secondary);
}
.pv2-side .big {
  margin: 8px 0 10px;
  white-space: nowrap;
}
.pv2-side .big b {
  font-size: 30px;
  font-family: Inter, var(--el-font-family);
}
.pv2-side .big small {
  margin-left: 4px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.pv2-side .big .sep {
  display: inline-block;
  width: 1px;
  height: 24px;
  margin: 0 12px;
  background: #d9dde4;
  vertical-align: -3px;
}
.pv2-side .bar {
  height: 6px;
  border-radius: 3px;
  background: #e9edf2;
  overflow: hidden;
}
.pv2-side .bar i {
  display: block;
  height: 100%;
  background: #22a35a;
}
.pv2-side .bar i.warn {
  background: #e6a23c;
}
.pv2-side .ok {
  margin: 8px 0 6px;
  font-size: 13px;
  color: #22a35a;
}
.pv2-side .ok.warn {
  color: #d48806;
}
.pv2-side .v2-link.sm {
  font-size: 13px;
}
.pv2-side .sf-list,
.el-popover .sf-list {
  margin: 6px 0;
  padding-left: 16px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-color-danger);
}
.pv2-side .hr {
  height: 1px;
  margin: 12px 0 8px;
  background: #eceff3;
}
.pv2-side .ck {
  display: flex;
  align-items: center;
  height: 30px;
}
.pv2-side .ck .q2tip {
  margin-left: 6px;
}
.pv2-side .seed {
  display: flex;
  align-items: center;
  margin: 10px 0 16px;
  white-space: nowrap;
}
.pv2-side .seed > span {
  margin-right: 10px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
}
.pv2-side .gen {
  width: 100%;
  height: 44px;
  font-size: 17px;
}
.pv2-tb {
  display: flex;
  align-items: center;
  white-space: nowrap;
}
.pv2-tb .last {
  margin-left: 16px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
}
.pv2-tb .last b {
  color: var(--el-text-color-primary);
}
.pv2-tb .el-button + .el-button {
  margin-left: 8px;
}
.pv2-tb .el-button .v2-icon,
.v2-act .el-button .v2-icon {
  margin-right: 4px;
}
/* 样卷：灰底白纸 */
html.ui-v2 .paper-col > .el-card > .el-card__body {
  background: #f1f3f6;
  padding: 24px;
}
html.ui-v2 .paper-col .paper {
  max-width: 860px;
  margin: 0 auto;
  padding: 40px 56px;
  background: #fff;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
}
@media (max-width: 1360px) {
  .pv2-info {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 140px;
  }
  .pv2-info .f-m {
    grid-column: 1 / -1;
    margin-top: 12px;
  }
  .pv2-info .f-m > span {
    display: inline-block;
    margin: 0 12px 0 0;
  }
  .pv2-tb .last {
    display: none;
  }
}
@media (max-width: 1100px) {
  .pv2-body {
    display: block;
  }
  .pv2-side {
    width: auto;
    border-left: 0;
    border-top: 1px solid var(--v2-line, #e8ebf0);
  }
  .pv2-secs {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media print {
  html.ui-v2 .paper-col > .el-card > .el-card__body {
    background: none;
    padding: 0;
  }
  html.ui-v2 .paper-col .paper {
    padding: 0;
    box-shadow: none;
    max-width: none;
  }
}
</style>
