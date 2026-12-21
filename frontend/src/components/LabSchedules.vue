<script setup>
/**
 * 工作台「机房使用表」（2.37.5）：老师自己建，可以建多张，每张是周一至周五 × 节次的格子表。
 *
 * - 上方一排表名切换，「新建」建一张空表（默认 7 节）或照着当前表的节次建；
 * - 点格子直接改，离开格子就保存；节次名称、时间同样点了就改；
 * - 每行右侧「⋯」：上方 / 下方插入一节、删除这一节；
 * - 今天那一列、此刻正在上的那一节（按「08:00-08:45」这种时间认）高亮；
 * - 共享方式：不共享 / 只读（其他老师能看）/ 可编辑（其他老师也能改格子和节次）；
 *   改名、改共享方式、删除只有建表的人和管理员；
 * - 改一个格子只提交这一格（/cell），几位老师同时改不同格子不会互相覆盖；
 *   每 30 秒（没在改格子、页面在前台时）重新取一次，看到别人改的内容。
 *
 * 只用 Chrome 69 认得的写法（不用 flex gap 等）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api } from '../api'
import V2Icon from '../v2/V2Icon.vue'

const DAYS = ['周一', '周二', '周三', '周四', '周五']
const LAST = 'labScheduleLast'
const MAX_ROWS = 20

const tables = ref([])
const curId = ref(null)
const loading = ref(true)
const editing = ref('') // 正在改的格子：'r-d'（d = -1 节次名，-2 时间）
const draft = ref('')
const now = ref(new Date())
let timer = null

const SHARE_TEXT = { '': '不共享', view: '共享（只读）', edit: '共享（可编辑）' }

const cur = computed(() => tables.value.find(t => t.id === curId.value) || null)
const editable = computed(() => !!cur.value?.editable)
const today = computed(() => {
  const d = now.value.getDay()
  return d >= 1 && d <= 5 ? d - 1 : -1
})

/** 「08:00-08:45」「8:00~8:45」「8.00—8.45」都认；认不出返回 null */
function span(t) {
  const m = String(t || '').match(/(\d{1,2})[:：.](\d{2})\s*[-~—–至到]+\s*(\d{1,2})[:：.](\d{2})/)
  if (!m) return null
  return [+m[1] * 60 + +m[2], +m[3] * 60 + +m[4]]
}
const nowRow = computed(() => {
  if (today.value < 0 || !cur.value) return -1
  const m = now.value.getHours() * 60 + now.value.getMinutes()
  return cur.value.rows.findIndex(r => {
    const s = span(r.time)
    return s && m >= s[0] && m < s[1]
  })
})

async function load(quiet) {
  if (!quiet) loading.value = true
  try {
    tables.value = await api.labSchedules()
    const keep = tables.value.find(t => t.id === curId.value)
    if (!keep) {
      const last = +localStorage.getItem(LAST)
      const pick = tables.value.find(t => t.id === last) || tables.value[0]
      curId.value = pick ? pick.id : null
    }
  } finally {
    loading.value = false
  }
}
// 共享可编辑的表别人也在改：定时取一次。正在改格子、页面在后台、还有保存没回来时不取
let pending = 0
function poll() {
  now.value = new Date()
  if (editing.value || pending || document.hidden || !tables.value.some(t => t.share)) return
  load(true).catch(() => {})
}

function stamp(t) {
  if (!t) return ''
  const x = new Date(t)
  const p = n => (n < 10 ? '0' : '') + n
  return `${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`
}

function pick(id) {
  editing.value = ''
  curId.value = id
  localStorage.setItem(LAST, String(id))
}

function replace(t) {
  const i = tables.value.findIndex(x => x.id === t.id)
  if (i >= 0) tables.value.splice(i, 1, t)
}

// 同一张表的保存排队发，后发的不会被先发的覆盖
let chain = Promise.resolve()
function queue(fn) {
  pending++
  chain = chain
    .then(fn)
    .then(replace)
    .catch(() => load(true))
    .then(() => pending--)
  return chain
}
function save(t, body) {
  const id = t.id
  return queue(() => api.labScheduleUpdate(id, body))
}

async function create(copy) {
  let name
  try {
    const r = await ElMessageBox.prompt(
      copy ? `照着「${cur.value.name}」的节次和时间新建一张空表` : '例如：一号机房、302 机房、信息科技（单周）',
      copy ? '复制节次新建' : '新建机房使用表',
      { inputValue: copy ? `${cur.value.name}（副本）` : '', inputPattern: /\S/, inputErrorMessage: '请填写表名' }
    )
    name = r.value.trim().slice(0, 64)
  } catch {
    return
  }
  const t = await api.labScheduleCreate({ name, copy_from: copy ? cur.value.id : null })
  // 新表放在自己的表最后、别人共享的表前面
  const i = tables.value.filter(x => x.mine).length
  tables.value.splice(i, 0, t)
  pick(t.id)
}

// ---------------------------------------------------------------- 改格子
function key(r, d) {
  return `${r}-${d}`
}
function start(r, d) {
  if (!editable.value) return
  const row = cur.value.rows[r]
  draft.value = d === -1 ? row.name : d === -2 ? row.time : row.cells[d]
  editing.value = key(r, d)
}
function commit(r, d) {
  if (editing.value !== key(r, d)) return
  editing.value = ''
  const t = cur.value
  const row = t.rows[r]
  const v = draft.value.trim()
  const old = d === -1 ? row.name : d === -2 ? row.time : row.cells[d]
  if (v === old) return
  if (d === -1) row.name = v
  else if (d === -2) row.time = v
  else row.cells[d] = v
  // 只提交这一格，别人同时改的其他格子不受影响
  const id = t.id
  queue(() => api.labScheduleCell(id, { row: r, day: d, value: v }))
}
function onKey(e, r, d) {
  if (e.key === 'Escape') editing.value = ''
  // Enter 保存，Shift+Enter 换行（格子里可以写两行：班级一行、老师一行）
  else if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    commit(r, d)
  }
}
// 让输入框一出现就获得焦点
const vFocus = { mounted: el => (el.querySelector('textarea,input') || el).focus() }

// ---------------------------------------------------------------- 行和表的操作
async function rowCmd(cmd, r) {
  const t = cur.value
  if (cmd === 'del') {
    const row = t.rows[r]
    if (row.cells.some(c => c)) {
      try {
        await ElMessageBox.confirm(`删除「${row.name || '这一节'}」？这一行已填的内容会一起删掉。`, '删除', { type: 'warning' })
      } catch {
        return
      }
    }
    t.rows.splice(t.rows.indexOf(row), 1)
  } else {
    if (t.rows.length >= MAX_ROWS) return ElMessage.warning(`一张表最多 ${MAX_ROWS} 节`)
    const at = cmd === 'above' ? r : r + 1
    t.rows.splice(at, 0, { name: '', time: '', cells: ['', '', '', '', ''] })
  }
  save(t, { rows: t.rows })
}
function addRow() {
  const t = cur.value
  if (t.rows.length >= MAX_ROWS) return ElMessage.warning(`一张表最多 ${MAX_ROWS} 节`)
  t.rows.push({ name: `第${t.rows.length + 1}节`, time: '', cells: ['', '', '', '', ''] })
  save(t, { rows: t.rows })
}

async function tableCmd(cmd) {
  const t = cur.value
  if (cmd === 'rename' || cmd === 'note') {
    const isName = cmd === 'rename'
    try {
      const r = await ElMessageBox.prompt(
        isName ? '' : '显示在表格下方，例如：周三下午机房检修、单双周轮换说明',
        isName ? '重命名' : '备注',
        isName
          ? { inputValue: t.name, inputPattern: /\S/, inputErrorMessage: '请填写表名' }
          : { inputValue: t.note, inputType: 'textarea' }
      )
      const v = r.value.trim().slice(0, isName ? 64 : 255)
      if (isName) t.name = v
      else t.note = v
      save(t, isName ? { name: v } : { note: v })
    } catch {
      /* 取消 */
    }
  } else if (cmd.indexOf('share:') === 0) {
    const v = cmd.slice(6)
    if (v === t.share) return
    t.share = v
    save(t, { share: v })
    ElMessage.success(
      v === 'edit' ? '已共享：所有老师都能在工作台查看和编辑这张表' : v === 'view' ? '已共享：其他老师能查看这张表，不能编辑' : '已取消共享'
    )
  } else if (cmd === 'copy') {
    create(true)
  } else if (cmd === 'clear') {
    try {
      await ElMessageBox.confirm(`清空「${t.name}」所有格子？节次和时间保留。`, '清空', { type: 'warning' })
    } catch {
      return
    }
    t.rows.forEach(r => (r.cells = ['', '', '', '', '']))
    save(t, { rows: t.rows })
  } else if (cmd === 'del') {
    try {
      await ElMessageBox.confirm(`删除「${t.name}」？删除后可在回收站 7 天内还原。`, '删除', { type: 'warning' })
    } catch {
      return
    }
    await api.labScheduleDelete(t.id)
    const i = tables.value.indexOf(t)
    tables.value.splice(i, 1)
    const next = tables.value[i] || tables.value[i - 1]
    curId.value = next ? next.id : null
    ElMessage.success('已删除，可在回收站还原')
  }
}

onMounted(() => {
  load()
  // 每分钟刷新一次「今天 / 正在上的一节」高亮
  timer = setInterval(poll, 30000)
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <div v-loading="loading" class="v2-card lab">
    <div class="v2-card-h">
      <h3>机房使用表</h3>
      <div class="tabs">
        <a
          v-for="t in tables"
          :key="t.id"
          class="tab"
          :class="{ on: t.id === curId }"
          :title="t.mine ? '' : `${t.owner_name} 共享`"
          @click="pick(t.id)"
        >
          {{ t.name }}<i v-if="!t.mine" class="who">{{ t.owner_name }}{{ t.share === 'edit' ? ' · 可编辑' : '' }}</i
          ><i v-else-if="t.share" class="who">{{ t.share === 'edit' ? '共享可编辑' : '已共享' }}</i>
        </a>
      </div>
      <div class="r">
        <el-dropdown v-if="cur" trigger="click" @command="tableCmd">
          <el-button><V2Icon name="more" :size="16" /></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="cur.manage" command="rename">重命名</el-dropdown-item>
              <el-dropdown-item v-if="editable" command="note">备注</el-dropdown-item>
              <template v-if="cur.manage">
                <el-dropdown-item v-for="(txt, k) in SHARE_TEXT" :key="k" :command="'share:' + k" :divided="k === ''">
                  {{ cur.share === k ? '✓ ' : '' }}{{ txt }}
                </el-dropdown-item>
              </template>
              <el-dropdown-item command="copy" divided>复制节次新建</el-dropdown-item>
              <el-dropdown-item v-if="editable" command="clear">清空格子</el-dropdown-item>
              <el-dropdown-item v-if="cur.manage" command="del" divided>删除这张表</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button type="primary" @click="create(false)"><V2Icon name="plus" :size="16" />新建</el-button>
      </div>
    </div>

    <div v-if="!loading && !tables.length" class="empty">
      <p>还没有机房使用表。每间机房建一张，按周一至周五、每天各节填写谁在用。</p>
      <el-button type="primary" @click="create(false)"><V2Icon name="plus" :size="16" />新建第一张</el-button>
    </div>

    <div v-else-if="cur" class="wrap">
      <table class="grid" :class="{ ro: !editable }">
        <colgroup>
          <col class="c-no" />
          <col v-for="d in DAYS" :key="d" />
          <col v-if="editable" class="c-op" />
        </colgroup>
        <thead>
          <tr>
            <th>节次</th>
            <th v-for="(d, i) in DAYS" :key="d" :class="{ today: i === today }">
              {{ d }}<i v-if="i === today" class="tag">今天</i>
            </th>
            <th v-if="editable" />
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, r) in cur.rows" :key="r" :class="{ now: r === nowRow }">
            <td class="no">
              <div v-if="editing === key(r, -1)" v-focus>
                <el-input v-model="draft" size="small" maxlength="32" placeholder="节次" @blur="commit(r, -1)" @keydown="onKey($event, r, -1)" />
              </div>
              <b v-else class="nm" :class="{ ph: !row.name }" @click="start(r, -1)">{{ row.name || (editable ? '点此填写' : '') }}</b>
              <div v-if="editing === key(r, -2)" v-focus>
                <el-input v-model="draft" size="small" maxlength="32" placeholder="08:00-08:45" @blur="commit(r, -2)" @keydown="onKey($event, r, -2)" />
              </div>
              <span v-else class="tm" :class="{ ph: !row.time }" @click="start(r, -2)">{{ row.time || (editable ? '时间' : '') }}</span>
            </td>
            <td
              v-for="(c, d) in row.cells"
              :key="d"
              class="cell"
              :class="{ today: d === today, filled: c, act: editing === key(r, d) }"
              @click="editing !== key(r, d) && start(r, d)"
            >
              <div v-if="editing === key(r, d)" v-focus>
                <el-input
                  v-model="draft"
                  type="textarea"
                  :autosize="{ minRows: 2, maxRows: 4 }"
                  maxlength="100"
                  resize="none"
                  placeholder="班级 / 老师 / 用途"
                  @blur="commit(r, d)"
                  @keydown="onKey($event, r, d)"
                />
              </div>
              <span v-else class="tx">{{ c }}</span>
            </td>
            <td v-if="editable" class="op">
              <el-dropdown trigger="click" @command="cmd => rowCmd(cmd, r)">
                <a class="more"><V2Icon name="more" :size="16" /></a>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="above">上方插入一节</el-dropdown-item>
                    <el-dropdown-item command="below">下方插入一节</el-dropdown-item>
                    <el-dropdown-item command="del" divided>删除这一节</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </td>
          </tr>
        </tbody>
      </table>
      <div class="foot">
        <a v-if="editable && cur.rows.length < 20" class="v2-more" @click="addRow"><V2Icon name="plus" :size="14" /> 添加一节</a>
        <span v-if="!editable" class="hint">{{ cur.owner_name }} 共享的表，只能查看</span>
        <span v-else class="hint">点格子直接填写，Enter 保存，Shift+Enter 换行</span>
        <span v-if="cur.share && cur.updated_by_name" class="hint">最后修改：{{ cur.updated_by_name }} {{ stamp(cur.updated_at) }}</span>
        <span v-if="cur.note" class="note">备注：{{ cur.note }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.lab {
  min-height: 160px;
}
.tabs {
  flex: 1;
  min-width: 0;
  margin-left: 16px;
  white-space: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
}
.tab {
  display: inline-block;
  margin-right: 6px;
  padding: 5px 12px;
  border-radius: 8px;
  font-size: 14px;
  color: var(--el-text-color-regular);
  cursor: pointer;
}
.tab:hover {
  background: var(--el-fill-color-light);
}
.tab.on {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 600;
}
.tab .who {
  margin-left: 6px;
  font-style: normal;
  font-size: 12px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
}
.empty {
  padding: 36px 20px;
  text-align: center;
  color: var(--el-text-color-secondary);
}
.empty p {
  margin: 0 0 16px;
}
.wrap {
  padding: 14px 20px 12px;
  overflow-x: auto;
}
.grid {
  width: 100%;
  min-width: 720px;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 14px;
}
.grid col.c-no {
  width: 112px;
}
.grid col.c-op {
  width: 40px;
}
.grid th,
.grid td {
  border: 1px solid var(--el-border-color-lighter);
  vertical-align: middle;
}
.grid th {
  height: 40px;
  font-weight: 600;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-regular);
}
.grid th.today {
  background: var(--el-color-primary-light-8);
  color: var(--el-color-primary);
}
.grid th .tag {
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 8px;
  font-style: normal;
  font-size: 12px;
  font-weight: 400;
  background: var(--el-color-primary);
  color: #fff;
}
.grid td.no {
  padding: 6px 10px;
  text-align: center;
  background: var(--el-fill-color-lighter);
}
.grid td.no .nm,
.grid td.no .tm {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.grid td.no .tm {
  margin-top: 2px;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
.grid td.no .ph {
  font-weight: 400;
  color: var(--el-text-color-placeholder);
}
.grid:not(.ro) td.no .nm,
.grid:not(.ro) td.no .tm {
  cursor: text;
}
.grid td.no > div + div,
.grid td.no > div + span,
.grid td.no > b + div {
  margin-top: 4px;
}
.grid tr.now td.no {
  box-shadow: inset 3px 0 0 var(--el-color-primary);
}
.cell {
  height: 56px;
  padding: 6px 8px;
  text-align: center;
  line-height: 1.45;
}
.grid:not(.ro) .cell {
  cursor: text;
}
.grid:not(.ro) .cell:hover {
  background: var(--el-fill-color-light);
}
.cell.today {
  background: var(--el-color-primary-light-9);
}
.cell.filled .tx {
  font-weight: 500;
}
.grid tr.now .cell.today {
  background: var(--el-color-primary-light-7);
}
.cell.act {
  padding: 4px;
  background: var(--el-bg-color) !important;
}
.cell .tx {
  display: block;
  white-space: pre-wrap;
  word-break: break-all;
}
.op {
  text-align: center;
}
.op .more {
  display: inline-block;
  padding: 4px;
  cursor: pointer;
  color: var(--el-text-color-secondary);
}
.foot {
  display: flex;
  align-items: center;
  margin-top: 10px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.foot > * + * {
  margin-left: 16px;
}
.foot .note {
  margin-left: auto;
  color: var(--el-text-color-regular);
  white-space: pre-wrap;
}
</style>
