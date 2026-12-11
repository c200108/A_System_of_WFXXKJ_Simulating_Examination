<script setup>
/**
 * 教师端：学生账号管理。
 *
 * 一个班几十号人，一个个建太慢，所以有两条批量入口：
 *   导入 Excel/CSV —— 上传文件，工作簿里每张表都读
 *   粘贴名单     —— 从花名册直接粘文本
 * 两条路认**同样的四列**「学号 姓名 班级 性别」、同样的规则、同样的报错措辞
 * （后端共用 services/roster.py），换个入口不用重新适应一遍。
 * 学生选班级、填中文姓名登录，初始密码 123456（学号登录也是 123456；2.19.2 以前建的老账号学号照认）。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api, download } from '../api'
import { currentUser } from '../auth'
import { useRoute } from 'vue-router'
import { isV2 } from '../uiLayout'
import V2Act from '../v2/V2Act.vue'
import V2Chips from '../v2/V2Chips.vue'
import V2Icon from '../v2/V2Icon.vue'
import V2Kpi from '../v2/V2Kpi.vue'
import V2Tip from '../v2/V2Tip.vue'
import { setBadge } from '../v2/store'

// 管理员看全校；老师只看得到、只管得着自己名下班级（「班级」页面里分到自己的班）的学生。
// 真正拦人的在后端（routers/students.py 的 _scope），这里只是把下拉和说明对上
const isAdmin = computed(() => currentUser.value?.role === 'admin')

const rows = ref([])
const classes = ref([])
const loading = ref(false)
const picked = ref([])
const stuTable = ref(null)

const query = reactive({ class_id: null, keyword: '' })

// 一个学校上千人，全塞进一个表格浏览器会卡（DOM 节点太多）。
// 数据一次取全（勾选、导出都要用完整列表），只把当前页交给表格渲染。
const page = ref(1)
const pageSize = ref(50)
const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return rows.value.slice(start, start + pageSize.value)
})

const dialog = ref(false)
const editing = ref(null)
// struggling 学困生、class_role 班干部：都是老师这边的信息，学生自己看不到学困生标记
const form = reactive({ student_no: '', name: '', class_id: null, gender: '', password: '', struggling: false, class_role: '' })

const batchDlg = ref(false)
const batch = reactive({ class_id: null, text: '' })
const batching = ref(false)

const importDlg = ref(false)
const imp = reactive({ class_id: null })
const importing = ref(false)

async function load() {
  loading.value = true
  try {
    const params = {}
    if (query.class_id) params.class_id = query.class_id
    if (query.keyword.trim()) params.keyword = query.keyword.trim()
    if (isV2.value) api.v2StudentStats().then(r => (sstats.value = r)).catch(() => {})
    // 名单和班级同时取（2.37.2，原来一个等一个）
    const [list, cls] = await Promise.all([api.students(params), api.classes(isAdmin.value ? {} : { mine: true })])
    rows.value = list
    setBadge('students', list.length)
    classes.value = cls
    page.value = 1   // 换了筛选条件就回第一页，否则会停在一个空页上
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  // 班级卡片「学生名单」带过来的
  if (route.query.class) query.class_id = Number(route.query.class) || null
  load()
})

// ---------------------------------------------------------------- v2（2.35.0）
const route = useRoute()
const sstats = ref(null)
const chip = ref(route.query.filter === 'initial' ? 'initial' : 'all')
const v2chips = computed(() => [
  { key: 'all', label: '全部' },
  { key: 'disabled', label: '已停用' },
  { key: 'initial', label: '初始密码', count: rows.value.filter(r => r.pwd_initial).length },
  { key: 'role', label: '班干部' },
  { key: 'struggling', label: '学困生' }
])
const v2rows = computed(() => {
  const f = {
    all: () => true,
    disabled: r => !r.is_active,
    initial: r => r.pwd_initial,
    role: r => !!r.class_role,
    struggling: r => r.struggling
  }[chip.value]
  return rows.value.filter(f)
})
const v2paged = computed(() => v2rows.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value))
const loginHelp = ref(false)
const moveDlg = ref(false)
const moveTo = ref(null)
function avatarClass(name) {
  let h = 0
  for (const ch of String(name || '')) h = (h + ch.charCodeAt(0)) % 6
  return 'c' + h
}
function lastLogin(t) {
  if (!t) return ''
  const x = new Date(t)
  const now = new Date()
  const hm = `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`
  return x.toDateString() === now.toDateString() ? `今天 ${hm}` : fmt(t).slice(5)
}
/** 批量提醒改密：筛出还在用初始密码的学生；他们登录后首页顶上会一直提示改密码 */
function remindInitial() {
  chip.value = 'initial'
  page.value = 1
  ElMessage.info('已筛出仍用初始密码的学生；他们登录后首页顶上会一直提示改密码。也可以勾选后批量重置。')
}
async function rowCmd(cmd, row) {
  if (cmd === 'edit') return openEdit(row)
  picked.value = [row]
  await bulk(cmd)
}
async function moveClass() {
  if (!moveTo.value) return ElMessage.warning('先选要调到哪个班')
  const ids = picked.value.map(s => s.id)
  const res = await api.studentBulk(ids, 'move_class', { class_id: moveTo.value })
  moveDlg.value = false
  picked.value = []
  stuTable.value?.clearSelection()
  await load()
  ElMessage.success(`已把 ${res.affected} 名学生调到「${className(moveTo.value)}」`)
}

const pickedNames = computed(() => picked.value.map(s => s.name).join('、'))

// ---------- 单个增改 ----------
function openCreate() {
  editing.value = null
  Object.assign(form, {
    student_no: '',
    name: '',
    class_id: query.class_id || null,
    gender: '',
    password: ''
  })
  dialog.value = true
}

function openEdit(row) {
  editing.value = row
  Object.assign(form, {
    student_no: row.student_no,
    name: row.name,
    class_id: row.class_id,
    gender: row.gender || '',
    password: '',
    struggling: !!row.struggling,
    class_role: row.class_role || ''
  })
  dialog.value = true
}

/** 编辑框里的「重置为 123456」：当场重置，不用再点保存 */
async function resetOne() {
  const row = editing.value
  if (!row) return
  await ElMessageBox.confirm(`把「${row.name}」的密码重置成初始密码 123456？`, '重置密码', {
    type: 'warning'
  })
  await api.studentUpdate(row.id, { password: '123456' })
  form.password = ''
  ElMessage.success(`「${row.name}」的密码已重置成 123456`)
}

async function save() {
  if (editing.value) {
    const data = {
      name: form.name,
      class_id: form.class_id,
      gender: form.gender,
      struggling: form.struggling,
      class_role: form.class_role
    }
    if (form.password) data.password = form.password
    await api.studentUpdate(editing.value.id, data)
  } else {
    // 学号和密码的规则由后端判，报错会直接显示出来
    await api.studentCreate({ ...form })
  }
  dialog.value = false
  await load()
  ElMessage.success('已保存')
}

/**
 * 拼导入结果的文字。
 *
 * 每一行错误只写"哪一行、错在哪"，"该怎么改"由后端的 hint 统一给一句 ——
 * 以前每行都跟一遍「班级名要和「班级」页面完全一致（如 七年级1班、…）」，
 * 错十几行就刷出十几遍同样的话，真正有用的行号反而被淹了。
 */
function importReport(res, head) {
  const parts = [head, '学生选班级、填中文姓名登录，初始密码 123456，请提醒学生登录后到「首页」改密码。']
  if (res.errors?.length) {
    parts.push('这些行没能导入：\n' + res.errors.join('\n'))
    // 只回前 20 条，没列全的说一声，别让人以为就这几行有问题
    if (res.error_count > res.errors.length) {
      parts.push(`（还有 ${res.error_count - res.errors.length} 行同类问题没列出来）`)
    }
  }
  if (res.hint) parts.push(res.hint)
  return parts.join('\n\n')
}

// ---------- 批量建号 ----------
async function doBatch() {
  if (!batch.text.trim()) return ElMessage.warning('先把名单粘进来')
  batching.value = true
  try {
    const res = await api.studentBatch({ ...batch })
    batchDlg.value = false
    await load()

    const lines = [
      `新建 ${res.added} 个账号`,
      res.skipped ? `${res.skipped} 个学号已存在，跳过` : '',
      res.error_count ? `${res.error_count} 行格式不对，没有导入` : ''
    ].filter(Boolean)

    await ElMessageBox.alert(importReport(res, lines.join('，') + '。'), '导入完成', {
      confirmButtonText: '知道了'
    })
  } finally {
    batching.value = false
  }
}

// ---------- Excel / CSV 导入导出 ----------
const className = id => classes.value.find(c => c.id === id)?.display || '全部'

async function downloadTemplate() {
  await download(api.studentTemplate(), '学生导入模板.xlsx')
  ElMessage.success('模板已下载，五列：学号、姓名、班级、性别、学困生；可用班级见表格第三页')
}

async function exportList() {
  const params = {}
  if (query.class_id) params.class_id = query.class_id
  if (query.keyword.trim()) params.keyword = query.keyword.trim()
  await download(api.studentExport(params), `学生名单_${className(query.class_id)}.xlsx`)
  ElMessage.success('已导出当前筛选结果')
}

async function doImport(opt) {
  importing.value = true
  try {
    const res = await api.studentImport(opt.file, imp.class_id)
    importDlg.value = false
    await load()

    const lines = [
      `新建 ${res.added} 个账号`,
      res.skipped ? `${res.skipped} 个学号已存在，跳过` : '',
      res.error_count ? `${res.error_count} 行没导进来` : ''
    ].filter(Boolean)

    // 表里逐行写了班级，所以回报的是「实际进了哪几个班」
    const where = res.classes?.length
      ? `，分别进了：${res.classes.join('、')}。`
      : res.student_class
        ? `，都归到「${res.student_class}」。`
        : '。'

    await ElMessageBox.alert(importReport(res, lines.join('，') + where), '导入完成', {
      confirmButtonText: '知道了'
    })
  } finally {
    importing.value = false
  }
}

// ---------- 批量操作 ----------
async function bulk(action) {
  const ids = picked.value.map(s => s.id)
  if (!ids.length) return ElMessage.warning('先勾选学生')

  if (action === 'delete') {
    await ElMessageBox.prompt(
      `即将删除 ${ids.length} 个学生账号：${pickedNames.value}\n\n` +
        '他们交过的卷子和练过的字都会保留，只是不再挂在账号上。\n' +
        '删除后 7 天内可在「我的账号 → 数据回收站」还原。只是想让人登不上的话，用「批量停用」。\n\n' +
        '确认请输入「删除」两个字：',
      '危险操作',
      {
        confirmButtonText: '确认删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
        inputPlaceholder: '在这里输入：删除',
        inputValidator: v => (v || '').trim() === '删除' || '请准确输入「删除」两个字',
        inputErrorMessage: '请准确输入「删除」两个字'
      }
    )
  } else if (action === 'reset_password') {
    await ElMessageBox.confirm(
      `把这 ${ids.length} 个学生的密码重置成初始密码 123456？\n${pickedNames.value}`,
      '重置密码',
      { type: 'warning' }
    )
  } else if (action === 'disable') {
    await ElMessageBox.confirm(
      `停用 ${ids.length} 个账号？停用后他们登不上，数据都在，随时可以再启用。`,
      '批量停用',
      { type: 'warning' }
    )
  }

  const res = await api.studentBulk(ids, action)
  picked.value = []
  stuTable.value?.clearSelection()
  await load()
  const verb = {
    delete: '删除',
    disable: '停用',
    enable: '启用',
    reset_password: '重置密码',
    mark_struggling: '设为学困生',
    unmark_struggling: '取消学困生',
    set_male: '设为男生',
    set_female: '设为女生'
  }[action]
  ElMessage.success(
    action === 'reset_password'
      ? `已把 ${res.affected} 个账号的密码重置成 123456`
      : `已${verb} ${res.affected} 个账号`
  )
}

const fmt = t => String(t || '').replace('T', ' ').slice(0, 16)
</script>

<template>
  <!-- ================= v2 ================= -->
  <template v-if="isV2">
    <V2Act>
      <el-button @click="downloadTemplate"><V2Icon name="down" :size="16" />下载模板</el-button>
      <el-dropdown @command="c => (c === 'paste' ? (batchDlg = true) : (importDlg = true))">
        <el-button><V2Icon name="up" :size="16" />导入名单</el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="file">导入 Excel / CSV</el-dropdown-item>
            <el-dropdown-item command="paste">粘贴名单</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <el-button type="primary" @click="openCreate"><V2Icon name="plus" :size="16" />添加学生</el-button>
    </V2Act>
    <V2Tip link="查看登录说明" @link="loginHelp = true">
      学生用「班级 + 姓名」登录，初始密码 123456；同班重名的改用学号登录。系统没有邮箱，忘记密码只能由老师重置。
    </V2Tip>
    <V2Tip v-if="!isAdmin && !classes.length" tone="warn">你名下还没有班级，请管理员在「班级」页面把班分给你。</V2Tip>
    <div class="v2-kpis">
      <V2Kpi label="学生总数" :value="sstats?.total" unit="人" :sub="`${sstats?.classes ?? 0} 个班`" />
      <V2Kpi label="今日登录" :value="sstats?.today_login" unit="人" :sub="`近 7 天 ${sstats?.week_login ?? 0} 人登录过`" />
      <V2Kpi label="仍用初始密码" :value="sstats?.initial" unit="人" :sub="sstats?.initial ? '批量提醒改密' : '都改过密码了'"
        :tone="sstats?.initial ? 'link' : ''" @sub-click="remindInitial" />
      <V2Kpi label="已停用" :value="sstats?.disabled" unit="人" sub="停用后登不上，数据都在" />
    </div>
    <div class="v2-card">
      <div class="v2-bar">
        <el-select v-model="query.class_id" placeholder="全部班级" clearable style="width: 140px" @change="load">
          <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
        </el-select>
        <el-input v-model="query.keyword" placeholder="搜姓名或学号" clearable style="width: 170px" @keyup.enter="load" @clear="load">
          <template #prefix><V2Icon name="search" :size="16" /></template>
        </el-input>
        <V2Chips v-model="chip" :items="v2chips" @update:model-value="page = 1" />
        <span class="grow" />
        <span class="cnt">共<b>{{ v2rows.length }}</b>人</span>
        <el-button text title="刷新" @click="load"><V2Icon name="refresh" :size="17" /></el-button>
        <el-button @click="exportList"><V2Icon name="down" :size="16" />导出</el-button>
      </div>
      <div v-if="picked.length" class="v2-batch">
        <b>已选 {{ picked.length }} 人</b>
        <el-button size="small" @click="bulk('reset_password')">重置密码</el-button>
        <el-button size="small" @click="moveTo = null; moveDlg = true">调班</el-button>
        <el-dropdown size="small" @command="bulk">
          <el-button size="small">性别 / 学困生 ▾</el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="set_male">设为男生</el-dropdown-item>
              <el-dropdown-item command="set_female">设为女生</el-dropdown-item>
              <el-dropdown-item command="mark_struggling" divided>设为学困生</el-dropdown-item>
              <el-dropdown-item command="unmark_struggling">取消学困生</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button size="small" style="margin-left: 8px" @click="bulk('enable')">启用</el-button>
        <el-button size="small" @click="bulk('disable')">停用</el-button>
        <el-button size="small" type="danger" @click="bulk('delete')">删除</el-button>
        <span class="grow" />
        <a @click="stuTable?.clearSelection()">取消选择</a>
      </div>
      <el-table
        ref="stuTable"
        v-loading="loading"
        :data="v2paged"
        row-key="id"
        :empty-text="rows.length ? '这个筛选下没有学生' : '还没有学生账号，先导入一批名单'"
        @selection-change="picked = $event"
      >
        <el-table-column type="selection" width="46" reserve-selection />
        <el-table-column label="姓名" min-width="180">
          <template #default="{ row }">
            <span class="v2-who-cell" :title="`创建于 ${fmt(row.created_at)}`">
              <span class="v2-av" :class="avatarClass(row.name)">{{ (row.name || '?').slice(0, 1) }}</span>
              <b>{{ row.name }}</b>
              <span v-if="row.struggling" class="v2-st red" style="margin-left: 8px">学困生</span>
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="student_no" label="学号" width="120" />
        <el-table-column label="班级" width="120">
          <template #default="{ row }">
            <span v-if="row.student_class">{{ row.student_class }}</span>
            <span v-else class="blank">未分班</span>
          </template>
        </el-table-column>
        <el-table-column label="班干部" width="90">
          <template #default="{ row }">
            <span v-if="row.class_role" class="v2-st" :class="row.class_role === '班长' ? 'orange' : 'green'">{{ row.class_role }}</span>
            <span v-else class="blank">—</span>
          </template>
        </el-table-column>
        <el-table-column label="性别" width="70">
          <template #default="{ row }">{{ row.gender || '—' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="170">
          <template #default="{ row }">
            <span class="v2-dot" :class="{ off: !row.is_active }">{{ row.is_active ? '正常' : '已停用' }}</span>
            <span v-if="row.pwd_initial" class="v2-st orange" style="margin-left: 8px">初始密码</span>
          </template>
        </el-table-column>
        <el-table-column label="最近登录" width="130">
          <template #default="{ row }">
            <span v-if="row.last_login_at">{{ lastLogin(row.last_login_at) }}</span>
            <span v-else class="blank">从未登录</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <span class="v2-ops">
              <a @click="openEdit(row)">编辑</a>
              <a @click="$router.push(`/js/students/${row.id}/insight`)">学情</a>
              <el-dropdown trigger="click" @command="c => rowCmd(c, row)">
                <a class="more"><V2Icon name="more" :size="18" /></a>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="reset_password">重置密码</el-dropdown-item>
                    <el-dropdown-item v-if="row.is_active" command="disable">停用</el-dropdown-item>
                    <el-dropdown-item v-else command="enable">启用</el-dropdown-item>
                    <el-dropdown-item command="delete" divided class="danger-item">删除</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </span>
          </template>
        </el-table-column>
      </el-table>
      <div class="v2-pager">
        <span>共 {{ v2rows.length }} 人 · 每页 {{ pageSize }} 条</span>
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          background
          layout="sizes, prev, pager, next"
          :total="v2rows.length"
          :page-sizes="[20, 50, 100, 200, 500]"
        />
      </div>
    </div>

    <el-dialog v-model="moveDlg" title="调班" width="420px" append-to-body>
      <p class="mv">把选中的 <b>{{ picked.length }}</b> 名学生调到：</p>
      <el-select v-model="moveTo" placeholder="选择班级" filterable style="width: 100%">
        <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
      </el-select>
      <p class="mv sub">调班后班干部身份清空；考试成绩、打字记录都跟着学生走。</p>
      <template #footer>
        <el-button @click="moveDlg = false">取消</el-button>
        <el-button type="primary" @click="moveClass">调班</el-button>
      </template>
    </el-dialog>
    <el-dialog v-model="loginHelp" title="学生怎么登录" width="580px" append-to-body>
      <ul class="lh">
        <li>学生平台和姓名登录版学生端：先选<b>班级</b>，再填<b>中文姓名</b>，初始密码 <b>123456</b>。</li>
        <li>同一个班里重名的同学改用<b>学号</b>登录，初始密码同样是 123456。</li>
        <li>系统里没有邮箱，学生忘了密码只能由老师在这里重置。</li>
        <li>班级要先在「班级」页面建好，加学生时从下拉里选。</li>
        <li v-if="!isAdmin">这里只列<b>你带的班</b>的学生，加学生、导入名单也只能进这几个班；别的班的学生你看不到，也改不了。</li>
      </ul>
    </el-dialog>
  </template>

  <template v-else>
  <el-card shadow="never" class="page-card">
    <template #header>
      <div class="head">
        <span>学生账号</span>
        <div>
          <el-button size="small" @click="downloadTemplate">下载模板</el-button>
          <el-button size="small" @click="importDlg = true">导入 Excel/CSV</el-button>
          <el-button size="small" @click="exportList">导出名单</el-button>
          <el-button size="small" @click="batchDlg = true">粘贴名单</el-button>
          <el-button size="small" type="primary" @click="openCreate">添加一个</el-button>
        </div>
      </div>
    </template>

    <el-alert type="info" :closable="false" class="hint">
      学生登录学生平台和姓名登录版学生端时先选<b>班级</b>，再填<b>中文姓名</b>，初始密码 <b>123456</b>；
      同一个班里重名的同学改用学号登录，初始密码同样是 123456。
      系统里没有邮箱，学生忘了密码只能由老师重置。
      班级要先在「班级」页面建好，这里从下拉里选。
      <template v-if="!isAdmin">
        <br />这里只列<b>你带的班</b>的学生（「班级」页面里分到你名下的班），加学生、导入名单也只能进这几个班；
        别的班的学生你看不到，也改不了。
        <template v-if="!classes.length"><br /><b>你名下还没有班级</b>，请管理员在「班级」页面把班分给你。</template>
      </template>
    </el-alert>

    <div class="bar">
      <el-select v-model="query.class_id" placeholder="全部班级" clearable style="width: 170px" @change="load">
        <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
      </el-select>
      <el-input
        v-model="query.keyword"
        placeholder="搜姓名或学号"
        clearable
        style="width: 200px"
        @keyup.enter="load"
      />
      <el-button type="primary" @click="load">查询</el-button>
      <span class="total">
        共 {{ rows.length }} 人<template v-if="rows.length > pageSize">，每页 {{ pageSize }} 条</template>
      </span>
    </div>
  </el-card>

  <el-card shadow="never">
    <div v-if="picked.length" class="bulkbar">
      <span class="cnt">已选 <b>{{ picked.length }}</b> 人</span>
      <span class="names">{{ pickedNames }}</span>
      <span class="grow" />
      <el-button size="small" @click="bulk('reset_password')">重置密码</el-button>
      <el-dropdown size="small" @command="bulk">
        <el-button size="small">性别 / 学困生 ▾</el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="set_male">设为男生</el-dropdown-item>
            <el-dropdown-item command="set_female">设为女生</el-dropdown-item>
            <el-dropdown-item command="mark_struggling" divided>设为学困生</el-dropdown-item>
            <el-dropdown-item command="unmark_struggling">取消学困生</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <el-button size="small" @click="bulk('enable')">启用</el-button>
      <el-button size="small" type="warning" @click="bulk('disable')">停用</el-button>
      <el-button size="small" type="danger" @click="bulk('delete')">删除</el-button>
      <el-button size="small" link @click="picked = []">取消选择</el-button>
    </div>

    <el-empty v-if="!rows.length && !loading" description="还没有学生账号，先用「按班级批量建号」导一批" :image-size="80" />
    <el-table
      v-else
      :data="paged"
      v-loading="loading"
      border
      size="small"
      max-height="600"
      @selection-change="picked = $event"
    >
      <el-table-column type="selection" width="42" />
      <el-table-column label="序号" width="70" align="center">
        <!-- 显示行号而不是数据库主键，删掉谁之后编号自动接上。
             翻页时要接着上一页数，不能每页都从 1 开始。 -->
        <template #default="{ $index }">
          {{ (page - 1) * pageSize + $index + 1 }}
        </template>
      </el-table-column>
      <el-table-column prop="student_no" label="学号" width="130" />
      <el-table-column prop="name" label="姓名" width="110" show-overflow-tooltip />
      <el-table-column prop="student_class" label="班级" width="130">
        <template #default="{ row }">
          <span v-if="row.student_class">{{ row.student_class }}</span>
          <span v-else class="blank">未分班</span>
        </template>
      </el-table-column>
      <el-table-column prop="class_role" label="班干部" width="76" align="center">
        <template #default="{ row }">
          <el-tag v-if="row.class_role" size="small" :type="row.class_role === '班长' ? 'warning' : 'success'">
            {{ row.class_role }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="gender" label="性别" width="70" align="center">
        <template #default="{ row }">
          <span v-if="row.gender">{{ row.gender }}</span>
          <span v-else class="blank">—</span>
        </template>
      </el-table-column>
      <el-table-column label="学困生" width="76" align="center">
        <template #default="{ row }">
          <el-tag v-if="row.struggling" size="small" type="danger" effect="plain">学困生</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="80">
        <template #default="{ row }">
          <span :class="row.is_active ? 'on' : 'off'">{{ row.is_active ? '正常' : '已停用' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" min-width="140">
        <template #default="{ row }">{{ fmt(row.created_at) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="90" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
        </template>
      </el-table-column>
      <!-- 学情：考试成绩与排名、打字、第三方教学网页的数据，汇总在一页 -->
      <el-table-column label="学情" width="70" fixed="right" align="center">
        <template #default="{ row }">
          <el-button link type="primary" @click="$router.push(`/js/students/${row.id}/insight`)">学情</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-pagination
      v-if="rows.length > pageSize"
      class="pager"
      background
      layout="total, sizes, prev, pager, next, jumper"
      :total="rows.length"
      v-model:current-page="page"
      v-model:page-size="pageSize"
      :page-sizes="[50, 100, 200, 500]"
    />
  </el-card>
  </template>

  <!-- 单个增改 -->
  <el-dialog v-model="dialog" :title="editing ? '编辑学生' : '添加学生'" width="440px">
    <el-form label-width="80px">
      <el-form-item label="学号">
        <el-input v-model="form.student_no" :disabled="!!editing" placeholder="登录用，建议用学籍号" />
        <span v-if="editing" class="inline-hint">学号是身份，要换只能删了重建</span>
      </el-form-item>
      <el-form-item label="姓名">
        <el-input v-model="form.name" placeholder="学生姓名" />
      </el-form-item>
      <el-form-item label="班级">
        <el-select v-model="form.class_id" :placeholder="isAdmin ? '选择班级' : '选择你带的班（必选）'" :clearable="isAdmin" style="width: 100%">
          <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="性别">
        <el-radio-group v-model="form.gender">
          <el-radio value="男">男</el-radio>
          <el-radio value="女">女</el-radio>
          <el-radio value="">不填</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="学困生">
        <el-switch v-model="form.struggling" />
        <span class="blank" style="margin-left: 8px">只有本班老师和管理员看得到；在线座次「学困生分配固定区域」按它排</span>
      </el-form-item>
      <el-form-item v-if="editing" label="班干部">
        <el-select v-model="form.class_role" style="width: 120px">
          <el-option label="不设" value="" />
          <el-option label="班长" value="班长" />
          <el-option label="组长" value="组长" />
        </el-select>
      </el-form-item>
      <el-form-item :label="editing ? '重置密码' : '初始密码'">
        <div class="pwd-row">
          <el-input v-model="form.password" :placeholder="editing ? '留空则不改密码，或填一个新密码' : '留空则用初始密码 123456'" />
          <el-button v-if="editing" @click="resetOne">重置为 123456</el-button>
        </div>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="dialog = false">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </el-dialog>

  <!-- Excel / CSV 导入 -->
  <el-dialog v-model="importDlg" title="从 Excel / CSV 导入学生" width="540px">
    <el-form label-width="80px">
      <el-form-item label="默认班级">
        <el-select v-model="imp.class_id" placeholder="表里没写班级的行归到这里" clearable style="width: 260px">
          <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
        </el-select>
      </el-form-item>
    </el-form>

    <div class="tip">
      表格<b>五列：学号、姓名、班级、性别、学困生</b>（后三列选填，学困生填「是」），第一行写表头会自动跳过。<br />
      <b>工作簿里每一张表都会读</b> —— 一个年级一张表、按班分表都行，
      报错会指明是哪张表的第几行。模板自带的「填写说明」「可用班级」两页会自动跳过。<br />
      <b>班级要和「班级」页面里的名称完全一致</b>（如「七年级1班」）；写错的那一行会被跳过并报出来，
      其余行照常导入。模板的「可用班级」页里列好了所有班，照抄就不会错。<br />
      <b>班级列留空</b>的行归到上面选的班；上面也没选就是「未分班」<template v-if="!isAdmin">（老师不能导未分班的学生，这些行会被跳过）</template>。<br />
      <b>性别</b>填「男」或「女」，<b>选填</b> —— 留空或写得认不出来都不影响建账号，
      只是那一栏空着，之后可以在列表里补。<br />
      支持 <b>.xlsx</b> 和 <b>.csv</b>（UTF-8 或 GBK 编码都认）。已存在的学号会跳过，
      学生选班级、填姓名登录，<b>初始密码 123456</b>。
      <el-button link type="primary" size="small" @click="downloadTemplate">下载模板</el-button>
    </div>

    <el-upload drag :http-request="doImport" :show-file-list="false" accept=".xlsx,.csv" :disabled="importing">
      <div class="up">
        <div class="upicon">📊</div>
        <div>把 Excel 或 CSV 拖到这里，或点击选择</div>
        <div class="uphint">单个文件不超过 5 MB</div>
      </div>
    </el-upload>
  </el-dialog>

  <!-- 粘贴名单 -->
  <el-dialog v-model="batchDlg" title="粘贴名单批量建号" width="560px">
    <el-form label-width="80px">
      <el-form-item label="班级">
        <el-select v-model="batch.class_id" :placeholder="isAdmin ? '选择班级（留空则不分班）' : '名单里没写班级的归到这个班'" clearable style="width: 260px">
          <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
        </el-select>
      </el-form-item>
    </el-form>

    <div class="tip">
      一行一个学生，五列：<b>学号、姓名、班级、性别、学困生</b>，后三列选填（学困生填「是」） ——
      和「导入 Excel/CSV」认的是同一套。<br />
      <b>从 Excel 直接复制粘贴即可</b>，那样自带制表符分隔，每一列都能认出来。
      手打的话「学号 姓名」中间用空格隔开就行。<br />
      <b>单个空格不当列分隔</b>，所以姓名里带空格（如「钱 七」）不会被拆散；
      要粘多列请用 Excel 复制、或者用逗号隔开。<br />
      <b>班级列留空</b>的行归到上面选的班。已存在的学号自动跳过，
      学生选班级、填姓名登录，<b>初始密码 123456</b>，提醒学生登录后到「首页」改掉。
    </div>

    <el-input
      v-model="batch.text"
      type="textarea"
      :rows="10"
      placeholder="20260101 张三&#10;20260102 李四&#10;20260103 王五"
      class="mono"
    />

    <template #footer>
      <el-button @click="batchDlg = false">取消</el-button>
      <el-button type="primary" :loading="batching" @click="doBatch">开始导入</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.mv {
  margin: 0 0 10px;
}
.mv.sub {
  margin: 10px 0 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.lh {
  padding-left: 20px;
  line-height: 1.9;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.hint {
  margin-bottom: 14px;
}
.bar {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.total {
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
.pager {
  margin-top: 14px;
  justify-content: flex-end;
}
.blank {
  color: var(--el-text-color-placeholder);
}
.on {
  color: var(--el-color-success);
}
.off {
  color: var(--el-text-color-placeholder);
}
.muted {
  color: var(--el-text-color-placeholder);
}
.inline-hint {
  margin-left: 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.bulkbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 9px 14px;
  border-radius: 8px;
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
  font-size: 13px;
}
.bulkbar .cnt b {
  color: var(--el-color-primary);
  font-family: ui-monospace, Consolas, monospace;
  margin: 0 2px;
}
.bulkbar .names {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bulkbar .grow {
  flex: 1;
}

.tip {
  font-size: 12.5px;
  line-height: 1.9;
  color: var(--el-text-color-regular);
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
  padding: 10px 14px;
  margin-bottom: 12px;
}
.up {
  padding: 24px 0;
}
.upicon {
  font-size: 32px;
  margin-bottom: 8px;
}
.uphint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 6px;
}
.mono :deep(textarea) {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 13px;
  line-height: 1.8;
}
.pwd-row {
  display: flex;
  gap: 8px;
  width: 100%;
}
</style>
