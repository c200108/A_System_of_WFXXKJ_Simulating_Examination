<script setup>
/**
 * 我的账号：看账号信息、改个人资料、改密码，以及数据回收站。
 * 部署时建的系统管理员还多一块「数据备份与系统更新」（components/SystemMaintenance.vue）。
 *
 * 能改的只有姓名、任教年级班级、联系方式三项 —— 用户名、角色、启停
 * 都得管理员来，接口那边也是这么限的，不是光靠这里不显示。
 */
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { api } from '../api'
import { currentUser, setUser } from '../auth'
import CloudCard from '../components/CloudCard.vue'
import RecycleBin from '../components/RecycleBin.vue'
import SystemMaintenance from '../components/SystemMaintenance.vue'
import ThemePicker from '../components/ThemePicker.vue'
import TypingGamesSwitch from '../components/TypingGamesSwitch.vue'
import { isV2 } from '../uiLayout'
import V2Icon from '../v2/V2Icon.vue'
import { useV2Head } from '../v2/store'

const props = defineProps({
  // v2（2.36.1）：嵌在「账号」页上方时为 true，页头由「账号」页管
  embedded: { type: Boolean, default: false }
})

const route = useRoute()
const router = useRouter()
const binCard = ref()

// v2：单独打开时页头换成名片，自己画
if (!props.embedded) useV2Head(() => ({ hide: true }))
const logs = ref([])
async function loadLogs() {
  try {
    logs.value = await api.myLogins()
  } catch {
    logs.value = []
  }
}
function fmt(t) {
  return t ? String(t).replace('T', ' ').slice(5, 16) : ''
}

const loading = ref(false)
const savingProfile = ref(false)
const savingPwd = ref(false)

const profile = reactive({ name: '', grade_class: '', contact: '' })
const pwd = reactive({ old_password: '', new_password: '', confirm: '' })

const user = currentUser

const roleLabel = computed(() => (user.value?.role === 'admin' ? '系统管理员' : '教师'))
const joined = computed(() =>
  user.value?.created_at ? String(user.value.created_at).replace('T', ' ').slice(0, 10) : '—'
)
const initial = computed(() => (user.value?.name || user.value?.username || '?').slice(0, 1))

function fill(u) {
  profile.name = u?.name || ''
  profile.grade_class = u?.grade_class || ''
  profile.contact = u?.contact || ''
}

onMounted(async () => {
  loading.value = true
  try {
    const u = await api.me() // 以服务端为准，localStorage 里可能是旧的
    setUser(u)
    fill(u)
  } finally {
    loading.value = false
  }
  if (isV2.value) {
    loadLogs()
    if (props.embedded) return
    // v2 回收站只在「系统设置」：老地址 ?panel=recycle 转过去
    if (route.query.panel === 'recycle') return router.replace({ path: '/js/settings', query: { panel: 'recycle' } })
  }
  // 从右上角「数据回收站」点进来的，直接滚到回收站
  if (route.query.panel === 'recycle') {
    await nextTick()
    binCard.value?.$el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
})

async function saveProfile() {
  savingProfile.value = true
  try {
    const u = await api.updateMe({ ...profile })
    setUser(u) // 顶栏的名字要立刻跟着变
    fill(u)
    ElMessage.success('资料已保存')
  } finally {
    savingProfile.value = false
  }
}

async function savePassword() {
  // 只留前端才知道的那条（两次输入是否一致）。长度、纯数字之类交给后端判，
  // 它的报错更具体，也不会和后端规则脱节。
  if (!pwd.old_password || !pwd.new_password) return ElMessage.warning('原密码和新密码都要填')
  if (pwd.new_password !== pwd.confirm) return ElMessage.warning('两次输入的新密码不一致')

  savingPwd.value = true
  try {
    await api.changePassword({
      old_password: pwd.old_password,
      new_password: pwd.new_password
    })
    pwd.old_password = pwd.new_password = pwd.confirm = ''
    ElMessage.success('密码已修改，下次登录请用新密码')
  } finally {
    savingPwd.value = false
  }
}
</script>

<template>
  <!-- v2：名片 + 资料/密码并排 + 登录记录 + 系统设置入口 + 回收站 -->
  <div v-if="isV2" v-loading="loading" class="pf2">
    <div class="nc">
      <div class="av">{{ initial }}</div>
      <div class="who">
        <h1>{{ user?.name || user?.username }}<span class="v2-st" :class="user?.role === 'admin' ? 'red' : 'blue'">{{ roleLabel }}</span></h1>
        <p>
          登录名 <b>{{ user?.username }}</b> · 启用于 {{ joined }} ·
          {{ user?.role === 'admin' ? '看得到全校所有老师的考试与成绩' : '只看得到自己发布的考试和成绩' }}
        </p>
      </div>
    </div>

    <div class="v2-row">
      <div class="v2-card">
        <div class="v2-card-h"><h3>个人资料</h3><span class="sub">登录名和角色不能自己改</span></div>
        <div class="v2-card-b">
          <el-form label-width="112px" label-position="left">
            <el-form-item label="姓名">
              <el-input v-model="profile.name" maxlength="64" placeholder="显示在顶栏和反馈回复的署名上" />
            </el-form-item>
            <el-form-item label="任教年级班级">
              <el-input v-model="profile.grade_class" maxlength="128" placeholder="如 七年级 1-4 班、八(2)(3)班" />
            </el-form-item>
            <el-form-item label="联系方式">
              <el-input v-model="profile.contact" maxlength="64" placeholder="手机号或办公室电话，选填" />
            </el-form-item>
            <el-button type="primary" :loading="savingProfile" @click="saveProfile">保存资料</el-button>
          </el-form>
        </div>
      </div>
      <div class="v2-card">
        <div class="v2-card-h"><h3>修改密码</h3><span class="sub">改完当前登录不会掉线</span></div>
        <div class="v2-card-b">
          <el-form label-width="112px" label-position="left">
            <el-form-item label="原密码">
              <el-input v-model="pwd.old_password" type="password" show-password autocomplete="current-password" />
            </el-form-item>
            <el-form-item label="新密码">
              <el-input v-model="pwd.new_password" type="password" show-password autocomplete="new-password" placeholder="至少 6 位" />
            </el-form-item>
            <el-form-item label="确认新密码">
              <el-input v-model="pwd.confirm" type="password" show-password autocomplete="new-password" @keyup.enter="savePassword" />
            </el-form-item>
            <el-button type="primary" :loading="savingPwd" @click="savePassword">修改密码</el-button>
          </el-form>
        </div>
      </div>
    </div>

    <div class="v2-card">
      <div class="v2-card-h"><h3>登录记录</h3><span class="sub">最近 10 次</span></div>
      <div class="v2-card-b">
        <el-table :data="logs" empty-text="还没有登录记录">
          <el-table-column label="时间" min-width="160"><template #default="{ row }">{{ fmt(row.at) }}</template></el-table-column>
          <el-table-column label="IP" prop="ip" min-width="180" />
          <el-table-column label="设备" prop="device" min-width="200" />
          <el-table-column label="结果" min-width="100">
            <template #default="{ row }">
              <span class="v2-dot" :class="{ bad: !row.ok }">{{ row.ok ? '成功' : '密码错误' }}</span>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <CloudCard />

    <div class="v2-card setbar">
      <V2Icon name="set" :size="20" />
      <span>{{ user?.is_root ? '界面与字体、数据备份、系统更新、学生端设置和数据回收站在「系统设置」里。' : '界面版本和数据回收站在「系统设置」里。' }}</span>
      <el-button @click="$router.push('/js/settings')">打开系统设置</el-button>
    </div>
  </div>

  <div v-else class="page pf-page" v-loading="loading">
    <!-- 账号信息 -->
    <el-card shadow="never" class="idcard">
      <div class="idrow">
        <div class="avatar">{{ initial }}</div>
        <div class="who">
          <div class="nm">
            {{ user?.name || user?.username }}
            <el-tag :type="user?.role === 'admin' ? 'danger' : 'primary'" size="small" effect="light">
              {{ roleLabel }}
            </el-tag>
          </div>
          <div class="sub">
            登录名 <b>{{ user?.username }}</b>
            <span class="dot">·</span>
            启用于 {{ joined }}
          </div>
        </div>
      </div>
      <el-alert v-if="user?.role !== 'admin'" type="info" :closable="false" class="scope-tip">
        你只看得到<b>自己发布的考试</b>和上面的成绩，别的老师同样看不到你的。
        需要跨账号查看请找系统管理员。
      </el-alert>
      <el-alert v-else type="warning" :closable="false" class="scope-tip">
        你是系统管理员：看得到<b>全校所有老师</b>的考试与成绩，也只有你能下架和删除反馈评论。
      </el-alert>
    </el-card>

    <div class="cols">
      <!-- 个人资料 -->
      <el-card shadow="never">
        <template #header><span class="ch">个人资料</span></template>
        <el-form label-position="top">
          <el-form-item label="姓名">
            <el-input v-model="profile.name" maxlength="64" placeholder="显示在顶栏和反馈回复的署名上" />
          </el-form-item>
          <el-form-item label="任教年级班级">
            <el-input
              v-model="profile.grade_class"
              maxlength="128"
              placeholder="如 七年级 1-4 班、八(2)(3)班"
            />
          </el-form-item>
          <el-form-item label="联系方式">
            <el-input v-model="profile.contact" maxlength="64" placeholder="手机号或办公室电话，选填" />
          </el-form-item>
          <el-button type="primary" :loading="savingProfile" @click="saveProfile">保存资料</el-button>
        </el-form>
        <p class="note">
          登录名和角色不能自己改。忘了密码也只能由管理员重置 —— 系统里没存邮箱，找不回来。
        </p>
      </el-card>

      <!-- 修改密码 -->
      <el-card shadow="never">
        <template #header><span class="ch">修改密码</span></template>
        <el-form label-position="top">
          <el-form-item label="原密码">
            <el-input v-model="pwd.old_password" type="password" show-password autocomplete="current-password" />
          </el-form-item>
          <el-form-item label="新密码">
            <el-input
              v-model="pwd.new_password"
              type="password"
              show-password
              autocomplete="new-password"
              placeholder="至少 6 位"
            />
          </el-form-item>
          <el-form-item label="确认新密码">
            <el-input
              v-model="pwd.confirm"
              type="password"
              show-password
              autocomplete="new-password"
              @keyup.enter="savePassword"
            />
          </el-form-item>
          <el-button type="primary" :loading="savingPwd" @click="savePassword">修改密码</el-button>
        </el-form>
        <p class="note">改完当前登录不会掉线，但下次登录要用新密码。</p>
      </el-card>
    </div>

    <!-- 个人云盘（2.25.0）：服务器没启用云盘时整块不显示 -->
    <CloudCard />

    <!-- 只有部署时建的系统管理员看得到：动整台服务器的事 -->
    <el-card v-if="user?.is_root" shadow="never" class="bincard">
      <template #header><span class="ch">🛠 数据备份与系统更新</span></template>
      <ThemePicker />
      <SystemMaintenance />
    </el-card>

    <!-- 趣味打字游戏总开关（2.37.3）：管理员都能改，机房版也靠这个显示 -->
    <el-card v-if="user?.role === 'admin'" shadow="never" class="bincard">
      <template #header><span class="ch">🎮 趣味打字游戏</span></template>
      <TypingGamesSwitch />
    </el-card>

    <el-card ref="binCard" shadow="never" class="bincard">
      <template #header><span class="ch">🗑 数据回收站</span></template>
      <RecycleBin />
    </el-card>
  </div>
</template>

<style scoped>
.nc {
  display: flex;
  align-items: center;
  margin: 4px 0 20px;
}
.nc .av {
  flex: none;
  width: 64px;
  height: 64px;
  margin-right: 18px;
  border-radius: 16px;
  background: linear-gradient(135deg, #5b7cfa, #3a62f0);
  color: #fff;
  font-size: 30px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nc h1 {
  margin: 0;
  font-size: 28px;
  white-space: nowrap;
}
.nc h1 .v2-st {
  margin-left: 14px;
  vertical-align: 5px;
}
.nc p {
  margin: 6px 0 0;
  font-size: 15.5px;
  color: var(--el-text-color-secondary);
}
.nc p b {
  font-family: ui-monospace, Consolas, monospace;
  color: var(--el-text-color-regular);
}
.pf2 .v2-row > .v2-card {
  display: block;
}
.v2-dot.bad {
  color: #e05252;
}
.pf2 :deep(.cloudcard) {
  margin: 0 0 16px;
  border-radius: 12px;
  border-color: var(--el-border-color-light);
}
.pf2 :deep(.cloudcard > .el-card__header) {
  padding: 0 20px;
  min-height: 56px;
  display: flex;
  align-items: center;
}
.pf2 :deep(.cloudcard > .el-card__header > .head) {
  flex: 1;
}
.pf2 :deep(.cloudcard .ch) {
  font-size: 18px;
  font-weight: 700;
}
.pf2 :deep(.cloudcard > .el-card__body) {
  padding: 18px 20px;
}
.setbar {
  display: flex;
  align-items: center;
  padding: 16px 20px;
  font-size: 15.5px;
}
.setbar span {
  flex: 1;
  margin: 0 12px;
}
.page {
  max-width: 1000px;
  margin: 0 auto;
  padding: 4px 4px 60px;
}
.idcard {
  margin-bottom: 16px;
}
.idrow {
  display: flex;
  align-items: center;
  gap: 16px;
}
.avatar {
  width: 54px;
  height: 54px;
  flex: none;
  border-radius: 15px;
  background: linear-gradient(135deg, #5b7cfa, #4f6ef7);
  color: #fff;
  font-size: 24px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nm {
  font-size: 19px;
  font-weight: 650;
  display: flex;
  align-items: center;
  gap: 10px;
}
.sub {
  margin-top: 5px;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
.sub b {
  font-family: ui-monospace, Consolas, monospace;
  font-weight: 600;
}
.dot {
  margin: 0 7px;
}
.scope-tip {
  margin-top: 16px;
}

.cols {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
@media (max-width: 780px) {
  .cols {
    grid-template-columns: 1fr;
  }
}
.ch {
  font-weight: 600;
}
.bincard {
  margin-top: 16px;
}
.note {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}
</style>
