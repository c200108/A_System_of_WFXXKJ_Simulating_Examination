<script setup>
/**
 * 工作台（2.35.0，v2 新增）：问候语、四个指标、机房使用表（2.37.5）、最近考试、待办、近 7 天交卷。
 * 数据全部来自 /api/v2/dashboard，只读汇总，口径和考试、学生页一致。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../api'
import { currentUser } from '../auth'
import LabSchedules from '../components/LabSchedules.vue'
import V2Act from '../v2/V2Act.vue'
import V2Icon from '../v2/V2Icon.vue'
import V2Kpi from '../v2/V2Kpi.vue'
import { useV2Head } from '../v2/store'

const router = useRouter()
const d = ref(null)
const loading = ref(true)

const WEEK = ['日', '一', '二', '三', '四', '五', '六']
function hello(h) {
  if (h < 5) return '夜深了'
  if (h < 11) return '早上好'
  if (h < 13) return '中午好'
  if (h < 18) return '下午好'
  return '晚上好'
}

useV2Head(() => {
  const now = d.value ? new Date(d.value.now) : new Date()
  const name = currentUser.value?.name || currentUser.value?.username || ''
  const date = `${now.getMonth() + 1} 月 ${now.getDate()} 日 星期${WEEK[now.getDay()]}`
  const run = d.value ? (d.value.running ? `今天有 ${d.value.running} 场考试正在进行` : '今天没有进行中的考试') : ''
  return { title: `${hello(now.getHours())}，${name}`, desc: run ? `${date} · ${run}` : date }
})

async function load() {
  loading.value = true
  try {
    d.value = await api.v2Dashboard()
  } finally {
    loading.value = false
  }
}
onMounted(load)

const STATE = {
  open: ['进行中', 'blue'],
  pending: ['未开始', ''],
  ended: ['已截止', 'orange'],
  closed: ['已关闭', '']
}

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}
/** 今天的显示「今天 08:30」，其余「12-09 08:30」 */
function when(t) {
  if (!t) return '—'
  const x = new Date(t)
  const now = d.value ? new Date(d.value.now) : new Date()
  const hm = `${pad(x.getHours())}:${pad(x.getMinutes())}`
  return x.toDateString() === now.toDateString() ? `今天 ${hm}` : `${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${hm}`
}

const todayTone = computed(() => {
  const c = d.value?.today_change
  return c === null || c === undefined ? '' : c >= 0 ? 'up' : 'down'
})
const todaySub = computed(() => {
  const c = d.value?.today_change
  if (c === null || c === undefined) return `昨天 ${d.value?.yesterday_subs ?? 0} 份`
  return `${c >= 0 ? '↑' : '↓'} ${Math.abs(c)}% 较昨天`
})
const rateTone = computed(() => {
  const c = d.value?.week_rate_diff
  return c === null || c === undefined ? '' : c >= 0 ? 'up' : 'down'
})
const rateSub = computed(() => {
  const c = d.value?.week_rate_diff
  if (c === null || c === undefined) return '上周暂无交卷'
  return `${c >= 0 ? '↑' : '↓'} ${Math.abs(c)} 较上周`
})

const maxDay = computed(() => Math.max(1, ...(d.value?.days || []).map(x => x.count)))

const TAG = { exam: 'blue', grade: 'purple', account: 'orange', feedback: 'red' }

function go(link) {
  router.push(link)
}
</script>

<template>
  <div v-loading="loading" class="dash">
    <V2Act>
      <el-button @click="go('/js/paper')"><V2Icon name="paper" :size="16" />组一套卷</el-button>
      <el-button type="primary" @click="go('/js/exams?publish=1')"><V2Icon name="plus" :size="16" />发布考试</el-button>
    </V2Act>

    <template v-if="d">
      <div class="v2-kpis">
        <V2Kpi label="进行中的考试" :value="d.running" unit="场" :sub="d.pending ? `另有 ${d.pending} 场未开始` : `共 ${d.running} 场开放`" />
        <V2Kpi label="今日交卷" :value="d.today_subs" unit="份" :sub="todaySub" :tone="todayTone" />
        <V2Kpi label="本周平均得分率" :value="d.week_rate ?? '—'" :unit="d.week_rate === null ? '' : '%'" :sub="rateSub" :tone="rateTone" />
        <V2Kpi label="题库题目" :value="d.questions" unit="道" :sub="`本周新增 ${d.questions_week} 道`" />
      </div>

      <LabSchedules />

      <div class="v2-card">
        <div class="v2-card-h">
          <h3>最近考试</h3>
          <span class="sub">按发布时间</span>
          <div class="r"><a class="v2-more" @click="go('/js/exams')">全部考试 ›</a></div>
        </div>
        <el-table :data="d.recent" empty-text="还没有考试">
          <el-table-column label="考试" min-width="220">
            <template #default="{ row }"><b class="ttl">{{ row.title }}</b></template>
          </el-table-column>
          <el-table-column label="参加班级" min-width="170" show-overflow-tooltip>
            <template #default="{ row }">{{ row.classes || '全部班级' }}</template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <span class="v2-st" :class="STATE[row.state]?.[1]">{{ STATE[row.state]?.[0] || row.state }}</span>
            </template>
          </el-table-column>
          <el-table-column label="交卷" width="96">
            <template #default="{ row }">{{ row.people }} 人</template>
          </el-table-column>
          <el-table-column label="平均分" width="90" align="right">
            <template #default="{ row }">{{ row.avg ?? '—' }}</template>
          </el-table-column>
          <el-table-column label="开考" width="140">
            <template #default="{ row }"><span class="muted">{{ when(row.open_at || row.created_at) }}</span></template>
          </el-table-column>
          <el-table-column label="操作" width="120">
            <template #default="{ row }">
              <span class="v2-ops">
                <a @click="go(`/js/exams?scores=${row.id}`)">成绩</a>
                <a :class="{ dis: !row.count }" @click="row.count && go(`/js/scores?exam=${row.id}`)">分析</a>
              </span>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <div class="v2-row">
        <div class="v2-card">
          <div class="v2-card-h">
            <h3>待办</h3>
            <div class="r"><span v-if="d.todos.length" class="v2-st red">{{ d.todos.length }}</span></div>
          </div>
          <div class="todo">
            <p v-if="!d.todos.length" class="empty">没有待办事项</p>
            <div v-for="(t, i) in d.todos" :key="i" class="td">
              <span class="v2-st" :class="TAG[t.kind]">{{ t.tag }}</span>
              <span class="tx">{{ t.text }}</span>
              <a class="v2-link" @click="go(t.link)">{{ t.action }}</a>
            </div>
          </div>
        </div>
        <div class="v2-card">
          <div class="v2-card-h">
            <h3>近 7 天交卷</h3>
            <div class="r"><span class="muted">共 {{ d.days_total }} 份</span></div>
          </div>
          <div class="bars">
            <div v-for="x in d.days" :key="x.date" class="bar" :class="{ today: x.today }">
              <div class="col">
                <i>{{ x.count }}</i>
                <span :style="{ height: Math.max(3, (x.count / maxDay) * 120) + 'px' }" />
              </div>
              <em>{{ x.today ? '今天' : x.date }}</em>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dash {
  min-height: 300px;
}
.ttl {
  font-weight: 600;
}
.muted {
  color: var(--el-text-color-secondary);
}
.todo {
  padding: 6px 20px 12px;
  min-height: 190px;
}
.todo .empty {
  margin: 60px 0;
  text-align: center;
  color: var(--el-text-color-secondary);
}
.td {
  display: flex;
  align-items: center;
  padding: 12px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  white-space: nowrap;
}
.td:last-child {
  border-bottom: none;
}
.td .tx {
  flex: 1;
  min-width: 0;
  margin: 0 12px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bars {
  display: flex;
  align-items: stretch;
  height: 200px;
  padding: 16px 24px 12px;
}
.bar {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.bar .col {
  height: 150px;
  width: 100%;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  align-items: center;
}
.bar .col i {
  font-style: normal;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 4px;
}
.bar .col span {
  display: block;
  width: 44%;
  max-width: 34px;
  border-radius: 4px 4px 0 0;
  background: var(--el-color-primary-light-7);
}
.bar.today .col span {
  background: var(--el-color-primary);
}
.bar em {
  margin-top: 8px;
  font-style: normal;
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
}
</style>
