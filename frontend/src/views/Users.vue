<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api } from '../api'
import { currentUser, setUser } from '../auth'
import CloudAdmin from '../components/CloudAdmin.vue'
import Profile from './Profile.vue'
import { fmtBytes, usedPct } from '../cloud'
import { isV2 } from '../uiLayout'
import V2Act from '../v2/V2Act.vue'
import V2Icon from '../v2/V2Icon.vue'
import V2Tip from '../v2/V2Tip.vue'
import V2Chips from '../v2/V2Chips.vue'

const users = ref([])
const classes = ref([])
const loading = ref(false)

const dialog = ref(false)
const pwdDialog = ref(false)
const resetDialog = ref(false)

const form = reactive({ username: '', password: '', name: '', role: 'teacher' })
const pwd = reactive({ old_password: '', new_password: '' })
const reset = reactive({ id: null, who: '', password: '' })

// v2（2.36.1）：老师也能进这页，只看上方自己的账号资料；下面的全部账号只给管理员
const isAdmin = computed(() => currentUser.value?.role === 'admin')

async function load() {
  if (!isAdmin.value) return
  loading.value = true
  try {
    users.value = await api.listUsers()
    classes.value = await api.classes({ include_inactive: true })
  } finally {
    loading.value = false
  }
}
onMounted(load)

// ---------- 个人云盘（2.25.0） ----------
const cloud = ref(null)
async function loadCloud() {
  if (!isAdmin.value) return
  try {
    cloud.value = await api.cloudAdmin()
  } catch {
    cloud.value = null
  }
}
onMounted(loadCloud)

const cloudAcc = row => cloud.value?.accounts?.[row.id] || null
const quotaDlg = ref(false)
const quota = reactive({ row: null, gb: 0, saving: false })
const quotaLeftGb = computed(() => {
  const c = cloud.value
  if (!c) return 0
  const mine = cloudAcc(quota.row || {})?.quota_bytes || 0
  return Math.max(0, Math.floor(((c.total_bytes - c.allocated_bytes + mine) / 1024 ** 3) * 10) / 10)
})

function openQuota(row) {
  const acc = cloudAcc(row)
  quota.row = row
  quota.gb = acc?.allocated ? Math.round((acc.quota_bytes / 1024 ** 3) * 10) / 10 : 5
  quotaDlg.value = true
}

async function saveQuota() {
  quota.saving = true
  try {
    await api.cloudSetQuota(quota.row.id, quota.gb || 0)
    quotaDlg.value = false
    await loadCloud()
    ElMessage.success(quota.gb > 0 ? '空间已分配' : '已收回空间（文件还在服务器上）')
  } finally {
    quota.saving = false
  }
}

/** 随机口令：去掉了 0/O/1/l/I 这些容易看错的字符，念给老师抄不会错 */
function randomPassword(n = 12) {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const buf = new Uint32Array(n)
  crypto.getRandomValues(buf)
  return Array.from(buf, x => chars[x % chars.length]).join('')
}

// ---------- 新增 ----------
function openCreate() {
  Object.assign(form, { username: '', password: randomPassword(), name: '', role: 'teacher' })
  dialog.value = true
}

async function create() {
  // 具体规则（长度、可用字符、不能纯数字）由后端判，报错会直接显示出来，
  // 前端不再抄一份，免得两边规则对不上
  await api.createUser({ ...form })
  dialog.value = false
  await load()
  await ElMessageBox.alert(
    `账号：${form.username}\n密码：${form.password}`,
    '创建成功，请把这两行发给老师',
    { confirmButtonText: '我记下了' }
  )
}

// ---------- 重置密码 ----------
function openReset(row) {
  Object.assign(reset, { id: row.id, who: row.name || row.username, password: randomPassword() })
  resetDialog.value = true
}

async function doReset() {
  await api.updateUser(reset.id, { password: reset.password })
  resetDialog.value = false
  await ElMessageBox.alert(
    `${reset.who} 的新密码：${reset.password}`,
    '已重置，请把新密码发给本人',
    { confirmButtonText: '我记下了' }
  )
}

// ---------- 改资料 ----------
async function rename(row) {
  const { value } = await ElMessageBox.prompt('姓名', '修改姓名', {
    inputValue: row.name,
    inputValidator: v => (v && v.trim() ? true : '不能为空')
  })
  await api.updateUser(row.id, { name: value.trim() })
  await load()
  ElMessage.success('已修改')
}

async function setRole(row, role) {
  await api.updateUser(row.id, { role })
  await load()
  // 改的是自己就同步顶栏，否则「账号」菜单会和实际权限对不上
  if (row.id === currentUser.value?.id) setUser(await api.me())
  ElMessage.success(role === 'admin' ? '已设为管理员' : '已改为普通教师')
}

async function toggleActive(row) {
  if (row.is_active) {
    await ElMessageBox.confirm(
      `停用后「${row.name || row.username}」将无法登录，确定吗？`,
      '提示',
      { type: 'warning' }
    )
    await api.disableUser(row.id)
    ElMessage.success('已停用')
  } else {
    await api.updateUser(row.id, { is_active: true })
    ElMessage.success('已重新启用')
  }
  await load()
}

// ---------- 改自己的密码 ----------
async function changePassword() {
  await api.changePassword({ ...pwd })
  pwdDialog.value = false
  Object.assign(pwd, { old_password: '', new_password: '' })
  ElMessage.success('密码已修改')
}

// ---------- 权限与班级 ----------
async function toggleDelete(row) {
  const to = !row.can_delete
  if (to) {
    await ElMessageBox.confirm(
      `开通后「${row.name || row.username}」就能删除题库里的题目、练习文本、` +
        '更新日志和打字成绩了。\n这些是全校共用的内容，删掉所有人都受影响。\n\n确定开通吗？',
      '开通删除权',
      { type: 'warning', confirmButtonText: '确定开通' }
    )
  }
  await api.updateUser(row.id, { can_delete: to })
  await load()
  ElMessage.success(to ? '已开通删除权' : '已收回删除权')
}

const classDlg = ref(false)
const classTarget = ref(null)
const pickedClasses = ref([])

function openClasses(row) {
  classTarget.value = row
  pickedClasses.value = [...(row.class_ids || [])]
  classDlg.value = true
}

async function saveClasses() {
  await api.updateUser(classTarget.value.id, { class_ids: pickedClasses.value })
  classDlg.value = false
  await load()
  ElMessage.success('班级已更新')
}

/** 按年级分组，一屏看清 */
const classGroups = computed(() => {
  const map = new Map()
  for (const c of classes.value) {
    if (!map.has(c.grade)) map.set(c.grade, [])
    map.get(c.grade).push(c)
  }
  return [...map.entries()].map(([grade, list]) => ({ grade, list }))
})

/** 这个班已经归别人了吗 */
function takenBy(c) {
  if (!c.owner_id || c.owner_id === classTarget.value?.id) return ''
  return c.owner_name || '其他老师'
}

// ---------- v2（2.35.0）：筛选与行内菜单 ----------
const v2kw = ref('')
const v2role = ref('')
const v2st = ref('all')
const v2chips = computed(() => [
  { key: 'all', label: '全部', count: users.value.length },
  { key: 'on', label: '正常', count: users.value.filter(u => u.is_active).length },
  { key: 'off', label: '已停用', count: users.value.filter(u => !u.is_active).length }
])
const v2rows = computed(() => {
  const k = v2kw.value.trim().toLowerCase()
  return users.value.filter(
    u =>
      (!k || (u.username || '').toLowerCase().includes(k) || (u.name || '').toLowerCase().includes(k)) &&
      (!v2role.value || u.role === v2role.value) &&
      (v2st.value === 'all' || (v2st.value === 'on') === !!u.is_active)
  )
})
const avc = u => 'c' + ((String(u.name || u.username || '?').charCodeAt(0) || 0) % 6)
function rowCmd(cmd, row) {
  if (cmd === 'admin') return setRole(row, 'admin')
  if (cmd === 'teacher') return setRole(row, 'teacher')
  if (cmd === 'active') return toggleActive(row)
  if (cmd === 'quota') return openQuota(row)
  if (cmd === 'delete') {
    picked.value = [row]
    return bulk('delete')
  }
}

// ---------- 多选与批量操作 ----------
const picked = ref([])

/** 自己那一行不给勾 —— 停用或删掉自己会把自己锁在门外 */
function selectable(row) {
  return row.id !== currentUser.value?.id
}

const pickedNames = computed(() =>
  picked.value.map(u => u.name || u.username).join('、')
)

async function bulk(action) {
  const ids = picked.value.map(u => u.id)
  if (!ids.length) return ElMessage.warning('先勾选账号')

  if (action === 'delete') {
    // 删除不可恢复，所以不用「确定吗」那种一点就过的框，
    // 要求手工敲「删除」两个字，把误点挡在外面。
    const admins = picked.value.filter(u => u.role === 'admin').length
    await ElMessageBox.prompt(
      `即将永久删除 ${ids.length} 个账号：${pickedNames.value}\n` +
        (admins ? `其中有 ${admins} 个管理员账号。\n` : '') +
        '\n他们建过的题目、试卷、考试和成绩都会保留，只是不再记录「是谁建的」。\n' +
        '删除无法撤销。只是想让人登不上的话，用「批量停用」，随时能再启用。\n\n' +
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
  } else if (action === 'disable') {
    await ElMessageBox.confirm(
      `停用 ${ids.length} 个账号：${pickedNames.value}？\n停用后他们登不上，但数据都在，随时可以再启用。`,
      '批量停用',
      { type: 'warning' }
    )
  }

  const res = await api.bulkUsers(ids, action)
  picked.value = []
  await load()
  const verb = { delete: '删除', disable: '停用', enable: '启用' }[action]
  ElMessage.success(`已${verb} ${res.affected} 个账号`)
}
</script>

<template>
  <!-- ============ v2（2.35.0）============ -->
  <template v-if="isV2">
    <!-- 2.36.1：原「我的账号」放在上方 -->
    <Profile embedded />
    <template v-if="isAdmin">
    <V2Act>
      <el-button type="primary" @click="openCreate"><V2Icon name="plus" :size="15" />新增账号</el-button>
    </V2Act>
    <h2 class="u2-sec">全部账号</h2>
    <V2Tip>
      系统没有邮箱，老师忘记密码只能由管理员重置；重置后的新密码只显示一次，请当场发给本人。带的班决定老师能给谁发考试，删除权控制能否删除全校共用的题库、练习文本和更新日志，默认关闭。
    </V2Tip>
    <div class="v2-card">
      <div class="v2-bar">
        <el-input v-model="v2kw" placeholder="搜用户名或姓名" clearable style="width: 220px">
          <template #prefix><V2Icon name="search" :size="16" /></template>
        </el-input>
        <el-select v-model="v2role" placeholder="全部角色" clearable style="width: 130px">
          <el-option label="管理员" value="admin" />
          <el-option label="教师" value="teacher" />
        </el-select>
        <V2Chips v-model="v2st" :items="v2chips" />
        <span class="grow" />
        <span class="cnt">共<b>{{ v2rows.length }}</b>个账号</span>
      </div>
      <div v-if="picked.length" class="v2-batch">
        <b>已选 {{ picked.length }} 个</b>
        <span class="u2-names" :title="pickedNames">{{ pickedNames }}</span>
        <span class="grow" />
        <el-button size="small" @click="bulk('enable')">批量启用</el-button>
        <el-button size="small" @click="bulk('disable')">批量停用</el-button>
        <el-button size="small" type="danger" @click="bulk('delete')">批量删除</el-button>
        <a @click="picked = []">取消</a>
      </div>
      <el-table :data="v2rows" v-loading="loading" row-key="id" @selection-change="picked = $event">
        <el-table-column type="selection" width="46" :selectable="selectable" />
        <el-table-column label="姓名" min-width="170">
          <template #default="{ row }">
            <div class="v2-who-cell">
              <span class="v2-av" :class="avc(row)">{{ (row.name || row.username || '?').slice(0, 1) }}</span>
              <div class="u2-nm">
                <b>{{ row.name || row.username }}</b>
                <small>{{ row.username }}</small>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="带的班" min-width="170">
          <template #default="{ row }">
            <div class="u2-clsw">
              <span v-if="row.class_names?.length" class="u2-cls" :title="row.class_names.join('、')">{{ row.class_names.join('、') }}</span>
              <a class="v2-link u2-edit" @click="openClasses(row)">{{ row.class_names?.length ? '改' : '分配' }}</a>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="删除权" width="96">
          <template #default="{ row }">
            <span v-if="row.role === 'admin'" class="v2-st red">全部</span>
            <el-switch v-else :model-value="row.can_delete" @change="toggleDelete(row)" />
          </template>
        </el-table-column>
        <el-table-column label="联系方式" width="130" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.contact">{{ row.contact }}</span>
            <span v-else class="blank">未填</span>
          </template>
        </el-table-column>
        <el-table-column v-if="cloud?.enabled" label="个人云盘" width="160">
          <template #default="{ row }">
            <template v-if="cloudAcc(row)?.allocated">
              <el-progress
                :percentage="usedPct(cloudAcc(row).used_bytes, cloudAcc(row).quota_bytes)"
                :stroke-width="6"
                :show-text="false"
                :status="cloudAcc(row).over_quota ? 'exception' : ''"
              />
              <div class="cloudnum">{{ fmtBytes(cloudAcc(row).used_bytes) }} / {{ fmtBytes(cloudAcc(row).quota_bytes) }}</div>
            </template>
            <a v-else class="v2-link" @click="openQuota(row)">分配空间</a>
          </template>
        </el-table-column>
        <el-table-column label="角色" width="96">
          <template #default="{ row }">
            <span class="v2-st" :class="row.role === 'admin' ? 'red' : 'blue'">{{ row.role === 'admin' ? '管理员' : '教师' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="96">
          <template #default="{ row }">
            <span class="v2-dot" :class="{ off: !row.is_active }">{{ row.is_active ? '正常' : '已停用' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="120">
          <template #default="{ row }">
            <span :title="String(row.created_at).replace('T', ' ').slice(0, 19)">{{ String(row.created_at).slice(0, 10) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="200" fixed="right">
          <template #default="{ row }">
            <span class="v2-ops">
              <a @click="openReset(row)">重置密码</a>
              <a @click="rename(row)">改姓名</a>
              <el-dropdown trigger="click" @command="c => rowCmd(c, row)">
                <a class="more"><V2Icon name="more" :size="18" /></a>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="row.role !== 'admin'" command="admin">设为管理员</el-dropdown-item>
                    <el-dropdown-item v-else-if="row.id !== currentUser?.id" command="teacher">降为教师</el-dropdown-item>
                    <el-dropdown-item v-if="cloud?.enabled" command="quota">
                      {{ cloudAcc(row)?.allocated ? '调整云盘空间' : '分配云盘空间' }}
                    </el-dropdown-item>
                    <el-dropdown-item v-if="row.id !== currentUser?.id" command="active">
                      {{ row.is_active ? '停用' : '启用' }}
                    </el-dropdown-item>
                    <el-dropdown-item v-if="row.id !== currentUser?.id" command="delete" divided class="danger-item">
                      删除
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </span>
          </template>
        </el-table-column>
      </el-table>
    </div>
    <CloudAdmin :data="cloud" class="u2-cloud" @changed="loadCloud" />
    </template>
  </template>

  <template v-else>
  <CloudAdmin :data="cloud" @changed="loadCloud" />

  <el-card shadow="never">
    <template #header>
      <div class="head">
        <span>教师账号</span>
        <div>
          <el-button size="small" @click="pwdDialog = true">修改我的密码</el-button>
          <el-button size="small" type="primary" @click="openCreate">新增账号</el-button>
        </div>
      </div>
    </template>

    <el-alert type="info" :closable="false" class="hint">
      系统里没有邮箱，老师忘记密码<b>只能由管理员重置</b>。重置后新密码只显示一次，请当场发给本人。<br />
      <b>带的班</b>决定这位老师能给谁发考试；<b>删除权</b>控制他能不能删题库、练习文本、更新日志这些全校共用的内容，默认关着。
    </el-alert>

    <!-- 勾选后浮出来的操作条，没勾就不占地方 -->
    <div v-if="picked.length" class="bulkbar">
      <span class="cnt">已选 <b>{{ picked.length }}</b> 个账号</span>
      <span class="names">{{ pickedNames }}</span>
      <span class="grow" />
      <el-button size="small" @click="bulk('enable')">批量启用</el-button>
      <el-button size="small" type="warning" @click="bulk('disable')">批量停用</el-button>
      <el-button size="small" type="danger" @click="bulk('delete')">批量删除</el-button>
      <el-button size="small" link @click="picked = []">取消选择</el-button>
    </div>

    <el-table
      :data="users"
      v-loading="loading"
      border
      size="small"
      @selection-change="picked = $event"
    >
      <el-table-column type="selection" width="42" :selectable="selectable" />
      <el-table-column label="序号" width="60" align="center">
        <!-- 显示的是第几行，不是数据库主键：删掉谁之后编号自动接上，不留空档 -->
        <template #default="{ $index }">{{ $index + 1 }}</template>
      </el-table-column>
      <el-table-column prop="username" label="用户名" width="130" show-overflow-tooltip />
      <el-table-column prop="name" label="姓名" width="130" show-overflow-tooltip />
      <el-table-column label="带的班" min-width="170">
        <template #default="{ row }">
          <span v-if="row.class_names?.length" class="clslist">
            <el-tag v-for="n in row.class_names" :key="n" size="small" effect="plain">{{ n }}</el-tag>
          </span>
          <span v-else class="blank">未分配</span>
          <el-button link size="small" type="primary" class="editcls" @click="openClasses(row)">
            分配
          </el-button>
        </template>
      </el-table-column>
      <el-table-column label="删除权" width="88" align="center">
        <template #default="{ row }">
          <!-- 管理员天然有全部权限，这个开关对他没意义 -->
          <el-tag v-if="row.role === 'admin'" size="small" type="danger" effect="plain">全部</el-tag>
          <el-switch v-else :model-value="row.can_delete" @change="toggleDelete(row)" />
        </template>
      </el-table-column>
      <el-table-column prop="contact" label="联系方式" width="120" show-overflow-tooltip>
        <template #default="{ row }">
          <span v-if="row.contact">{{ row.contact }}</span>
          <span v-else class="blank">未填</span>
        </template>
      </el-table-column>
      <el-table-column v-if="cloud?.enabled" label="个人云盘" width="150">
        <template #default="{ row }">
          <template v-if="cloudAcc(row)?.allocated">
            <el-progress
              :percentage="usedPct(cloudAcc(row).used_bytes, cloudAcc(row).quota_bytes)"
              :stroke-width="6"
              :show-text="false"
              :status="cloudAcc(row).over_quota ? 'exception' : ''"
            />
            <div class="cloudnum">
              {{ fmtBytes(cloudAcc(row).used_bytes) }} / {{ fmtBytes(cloudAcc(row).quota_bytes) }}
              <el-button link size="small" type="primary" @click="openQuota(row)">调整</el-button>
            </div>
          </template>
          <template v-else>
            <span class="blank">未分配</span>
            <el-button link size="small" type="primary" class="editcls" @click="openQuota(row)">分配</el-button>
          </template>
        </template>
      </el-table-column>
      <el-table-column label="角色" width="96">
        <template #default="{ row }">
          <el-tag :type="row.role === 'admin' ? 'danger' : 'info'" size="small">
            {{ row.role === 'admin' ? '管理员' : '教师' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="80">
        <template #default="{ row }">
          <span :class="row.is_active ? 'on' : 'off'">{{ row.is_active ? '正常' : '已停用' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="150">
        <template #default="{ row }">{{ String(row.created_at).replace('T', ' ').slice(0, 19) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="230" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openReset(row)">重置密码</el-button>
          <el-button link type="primary" @click="rename(row)">改姓名</el-button>
          <el-button
            v-if="row.role !== 'admin'"
            link
            type="warning"
            @click="setRole(row, 'admin')"
          >设为管理员</el-button>
          <el-button
            v-else-if="row.id !== currentUser?.id"
            link
            type="warning"
            @click="setRole(row, 'teacher')"
          >降为教师</el-button>
          <el-button
            v-if="row.id !== currentUser?.id"
            link
            :type="row.is_active ? 'danger' : 'success'"
            @click="toggleActive(row)"
          >{{ row.is_active ? '停用' : '启用' }}</el-button>
        </template>
      </el-table-column>
    </el-table>
  </el-card>
  </template>

  <!-- 个人云盘：分配空间 -->
  <el-dialog v-model="quotaDlg" title="分配个人云盘空间" width="440px">
    <el-form label-width="90px">
      <el-form-item label="老师">{{ quota.row?.name || quota.row?.username }}（{{ quota.row?.username }}）</el-form-item>
      <el-form-item label="空间">
        <el-input-number v-model="quota.gb" :min="0" :max="quotaLeftGb" :step="1" :precision="1" controls-position="right" />
        <span class="gbunit">GB</span>
      </el-form-item>
    </el-form>
    <p class="cloudtip">
      最多还能给 <b>{{ quotaLeftGb }} GB</b>（云盘总容量 {{ fmtBytes(cloud?.total_bytes || 0) }}，
      已分出 {{ fmtBytes(cloud?.allocated_bytes || 0) }}）。<br />
      填 0 是收回空间：这位老师就打不开云盘了，但文件留在服务器上，以后再分配还在。<br />
      云盘登录名和教学平台一样，密码默认也一样（老师可以在「我的账号」里单独设一个）。
    </p>
    <template #footer>
      <el-button @click="quotaDlg = false">取消</el-button>
      <el-button type="primary" :loading="quota.saving" @click="saveQuota">保存</el-button>
    </template>
  </el-dialog>

  <!-- 新增 -->
  <el-dialog v-model="dialog" title="新增账号" width="460px">
    <el-form label-width="80px">
      <el-form-item label="用户名"><el-input v-model="form.username" placeholder="登录用，建议用拼音或工号" /></el-form-item>
      <el-form-item label="姓名"><el-input v-model="form.name" placeholder="留空则同用户名" /></el-form-item>
      <el-form-item label="初始密码">
        <el-input v-model="form.password">
          <template #append>
            <el-button @click="form.password = randomPassword()">换一个</el-button>
          </template>
        </el-input>
      </el-form-item>
      <el-form-item label="角色">
        <el-select v-model="form.role" style="width: 140px">
          <el-option label="教师" value="teacher" />
          <el-option label="管理员" value="admin" />
        </el-select>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="dialog = false">取消</el-button>
      <el-button type="primary" @click="create">创建</el-button>
    </template>
  </el-dialog>

  <!-- 重置密码 -->
  <el-dialog v-model="resetDialog" title="重置密码" width="440px">
    <p class="who-line">给「{{ reset.who }}」设置新密码：</p>
    <el-input v-model="reset.password">
      <template #append>
        <el-button @click="reset.password = randomPassword()">换一个</el-button>
      </template>
    </el-input>
    <p class="tip">确定后新密码只显示一次，请当场记下发给本人。</p>
    <template #footer>
      <el-button @click="resetDialog = false">取消</el-button>
      <el-button type="primary" @click="doReset">确定重置</el-button>
    </template>
  </el-dialog>

  <!-- 改自己的密码 -->
  <el-dialog v-model="pwdDialog" title="修改我的密码" width="400px">
    <el-form label-width="80px">
      <el-form-item label="原密码"><el-input v-model="pwd.old_password" type="password" show-password /></el-form-item>
      <el-form-item label="新密码"><el-input v-model="pwd.new_password" type="password" show-password /></el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="pwdDialog = false">取消</el-button>
      <el-button type="primary" @click="changePassword">保存</el-button>
    </template>
  </el-dialog>

  <!-- 给老师分班 -->
  <el-dialog
    v-model="classDlg"
    :title="`分配班级 · ${classTarget?.name || classTarget?.username || ''}`"
    width="560px"
  >
    <p class="dlg-tip">
      勾中的班归这位老师，<b>他只能给这些班发考试</b>。一个班同时只能有一位老师，
      勾一个已经归别人的班，会从对方那里转过来。
    </p>

    <el-empty v-if="!classes.length" description="还没有班级，先去「班级」页面建一批" :image-size="70" />

    <el-checkbox-group v-else v-model="pickedClasses" class="clsgroup">
      <div v-for="g in classGroups" :key="g.grade" class="grp">
        <div class="gname">{{ g.grade }}</div>
        <div class="gitems">
          <el-checkbox v-for="c in g.list" :key="c.id" :value="c.id" class="cbox">
            {{ c.name }}
            <i v-if="takenBy(c)" class="taken">（{{ takenBy(c) }}）</i>
          </el-checkbox>
        </div>
      </div>
    </el-checkbox-group>

    <template #footer>
      <el-button @click="classDlg = false">取消</el-button>
      <el-button type="primary" @click="saveClasses">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.u2-sec {
  margin: 28px 0 14px;
  font-size: 20px;
  font-weight: 700;
}
.u2-nm { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.u2-nm b { font-size: 16px; }
.u2-nm small { font-size: 13px; color: var(--el-text-color-secondary); }
.u2-clsw { display: flex; align-items: center; min-width: 0; }
.u2-cls { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.u2-edit { flex: none; margin-left: 8px; }
.u2-names { max-width: 360px; overflow: hidden; text-overflow: ellipsis; color: #aab4c8; }
.u2-cloud { margin-top: 16px; }

.cloudnum {
  font-size: 12px;
  margin-top: 2px;
  white-space: nowrap;
}
.gbunit {
  margin-left: 8px;
}
.cloudtip {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.8;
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
.on {
  color: var(--el-color-success);
}
.off {
  color: var(--el-color-danger);
}
.who-line {
  margin: 0 0 10px;
}
.tip {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  margin: 10px 0 0;
}
.clslist {
  display: inline-flex;
  gap: 4px;
  flex-wrap: wrap;
}
.editcls {
  margin-left: 6px;
}
.dlg-tip {
  margin: 0 0 14px;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--el-text-color-secondary);
}
.clsgroup {
  display: block;
  max-height: 360px;
  overflow-y: auto;
}
.grp {
  margin-bottom: 14px;
}
.gname {
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 6px;
}
.gitems {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 16px;
}
.cbox {
  min-width: 118px;
  margin-right: 0;
}
.taken {
  font-style: normal;
  font-size: 11px;
  color: var(--el-color-warning);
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
  max-width: 380px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bulkbar .grow {
  flex: 1;
}

.blank {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}
</style>
