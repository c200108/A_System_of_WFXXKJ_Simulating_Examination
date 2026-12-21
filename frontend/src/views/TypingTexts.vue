<script setup>
/**
 * 打字练习文本库管理：逐条增删改 + 上传 txt 批量导入 + 主题。
 *
 * 主题（2.15.0）：每段文本属于一个主题。学生取文本时先在**启用的主题**里随机挑一个，
 * 再只在这个主题里抽几段拼成长文，不跨主题拼。内置主题「信息生活」不能删。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api } from '../api'
import { isV2 } from '../uiLayout'
import V2Act from '../v2/V2Act.vue'
import V2Icon from '../v2/V2Icon.vue'
import V2Tip from '../v2/V2Tip.vue'
import { setBadge } from '../v2/store'

const MODES = [
  { value: 'chinese', label: '中文' },
  { value: 'english', label: '英文' }
]

const rows = ref([])
const stats = ref({ english: {}, chinese: {} })
const difficulties = ref(['简单', '中等', '困难'])
const loading = ref(false)

const query = reactive({ mode: 'chinese', difficulty: '', keyword: '', theme_id: '' })

const themes = ref([])
const themeName = id => themes.value.find(t => t.id === id)?.name || '信息生活'
const builtinId = computed(() => themes.value.find(t => t.is_builtin)?.id ?? null)
const bulkTheme = ref(null)

const dialog = ref(false)
const editing = ref(null)
const form = reactive({ mode: 'chinese', difficulty: '简单', content: '', theme_id: null })

const importDlg = ref(false)
const imp = reactive({ mode: 'chinese', difficulty: '简单', split: 'line', theme_id: null })
const importing = ref(false)

// 勾选。切换筛选条件后表格会重建，选中项跟着清掉，免得误删看不见的那些
const selected = ref([])
const tableRef = ref(null)

async function load() {
  loading.value = true
  try {
    const params = { ...query }
    Object.keys(params).forEach(k => params[k] === '' && delete params[k])
    rows.value = await api.typingTexts(params)
    stats.value = await api.typingTextStats()
    setBadge('typing-texts', Object.values(stats.value || {}).reduce((n, m) => n + Object.values(m || {}).reduce((a, b) => a + b, 0), 0))
    themes.value = await api.typingThemes()
    selected.value = []
    tableRef.value?.clearSelection()
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  try {
    const cfg = await api.typingConfig()
    if (cfg.difficulties?.length) difficulties.value = cfg.difficulties
  } catch {
    /* 取不到就用默认三档 */
  }
  await load()
})

// v2：前端分页（文本一次全取回来，几百段以内）
const v2page = ref(1)
const v2size = ref(20)
const v2rows = computed(() => rows.value.slice((v2page.value - 1) * v2size.value, v2page.value * v2size.value))
const LV_TONE = { 简单: 'green', 中等: 'orange', 困难: 'red' }

/** 每档有多少段，一眼看出哪档缺文本 */
const summary = computed(() =>
  MODES.map(m => ({
    ...m,
    counts: difficulties.value.map(d => ({ d, n: stats.value[m.value]?.[d] || 0 }))
  }))
)

function openCreate() {
  editing.value = null
  Object.assign(form, {
    mode: query.mode,
    difficulty: query.difficulty || '简单',
    content: '',
    theme_id: query.theme_id || builtinId.value
  })
  dialog.value = true
}

function openEdit(row) {
  editing.value = row
  Object.assign(form, {
    mode: row.mode,
    difficulty: row.difficulty,
    content: row.content,
    theme_id: row.theme_id ?? builtinId.value
  })
  dialog.value = true
}

async function save() {
  if (form.content.trim().length < 5) return ElMessage.warning('文本太短，至少 5 个字符')
  if (editing.value) {
    await api.typingTextUpdate(editing.value.id, {
      difficulty: form.difficulty,
      content: form.content,
      theme_id: form.theme_id
    })
  } else {
    await api.typingTextCreate({ ...form })
  }
  dialog.value = false
  await load()
  ElMessage.success('已保存')
}

async function toggleActive(row) {
  await api.typingTextUpdate(row.id, { is_active: !row.is_active })
  await load()
}

async function remove(row) {
  await ElMessageBox.confirm('删除这段练习文本？', '提示', { type: 'warning' })
  await api.typingTextDelete(row.id)
  await load()
  ElMessage.success('已删除')
}

// ---------- 批量操作 ----------
const BULK_LABEL = { delete: '删除', enable: '启用', disable: '停用', theme: '改主题' }

async function bulk(action) {
  const ids = selected.value.map(r => r.id)
  if (!ids.length) return ElMessage.warning('先勾选要处理的文本')

  if (action === 'delete') {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 段文本？删掉就找不回来了。`,
      '批量删除',
      { type: 'warning', confirmButtonText: `删除 ${ids.length} 段`, confirmButtonClass: 'el-button--danger' }
    )
  }

  if (action === 'theme' && !bulkTheme.value) return ElMessage.warning('先选要改到哪个主题')
  const res = await api.typingTextBulk(ids, action, action === 'theme' ? { theme_id: bulkTheme.value } : {})
  await load()
  ElMessage.success(`已${BULK_LABEL[action]} ${res.affected} 段`)
}

/** 把当前筛选出来的整页全勾上 —— 「全选」按钮和表头那个勾一个意思，放这儿更好找 */
function selectAll() {
  rows.value.forEach(r => tableRef.value?.toggleRowSelection(r, true))
}

function clearSelection() {
  tableRef.value?.clearSelection()
}

function openImport() {
  imp.theme_id = query.theme_id || builtinId.value
  importDlg.value = true
}

// ---------- 主题 ----------
/** 当前语言下这个主题各难度有几段，比如「简单 8 · 中等 8 · 困难 8」 */
function themeCounts(t) {
  const c = t.counts?.[query.mode] || {}
  return difficulties.value.map(d => `${d} ${c[d] || 0}`).join(' · ')
}

async function addTheme() {
  const { value } = await ElMessageBox.prompt('主题名称，比如「人工智能」「网络安全」', '新增主题', {
    inputValidator: v => (v || '').trim().length > 0 || '名称不能为空',
    inputPattern: /^.{1,32}$/,
    inputErrorMessage: '不超过 32 个字'
  })
  await api.typingThemeCreate(value.trim())
  await load()
  ElMessage.success('已新增主题，添加或导入文本时选它就行')
}

async function renameTheme(t) {
  const { value } = await ElMessageBox.prompt('新的主题名称', '改名', {
    inputValue: t.name,
    inputValidator: v => (v || '').trim().length > 0 || '名称不能为空'
  })
  await api.typingThemeUpdate(t.id, { name: value.trim() })
  await load()
}

async function toggleTheme(t) {
  try {
    await api.typingThemeUpdate(t.id, { is_enabled: !t.is_enabled })
  } finally {
    await load() // 被拦下（至少留一个启用）时开关弹回原样
  }
}

async function removeTheme(t) {
  await ElMessageBox.confirm(
    `删除主题「${t.name}」？它下面的 ${t.total} 段文本不会删，会归回「信息生活」。可以在回收站还原。`,
    '删除主题',
    { type: 'warning', confirmButtonText: '删除主题', confirmButtonClass: 'el-button--danger' }
  )
  const res = await api.typingThemeDelete(t.id)
  if (query.theme_id === t.id) query.theme_id = ''
  await load()
  ElMessage.success(`已删除，${res.moved} 段文本归回「信息生活」`)
}

async function doImport(opt) {
  importing.value = true
  try {
    const fd = new FormData()
    fd.append('file', opt.file)
    const qs = new URLSearchParams({
      mode: imp.mode,
      difficulty: imp.difficulty,
      split: imp.split
    })
    if (imp.theme_id) qs.set('theme_id', imp.theme_id)
    const res = await fetch(`/api/typing/texts/import?${qs}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
      body: fd
    }).then(r => r.json())

    if (res.added === undefined) {
      ElMessage.error(res.detail || '导入失败')
    } else {
      importDlg.value = false
      await load()
      ElMessageBox.alert(
        `扫描 ${res.total} 段：成功导入 ${res.added} 段，` +
          `重复跳过 ${res.skipped} 段，太短忽略 ${res.too_short} 段。`,
        '导入完成',
        { confirmButtonText: '知道了' }
      )
    }
  } finally {
    importing.value = false
  }
}
</script>

<template>
  <!-- ================= v2 ================= -->
  <template v-if="isV2">
    <V2Act>
      <el-button @click="openImport"><V2Icon name="up" :size="16" />上传 txt 批量导入</el-button>
      <el-button type="primary" @click="openCreate"><V2Icon name="plus" :size="16" />添加一段</el-button>
    </V2Act>
    <V2Tip>
      学生每次练习先在启用的主题里随机挑一个，再从该主题对应难度里随机抽几段拼成长文，不同主题不会拼在一起。每个主题每档建议至少 8 段。
    </V2Tip>
    <div class="v2-row tt2top">
      <div class="v2-card">
        <div class="v2-card-h"><h3>段落数量</h3><span class="sub">少于 10 段的档标黄</span></div>
        <div class="v2-card-b">
          <div v-for="m in summary" :key="m.value" class="sg2">
            <b>{{ m.label }}</b>
            <span v-for="c in m.counts" :key="c.d" class="v2-chip sp2" :class="{ low: c.n < 10 }">{{ c.d }}<b>{{ c.n }}</b></span>
          </div>
        </div>
      </div>
      <div class="v2-card th2">
        <div class="v2-card-h">
          <h3>主题</h3><span class="sub">关掉的主题学生抽不到，文本本身不删</span>
          <div class="r"><el-button @click="addTheme"><V2Icon name="plus" :size="16" />新增主题</el-button></div>
        </div>
        <div class="v2-card-b">
          <div v-for="th in themes" :key="th.id" class="ti2" :class="{ off: !th.is_enabled }">
            <el-switch :model-value="th.is_enabled" @change="toggleTheme(th)" />
            <b>{{ th.name }}</b>
            <span v-if="th.is_builtin" class="v2-st">内置</span>
            <span class="grow" />
            <span class="cnt">{{ themeCounts(th) }}</span>
            <span class="v2-ops">
              <a @click="query.theme_id = th.id; load()">查看</a>
              <a @click="renameTheme(th)">改名</a>
              <a v-if="!th.is_builtin" class="danger" @click="removeTheme(th)">删除</a>
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class="v2-card">
      <div class="v2-bar">
        <el-select v-model="query.mode" style="width: 110px" @change="v2page = 1; load()">
          <el-option v-for="m in MODES" :key="m.value" :label="m.label" :value="m.value" />
        </el-select>
        <el-select v-model="query.difficulty" placeholder="全部难度" clearable style="width: 130px" @change="v2page = 1; load()">
          <el-option v-for="d in difficulties" :key="d" :label="d" :value="d" />
        </el-select>
        <el-select v-model="query.theme_id" placeholder="全部主题" clearable style="width: 150px" @change="v2page = 1; load()">
          <el-option v-for="th in themes" :key="th.id" :label="th.name" :value="th.id" />
        </el-select>
        <el-input v-model="query.keyword" placeholder="搜内容，回车查询" clearable style="width: 220px" @keyup.enter="v2page = 1; load()" @clear="load">
          <template #prefix><V2Icon name="search" :size="16" /></template>
        </el-input>
        <span class="grow" />
        <span class="cnt">共<b>{{ rows.length }}</b>段</span>
      </div>
      <div v-if="selected.length" class="v2-batch">
        <b>已选 {{ selected.length }} 段</b>
        <el-button size="small" @click="selectAll">全选当前 {{ rows.length }} 段</el-button>
        <el-button size="small" @click="bulk('enable')">启用</el-button>
        <el-button size="small" @click="bulk('disable')">停用</el-button>
        <el-select v-model="bulkTheme" size="small" placeholder="改到主题…" style="width: 130px; margin-right: 6px">
          <el-option v-for="th in themes" :key="th.id" :label="th.name" :value="th.id" />
        </el-select>
        <el-button size="small" @click="bulk('theme')">改主题</el-button>
        <el-button size="small" type="danger" @click="bulk('delete')">删除</el-button>
        <span class="grow" />
        <a @click="clearSelection">取消选择</a>
      </div>
      <el-table
        ref="tableRef"
        v-loading="loading"
        :data="v2rows"
        row-key="id"
        empty-text="这个筛选条件下还没有文本"
        @selection-change="selected = $event"
      >
        <el-table-column type="selection" width="46" reserve-selection />
        <el-table-column label="难度" width="86">
          <template #default="{ row }"><span class="v2-st" :class="LV_TONE[row.difficulty]">{{ row.difficulty }}</span></template>
        </el-table-column>
        <el-table-column label="主题" width="120" show-overflow-tooltip>
          <template #default="{ row }">{{ themeName(row.theme_id) }}</template>
        </el-table-column>
        <el-table-column label="内容" min-width="320" show-overflow-tooltip>
          <template #default="{ row }"><b v-if="row.title" class="art-title">《{{ row.title }}》<small>{{ row.author }}</small></b>{{ row.content }}</template>
        </el-table-column>
        <el-table-column label="字数" width="70" align="right">
          <template #default="{ row }">{{ row.content.length }}</template>
        </el-table-column>
        <el-table-column prop="source" label="来源" width="80" />
        <el-table-column label="启用" width="76">
          <template #default="{ row }"><el-switch :model-value="row.is_active" @change="toggleActive(row)" /></template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <span class="v2-ops"><a @click="openEdit(row)">编辑</a><a class="danger" @click="remove(row)">删除</a></span>
          </template>
        </el-table-column>
      </el-table>
      <div class="v2-pager">
        <span>共 {{ rows.length }} 条 · 每页 {{ v2size }} 条</span>
        <el-pagination
          v-model:current-page="v2page"
          v-model:page-size="v2size"
          background
          layout="sizes, prev, pager, next"
          :total="rows.length"
          :page-sizes="[20, 50, 100]"
        />
      </div>
    </div>
  </template>

  <template v-else>
  <el-card shadow="never" class="page-card">
    <template #header>
      <div class="head">
        <span>练习文本库</span>
        <div>
          <el-button size="small" @click="openImport">上传 txt 批量导入</el-button>
          <el-button size="small" type="primary" @click="openCreate">添加一段</el-button>
        </div>
      </div>
    </template>

    <el-alert type="info" :closable="false" class="hint">
      学生每次练习先在<b>启用的主题</b>里随机挑一个，再从这个主题对应难度里<b>随机抽几段拼成长文</b>，
      不会把不同主题拼在一起。每个启用的主题每档建议至少 8 段，段数越多重复感越低。
      带<b>《标题》</b>的是整篇文章（中文：古诗词、古文启蒙、中小学课文、美文词句；英文：诗歌、寓言故事、经典名篇、名言美句）：
      学生在中文、英文打字页「选文章」点名练，不参与随机拼段；
      停用某篇或整个主题，学生就选不到。
    </el-alert>

    <div class="summary">
      <div v-for="m in summary" :key="m.value" class="sgroup">
        <span class="sname">{{ m.label }}</span>
        <span
          v-for="c in m.counts"
          :key="c.d"
          class="spill"
          :class="{ low: c.n < 10 }"
        >{{ c.d }} <b>{{ c.n }}</b></span>
      </div>
    </div>

    <div class="themes">
      <div class="thead">
        <span class="sname">主题</span>
        <span class="ttip">开着的主题参与随机；关掉的主题下的文本学生取不到（文本本身不删）</span>
        <span class="grow" />
        <el-button size="small" @click="addTheme">新增主题</el-button>
      </div>
      <div class="tlist">
        <div v-for="th in themes" :key="th.id" class="titem" :class="{ off: !th.is_enabled }">
          <el-switch :model-value="th.is_enabled" size="small" @change="toggleTheme(th)" />
          <span class="tname">{{ th.name }}</span>
          <el-tag v-if="th.is_builtin" size="small" type="info">内置</el-tag>
          <span class="tcount">{{ themeCounts(th) }}</span>
          <el-button link size="small" @click="query.theme_id = th.id; load()">查看</el-button>
          <el-button link size="small" type="primary" @click="renameTheme(th)">改名</el-button>
          <el-button v-if="!th.is_builtin" link size="small" type="danger" @click="removeTheme(th)">删除</el-button>
        </div>
      </div>
    </div>

    <div class="bar">
      <el-select v-model="query.mode" style="width: 110px" @change="load">
        <el-option v-for="m in MODES" :key="m.value" :label="m.label" :value="m.value" />
      </el-select>
      <el-select v-model="query.difficulty" placeholder="全部难度" clearable style="width: 130px" @change="load">
        <el-option v-for="d in difficulties" :key="d" :label="d" :value="d" />
      </el-select>
      <el-select v-model="query.theme_id" placeholder="全部主题" clearable style="width: 150px" @change="load">
        <el-option v-for="th in themes" :key="th.id" :label="th.name" :value="th.id" />
      </el-select>
      <el-input v-model="query.keyword" placeholder="搜内容" clearable style="width: 200px" @keyup.enter="load" />
      <el-button type="primary" @click="load">查询</el-button>
    </div>
  </el-card>

  <el-card shadow="never">
    <!-- 勾选后浮出来的操作条，没勾就不占地方 -->
    <div v-if="selected.length" class="bulkbar">
      <span class="bcount">已选 <b>{{ selected.length }}</b> 段</span>
      <el-button size="small" @click="selectAll">全选当前 {{ rows.length }} 段</el-button>
      <el-button size="small" @click="clearSelection">取消选择</el-button>
      <span class="grow" />
      <el-button size="small" @click="bulk('enable')">批量启用</el-button>
      <el-button size="small" @click="bulk('disable')">批量停用</el-button>
      <el-select v-model="bulkTheme" size="small" placeholder="改到主题…" style="width: 130px">
        <el-option v-for="th in themes" :key="th.id" :label="th.name" :value="th.id" />
      </el-select>
      <el-button size="small" @click="bulk('theme')">批量改主题</el-button>
      <el-button size="small" type="danger" @click="bulk('delete')">批量删除</el-button>
    </div>
    <div v-else-if="rows.length" class="bulkhint">
      勾选左侧方框可批量处理；点表头的方框一次选中当前 {{ rows.length }} 段。
    </div>

    <el-empty v-if="!rows.length && !loading" description="这个筛选条件下还没有文本" :image-size="70" />
    <el-table
      v-else
      ref="tableRef"
      :data="rows"
      v-loading="loading"
      border
      size="small"
      max-height="560"
      row-key="id"
      @selection-change="selected = $event"
    >
      <el-table-column type="selection" width="44" />
      <el-table-column prop="difficulty" label="难度" width="76" />
      <el-table-column label="主题" width="110" show-overflow-tooltip>
        <template #default="{ row }">{{ themeName(row.theme_id) }}</template>
      </el-table-column>
      <el-table-column label="内容" min-width="380" show-overflow-tooltip>
          <template #default="{ row }"><b v-if="row.title" class="art-title">《{{ row.title }}》<small>{{ row.author }}</small></b>{{ row.content }}</template>
        </el-table-column>
      <el-table-column label="字数" width="70">
        <template #default="{ row }">{{ row.content.length }}</template>
      </el-table-column>
      <el-table-column prop="source" label="来源" width="76" />
      <el-table-column label="启用" width="70">
        <template #default="{ row }">
          <el-switch :model-value="row.is_active" @change="toggleActive(row)" />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="106" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
          <el-button link type="danger" @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>
  </el-card>
  </template>

  <!-- 增改 -->
  <el-dialog v-model="dialog" :title="editing ? '编辑文本' : '添加文本'" width="620px">
    <el-form label-width="70px">
      <el-form-item label="语言">
        <el-select v-model="form.mode" :disabled="!!editing" style="width: 120px">
          <el-option v-for="m in MODES" :key="m.value" :label="m.label" :value="m.value" />
        </el-select>
        <span v-if="editing" class="hint-inline">语言不能改，需要换请删了重建</span>
      </el-form-item>
      <el-form-item label="难度">
        <el-select v-model="form.difficulty" style="width: 120px">
          <el-option v-for="d in difficulties" :key="d" :label="d" :value="d" />
        </el-select>
      </el-form-item>
      <el-form-item label="主题">
        <el-select v-model="form.theme_id" style="width: 180px">
          <el-option v-for="th in themes" :key="th.id" :label="th.name" :value="th.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="内容">
        <el-input
          v-model="form.content"
          type="textarea"
          :rows="5"
          placeholder="一段完整的练习文本。中文建议 20~60 字，英文建议 10~40 词。"
        />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="dialog = false">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </el-dialog>

  <!-- 导入 -->
  <el-dialog v-model="importDlg" title="上传 txt 批量导入" width="560px">
    <el-form label-width="86px">
      <el-form-item label="导入到">
        <el-select v-model="imp.mode" style="width: 110px">
          <el-option v-for="m in MODES" :key="m.value" :label="m.label" :value="m.value" />
        </el-select>
        <el-select v-model="imp.difficulty" style="width: 110px; margin-left: 10px">
          <el-option v-for="d in difficulties" :key="d" :label="d" :value="d" />
        </el-select>
      </el-form-item>
      <el-form-item label="主题">
        <el-select v-model="imp.theme_id" style="width: 230px">
          <el-option v-for="th in themes" :key="th.id" :label="th.name" :value="th.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="分段方式">
        <el-radio-group v-model="imp.split">
          <el-radio value="line">一行一段</el-radio>
          <el-radio value="blank">空行分段</el-radio>
        </el-radio-group>
      </el-form-item>
    </el-form>

    <div class="split-tip">
      <b>一行一段</b>：文件里每行就是一段练习文本，空行自动忽略。<b>多数情况用这个。</b><br />
      <b>空行分段</b>：用空行隔开的整块算一段，段内换行会折成空格。贴整篇文章时用。
    </div>

    <el-upload drag :http-request="doImport" :show-file-list="false" accept=".txt" :disabled="importing">
      <div class="up">
        <div class="upicon">📄</div>
        <div>把 .txt 拖到这里，或点击选择</div>
        <div class="uphint">支持 UTF-8 和 GBK 编码，单个文件不超过 2 MB；重复内容自动跳过</div>
      </div>
    </el-upload>
  </el-dialog>
</template>

<style scoped>
.tt2top > .v2-card:first-child {
  flex: 0.8 1 0;
}
.sg2 {
  display: flex;
  align-items: center;
  margin-bottom: 10px;
  white-space: nowrap;
}
.sg2 > b {
  width: 46px;
  font-size: 16px;
}
.sp2 {
  cursor: default;
}
.sp2.low {
  background: #fdf1e1;
  color: #d98a1c;
}
.ti2 {
  display: flex;
  align-items: center;
  padding: 6px 0;
  white-space: nowrap;
}
.ti2 > b {
  margin: 0 10px;
  font-size: 16px;
}
.ti2.off > b {
  color: var(--el-text-color-secondary);
}
.ti2 .grow {
  flex: 1;
}
.ti2 .cnt {
  margin-right: 14px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.hint {
  margin-bottom: 14px;
}
.summary {
  display: flex;
  gap: 30px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.sgroup {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sname {
  font-weight: 600;
  font-size: 13px;
}
.spill {
  font-size: 12px;
  padding: 3px 10px;
  border-radius: 12px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-regular);
}
.spill b {
  font-family: ui-monospace, Consolas, monospace;
  margin-left: 3px;
}
.spill.low {
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
}
.themes {
  margin-bottom: 14px;
  padding: 10px 13px;
  border-radius: 9px;
  background: var(--el-fill-color-lighter);
}
.thead {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}
.thead .grow {
  flex: 1;
}
.ttip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.tlist {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.titem {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  min-height: 30px;
}
.titem.off .tname,
.titem.off .tcount {
  color: var(--el-text-color-placeholder);
}
.tname {
  font-size: 13px;
  font-weight: 600;
}
.tcount {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-family: ui-monospace, Consolas, monospace;
}
.bar {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.bulkbar {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 9px 13px;
  border-radius: 9px;
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
}
.bcount {
  font-size: 13px;
  color: var(--el-color-primary);
}
.bcount b {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 15px;
  margin: 0 2px;
}
.bulkbar .grow {
  flex: 1;
}
.bulkhint {
  margin-bottom: 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.hint-inline {
  margin-left: 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.split-tip {
  font-size: 12.5px;
  line-height: 1.9;
  color: var(--el-text-color-regular);
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
  padding: 10px 14px;
  margin-bottom: 14px;
}
.up {
  padding: 26px 0;
}
.upicon {
  font-size: 34px;
  margin-bottom: 8px;
}
.uphint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 6px;
}
/* 篇目（中文 2.38.0、英文 2.39.0）：整篇文章，学生可在打字页点名练 */
.art-title { margin-right: 6px; }
.art-title small { font-weight: 400; color: var(--el-text-color-secondary); margin-left: 4px; }
</style>
