<script setup>
/**
 * 学生首页：个人基本信息 + 改密码 + 几个学习数字。
 *
 * 学号和姓名是学校给的身份，这里只读不改 —— 学生改了姓名，
 * 老师那边的成绩单就对不上人了。要改找老师。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { api } from '../../api'
import { currentStudent } from '../../auth'
import { isV2 } from '../../uiLayout'
import { useV2Head } from '../../v2/store'
import V2Kpi from '../../v2/V2Kpi.vue'
import V2Tip from '../../v2/V2Tip.vue'
import V2Icon from '../../v2/V2Icon.vue'

const me = currentStudent
const home = ref(null)
const loading = ref(false)

const pwd = reactive({ old_password: '', new_password: '', confirm: '' })
const saving = ref(false)

// ---------- v2（2.35.0）：问候语、待考列表 ----------
const router = useRouter()
useV2Head(() => ({ hide: true }))
const exams = ref([])
const todo = computed(() => exams.value.filter(e => !e.submitted))
const live = computed(() => todo.value.filter(e => e.state !== 'pending').length)
const pwdCard = ref(null)
const p2 = n => String(n).padStart(2, '0')
function when(t) {
  if (!t) return ''
  const d = new Date(String(t).replace(' ', 'T'))
  if (isNaN(d)) return ''
  const now = new Date()
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return '今天 ' + hm
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}
function examMeta(e) {
  const a = []
  if (e.duration) a.push(`${e.duration} 分钟`)
  a.push(`${e.total} 题`)
  if (e.state === 'pending' && e.open_at) a.push(`${when(e.open_at)} 开考`)
  else if (e.close_at) a.push(`${when(e.close_at)} 截止`)
  return a.join(' · ')
}
function goPwd() {
  pwdCard.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

onMounted(async () => {
  loading.value = true
  try {
    home.value = await api.studentHome()
    if (isV2.value) exams.value = await api.studentExams()
  } finally {
    loading.value = false
  }
})

async function changePassword() {
  if (!pwd.old_password || !pwd.new_password) return ElMessage.warning('原密码和新密码都要填')
  // 只有前端知道"两次输入是否一致"，其余规则交给后端，它的提示更具体
  if (pwd.new_password !== pwd.confirm) return ElMessage.warning('两次输入的新密码不一致')

  saving.value = true
  try {
    await api.studentChangePassword({
      old_password: pwd.old_password,
      new_password: pwd.new_password
    })
    pwd.old_password = pwd.new_password = pwd.confirm = ''
    ElMessage.success('密码已修改，下次登录用新密码')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <!-- ============ v2（2.35.0）============ -->
  <div v-if="isV2" v-loading="loading" class="sh2">
    <div class="v2-ph">
      <div class="v2-ph-l">
        <h1>你好，{{ me?.name || '同学' }}</h1>
        <p v-if="live">现在有 <b class="hl">{{ live }}</b> 场考试正在进行，别错过。</p>
        <p v-else>{{ me?.student_class || '' }}　学号 {{ me?.student_no || '—' }}</p>
      </div>
    </div>
    <V2Tip v-if="home?.pwd_initial" tone="warn" link="去修改 ›" @link="goPwd">
      你还在用初始密码 123456，为了账号安全请尽快修改。
    </V2Tip>
    <div class="v2-kpis">
      <V2Kpi label="已完成考试" :value="home?.exam_done ?? 0" :unit="`/ ${home?.exam_total ?? 0} 场`" />
      <V2Kpi
        label="平均分"
        :value="home?.exam_avg_score ?? '—'"
        :unit="home?.exam_avg_score != null ? '分' : ''"
        sub="已出分的考试折成百分制"
      />
      <V2Kpi label="最快打字速度" :value="home?.typing_best_speed ?? 0" unit="字/分" :sub="`共练习 ${home?.typing_count ?? 0} 次`" />
      <V2Kpi label="打字正确率" :value="home?.typing_avg_accuracy ?? 0" unit="%" />
    </div>

    <div class="v2-card">
      <div class="v2-card-h">
        <h3>我的考试</h3>
        <a class="r v2-link" @click="router.push('/exam')">全部考试 ›</a>
      </div>
      <el-empty v-if="!todo.length" description="现在没有要考的考试" :image-size="70" />
      <div v-for="e in todo.slice(0, 5)" :key="e.id" class="sh2-ex">
        <span class="ic"><V2Icon name="exam" :size="22" /></span>
        <div class="tt">
          <b :title="e.title">{{ e.title }}</b>
          <span>{{ examMeta(e) }}</span>
        </div>
        <span class="v2-st" :class="e.state === 'pending' ? 'orange' : 'blue'">{{ e.state === 'pending' ? '未开考' : '进行中' }}</span>
        <el-button type="primary" class="go" :disabled="e.state === 'pending'" @click="router.push(`/exam/${e.id}`)">进入考试</el-button>
      </div>
    </div>

    <div ref="pwdCard" class="v2-card">
      <div class="v2-card-h"><h3>修改密码</h3><span class="sub">初始密码是 123456，第一次登录后请尽快改掉</span></div>
      <div class="v2-card-b">
        <div class="form">
          <label class="field">
            <span>原密码</span>
            <el-input v-model="pwd.old_password" type="password" show-password placeholder="当前使用的密码" />
          </label>
          <label class="field">
            <span>新密码</span>
            <el-input v-model="pwd.new_password" type="password" show-password placeholder="至少 6 位，别用学号" />
          </label>
          <label class="field">
            <span>确认新密码</span>
            <el-input v-model="pwd.confirm" type="password" show-password placeholder="再输一次" @keyup.enter="changePassword" />
          </label>
        </div>
        <el-button type="primary" :loading="saving" @click="changePassword">修改密码</el-button>
        <p class="note">学号和姓名由学校统一分配，如有错误请找任课老师修改。</p>
      </div>
    </div>
  </div>

  <div v-else class="page" v-loading="loading">
    <!-- 个人信息 -->
    <section class="card hero">
      <div class="avatar">{{ (me?.name || '?').slice(0, 1) }}</div>
      <div class="who">
        <h2>{{ me?.name || '—' }}</h2>
        <div class="meta">
          <span class="pill">学号 {{ me?.student_no || '—' }}</span>
          <span class="pill">{{ me?.student_class || '未分班' }}</span>
        </div>
        <p class="note">学号和姓名由学校统一分配，如有错误请找任课老师修改。</p>
      </div>
    </section>

    <!-- 学习概况 -->
    <section class="stats">
      <div class="stat">
        <span class="n">{{ home?.exam_done ?? 0 }} <i>/ {{ home?.exam_total ?? 0 }}</i></span>
        <span class="l">已完成考试</span>
      </div>
      <div class="stat">
        <span class="n">{{ home?.typing_count ?? 0 }}</span>
        <span class="l">打字练习次数</span>
      </div>
      <div class="stat">
        <span class="n">{{ home?.typing_best_speed ?? 0 }} <i>字/分</i></span>
        <span class="l">最快打字速度</span>
      </div>
      <div class="stat">
        <span class="n">{{ home?.typing_avg_accuracy ?? 0 }}<i>%</i></span>
        <span class="l">平均正确率</span>
      </div>
    </section>

    <!-- 改密码 -->
    <section class="card">
      <h3>修改密码</h3>
      <p class="hint">
        初始密码是 123456，大家都知道，<b>第一次登录后请尽快改掉</b>。
      </p>
      <div class="form">
        <label class="field">
          <span>原密码</span>
          <el-input v-model="pwd.old_password" type="password" show-password placeholder="当前使用的密码" />
        </label>
        <label class="field">
          <span>新密码</span>
          <el-input v-model="pwd.new_password" type="password" show-password placeholder="至少 6 位，别用学号" />
        </label>
        <label class="field">
          <span>确认新密码</span>
          <el-input
            v-model="pwd.confirm"
            type="password"
            show-password
            placeholder="再输一次"
            @keyup.enter="changePassword"
          />
        </label>
      </div>
      <el-button type="primary" :loading="saving" @click="changePassword">修改密码</el-button>
    </section>
  </div>
</template>

<style scoped>
.sh2 .hl { color: var(--el-color-primary); }
.sh2 .v2-card { margin-bottom: 16px; }
.sh2-ex { display: flex; align-items: center; padding: 16px 20px; border-top: 1px solid var(--el-border-color-lighter); }
.sh2-ex .ic { flex: none; width: 44px; height: 44px; border-radius: 10px; display: flex; align-items: center;
  justify-content: center; background: var(--el-color-primary-light-9); color: var(--el-color-primary); }
.sh2-ex .tt { flex: 1; min-width: 0; margin: 0 16px; display: flex; flex-direction: column; }
.sh2-ex .tt b { font-size: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sh2-ex .tt span { margin-top: 2px; font-size: 14px; color: var(--el-text-color-secondary); white-space: nowrap; }
.sh2-ex .go { margin-left: 18px; min-width: 120px; height: 40px; font-size: 16px; }
.sh2 .form { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-gap: 14px; margin-bottom: 16px; }
@media (max-width: 760px) { .sh2 .form { grid-template-columns: minmax(0, 1fr); } }
.sh2 .note { margin: 14px 0 0; font-size: 13px; color: var(--el-text-color-secondary); }

.page {
  max-width: 860px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.card {
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  padding: 20px 22px;
}

.hero {
  display: flex;
  align-items: center;
  gap: 20px;
}
.avatar {
  width: 62px;
  height: 62px;
  flex: none;
  border-radius: 18px;
  background: linear-gradient(135deg, #5b7cfa, #3f5bd8);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 26px;
  font-weight: 600;
}
.who h2 {
  margin: 0 0 8px;
  font-size: 19px;
  font-weight: 650;
}
.meta {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.pill {
  font-size: 12.5px;
  padding: 3px 11px;
  border-radius: 12px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-regular);
}
.note {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
}
.stat {
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.stat .n {
  font-size: 24px;
  font-weight: 650;
  font-family: ui-monospace, Consolas, monospace;
  color: var(--el-color-primary);
}
.stat .n i {
  font-style: normal;
  font-size: 13px;
  font-weight: 400;
  color: var(--el-text-color-secondary);
}
.stat .l {
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}

h3 {
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 600;
}
.hint {
  margin: 0 0 16px;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--el-text-color-secondary);
}
.form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 14px;
  margin-bottom: 16px;
}
.field > span {
  display: block;
  font-size: 13px;
  color: var(--el-text-color-regular);
  margin-bottom: 6px;
}
</style>
