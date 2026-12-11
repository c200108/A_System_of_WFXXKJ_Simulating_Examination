<script setup>
/**
 * 班级管理。挂在「学生」工作台里，和学生账号并排（见 StudentHub.vue）。
 *
 * 班级归属决定谁能给谁发考试：老师只能给自己名下的班发，管理员发的
 * 全体学生都收得到。所以「把班分给谁」是这一页最要紧的操作。
 *
 * 老师也能打开这一页，但只能看 —— 发考试要选班，得知道有哪些班；
 * 点开某个班还能看清里面都有谁。**增删改和分配一律限管理员**，
 * 界面藏起来只是顺手，真正拦住的是后端的 require_admin。
 *
 * 例外是**上机座次表**：每个班自己的事，班主任（名下的老师）和管理员都能传、换、删。
 * 图片点开在新页面直接看，Excel 点了下载。
 */
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api, download } from '../api'
import { currentUser } from '../auth'
import CheckinBox from '../components/CheckinBox.vue'
import { useRouter } from 'vue-router'
import { isV2 } from '../uiLayout'
import V2Act from '../v2/V2Act.vue'
import V2Chips from '../v2/V2Chips.vue'
import V2Icon from '../v2/V2Icon.vue'
import V2Tip from '../v2/V2Tip.vue'
import { setBadge } from '../v2/store'

// 在线座次：表格库（Jspreadsheet CE + ExcelJS）几百 KB，只有点开「查看」才下载
const SeatSheet = defineAsyncComponent(() => import('../components/SeatSheet.vue'))
const seatSheet = ref(null)
// 课堂签到 + 在线座次附加工作表（2.24.0）：sheet1 是本班座次表，签到时自动多一张「20261119/11:10」
const seatTabs = ref([])          // 附加工作表 [{id, name}]
const seatTab = ref(null)         // 正在看的那张；null = sheet1
// 课堂情况日志：座次表右边一栏，跟着座次面板一起懒加载
const ClassLogs = defineAsyncComponent(() => import('../components/ClassLogs.vue'))
const classLogs = ref(null)
const panelFull = ref(false)
const panelFolded = ref(false)

/**
 * 点面板外面的空白处就收起成右下角的小按钮（2.22.0 起取代「收起」按钮），表格里没保存的改动不丢。
 * 弹出来的对话框、下拉框、右键菜单、提示条都挂在 body 上、不在面板里，点它们不算「外面」。
 */
const NOT_OUTSIDE = [
  '.seatpanel', '.seatpill', '.seatmenu', '.seat-ghost', '.el-overlay', '.el-popper', '.el-message',
  '.el-message-box__wrapper', '.el-notification', '.el-color-dropdown', '.jcontextmenu', '.jss_contextmenu'
].join(',')
function onOutside(e) {
  if (!detail.value || panelFolded.value || e.button !== 0) return
  if (e.target.closest && e.target.closest(NOT_OUTSIDE)) return
  if (!document.body.contains(e.target)) return       // 点的东西已经被移走了（下拉选完就消失）
  panelFolded.value = true
}
onMounted(() => document.addEventListener('mousedown', onOutside, true))
onBeforeUnmount(() => document.removeEventListener('mousedown', onOutside, true))

/**
 * 点班级卡片的空白处就打开在线座次（2.20.1 起取代「查看」按钮）。
 * 点在勾选框、下拉框、按钮、链接上是在做别的事，不跳。
 */
function onCardClick(e, c) {
  if (e.target.closest('button, a, input, label, .el-checkbox, .el-select, .el-button')) return
  if (window.getSelection?.().toString()) return      // 在选字，别打断
  openDetail(c)
}

async function closeDetail() {
  if (classLogs.value?.dirty) {
    try {
      await ElMessageBox.confirm('课堂日志写了还没保存，关掉就没了，确定关闭吗？', '关闭在线座次', {
        type: 'warning',
        confirmButtonText: '不要了，关闭',
        cancelButtonText: '回去保存'
      })
    } catch {
      return
    }
  }
  if (seatSheet.value?.dirty) {
    try {
      await ElMessageBox.confirm('座次表改了还没保存，先保存吗？', '关闭在线座次', {
        type: 'warning',
        confirmButtonText: '保存后关闭',
        cancelButtonText: '不保存',
        distinguishCancelAndClose: true
      })
      await seatSheet.value.save()
    } catch (action) {
      if (action !== 'cancel') return          // 点了右上角 ×：哪儿也不去
    }
  }
  detail.value = null
  panelFolded.value = false
}

/** 座次表里右键设了班长 / 组长：面板顶上的「班长 / 组长」跟着刷新 */
async function reloadRoster() {
  if (detail.value) detailRows.value = await api.students({ class_id: detail.value.id })
}

function onSeatSaved(got) {
  const row = rows.value.find(c => c.id === got.id)
  if (row) Object.assign(row, got)
  if (detail.value) Object.assign(detail.value, got)
}

// ---------- 上机座次表 ----------
const seatInput = ref()
const seatFor = ref(null)
const seatBusy = ref(0)
const canSeat = c => isAdmin.value || c.owner_id === currentUser.value?.id

function pickSeat(c) {
  seatFor.value = c
  seatInput.value.value = ''
  seatInput.value.click()
}

async function onSeatFile(e) {
  const file = e.target.files?.[0]
  const c = seatFor.value
  if (!file || !c) return
  if (!/\.(png|jpe?g|gif|webp|bmp|xlsx?)$/i.test(file.name)) {
    return ElMessage.warning('座次表只支持图片（png/jpg/gif/webp/bmp）或表格（xls/xlsx）')
  }
  seatBusy.value = c.id
  try {
    const got = await api.classSeatUpload(c.id, file)
    Object.assign(c, got)
    if (detail.value?.id === c.id) Object.assign(detail.value, got)
    ElMessage.success(`「${c.display}」的座次表已上传`)
  } finally {
    seatBusy.value = 0
  }
}

async function openSeat(c) {
  if (c.seat_kind === 'image') {
    window.open(c.seat_url, '_blank', 'noopener')
  } else {
    await download(api.classSeatFile(c.id), c.seat_name || `${c.display}座次表.xlsx`)
  }
}

async function removeSeat(c) {
  await ElMessageBox.confirm(`删掉「${c.display}」的座次表？`, '提示', { type: 'warning' })
  const got = await api.classSeatDelete(c.id)
  Object.assign(c, got)
  if (detail.value?.id === c.id) Object.assign(detail.value, got)
  ElMessage.success('已删除')
}

const rows = ref([])
const teachers = ref([])
const loading = ref(false)

const isAdmin = computed(() => currentUser.value?.role === 'admin')

// ---------- 勾选 ----------
// 勾中的班级 id。批量删班、批量分配班主任都用它 —— 开学建错一批、
// 一个年级六个班要分给同一位老师，一个个点太慢。
const picked = ref([])
const isPicked = id => picked.value.includes(id)
const togglePick = (id, on) => {
  picked.value = on ? [...new Set([...picked.value, id])] : picked.value.filter(x => x !== id)
}
const pickedRows = computed(() => rows.value.filter(c => isPicked(c.id)))

/** 一个年级整体勾上 / 取消。年级是最常用的批量单位。 */
function toggleGrade(list, on) {
  const ids = list.map(c => c.id)
  picked.value = on
    ? [...new Set([...picked.value, ...ids])]
    : picked.value.filter(x => !ids.includes(x))
}
const gradeAllPicked = list => list.length > 0 && list.every(c => isPicked(c.id))
const gradeSomePicked = list => list.some(c => isPicked(c.id)) && !gradeAllPicked(list)

function toggleAll() {
  picked.value = picked.value.length === rows.value.length ? [] : rows.value.map(c => c.id)
}

const dialog = ref(false)
const editing = ref(null)
const form = reactive({ grade: '', name: '', owner_id: null })

const batchDlg = ref(false)
const batch = reactive({ grade: '', start: 1, end: 12, suffix: '班' })

const ownerDlg = ref(false)
const ownerPick = ref(null)

async function load() {
  loading.value = true
  try {
    if (isV2.value) api.v2ClassOnline().then(r => (online.value = r || {})).catch(() => {})
    // 班级和老师名单同时取（2.37.2，原来一个等一个）
    const [list, users] = await Promise.all([
      api.classes({ include_inactive: true }),
      isAdmin.value ? api.listUsers() : Promise.resolve(null)
    ])
    rows.value = list
    setBadge('classes', list.length)
    if (users) teachers.value = users
    // 列表刷新后把已经不存在的班从勾选里去掉，否则批量操作会带上幽灵 id
    const live = new Set(rows.value.map(c => c.id))
    picked.value = picked.value.filter(id => live.has(id))
  } finally {
    loading.value = false
  }
}
onMounted(load)

/** 按年级分组显示，一屏能看清整个年级的归属情况 */
const grouped = computed(() => {
  const map = new Map()
  for (const c of rows.value) {
    if (!map.has(c.grade)) map.set(c.grade, [])
    map.get(c.grade).push(c)
  }
  return [...map.entries()].map(([grade, list]) => ({ grade, list }))
})

const noOwner = computed(() => rows.value.filter(c => !c.owner_id).length)

// ---------------------------------------------------------------- v2（2.35.0）
const router = useRouter()
const online = ref({})            // {班级 id: 在线学生端台数}
const v2kw = ref('')
const v2grade = ref('')
const v2owner = ref(null)
const v2chip = ref('all')
const mineN = computed(() => rows.value.filter(c => c.owner_id === currentUser.value?.id).length)
const v2chips = computed(() => [
  { key: 'all', label: '全部班级', count: rows.value.length },
  { key: 'mine', label: '我带的班', count: mineN.value },
  { key: 'orphan', label: '未分配老师', count: noOwner.value }
])
const v2teachers = computed(() => {
  const m = new Map()
  rows.value.forEach(c => c.owner_id && m.set(c.owner_id, c.owner_name || '老师'))
  return [...m.entries()].map(([id, name]) => ({ id, name }))
})
const v2grouped = computed(() => {
  const k = v2kw.value.trim()
  return grouped.value
    .filter(g => !v2grade.value || g.grade === v2grade.value)
    .map(g => ({
      grade: g.grade,
      all: g.list,
      list: g.list.filter(
        c =>
          (!k || c.display.includes(k)) &&
          (!v2owner.value || c.owner_id === v2owner.value) &&
          (v2chip.value === 'all' ||
            (v2chip.value === 'mine' && c.owner_id === currentUser.value?.id) ||
            (v2chip.value === 'orphan' && !c.owner_id))
      )
    }))
    .filter(g => g.list.length)
})
const gradeStu = list => list.reduce((n, c) => n + (c.student_count || 0), 0)
function gradeOwner(g) {
  picked.value = g.all.map(c => c.id)
  openOwnerDlg()
}
function cardCmd(cmd, c) {
  if (cmd === 'rename') openEdit(c)
  else if (cmd === 'remove') remove(c)
  else if (cmd === 'seat-view') openSeat(c)
  else if (cmd === 'seat-change') pickSeat(c)
  else if (cmd === 'seat-remove') removeSeat(c)
}
function goRoster(c) {
  router.push({ path: '/js/students', query: isV2.value ? { class: c.id } : { panel: 'students', class: c.id } })
}
async function goLogs(c) {
  await openDetail(c)
}

// ---------- 班级详情 ----------
const detail = ref(null)          // 当前打开的班级
const detailRows = ref([])        // 这个班的学生
const detailLoading = ref(false)
const detailKeyword = ref('')

async function loadTabs() {
  if (!detail.value) return
  try {
    seatTabs.value = await api.classSeatTabs(detail.value.id)
  } catch {
    seatTabs.value = []
  }
  if (seatTab.value && !seatTabs.value.some(t => t.id === seatTab.value.id)) seatTab.value = null
}

async function pickTab(t) {
  if (seatSheet.value?.dirty) {
    try {
      await ElMessageBox.confirm('当前工作表改过还没保存，切过去会丢掉这些修改。', '切换工作表', {
        confirmButtonText: '不保存，切过去',
        type: 'warning'
      })
    } catch {
      return
    }
  }
  seatTab.value = t
}

async function deleteTab(t) {
  await ElMessageBox.confirm(`删掉工作表「${t.name}」？签到记录还在，只是这张表没了。`, '删除工作表', { type: 'warning' })
  await api.classSeatTabDelete(detail.value.id, t.id)
  if (seatTab.value?.id === t.id) seatTab.value = null
  await loadTabs()
}

async function onCheckinStarted(v) {
  await loadTabs()
  const t = seatTabs.value.find(x => x.id === v.tab_id)
  if (t) seatTab.value = t
}

// 有人签到了：正看着那张签到表、又没手动改过，就重读一下，姓名一个个冒出来
function onCheckinProgress(v) {
  if (seatTab.value && seatTab.value.id === v.tab_id) seatSheet.value?.refresh?.()
}

async function openDetail(row) {
  panelFolded.value = false
  seatTab.value = null
  seatTabs.value = []
  detail.value = row
  loadTabs()
  detailKeyword.value = ''
  detailRows.value = []
  detailLoading.value = true
  try {
    detailRows.value = await api.students({ class_id: row.id })
  } finally {
    detailLoading.value = false
  }
}

const detailShown = computed(() => {
  const kw = detailKeyword.value.trim()
  if (!kw) return detailRows.value
  return detailRows.value.filter(s => s.student_no.includes(kw) || s.name.includes(kw))
})

/** 男女人数是名单里现成的，如实数一下；成绩类统计要等总览做出来。 */
const detailStats = computed(() => {
  const list = detailRows.value
  return {
    total: list.length,
    male: list.filter(s => s.gender === '男').length,
    female: list.filter(s => s.gender === '女').length,
    unknown: list.filter(s => !s.gender).length,
    inactive: list.filter(s => !s.is_active).length
  }
})

// ---------- 班干部 ----------
const monitor = computed(() => detailRows.value.find(s => s.class_role === '班长'))
const leaders = computed(() => detailRows.value.filter(s => s.class_role === '组长'))

/** 设班长 / 组长。一个班一位班长，换人时后端把原来那位卸任，所以设完整班重拉一遍。 */
async function setRole(row, role) {
  if ((row.class_role || '') === role) return
  await api.studentUpdate(row.id, { class_role: role })
  detailRows.value = await api.students({ class_id: detail.value.id })
  ElMessage.success(role ? `已设 ${row.name} 为${role}` : `已取消 ${row.name} 的班干部`)
}

// ---------- 增删改 ----------
function openCreate() {
  editing.value = null
  Object.assign(form, { grade: '', name: '', owner_id: null })
  dialog.value = true
}

function openEdit(row) {
  editing.value = row
  Object.assign(form, { grade: row.grade, name: row.name, owner_id: row.owner_id })
  dialog.value = true
}

async function save() {
  if (editing.value) {
    await api.classUpdate(editing.value.id, { ...form })
  } else {
    await api.classCreate({ ...form })
  }
  dialog.value = false
  await load()
  ElMessage.success('已保存')
}

/** 直接在列表里换班主任，不用开弹窗 */
async function setOwner(row, owner_id) {
  await api.classUpdate(row.id, { owner_id })
  await load()
  ElMessage.success(owner_id ? '已分配' : '已取消分配')
}

async function doBatch() {
  if (!batch.grade.trim()) return ElMessage.warning('先填年级')
  const res = await api.classBatch({ ...batch })
  batchDlg.value = false
  await load()
  ElMessage.success(
    `新建 ${res.added} 个班` + (res.skipped ? `，${res.skipped} 个已存在跳过` : '')
  )
}

async function remove(row) {
  const tip =
    row.student_count > 0
      ? `「${row.display}」里还有 ${row.student_count} 名学生。\n删除后他们会变成「未分班」，需要重新分配。\n\n确认请输入「删除」两个字：`
      : `确定删除「${row.display}」吗？\n\n确认请输入「删除」两个字：`

  await ElMessageBox.prompt(tip, '删除班级', {
    confirmButtonText: '确认删除',
    cancelButtonText: '取消',
    confirmButtonClass: 'el-button--danger',
    inputPlaceholder: '在这里输入：删除',
    inputValidator: v => (v || '').trim() === '删除' || '请准确输入「删除」两个字',
    inputErrorMessage: '请准确输入「删除」两个字'
  })

  // 班里有人时后端会拦一道，这里明确带上 force 表示"我知道"
  const res = await api.classDelete(row.id, row.student_count > 0)
  if (detail.value?.id === row.id) detail.value = null
  await load()
  ElMessage.success(
    res.detached ? `已删除，${res.detached} 名学生变成未分班` : '已删除'
  )
}

// ---------- 批量操作 ----------
async function removePicked() {
  const list = pickedRows.value
  if (!list.length) return ElMessage.warning('先勾选要删的班')

  const withStudents = list.filter(c => c.student_count > 0)
  const total = withStudents.reduce((n, c) => n + c.student_count, 0)
  const names = list.map(c => c.display).join('、')

  // 把"有人的班"单独摆出来 —— 批量操作最怕的就是顺手把有学生的班一起删了
  const lines = [`即将删除 ${list.length} 个班级：`, names]
  if (withStudents.length) {
    lines.push(
      `其中 ${withStudents.length} 个班里还有学生，共 ${total} 人：`,
      withStudents.map(c => `　${c.display}（${c.student_count} 人）`).join('\n'),
      '删除后这些学生会变成「未分班」，需要重新分配。'
    )
  } else {
    lines.push('这些班里都没有学生。')
  }
  lines.push('确认请输入「删除」两个字：')

  await ElMessageBox.prompt(lines.join('\n\n'), '批量删除班级', {
    confirmButtonText: `确认删除 ${list.length} 个班`,
    cancelButtonText: '取消',
    confirmButtonClass: 'el-button--danger',
    inputPlaceholder: '在这里输入：删除',
    inputValidator: v => (v || '').trim() === '删除' || '请准确输入「删除」两个字',
    inputErrorMessage: '请准确输入「删除」两个字'
  })

  const res = await api.classBulkDelete(list.map(c => c.id), withStudents.length > 0)
  picked.value = []
  await load()
  if (detail.value && !rows.value.some(c => c.id === detail.value.id)) detail.value = null
  ElMessage.success(
    res.detached
      ? `已删除 ${res.deleted} 个班，${res.detached} 名学生变成未分班`
      : `已删除 ${res.deleted} 个班`
  )
}

function openOwnerDlg() {
  if (!picked.value.length) return ElMessage.warning('先勾选要分配的班')
  ownerPick.value = null
  ownerDlg.value = true
}

async function doBulkOwner() {
  const res = await api.classBulkOwner(picked.value, ownerPick.value ?? null)
  ownerDlg.value = false
  picked.value = []
  await load()
  ElMessage.success(
    ownerPick.value ? `已把 ${res.updated} 个班分配出去` : `已取消 ${res.updated} 个班的分配`
  )
}
</script>

<template>
  <!-- ================= v2 ================= -->
  <template v-if="isV2">
    <V2Act v-if="isAdmin">
      <el-button @click="batchDlg = true">按年级批量建班</el-button>
      <el-button type="primary" @click="openCreate"><V2Icon name="plus" :size="16" />新建班级</el-button>
    </V2Act>
    <V2Tip v-if="isAdmin && noOwner" tone="warn" link="去分配" @link="v2chip = 'orphan'">
      还有 <b>{{ noOwner }}</b> 个班没有分配老师，这些班的学生只能收到管理员发的考试。
    </V2Tip>
    <V2Tip v-else-if="!isAdmin">
      这里显示全校班级，标「我的班」的是你带的班，发考试时只能选这些班。点卡片空白处打开在线座次；增删改和分配由管理员操作。
    </V2Tip>
    <div v-if="isAdmin && picked.length" class="v2-batch cls2b">
      <b>已选 {{ picked.length }} 个班</b>
      <el-button size="small" @click="openOwnerDlg">批量分配老师</el-button>
      <el-button size="small" type="danger" @click="removePicked">批量删除</el-button>
      <span class="grow" />
      <a @click="picked = []">取消选择</a>
    </div>
    <div v-loading="loading" class="v2-card">
      <div class="v2-bar">
        <el-input v-model="v2kw" clearable placeholder="搜班级名" style="width: 170px">
          <template #prefix><V2Icon name="search" :size="16" /></template>
        </el-input>
        <el-select v-model="v2grade" clearable placeholder="全部年级" style="width: 120px">
          <el-option v-for="g in grouped" :key="g.grade" :label="g.grade" :value="g.grade" />
        </el-select>
        <el-select v-model="v2owner" clearable placeholder="全部老师" style="width: 120px">
          <el-option v-for="t in v2teachers" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
        <V2Chips v-model="v2chip" :items="v2chips" />
        <span class="grow" />
        <el-checkbox v-if="isAdmin && rows.length" :model-value="picked.length === rows.length && rows.length > 0" @change="toggleAll">全选</el-checkbox>
      </div>
      <el-empty v-if="!rows.length && !loading" description="还没有班级，先用「按年级批量建班」建一批" :image-size="80" />
      <el-empty v-else-if="!v2grouped.length && !loading" description="没有符合条件的班级" :image-size="70" />
      <div v-for="g in v2grouped" :key="g.grade" class="gb2">
        <div class="gh2">
          <el-checkbox
            v-if="isAdmin"
            :model-value="gradeAllPicked(g.all)"
            :indeterminate="gradeSomePicked(g.all)"
            @change="toggleGrade(g.all, $event)"
          />
          <h3>{{ g.grade }}</h3>
          <span class="v2-st">{{ g.all.length }} 个班</span>
          <span class="gs">共 {{ gradeStu(g.all) }} 名学生</span>
          <span class="grow" />
          <a v-if="isAdmin" class="v2-link" @click="gradeOwner(g)">本年级批量分配老师</a>
        </div>
        <div class="cg2">
          <article
            v-for="c in g.list"
            :key="c.id"
            class="cc2"
            :class="{ on: isPicked(c.id), orphan: !c.owner_id }"
            :title="`点击空白处打开 ${c.display} 的在线座次`"
            @click="onCardClick($event, c)"
          >
            <div class="h">
              <el-checkbox v-if="isAdmin" :model-value="isPicked(c.id)" @change="togglePick(c.id, $event)" />
              <b>{{ c.name }}</b>
              <span v-if="c.owner_id === currentUser?.id" class="v2-st green">我的班</span>
              <span v-if="online[c.id]" class="v2-dot ol">{{ online[c.id] }} 台在线</span>
              <span class="grow" />
              <el-dropdown v-if="isAdmin || canSeat(c)" trigger="click" @command="cmd => cardCmd(cmd, c)">
                <a class="more"><V2Icon name="more" :size="18" /></a>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="c.seat_kind" command="seat-view">{{ c.seat_kind === 'image' ? '看座次表图片' : '下载座次表' }}</el-dropdown-item>
                    <el-dropdown-item v-if="canSeat(c)" command="seat-change">{{ c.seat_kind ? '更换座次表' : '上传座次表' }}</el-dropdown-item>
                    <el-dropdown-item v-if="c.seat_kind && canSeat(c)" command="seat-remove">删除座次表</el-dropdown-item>
                    <el-dropdown-item v-if="isAdmin" command="rename" divided>改名</el-dropdown-item>
                    <el-dropdown-item v-if="isAdmin" command="remove" class="danger-item">删除班级</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
            <div class="n"><b>{{ c.student_count }}</b><span>名学生</span></div>
            <div class="row">
              <span class="l">任课老师</span>
              <el-select
                v-if="isAdmin"
                :model-value="c.owner_id"
                placeholder="未分配老师"
                clearable
                size="small"
                class="os"
                @change="setOwner(c, $event ?? null)"
              >
                <el-option
                  v-for="t in teachers"
                  :key="t.id"
                  :label="`${t.name || t.username}${t.role === 'admin' ? '（管理员）' : ''}`"
                  :value="t.id"
                  :disabled="!t.is_active"
                />
              </el-select>
              <span v-else>{{ c.owner_name || '未分配' }}</span>
            </div>
            <div class="row" v-loading="seatBusy === c.id">
              <span class="l">座次表</span>
              <a v-if="c.seat_kind" class="v2-link" :title="c.seat_name" @click="openSeat(c)">{{ c.seat_kind === 'image' ? '看图片' : '下载' }}</a>
              <a v-else-if="canSeat(c)" class="v2-link" @click="pickSeat(c)">上传</a>
              <span v-else class="muted">未上传</span>
            </div>
            <div class="ft">
              <a class="v2-link" @click="openDetail(c)">在线座次</a>
              <a class="v2-link" @click="goLogs(c)">课堂日志</a>
              <a class="v2-link" @click="goRoster(c)">学生名单</a>
            </div>
          </article>
        </div>
      </div>
    </div>
  </template>

  <template v-else>
  <el-card shadow="never" class="page-card">
    <template #header>
      <div class="head">
        <span>班级</span>
        <div v-if="isAdmin">
          <el-button size="small" @click="batchDlg = true">按年级批量建班</el-button>
          <el-button size="small" type="primary" @click="openCreate">新建班级</el-button>
        </div>
      </div>
    </template>

    <el-alert v-if="isAdmin" type="info" :closable="false">
      班级决定<b>谁能给谁发考试</b>：老师只能给自己名下的班发，管理员发的考试全体学生都收得到。
      老师名下一个班都没有时，发不出考试。点班级卡片任意空白处打开这个班的在线座次。
    </el-alert>
    <el-alert v-else type="info" :closable="false">
      这里显示全校班级，<b>带「我的班」标记的是你带的班</b>。发考试时只能选这些班。
      点班级卡片任意空白处打开这个班的在线座次；班级的增删改和分配由管理员操作。
    </el-alert>

    <div v-if="isAdmin && noOwner" class="warn">
      还有 <b>{{ noOwner }}</b> 个班没有分配老师，这些班的学生只能收到管理员发的考试。
    </div>
  </el-card>

  <!-- 勾了才出现，平时不占地方 -->
  <el-card v-if="isAdmin && picked.length" shadow="never" class="picked-bar">
    <span>已选中 <b>{{ picked.length }}</b> 个班级</span>
    <el-button size="small" @click="picked = []">取消选择</el-button>
    <el-button size="small" type="primary" @click="openOwnerDlg">批量分配老师</el-button>
    <el-button size="small" type="danger" @click="removePicked">批量删除</el-button>
  </el-card>
  </template>

  <!-- 座次表上传用的隐藏文件框，所有班共用一个 -->
  <input ref="seatInput" type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.bmp,.xls,.xlsx" hidden @change="onSeatFile" />

  <el-card v-if="!isV2" v-loading="loading" shadow="never">
    <el-empty v-if="!rows.length && !loading" description="还没有班级，先用「按年级批量建班」建一批" :image-size="80" />

    <div v-if="isAdmin && rows.length" class="allbar">
      <el-button link size="small" @click="toggleAll">
        {{ picked.length === rows.length ? '取消全选' : `全选（${rows.length} 个班）` }}
      </el-button>
    </div>

    <div v-for="g in grouped" :key="g.grade" class="gradeblock">
      <h3 class="gname">
        <el-checkbox
          v-if="isAdmin"
          :model-value="gradeAllPicked(g.list)"
          :indeterminate="gradeSomePicked(g.list)"
          @change="toggleGrade(g.list, $event)"
        />
        {{ g.grade }}<span class="gcount">{{ g.list.length }} 个班</span>
      </h3>
      <div class="grid">
        <!-- 整张卡片可点（空白处、班名、人数），打开在线座次；勾选框、下拉、按钮各管各的 -->
        <article
          v-for="c in g.list"
          :key="c.id"
          class="cls"
          :class="{ mine: c.owner_id === currentUser?.id, orphan: !c.owner_id, on: isPicked(c.id) }"
          :title="`点击打开 ${c.display} 的在线座次`"
          @click="onCardClick($event, c)"
        >
          <div class="top">
            <el-checkbox
              v-if="isAdmin"
              :model-value="isPicked(c.id)"
              @change="togglePick(c.id, $event)"
            />
            <span class="cname">{{ c.name }}</span>
            <el-tag v-if="c.owner_id === currentUser?.id" size="small" type="success" effect="light">
              我的班
            </el-tag>
          </div>

          <span class="stu">{{ c.student_count }} 名学生</span>

          <div class="owner">
            <el-select
              v-if="isAdmin"
              :model-value="c.owner_id"
              placeholder="未分配"
              clearable
              size="small"
              style="width: 100%"
              @change="setOwner(c, $event ?? null)"
            >
              <el-option
                v-for="t in teachers"
                :key="t.id"
                :label="`${t.name || t.username}${t.role === 'admin' ? '（管理员）' : ''}`"
                :value="t.id"
                :disabled="!t.is_active"
              />
            </el-select>
            <span v-else class="ownername">
              {{ c.owner_name || '未分配' }}
            </span>
          </div>

          <div class="seat" v-loading="seatBusy === c.id">
            <span class="seatlbl">座次表</span>
            <template v-if="c.seat_kind">
              <el-button link size="small" type="primary" :title="c.seat_name" @click="openSeat(c)">
                {{ c.seat_kind === 'image' ? '🖼 看图片' : '📊 下载' }}
              </el-button>
              <el-button v-if="canSeat(c)" link size="small" @click="pickSeat(c)">更换</el-button>
              <el-button v-if="canSeat(c)" link size="small" type="danger" @click="removeSeat(c)">删</el-button>
            </template>
            <template v-else>
              <el-button v-if="canSeat(c)" link size="small" type="primary" @click="pickSeat(c)">上传</el-button>
              <span v-else class="muted">未上传</span>
            </template>
          </div>

          <div v-if="isAdmin" class="acts">
            <el-button link size="small" type="primary" @click="openEdit(c)">改名</el-button>
            <el-button link size="small" type="danger" @click="remove(c)">删除</el-button>
          </div>
        </article>
      </div>
    </div>
  </el-card>

  <!-- 班级在线座次（点卡片打开）：可浮动、可折叠的面板，主要区域给「在线座次」（2.20.0）。
       名单列表挪走了：人在「学生管理」里管，班长 / 组长也在那儿设 -->
  <teleport to="body">
    <section v-if="detail" v-show="!panelFolded" class="seatpanel" :class="{ full: panelFull }">
      <header class="phead">
        <b class="ptitle">{{ detail.display }} · 在线座次</b>
        <span class="pmeta">
          班主任 <b>{{ detail.owner_name || '未分配' }}</b>　学生 <b>{{ detailStats.total }}</b> 人
          （男 {{ detailStats.male }} · 女 {{ detailStats.female }}<template v-if="detailStats.unknown"> · 未填 {{ detailStats.unknown }}</template>）
          <template v-if="monitor">　班长 <b>{{ monitor.name }}</b></template>
          <template v-if="leaders.length">　组长 <b>{{ leaders.map(s => s.name).join('、') }}</b></template>
        </span>
        <div class="flex-1" />
        <template v-if="detail.seat_kind">
          <el-button link size="small" type="primary" @click="openSeat(detail)">
            {{ detail.seat_kind === 'image' ? '看原来上传的图片' : '下载原来上传的表格' }}
          </el-button>
        </template>
        <el-button v-if="canSeat(detail)" link size="small" @click="pickSeat(detail)">
          {{ detail.seat_kind ? '更换上传的座次表' : '上传座次表文件' }}
        </el-button>
        <el-button size="small" @click="panelFull = !panelFull">{{ panelFull ? '还原大小' : '全屏' }}</el-button>
        <el-button size="small" type="danger" plain @click="closeDetail">关闭</el-button>
      </header>
      <div class="tabbar">
        <button type="button" class="stab" :class="{ on: !seatTab }" @click="pickTab(null)">sheet1</button>
        <button
          v-for="t in seatTabs"
          :key="t.id"
          type="button"
          class="stab"
          :class="{ on: seatTab?.id === t.id }"
          @click="pickTab(t)"
        >
          {{ t.name }}<span v-if="canSeat(detail)" class="sx" title="删掉这张工作表" @click.stop="deleteTab(t)">×</span>
        </button>
        <div class="flex-1" />
        <CheckinBox
          :key="'ck' + detail.id"
          :cls="detail"
          :can-edit="canSeat(detail)"
          @started="onCheckinStarted"
          @progress="onCheckinProgress"
        />
      </div>
      <SeatSheet
        ref="seatSheet"
        :key="detail.id + '-' + (seatTab?.id || 0)"
        :cls="detail"
        :tab="seatTab"
        :wide="panelFull"
        @saved="onSeatSaved"
        @roles="reloadRoster"
      >
        <template #side>
          <ClassLogs
            ref="classLogs"
            :key="detail.id"
            :cls="detail"
            :can-edit="canSeat(detail)"
            :students="detailRows.filter(s => s.is_active)"
          />
        </template>
      </SeatSheet>
    </section>
    <button v-if="detail && panelFolded" type="button" class="seatpill" @click="panelFolded = false">
      ▲ {{ detail.display }} 在线座次（点开）
    </button>
  </teleport>

  <!-- 新建 / 改名 -->
  <el-dialog v-model="dialog" :title="editing ? '修改班级' : '新建班级'" width="420px">
    <el-form label-width="70px">
      <el-form-item label="年级">
        <el-input v-model="form.grade" placeholder="如 七年级" style="width: 160px" />
      </el-form-item>
      <el-form-item label="班级">
        <el-input v-model="form.name" placeholder="如 3班" style="width: 160px" />
      </el-form-item>
      <el-form-item label="任课老师">
        <el-select v-model="form.owner_id" placeholder="暂不分配" clearable style="width: 200px">
          <el-option
            v-for="t in teachers"
            :key="t.id"
            :label="t.name || t.username"
            :value="t.id"
            :disabled="!t.is_active"
          />
        </el-select>
      </el-form-item>
      <p v-if="editing" class="dlg-tip">
        改了班级名，这个班里学生的班级显示也会跟着改；已经发出去的考试不受影响。
      </p>
    </el-form>
    <template #footer>
      <el-button @click="dialog = false">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </el-dialog>

  <!-- 批量建班 -->
  <el-dialog v-model="batchDlg" title="按年级批量建班" width="440px">
    <el-form label-width="70px">
      <el-form-item label="年级">
        <el-input v-model="batch.grade" placeholder="如 七年级" style="width: 160px" />
      </el-form-item>
      <el-form-item label="班号">
        <el-input-number v-model="batch.start" :min="1" :max="99" controls-position="right" style="width: 100px" />
        <span class="dash">到</span>
        <el-input-number v-model="batch.end" :min="1" :max="99" controls-position="right" style="width: 100px" />
      </el-form-item>
      <el-form-item label="后缀">
        <el-input v-model="batch.suffix" style="width: 100px" />
        <span class="dlg-tip inline">建出来就是「{{ batch.grade || '七年级' }}{{ batch.start }}{{ batch.suffix }}」这样</span>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="batchDlg = false">取消</el-button>
      <el-button type="primary" @click="doBatch">建班</el-button>
    </template>
  </el-dialog>

  <!-- 批量分配老师 -->
  <el-dialog v-model="ownerDlg" title="批量分配老师" width="460px">
    <p class="dlg-tip">
      把选中的 <b>{{ picked.length }}</b> 个班一起分给同一位老师：<br />
      {{ pickedRows.map(c => c.display).join('、') }}
    </p>
    <el-form label-width="70px" style="margin-top: 12px">
      <el-form-item label="任课老师">
        <el-select v-model="ownerPick" placeholder="留空 = 取消分配" clearable style="width: 220px">
          <el-option
            v-for="t in teachers"
            :key="t.id"
            :label="`${t.name || t.username}${t.role === 'admin' ? '（管理员）' : ''}`"
            :value="t.id"
            :disabled="!t.is_active"
          />
        </el-select>
      </el-form-item>
    </el-form>
    <p class="dlg-tip">这些班原来的归属会被覆盖。留空不选人就是把它们都变回「未分配」。</p>
    <template #footer>
      <el-button @click="ownerDlg = false">取消</el-button>
      <el-button type="primary" @click="doBulkOwner">
        {{ ownerPick ? '分配' : '取消分配' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.cls2b {
  margin: 0 0 16px;
}
.gb2 {
  padding: 16px 20px 4px;
  border-top: 1px solid var(--el-border-color-lighter);
}
.gh2 {
  display: flex;
  align-items: center;
  margin-bottom: 14px;
  white-space: nowrap;
}
.gh2 .el-checkbox {
  margin-right: 10px;
  height: auto;
}
.gh2 h3 {
  margin: 0 10px 0 0;
  font-size: 20px;
}
.gh2 .gs {
  margin-left: 12px;
  color: var(--el-text-color-secondary);
}
.gh2 .grow,
.cc2 .grow {
  flex: 1;
}
.cg2 {
  display: flex;
  flex-wrap: wrap;
  margin-right: -16px;
}
.cc2 {
  flex: 0 0 calc(33.333% - 16px);
  box-sizing: border-box;
  margin: 0 16px 16px 0;
  padding: 14px 18px 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
  background: var(--el-bg-color);
  cursor: pointer;
}
@media (min-width: 1700px) {
  .cc2 {
    flex-basis: calc(25% - 16px);
  }
}
.cc2:hover {
  border-color: var(--el-color-primary-light-5);
}
.cc2.on {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 1px var(--el-color-primary) inset;
}
.cc2 .h {
  display: flex;
  align-items: center;
  white-space: nowrap;
}
.cc2 .h .el-checkbox {
  margin-right: 8px;
  height: auto;
}
.cc2 .h > b {
  margin-right: 8px;
  font-size: 18px;
}
.cc2 .h .v2-st {
  margin-right: 8px;
}
.cc2 .ol {
  font-size: 13px;
}
.cc2 .more {
  display: inline-flex;
  color: var(--el-text-color-regular);
}
.cc2 .n {
  margin: 8px 0 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.cc2 .n b {
  font-size: 30px;
  margin-right: 8px;
}
.cc2 .n span {
  color: var(--el-text-color-secondary);
}
.cc2 .row {
  display: flex;
  align-items: center;
  min-height: 38px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  white-space: nowrap;
}
.cc2 .row .l {
  width: 72px;
  flex: none;
  color: var(--el-text-color-secondary);
  font-size: 14px;
}
.cc2 .os {
  flex: 1;
  max-width: 180px;
}
.cc2 .ft {
  display: flex;
  justify-content: space-between;
  padding-top: 10px;
  white-space: nowrap;
}
.seatpanel {
  position: fixed;
  top: 64px;
  right: 16px;
  bottom: 16px;
  width: min(1100px, calc(100vw - 32px));
  z-index: 1900;
  display: flex;
  flex-direction: column;
  padding: 10px 14px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color);
  border-radius: 10px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.18);
  overflow: hidden;
}
/* 「全屏」= 放大成居中的大浮窗，四周留边、不贴满屏幕；高度跟窗口走，
   里面的表格自己量剩下的空间（SeatSheet 的 ResizeObserver），不会撑出窗外 */
.seatpanel.full {
  top: 4vh;
  bottom: 4vh;
  left: 50%;
  right: auto;
  transform: translateX(-50%);
  width: min(1600px, 92vw);
}
.tabbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  margin-bottom: 8px;
}
.stab {
  padding: 3px 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px 6px 0 0;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-regular);
  font-size: 12.5px;
  cursor: pointer;
}
.stab.on {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
  font-weight: 600;
}
.stab .sx {
  margin-left: 6px;
  color: var(--el-text-color-secondary);
}
.stab .sx:hover {
  color: var(--el-color-danger);
}
.phead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.phead :deep(.el-button + .el-button) {
  margin-left: 0;
}
.ptitle {
  font-size: 15px;
}
.pmeta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.flex-1 {
  flex: 1;
}
.seatpill {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 1900;
  padding: 10px 16px;
  border: none;
  border-radius: 20px;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2);
}
.seat {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: 6px;
  font-size: 12px;
}
.seatlbl {
  color: var(--el-text-color-secondary);
  margin-right: 6px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.warn {
  margin-top: 12px;
  padding: 9px 14px;
  border-radius: 8px;
  font-size: 13px;
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
}
.warn b {
  font-family: ui-monospace, Consolas, monospace;
}

.picked-bar {
  margin-bottom: 12px;
  display: flex;
}
.picked-bar :deep(.el-card__body) {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 16px;
}
.allbar {
  margin-bottom: 10px;
}
/* 年级之间：每个年级一块浅底色区域 + 年级名左侧色条，两块之间再隔一条粗分界线，一眼分得开 */
.gradeblock {
  padding: 14px 16px 18px;
  border-radius: 10px;
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
}
.gradeblock + .gradeblock {
  margin-top: 26px;
  position: relative;
}
.gradeblock + .gradeblock::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: -14px;
  border-top: 2px dashed var(--el-border-color-darker);
}
.gname {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 18px;
  font-weight: 700;
  margin: 0 0 14px;
  padding-left: 10px;
  border-left: 4px solid var(--el-color-primary);
  line-height: 1.3;
}
.gcount {
  margin-left: 10px;
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 12px;
}
.cls {
  border: 1.5px solid var(--el-border-color);
  border-radius: 10px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--el-bg-color);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.cls:hover {
  border-color: var(--el-color-primary-light-3);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.1);
}
.cls :deep(.el-select),
.cls :deep(.el-checkbox) {
  cursor: default;
}
.cls.mine {
  border-color: var(--el-color-success-light-5);
  background: var(--el-color-success-light-9);
}
.cls.orphan {
  border-style: dashed;
}
.cls.on {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 1px var(--el-color-primary-light-7);
}
.top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cname {
  font-size: 17px;
  font-weight: 700;
}
.cls:hover .cname {
  color: var(--el-color-primary);
}
.stu {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.ownername {
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.acts {
  display: flex;
  gap: 4px;
  margin-top: 2px;
}
.dlg-tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.8;
  color: var(--el-text-color-secondary);
}
.dlg-tip.inline {
  margin-left: 12px;
}
.dash {
  margin: 0 8px;
  color: var(--el-text-color-secondary);
}

/* ---------- 详情抽屉 ---------- */
.dmeta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  font-size: 13px;
  color: var(--el-text-color-regular);
  padding-bottom: 12px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.soon {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
  margin: 12px 0;
  padding: 10px 14px;
  border: 1px dashed var(--el-border-color);
  border-radius: 8px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.dsearch {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}
.muted {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
