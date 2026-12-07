<script setup>
/**
 * API 板块首页：我建的 API 一张卡一个（2.16.0）。
 *
 * 老师建一个 API，拿到接收地址和写入密钥，自己做的答题网页、自评互评表往里送数据。
 * 各老师的 API 互不相通；管理员看全部，可按老师筛选。真正拦人的在后端（routers/data_apis.py）。
 *
 * 多选（2.23.0）：点「多选」后卡片左上角出勾选框，点卡片就是勾选；批量暂停 / 恢复接收、删除（进回收站），
 * 管理员还能批量转给另一位老师。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api } from '../api'
import { currentUser } from '../auth'
import { isV2 } from '../uiLayout'
import V2Act from '../v2/V2Act.vue'
import V2Icon from '../v2/V2Icon.vue'
import V2Chips from '../v2/V2Chips.vue'

const router = useRouter()
const rows = ref([])
const templates = ref({})
const teachers = ref([])
const owner = ref(null)
const loading = ref(false)
const keyword = ref('')
const isAdmin = computed(() => currentUser.value?.role === 'admin')

const TEMPLATE_TIPS = {
  answer: '学生在网页上答题，回收每题作答、对错、得分',
  self_eval: '学生对自己的表现按几个维度打分、写反思',
  peer_eval: '学生给同组同学打分、写评语',
  survey: '课堂问卷、投票、意见收集',
  custom: '其他任何数据，原样收下'
}

async function load() {
  loading.value = true
  try {
    const res = await api.dataApis(owner.value ? { owner_id: owner.value } : {})
    rows.value = res.items
    templates.value = res.templates
    teachers.value = res.teachers || []
  } finally {
    loading.value = false
  }
}
onMounted(load)

const shown = computed(() => {
  const k = keyword.value.trim()
  return k ? rows.value.filter(r => r.name.includes(k) || (r.description || '').includes(k)) : rows.value
})

const dlg = ref(false)
const saving = ref(false)
const form = ref({ name: '', description: '', template: 'answer' })
function openCreate() {
  form.value = { name: '', description: '', template: 'answer' }
  dlg.value = true
}
async function create() {
  if (!form.value.name.trim()) return ElMessage.warning('请填 API 名称')
  saving.value = true
  try {
    const res = await api.dataApiCreate(form.value)
    dlg.value = false
    ElMessage.success('建好了，把下面的 AI 提示词交给 AI 就能做出接好数据的网页')
    router.push({ path: `/js/api/${res.id}`, query: { tab: 'connect', prompt: '1' } })
  } finally {
    saving.value = false
  }
}

// ---------------------------------------------------------------- 多选
const selecting = ref(false)
const picked = ref(new Set())
const bulkBusy = ref(false)
const transferTo = ref(null)
const pickedRows = computed(() => rows.value.filter(r => picked.value.has(r.id)))
const allShownPicked = computed(() => shown.value.length > 0 && shown.value.every(r => picked.value.has(r.id)))

function startSelect() {
  selecting.value = true
  picked.value = new Set()
}
function stopSelect() {
  selecting.value = false
  picked.value = new Set()
  transferTo.value = null
}
function toggle(r) {
  const s = new Set(picked.value)
  s.has(r.id) ? s.delete(r.id) : s.add(r.id)
  picked.value = s
}
function toggleAll() {
  const s = new Set(picked.value)
  if (allShownPicked.value) shown.value.forEach(r => s.delete(r.id))
  else shown.value.forEach(r => s.add(r.id))
  picked.value = s
}
function onCard(r) {
  if (selecting.value) toggle(r)
  else router.push(`/js/api/${r.id}`)
}

const BULK = { pause: '暂停接收', resume: '恢复接收', delete: '删除', transfer: '转给' }

async function bulk(action) {
  const list = pickedRows.value
  if (!list.length) return ElMessage.warning('先勾选要处理的 API')
  let extra = {}
  let label = BULK[action]
  if (action === 'transfer') {
    if (!transferTo.value) return ElMessage.warning('先选要转给哪位老师')
    const t = teachers.value.find(x => x.id === transferTo.value)
    label = `转给 ${t?.name || ''}`
    extra = { owner_id: transferTo.value }
    await ElMessageBox.confirm(`把选中的 ${list.length} 个 API 连同数据${label}？转过去以后归这位老师管理。`, '批量转给其他老师', {
      type: 'warning',
      confirmButtonText: '转过去'
    })
  } else if (action === 'delete') {
    const n = list.reduce((s, r) => s + (r.record_count || 0), 0)
    await ElMessageBox.confirm(
      `删除选中的 ${list.length} 个 API（共 ${n} 条数据）？会放进回收站 7 天，可以在「我的账号 → 回收站」还原。` +
        '删除后，接了这些 API 的网页再提交会被拒收。',
      '批量删除',
      { type: 'warning', confirmButtonText: '删除', confirmButtonClass: 'el-button--danger' }
    )
  } else if (action === 'pause') {
    await ElMessageBox.confirm(`暂停选中的 ${list.length} 个 API？暂停期间第三方网页再提交会被拒收，已收的数据不动。`, '批量暂停接收', {
      type: 'warning',
      confirmButtonText: '暂停'
    })
  }
  bulkBusy.value = true
  try {
    const res = await api.dataApiBulk(list.map(r => r.id), action, extra)
    const bad = res.failed?.length ? `，${res.failed.length} 个已经不在了` : ''
    ElMessage.success(`已${label} ${res.done.length} 个${bad}`)
    stopSelect()
    await load()
  } finally {
    bulkBusy.value = false
  }
}

// ---------------------------------------------------------------- v2（2.35.0）
const v2st = ref('all')
const v2chips = computed(() => [
  { key: 'all', label: '全部', count: rows.value.length },
  { key: 'active', label: '接收中', count: rows.value.filter(r => r.status === 'active').length },
  { key: 'paused', label: '已暂停', count: rows.value.filter(r => r.status !== 'active').length }
])
const v2shown = computed(() =>
  shown.value.filter(r => v2st.value === 'all' || (v2st.value === 'active' ? r.status === 'active' : r.status !== 'active'))
)
const hookUrl = r => `/api/hook/${r.key}`
async function copyHook(r) {
  const text = location.origin + hookUrl(r)
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('接收地址已复制')
  } catch {
    ElMessageBox.alert(text, '手动复制接收地址', { confirmButtonText: '知道了' })
  }
}
async function toggleStatus(r, on) {
  if (!on) {
    await ElMessageBox.confirm(`暂停「${r.name}」？暂停期间第三方网页再提交会被拒收，已收的数据不动。`, '暂停接收', {
      type: 'warning',
      confirmButtonText: '暂停'
    })
  }
  await api.dataApiUpdate(r.id, { status: on ? 'active' : 'paused' })
  r.status = on ? 'active' : 'paused'
  ElMessage.success(on ? '已恢复接收' : '已暂停接收')
}
async function cardCmd(cmd, r) {
  if (cmd === 'connect' || cmd === 'sources') return router.push({ path: `/js/api/${r.id}`, query: { tab: cmd } })
  picked.value = new Set([r.id])
  await bulk(cmd)
}
function lastText(t) {
  if (!t) return '还没收到'
  const s = String(t).replace('T', ' ')
  const today = new Date()
  const p2 = n => String(n).padStart(2, '0')
  const ymd = `${today.getFullYear()}-${p2(today.getMonth() + 1)}-${p2(today.getDate())}`
  return s.slice(0, 10) === ymd ? '今天 ' + s.slice(11, 16) : s.slice(5, 16)
}

function fmt(t) {
  return t ? String(t).replace('T', ' ').slice(0, 16) : '还没收到过'
}
</script>

<template>
  <!-- ============ v2（2.35.0）：卡片式 ============ -->
  <div v-if="isV2" class="da2">
    <V2Act>
      <el-button v-if="!selecting" :disabled="!rows.length" @click="startSelect"><V2Icon name="check" :size="15" />多选</el-button>
      <el-button v-else @click="stopSelect">退出多选</el-button>
      <el-button type="primary" @click="openCreate"><V2Icon name="plus" :size="15" />新建 API</el-button>
    </V2Act>

    <div class="v2-bar">
      <el-select v-if="isAdmin" v-model="owner" clearable placeholder="全部老师" style="width: 150px" @change="load">
        <el-option v-for="t in teachers" :key="t.id" :label="t.name" :value="t.id" />
      </el-select>
      <el-input v-model="keyword" placeholder="搜索名称、描述" clearable style="width: 240px">
        <template #prefix><V2Icon name="search" :size="16" /></template>
      </el-input>
      <V2Chips v-model="v2st" :items="v2chips" />
      <span class="grow" />
      <span class="cnt">共<b>{{ v2shown.length }}</b>个</span>
    </div>

    <div v-if="selecting" class="v2-batch">
      <el-checkbox :model-value="allShownPicked" :indeterminate="picked.size > 0 && !allShownPicked" @change="toggleAll">全选</el-checkbox>
      <span>已选 <b>{{ picked.size }}</b> 个</span>
      <a :class="{ dis: !picked.size }" @click="picked.size && bulk('resume')">恢复接收</a>
      <a :class="{ dis: !picked.size }" @click="picked.size && bulk('pause')">暂停接收</a>
      <template v-if="isAdmin">
        <el-select v-model="transferTo" size="small" placeholder="转给老师" style="width: 120px">
          <el-option v-for="t in teachers" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
        <a :class="{ dis: !picked.size || !transferTo }" @click="picked.size && transferTo && bulk('transfer')">转过去</a>
      </template>
      <span class="grow" />
      <a class="danger" :class="{ dis: !picked.size }" @click="picked.size && bulk('delete')">删除</a>
    </div>

    <div v-loading="loading" class="da2-grid">
      <div
        v-for="r in v2shown"
        :key="r.id"
        class="v2-card da2-c"
        :class="{ on: selecting && picked.has(r.id), sel: selecting }"
        @click="selecting && toggle(r)"
      >
        <div class="top">
          <el-checkbox v-if="selecting" :model-value="picked.has(r.id)" class="pk" @click.stop @change="toggle(r)" />
          <span class="ic"><V2Icon name="api" :size="22" /></span>
          <div class="tt">
            <a class="nm" :title="r.name" @click.stop="!selecting && router.push(`/js/api/${r.id}`)">{{ r.name }}</a>
            <div class="by">{{ r.owner_name }} 创建 · {{ r.template_name }}</div>
          </div>
          <el-switch
            :model-value="r.status === 'active'"
            :title="r.status === 'active' ? '接收中，点一下暂停' : '已暂停，点一下恢复接收'"
            @click.stop
            @change="v => toggleStatus(r, v)"
          />
        </div>
        <div class="desc" :title="r.description">{{ r.description || '（没有描述）' }}</div>
        <div class="nums">
          <div><b>{{ r.record_count }}</b><span>条数据 · 今天 {{ r.today_count }}</span></div>
          <div><b>{{ r.student_count || 0 }}</b><span>对上学生</span></div>
          <div class="t"><b>{{ lastText(r.last_received_at) }}</b><span>最近提交</span></div>
        </div>
        <div class="url">
          <code>POST&nbsp; {{ hookUrl(r) }}</code>
          <a @click.stop="copyHook(r)">复制</a>
        </div>
        <div class="ft">
          <el-button @click.stop="router.push({ path: `/js/api/${r.id}`, query: { tab: 'records' } })">数据表单</el-button>
          <el-button @click.stop="router.push({ path: `/js/api/${r.id}`, query: { tab: 'board' } })">数据大图</el-button>
          <span class="grow" />
          <el-dropdown trigger="click" @command="c => cardCmd(c, r)" @click.stop>
            <a class="more" @click.stop><V2Icon name="more" :size="18" /></a>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="connect">接入说明 / AI 提示词</el-dropdown-item>
                <el-dropdown-item command="sources">来源网页</el-dropdown-item>
                <el-dropdown-item command="delete" divided class="danger-item">删除</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>
      <div v-if="!loading && !selecting" class="da2-new" @click="openCreate">
        <span class="pl">＋</span>
        <b>新建 API</b>
        <span>生成一个收数地址</span>
      </div>
    </div>
  </div>

  <div v-else class="page">
    <div class="head">
      <div>
        <h2>API</h2>
        <p class="sub">
          建一个 API，把接收地址给你做的答题网页、自评互评表或问卷，学生提交的数据就收进来，
          在这里看数据表单和数据大图。名单里对得上的学生，数据还会汇总进他的「学情」。
        </p>
      </div>
      <div class="tools">
        <el-select v-if="isAdmin" v-model="owner" clearable placeholder="全部老师" style="width: 140px" @change="load">
          <el-option v-for="t in teachers" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
        <el-input v-model="keyword" placeholder="搜索名称、描述" clearable style="width: 180px" />
        <el-button v-if="!selecting" :disabled="!rows.length" @click="startSelect">多选</el-button>
        <el-button type="primary" @click="openCreate">＋ 新建 API</el-button>
      </div>
    </div>

    <div v-if="selecting" class="bulkbar">
      <el-checkbox :model-value="allShownPicked" :indeterminate="picked.size > 0 && !allShownPicked" @change="toggleAll">
        全选
      </el-checkbox>
      <span class="picked">已选 <b>{{ picked.size }}</b> 个</span>
      <el-button size="small" :disabled="!picked.size" :loading="bulkBusy" @click="bulk('resume')">恢复接收</el-button>
      <el-button size="small" :disabled="!picked.size" :loading="bulkBusy" @click="bulk('pause')">暂停接收</el-button>
      <template v-if="isAdmin">
        <el-select v-model="transferTo" size="small" placeholder="转给老师" style="width: 120px">
          <el-option v-for="t in teachers" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
        <el-button size="small" :disabled="!picked.size || !transferTo" :loading="bulkBusy" @click="bulk('transfer')">
          转过去
        </el-button>
      </template>
      <el-button size="small" type="danger" plain :disabled="!picked.size" :loading="bulkBusy" @click="bulk('delete')">
        删除
      </el-button>
      <el-button size="small" link @click="stopSelect">退出多选</el-button>
    </div>

    <div v-loading="loading" class="grid">
      <el-empty v-if="!loading && !rows.length" description="还没有 API">
        <el-button type="primary" @click="openCreate">新建第一个 API</el-button>
      </el-empty>
      <el-card
        v-for="r in shown"
        :key="r.id"
        class="card"
        :class="{ on: selecting && picked.has(r.id) }"
        shadow="hover"
        @click="onCard(r)"
      >
        <div class="card-top">
          <el-checkbox v-if="selecting" :model-value="picked.has(r.id)" @click.stop @change="toggle(r)" />
          <span class="name">{{ r.name }}</span>
          <el-tag size="small" :type="r.status === 'active' ? 'success' : 'info'">
            {{ r.status === 'active' ? '接收中' : '已暂停' }}
          </el-tag>
        </div>
        <div class="desc">{{ r.description || '（没有描述）' }}</div>
        <div class="nums">
          <div><b>{{ r.record_count }}</b><span>总条数</span></div>
          <div><b>{{ r.today_count }}</b><span>今天</span></div>
          <div class="last"><b>{{ fmt(r.last_received_at) }}</b><span>最后收到</span></div>
        </div>
        <div class="foot">
          <el-tag size="small" effect="plain">{{ r.template_name }}</el-tag>
          <span v-if="isAdmin" class="owner">{{ r.owner_name }}</span>
        </div>
      </el-card>
    </div>
  </div>

  <el-dialog v-model="dlg" title="新建 API" width="520px">
      <el-form label-width="80px" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="form.name" maxlength="64" show-word-limit placeholder="如：第3课 网页答题回收" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="3" maxlength="2000"
                    placeholder="用在哪节课、哪个网页，方便以后找" />
        </el-form-item>
        <el-form-item label="用途">
          <el-radio-group v-model="form.template" class="tpl">
            <el-radio v-for="(label, k) in templates" :key="k" :value="k">
              {{ label }}<span class="tip">{{ TEMPLATE_TIPS[k] }}</span>
            </el-radio>
          </el-radio-group>
          <div class="hint">用途只决定默认的图表和示例代码，不限制能收什么数据，以后也能改。</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dlg = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="create">建好</el-button>
      </template>
    </el-dialog>
</template>

<style scoped>
.page { max-width: 1280px; margin: 0 auto; }
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
.head h2 { margin: 0 0 6px; }
.sub { margin: 0; color: var(--el-text-color-secondary); font-size: 13px; max-width: 720px; line-height: 1.6; }
.tools { display: flex; gap: 8px; flex-wrap: wrap; }
.grid { margin-top: 16px; display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; min-height: 120px; }
.grid .el-empty { grid-column: 1 / -1; }
.card { cursor: pointer; }
.card.on { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.card-top .name { flex: 1; min-width: 0; }
.bulkbar { margin-top: 12px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 12px;
  border: 1px solid var(--el-border-color-lighter); border-radius: 8px; background: var(--el-fill-color-light); }
.picked { font-size: 13px; color: var(--el-text-color-secondary); margin-right: 4px; }
.card-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.name { font-weight: 600; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.desc { margin: 6px 0 12px; color: var(--el-text-color-secondary); font-size: 13px; height: 38px; overflow: hidden;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.nums { display: flex; gap: 18px; }
.nums div { display: flex; flex-direction: column; }
.nums b { font-size: 18px; }
.nums .last b { font-size: 13px; font-weight: 500; line-height: 27px; }
.nums span { font-size: 12px; color: var(--el-text-color-secondary); }
.foot { margin-top: 10px; display: flex; justify-content: space-between; align-items: center; }
.owner { font-size: 12px; color: var(--el-text-color-secondary); }
.tpl { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.tip { margin-left: 8px; font-size: 12px; color: var(--el-text-color-secondary); }
.hint { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 4px; line-height: 1.5; }

.da2 > .v2-bar { padding: 0 0 8px; }
.da2 > .v2-batch { margin: 0 0 14px; }
.da2-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-gap: 16px; min-height: 120px; }
@media (min-width: 1700px) { .da2-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 1000px) { .da2-grid { grid-template-columns: minmax(0, 1fr); } }
.da2-c { padding: 20px; margin: 0; display: flex; flex-direction: column; }
.da2-c.sel { cursor: pointer; }
.da2-c.on { border-color: var(--el-color-primary); box-shadow: 0 0 0 3px var(--el-color-primary-light-8); }
.da2-c .top { display: flex; align-items: center; }
.da2-c .pk { margin-right: 10px; }
.da2-c .ic { flex: none; width: 42px; height: 42px; border-radius: 10px; display: flex; align-items: center;
  justify-content: center; background: var(--el-color-primary-light-9); color: var(--el-color-primary); }
.da2-c .tt { flex: 1; min-width: 0; margin: 0 12px; }
.da2-c .nm { display: block; font-size: 18px; font-weight: 700; color: var(--el-text-color-primary); cursor: pointer;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.da2-c .nm:hover { color: var(--el-color-primary); }
.da2-c .by { margin-top: 2px; font-size: 14px; color: var(--el-text-color-secondary); white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; }
.da2-c .desc { margin: 14px 0; min-height: 44px; font-size: 15px; line-height: 22px; color: var(--el-text-color-regular);
  overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.da2-c .nums { display: flex; padding: 12px 0; border-radius: 10px; background: #f6f7f9; }
.da2-c .nums > div { flex: 1; min-width: 0; text-align: center; white-space: nowrap; }
.da2-c .nums > div + div { border-left: 1px solid #e6e8ec; }
.da2-c .nums b { display: block; font-size: 22px; line-height: 30px; }
.da2-c .nums .t b { font-size: 16px; }
.da2-c .nums span { font-size: 13px; color: var(--el-text-color-secondary); }
.da2-c .url { display: flex; align-items: center; margin-top: 14px; border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px; overflow: hidden; }
.da2-c .url code { flex: 1; min-width: 0; padding: 0 12px; height: 38px; line-height: 38px; font-size: 14px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.da2-c .url a { flex: none; padding: 0 16px; line-height: 38px; border-left: 1px solid var(--el-border-color-lighter);
  color: var(--el-color-primary); cursor: pointer; }
.da2-c .ft { display: flex; align-items: center; margin-top: 14px; }
.da2-c .ft .grow { flex: 1; }
.da2-c .ft .el-button + .el-button { margin-left: 10px; }
.da2-c .more { display: inline-flex; padding: 4px; color: var(--el-text-color-secondary); cursor: pointer; }
.da2-new { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 300px;
  border: 2px dashed var(--el-border-color); border-radius: 12px; color: var(--el-text-color-secondary); cursor: pointer; }
.da2-new:hover { border-color: var(--el-color-primary-light-5); color: var(--el-color-primary); }
.da2-new .pl { font-size: 34px; line-height: 1; }
.da2-new b { margin: 10px 0 6px; font-size: 18px; color: var(--el-text-color-primary); }
</style>
