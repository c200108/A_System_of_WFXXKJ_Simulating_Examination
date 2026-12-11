<script setup>
/** 我能参加的考试。列表由后端按班级筛过，这里只管展示。 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { api } from '../../api'
import { isV2 } from '../../uiLayout'
import V2Icon from '../../v2/V2Icon.vue'

const router = useRouter()
const rows = ref([])
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    rows.value = await api.studentExams()
  } finally {
    loading.value = false
  }
}
onMounted(load)

const todo = computed(() => rows.value.filter(e => !e.submitted))
const done = computed(() => rows.value.filter(e => e.submitted))

function open(e) {
  if (e.submitted && !e.allow_retake) {
    return ElMessage.info('这场考试你已经交过卷了，如需重考请找老师')
  }
  router.push(`/exam/${e.id}`)
}

const fmt = t => (t ? String(t).replace('T', ' ').slice(0, 16) : '')

// ---------- v2（2.35.0）：标签页 + 卡片 + 截止倒计时 ----------
const tab = ref('all')
const shown = computed(() => (tab.value === 'todo' ? todo.value : tab.value === 'done' ? done.value : [...todo.value, ...done.value]))
const now = ref(Date.now())
const timer = setInterval(() => (now.value = Date.now()), 1000)
onUnmounted(() => clearInterval(timer))
const p2 = n => String(n).padStart(2, '0')
const ts = t => (t ? new Date(String(t).replace(' ', 'T')).getTime() : NaN)
function when(t) {
  const d = new Date(ts(t))
  if (isNaN(d)) return ''
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`
  return d.toDateString() === new Date().toDateString() ? '今天 ' + hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}
function left(e) {
  const ms = ts(e.close_at) - now.value
  if (!(ms > 0)) return ''
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 3600)}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}`
}
function badge(e) {
  if (e.submitted) return ['已交卷', 'green']
  if (e.state === 'pending') return ['未开考', 'gray']
  return e.close_at ? ['进行中', 'blue'] : ['待作答', 'orange']
}
function corner(e) {
  if (e.submitted) return e.submitted_at ? `${when(e.submitted_at)} 交卷` : ''
  if (e.state === 'pending' && e.open_at) return `${when(e.open_at)} 开考`
  if (e.close_at) return `${when(e.close_at)} 截止`
  return e.created_at ? `${when(e.created_at)} 发布` : ''
}
</script>

<template>
  <!-- ============ v2（2.35.0）============ -->
  <div v-if="isV2" v-loading="loading" class="se2">
    <div class="v2-tabs">
      <button type="button" class="v2-tab" :class="{ on: tab === 'all' }" @click="tab = 'all'">全部<span class="bd2">{{ rows.length }}</span></button>
      <button type="button" class="v2-tab" :class="{ on: tab === 'todo' }" @click="tab = 'todo'">待完成<span class="bd2">{{ todo.length }}</span></button>
      <button type="button" class="v2-tab" :class="{ on: tab === 'done' }" @click="tab = 'done'">已完成<span class="bd2">{{ done.length }}</span></button>
    </div>
    <el-empty
      v-if="!shown.length && !loading"
      :description="rows.length ? '这一栏没有考试' : '现在没有可以参加的考试，老师发布后会出现在这里'"
      :image-size="90"
    />
    <div class="se2-grid">
      <article v-for="e in shown" :key="e.id" class="v2-card se2-c">
        <div class="hd">
          <span class="v2-st" :class="badge(e)[1]">{{ badge(e)[0] }}</span>
          <span class="when">{{ corner(e) }}</span>
        </div>
        <h3 :title="e.title">{{ e.title }}</h3>
        <div class="meta">
          <span v-if="e.duration"><V2Icon name="clock" :size="17" />{{ e.duration }} 分钟</span>
          <span><V2Icon name="file" :size="17" />{{ e.total }} 题</span>
          <span v-if="e.owner_name"><V2Icon name="user" :size="17" />{{ e.owner_name }}</span>
        </div>
        <div class="ft">
          <template v-if="e.submitted">
            <span v-if="e.score !== null && e.score !== undefined" class="sc">
              <b>{{ e.score }}</b><i>{{ e.full_score ? ` / ${e.full_score} 分` : ' 分' }}</i>
              <em v-if="e.rank">当前第 {{ e.rank }} 名 / 共 {{ e.rank_total }} 人</em>
              <em v-else-if="e.class_rank">班内第 {{ e.class_rank }} / {{ e.class_count }}</em>
            </span>
            <span v-else class="lf">成绩由老师统一公布</span>
          </template>
          <span v-else-if="e.state === 'pending'" class="lf">到点后才能进入</span>
          <span v-else-if="left(e)" class="lf">还剩 <b class="cd">{{ left(e) }}</b></span>
          <span v-else class="lf">{{ e.early_submit ? '可提前交卷' : '' }}</span>
          <span class="grow" />
          <el-button v-if="e.submitted && e.allow_retake" @click="open(e)">再考一次</el-button>
          <el-button v-else-if="!e.submitted && e.state === 'pending'" disabled>未开考</el-button>
          <el-button v-else-if="!e.submitted" :type="e.close_at ? 'primary' : ''" @click="open(e)">
            {{ e.close_at ? '进入考试' : '开始作答' }}
          </el-button>
        </div>
        <p v-if="e.submitted && e.pending_count" class="wait">有 {{ e.pending_count }} 道题等老师批阅，批完分数会更新。</p>
      </article>
    </div>
  </div>

  <div v-else class="page" v-loading="loading">
    <el-empty
      v-if="!rows.length && !loading"
      description="现在没有可以参加的考试，老师发布后会出现在这里"
      :image-size="90"
    />

    <template v-else>
      <section v-if="todo.length">
        <h3 class="sect">待完成<span class="cnt">{{ todo.length }}</span></h3>
        <div class="grid">
          <article v-for="e in todo" :key="e.id" class="card todo" @click="open(e)">
            <div class="tag">待作答</div>
            <h4>{{ e.title }}</h4>
            <div class="meta">
              <span>共 {{ e.total }} 题</span>
              <span v-if="e.created_at">发布于 {{ fmt(e.created_at) }}</span>
            </div>
            <el-button type="primary" size="small" class="go">开始答题</el-button>
          </article>
        </div>
      </section>

      <section v-if="done.length">
        <h3 class="sect">已完成<span class="cnt">{{ done.length }}</span></h3>
        <div class="grid">
          <article v-for="e in done" :key="e.id" class="card">
            <div class="tag ok">已交卷</div>
            <h4>{{ e.title }}</h4>
            <div class="meta">
              <span>共 {{ e.total }} 题</span>
              <span v-if="e.submitted_at">{{ fmt(e.submitted_at) }} 交卷</span>
            </div>
            <div class="foot">
              <span v-if="e.score !== null && e.score !== undefined" class="score">
                {{ e.score }}<i v-if="e.full_score">/{{ e.full_score }} 分</i><i v-else>分</i>
                <i v-if="e.rank" class="rk">　当前第 {{ e.rank }} 名 / 共 {{ e.rank_total }} 人</i>
              </span>
              <span v-else class="pending">成绩由老师统一公布</span>
              <el-button v-if="e.allow_retake" size="small" @click.stop="open(e)">再考一次</el-button>
            </div>
            <!-- 有题等老师批（判不了的操作题、答错了空的填空题）：分数是当前得分，批完自动更新 -->
            <p v-if="e.pending_count" class="wait-note">
              有 {{ e.pending_count }} 道题等老师批阅，批完分数会更新。
            </p>
          </article>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.se2-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-gap: 16px; }
@media (max-width: 900px) { .se2-grid { grid-template-columns: minmax(0, 1fr); } }
.se2-c { margin: 0; padding: 22px 24px; }
.se2-c .hd { display: flex; justify-content: space-between; align-items: center; }
.se2-c .when { font-size: 14px; color: var(--el-text-color-secondary); white-space: nowrap; }
.se2-c h3 { margin: 14px 0 10px; font-size: 21px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.se2-c .meta { display: flex; flex-direction: row; flex-wrap: wrap; padding-bottom: 16px; border-bottom: 1px solid var(--el-border-color-lighter);
  font-size: 15px; color: var(--el-text-color-secondary); }
.se2-c .meta span { display: inline-flex; align-items: center; margin-right: 24px; white-space: nowrap; }
.se2-c .meta .v2-icon, .se2-c .meta svg { margin-right: 6px; }
.se2-c .ft { display: flex; align-items: center; margin-top: 16px; min-height: 40px; }
.se2-c .ft .grow { flex: 1; }
.se2-c .ft .el-button { min-width: 116px; height: 40px; font-size: 16px; }
.se2-c .lf { font-size: 14px; color: var(--el-text-color-secondary); }
.se2-c .cd { color: #e6a23c; font-family: Inter, var(--el-font-family); }
.se2-c .sc b { font-size: 26px; color: var(--el-color-primary); }
.se2-c .sc i { font-style: normal; font-size: 14px; color: var(--el-text-color-secondary); }
.se2-c .sc em { margin-left: 12px; font-style: normal; font-size: 13px; color: var(--el-text-color-secondary); }
.se2-c .wait { margin: 10px 0 0; font-size: 13px; color: #d48806; }

.page {
  max-width: 980px;
  display: flex;
  flex-direction: column;
  gap: 26px;
}
.sect {
  font-size: 15px;
  font-weight: 600;
  margin: 0 0 12px;
}
.cnt {
  margin-left: 8px;
  font-size: 12px;
  font-family: ui-monospace, Consolas, monospace;
  color: var(--el-text-color-secondary);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(258px, 1fr));
  gap: 14px;
}
.card {
  position: relative;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card.todo {
  cursor: pointer;
  border-color: var(--el-color-primary-light-7);
  transition: box-shadow 0.16s, transform 0.16s;
}
.card.todo:hover {
  box-shadow: 0 6px 20px rgba(64, 100, 220, 0.14);
  transform: translateY(-2px);
}
.tag {
  align-self: flex-start;
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 10px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 600;
}
.tag.wait {
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
}
.wait-note {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-color-warning);
}
.tag.ok {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
}
h4 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 600;
  line-height: 1.5;
}
.meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.go {
  align-self: flex-start;
  margin-top: 2px;
}
.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 2px;
}
.score {
  font-size: 24px;
  font-weight: 650;
  font-family: ui-monospace, Consolas, monospace;
  color: var(--el-color-success);
}
.score i {
  font-style: normal;
  font-size: 12px;
  font-weight: 400;
  margin-left: 2px;
  color: var(--el-text-color-secondary);
}
.pending {
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
</style>
