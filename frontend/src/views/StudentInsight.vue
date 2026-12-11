<script setup>
/**
 * 学生学情（2.16.0）：学生名单「学情」一列点进来。
 *
 * 一页四块：概况、考试（每场成绩、全体名次、班内名次、得分率走势）、打字（各模块、速度走势）、
 * 第三方教学网页（API 收到的这个学生的数据、自评与同伴评价）。
 * API 数据只算你自己建的 API（管理员看全部），各老师的 API 数据不互通。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api'
import EChart from '../components/EChart.vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { isV2 } from '../uiLayout'
import V2Icon from '../v2/V2Icon.vue'
import V2Kpi from '../v2/V2Kpi.vue'
import { useV2Head } from '../v2/store'

const route = useRoute()
const router = useRouter()
const data = ref(null)
const loading = ref(false)
const tab = ref('exams')
const detail = ref(null)

async function loadData() {
  loading.value = true
  try {
    data.value = await api.studentInsight(route.params.id)
  } finally {
    loading.value = false
  }
}
onMounted(loadData)

// ---------------------------------------------------------------- v2（2.35.0）：名片页头 + 操作
useV2Head(() => ({ hide: true }))
const AV = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5']
const avClass = computed(() => AV[[...String(stu.value.name || '')].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 6])
const lastLogin = computed(() => (stu.value.last_login_at ? `最近登录 ${fmt(stu.value.last_login_at).slice(5)}` : '从未登录'))
const rateDiff = computed(() => {
  const a = ex.value.avg_rate
  const b = ex.value.class_avg_rate
  return a != null && b != null ? Math.round((a - b) * 10) / 10 : null
})
async function resetPwd() {
  await ElMessageBox.confirm(`把「${stu.value.name}」的密码重置成初始密码 123456？`, '重置密码', { type: 'warning' })
  await api.studentUpdate(stu.value.id, { password: '123456' })
  ElMessage.success('密码已重置成 123456')
}
const editDlg = ref(false)
const ef = reactive({ name: '', gender: '', class_role: '', struggling: false })
function openEditInfo() {
  Object.assign(ef, { name: stu.value.name, gender: stu.value.gender || '', class_role: stu.value.class_role || '', struggling: !!stu.value.struggling })
  editDlg.value = true
}
async function saveInfo() {
  await api.studentUpdate(stu.value.id, { ...ef })
  editDlg.value = false
  ElMessage.success('已保存')
  await loadData()
}
/** 导出学情：考试和打字记录各一段，CSV（Excel 直接打开） */
function exportCsv() {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`
  const lines = [[`${stu.value.name} 学情`, stu.value.student_no, stu.value.student_class].map(q).join(','), '']
  lines.push(['考试', '交卷时间', '成绩', '满分', '得分率%', '全体名次', '班内名次', '全体平均', '班级平均'].map(q).join(','))
  ex.value.items.forEach(r =>
    lines.push([r.title, fmt(r.submitted_at), r.score, r.full, r.rate, `${r.rank}/${r.takers}`, `${r.class_rank}/${r.class_takers}`, r.avg, r.class_avg].map(q).join(','))
  )
  lines.push('', ['打字时间', '模块', '难度', '速度', '正确率%', '用时秒', '星级'].map(q).join(','))
  ty.value.recent.forEach(r => lines.push([fmt(r.at), r.module, r.difficulty, r.speed, r.accuracy, r.duration, r.stars].map(q).join(',')))
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${stu.value.name}_学情.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}
function goAnalysis(row) {
  if (isV2.value) router.push({ path: '/js/scores', query: { exam: row.exam_id } })
  else router.push(`/js/analysis/${row.exam_id}`)
}

const dark = document.documentElement.classList.contains('dark')
const C = dark ? ['#3987e5', '#d95926', '#199e70', '#c98500'] : ['#2a78d6', '#eb6834', '#1baf7a', '#eda100']
const ink = dark ? { muted: '#8f8f8a', line: '#33363b', text: '#d6d6d2' } : { muted: '#8a8a86', line: '#ebeef5', text: '#52514e' }
const axis = { axisLabel: { color: ink.muted }, axisLine: { lineStyle: { color: ink.line } }, splitLine: { lineStyle: { color: ink.line } } }

const stu = computed(() => data.value?.student || {})
const ex = computed(() => data.value?.exams || { items: [] })
const ty = computed(() => data.value?.typing || { modules: [], recent: [], trend: [] })
const web = computed(() => data.value?.web || { apis: [], recent: [], dimensions: [], peer_received: [] })

const examOpt = computed(() => {
  const xs = ex.value.items.filter(i => i.rate != null)
  return {
    color: [C[0], C[3]],
    tooltip: { trigger: 'axis' },
    legend: { data: ['得分率', '全体平均得分率'], bottom: 0, textStyle: { color: ink.text } },
    grid: { left: 44, right: 20, top: 16, bottom: 56 },
    xAxis: { type: 'category', data: xs.map(i => i.title), ...axis, axisLabel: { color: ink.muted, rotate: 20, width: 90, overflow: 'truncate' } },
    yAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%', color: ink.muted }, splitLine: { lineStyle: { color: ink.line } } },
    series: [
      { name: '得分率', type: 'line', data: xs.map(i => i.rate), label: { show: true, formatter: '{c}%', color: ink.text } },
      { name: '全体平均得分率', type: 'line', lineStyle: { type: 'dashed' }, data: xs.map(i => (i.avg != null && i.full ? Math.round(i.avg / i.full * 1000) / 10 : null)) }
    ]
  }
})
const typingOpt = computed(() => {
  const mods = [...new Set(ty.value.trend.map(t => t.module))].filter(m => m !== '键盘')
  return {
    color: C,
    tooltip: { trigger: 'axis' },
    legend: { data: mods, bottom: 0, textStyle: { color: ink.text } },
    grid: { left: 44, right: 20, top: 16, bottom: 40 },
    xAxis: { type: 'category', data: ty.value.trend.map(t => String(t.at).slice(5, 16).replace('T', ' ')), ...axis },
    yAxis: { type: 'value', name: '字/分', nameTextStyle: { color: ink.muted }, ...axis },
    series: mods.map(m => ({ name: m, type: 'line', connectNulls: true, data: ty.value.trend.map(t => (t.module === m ? t.speed : null)) }))
  }
})
const dimOpt = computed(() => {
  const ds = web.value.dimensions
  const vals = ds.flatMap(d => [d.self, d.peer]).filter(v => v != null)
  const max = vals.some(v => v > 10) ? 100 : Math.max(5, Math.ceil(Math.max(...vals, 0)))
  const series = []
  if (ds.some(d => d.self != null)) series.push({ name: '自评', value: ds.map(d => d.self ?? 0), itemStyle: { color: C[0] }, lineStyle: { color: C[0] }, areaStyle: { opacity: 0.12 } })
  if (ds.some(d => d.peer != null)) series.push({ name: '同伴评价', value: ds.map(d => d.peer ?? 0), itemStyle: { color: C[1] }, lineStyle: { color: C[1] }, areaStyle: { opacity: 0.12 } })
  return {
    tooltip: {},
    legend: { data: series.map(s => s.name), bottom: 0, textStyle: { color: ink.text } },
    radar: { center: ['50%', '46%'], radius: '60%', indicator: ds.map(d => ({ name: d.item, max })), axisName: { color: ink.text }, splitLine: { lineStyle: { color: ink.line } }, splitArea: { show: false } },
    series: [{ type: 'radar', data: series }]
  }
})
function fmt(t) {
  return t ? String(t).replace('T', ' ').slice(0, 16) : ''
}
function score(r) {
  if (r.score == null) return ''
  return r.max_score != null ? `${r.score}/${r.max_score}` : r.score
}
function brief(p) {
  if (!p || typeof p !== 'object') return ''
  const skip = new Set(['student', 'activity', 'type', 'client_id', 'page', 'submitted_at', 'score', 'max_score', 'comment', 'answers', 'ratings', 'target'])
  return Object.entries(p).filter(([k]) => !skip.has(k)).slice(0, 4)
    .map(([k, v]) => `${k}：${typeof v === 'object' ? JSON.stringify(v) : v}`).join('；').slice(0, 120)
}
</script>

<template>
  <div class="page" :class="{ si2: isV2 }" v-loading="loading">
    <el-button v-if="!isV2" link @click="router.back()">← 返回</el-button>
    <template v-if="data && isV2">
      <div class="nc2">
        <span class="v2-av big" :class="avClass">{{ (stu.name || '?').slice(0, 1) }}</span>
        <div class="who">
          <h1>{{ stu.name }}
            <span v-if="!stu.is_active" class="v2-st">已停用</span>
            <span v-if="stu.struggling" class="v2-st red">学困生</span>
            <span v-if="stu.class_role" class="v2-st orange">{{ stu.class_role }}</span>
          </h1>
          <p>{{ stu.student_no }} · {{ stu.student_class || '未分班' }} · {{ lastLogin }}</p>
        </div>
        <span class="grow" />
        <div class="v2-act">
          <el-button @click="router.back()"><V2Icon name="back" :size="16" />返回</el-button>
          <el-button @click="resetPwd">重置密码</el-button>
          <el-button @click="openEditInfo">编辑资料</el-button>
          <el-button type="primary" @click="exportCsv"><V2Icon name="down" :size="16" />导出学情</el-button>
        </div>
      </div>
      <div class="v2-kpis">
        <V2Kpi label="参加考试" :value="ex.count" unit="场" :sub="`作答 ${ex.items.reduce((n, i) => n + (i.attempts || 1), 0)} 次`" />
        <V2Kpi label="平均得分率" :value="ex.avg_rate ?? '—'" :unit="ex.avg_rate != null ? '%' : ''"
          :sub="rateDiff == null ? '班级暂无对比' : `${rateDiff >= 0 ? '↑' : '↓'} ${Math.abs(rateDiff)} 较班级平均`"
          :tone="rateDiff == null ? '' : rateDiff >= 0 ? 'up' : 'down'" />
        <V2Kpi label="班内综合名次" :value="ex.class_rank ?? '—'" :unit="ex.class_rank ? `/ ${ex.class_size}` : ''"
          :sub="ex.class_avg_rate != null ? `班级平均得分率 ${ex.class_avg_rate}%` : ''" />
        <V2Kpi label="打字练习" :value="ty.count" unit="次"
          :sub="ty.count ? `最快 ${ty.best_speed || '—'} 字/分 · 正确率 ${ty.avg_accuracy ?? '—'}%` : '还没练过'" />
        <V2Kpi label="教学网页数据" :value="web.count" unit="条" :sub="`来自 ${web.apis.length} 个 API`" />
      </div>
    </template>
    <template v-if="data">
      <div v-if="!isV2" class="head">
        <h2>{{ stu.name }} <small>{{ stu.student_no }} · {{ stu.student_class || '未分班' }}
          <template v-if="stu.class_role"> · {{ stu.class_role }}</template></small></h2>
        <el-tag v-if="!stu.is_active" type="info">已停用</el-tag>
      </div>

      <div v-if="!isV2" class="kpis">
        <div class="kpi"><b>{{ ex.count }}</b><span>参加考试</span></div>
        <div class="kpi"><b>{{ ex.avg_rate != null ? ex.avg_rate + '%' : '—' }}</b><span>平均得分率</span></div>
        <div class="kpi"><b>{{ ex.class_rank ? `${ex.class_rank}/${ex.class_size}` : '—' }}</b><span>班内综合名次</span></div>
        <div class="kpi"><b>{{ ty.count }}</b><span>打字练习次数</span></div>
        <div class="kpi"><b>{{ ty.best_speed || '—' }}</b><span>最快打字（字/分）</span></div>
        <div class="kpi"><b>{{ ty.avg_accuracy != null ? ty.avg_accuracy + '%' : '—' }}</b><span>打字平均正确率</span></div>
        <div class="kpi"><b>{{ web.count }}</b><span>教学网页数据</span></div>
      </div>

      <el-tabs v-model="tab">
        <el-tab-pane :label="`考试（${ex.count}）`" name="exams">
          <template v-if="isV2" #label>考试<span class="bd2">{{ ex.count }}</span></template>
          <el-empty v-if="!ex.items.length" description="还没有参加过你看得到的考试" />
          <template v-else>
            <EChart v-if="ex.items.length > 1" :option="examOpt" height="260px" label="每场考试的得分率" />
            <el-table :data="[...ex.items].reverse()" :border="!isV2" size="small">
              <el-table-column prop="title" label="考试" :min-width="isV2 ? 230 : 160" show-overflow-tooltip />
              <el-table-column label="交卷时间" width="140"><template #default="{ row }">{{ fmt(row.submitted_at) }}</template></el-table-column>
              <el-table-column label="成绩" width="110" align="center">
                <template #default="{ row }">{{ row.score }} / {{ row.full }}
                  <el-tag v-if="row.pending" size="small" type="warning">待批阅</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="得分率" :width="isV2 ? 150 : 80" align="center">
                <template #default="{ row }">
                  <span v-if="isV2 && row.rate != null" class="rbar"><i :style="{ width: row.rate + '%' }" /></span>{{ row.rate != null ? row.rate + '%' : '' }}
                </template>
              </el-table-column>
              <el-table-column label="全体名次" width="100" align="center"><template #default="{ row }">{{ row.rank }} / {{ row.takers }}</template></el-table-column>
              <el-table-column label="班内名次" width="100" align="center"><template #default="{ row }">{{ row.class_rank }} / {{ row.class_takers }}</template></el-table-column>
              <el-table-column label="全体平均" width="90" align="center" prop="avg" />
              <el-table-column label="班级平均" width="90" align="center" prop="class_avg" />
              <el-table-column label="客观题对" width="90" align="center"><template #default="{ row }">{{ row.right_count }}/{{ row.objective_count }}</template></el-table-column>
              <el-table-column label="作答次数" width="80" align="center" prop="attempts" />
              <el-table-column width="80">
                <template #default="{ row }"><el-button link type="primary" @click="goAnalysis(row)">成绩分析</el-button></template>
              </el-table-column>
            </el-table>
            <p class="muted">名次按每场考试里各学生最新一次交卷的分数算，同分同名次。</p>
          </template>
        </el-tab-pane>

        <el-tab-pane :label="`打字（${ty.count}）`" name="typing">
          <template v-if="isV2" #label>打字<span class="bd2">{{ ty.count }}</span></template>
          <el-empty v-if="!ty.count" description="还没有打字练习记录" />
          <template v-else>
            <div class="mods">
              <el-card v-for="m in ty.modules" :key="m.module" shadow="never" class="mod">
                <b>{{ m.module }}</b>
                <div>练习 {{ m.count }} 次 · {{ m.minutes }} 分钟</div>
                <div v-if="m.module !== '键盘'">最快 {{ m.best_speed }} · 平均 {{ m.avg_speed }} 字/分</div>
                <div>平均正确率 {{ m.avg_accuracy }}%</div>
              </el-card>
            </div>
            <EChart v-if="ty.trend.length > 1" :option="typingOpt" height="260px" label="打字速度走势" />
            <el-table :data="ty.recent" :border="!isV2" size="small" max-height="400">
              <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.at) }}</template></el-table-column>
              <el-table-column prop="module" label="模块" width="70" />
              <el-table-column prop="difficulty" label="难度" width="70" />
              <el-table-column prop="speed" label="速度" width="70" />
              <el-table-column label="正确率" width="80"><template #default="{ row }">{{ row.accuracy }}%</template></el-table-column>
              <el-table-column label="用时" width="80"><template #default="{ row }">{{ Math.round(row.duration / 60 * 10) / 10 }} 分</template></el-table-column>
              <el-table-column label="星级"><template #default="{ row }">{{ '★'.repeat(row.stars) }}</template></el-table-column>
            </el-table>
          </template>
        </el-tab-pane>

        <el-tab-pane :label="`教学网页数据（${web.count}）`" name="web">
          <template v-if="isV2" #label>教学网页数据<span class="bd2">{{ web.count }}</span></template>
          <p class="muted">第三方教学网页通过「API」送来的、学号对得上这个学生的数据。只显示你自己建的 API（管理员看全部）。</p>
          <el-empty v-if="!web.count && !web.peer_received.length" description="还没有这个学生的教学网页数据" />
          <template v-else>
            <div class="mods">
              <el-card v-for="a in web.apis" :key="a.api_id" shadow="hover" class="mod clickable" @click="router.push(`/js/api/${a.api_id}`)">
                <b>{{ a.name }}</b>
                <div>{{ a.count }} 条 · 最近 {{ fmt(a.last_at) }}</div>
                <div v-if="a.avg_rate != null">平均得分率 {{ a.avg_rate }}%</div>
                <div class="muted small" v-if="a.activities.length">{{ a.activities.slice(0, 4).join('、') }}</div>
                <div class="muted small" v-if="a.pages.length">{{ a.pages.length }} 个网页</div>
              </el-card>
            </div>
            <section v-if="web.dimensions.length >= 3" class="panel">
              <h4>自评与同伴评价</h4>
              <EChart :option="dimOpt" height="300px" label="各评价维度的自评和同伴评价" />
            </section>
            <el-table v-else-if="web.dimensions.length" :data="web.dimensions" size="small" border class="panel">
              <el-table-column prop="item" label="评价维度" />
              <el-table-column prop="self" label="自评" />
              <el-table-column prop="peer" label="同伴评价" />
            </el-table>
            <h4>他提交的数据</h4>
            <el-table :data="web.recent" border size="small" max-height="420" @row-click="r => (detail = r)" class="clickable">
              <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.at) }}</template></el-table-column>
              <el-table-column prop="api_name" label="API" width="140" show-overflow-tooltip />
              <el-table-column prop="type_name" label="类型" width="70" />
              <el-table-column prop="activity" label="活动" width="140" show-overflow-tooltip />
              <el-table-column label="得分" width="80"><template #default="{ row }">{{ score(row) }}</template></el-table-column>
              <el-table-column label="内容" min-width="200" show-overflow-tooltip>
                <template #default="{ row }">{{ row.comment || brief(row.payload) }}</template>
              </el-table-column>
              <el-table-column prop="page" label="来源网页" min-width="160" show-overflow-tooltip />
            </el-table>
            <template v-if="web.peer_received.length">
              <h4>同伴给他的评价（{{ web.peer_received.length }}）</h4>
              <el-table :data="web.peer_received" border size="small" max-height="320">
                <el-table-column label="时间" width="140"><template #default="{ row }">{{ fmt(row.at) }}</template></el-table-column>
                <el-table-column prop="student" label="评价人" width="100" />
                <el-table-column prop="activity" label="活动" width="140" show-overflow-tooltip />
                <el-table-column label="得分" width="80"><template #default="{ row }">{{ score(row) }}</template></el-table-column>
                <el-table-column prop="comment" label="评语" min-width="200" show-overflow-tooltip />
              </el-table>
            </template>
          </template>
        </el-tab-pane>
      </el-tabs>
    </template>

    <el-dialog v-model="editDlg" title="编辑资料" width="420px" append-to-body>
      <el-form label-width="76px">
        <el-form-item label="姓名"><el-input v-model="ef.name" maxlength="64" /></el-form-item>
        <el-form-item label="性别">
          <el-radio-group v-model="ef.gender">
            <el-radio value="男">男</el-radio>
            <el-radio value="女">女</el-radio>
            <el-radio value="">不填</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="班干部">
          <el-select v-model="ef.class_role" style="width: 140px">
            <el-option label="无" value="" />
            <el-option label="班长" value="班长" />
            <el-option label="组长" value="组长" />
          </el-select>
        </el-form-item>
        <el-form-item label="学困生"><el-switch v-model="ef.struggling" /><span class="muted" style="margin-left: 10px">只有老师看得到</span></el-form-item>
      </el-form>
      <p class="muted">学号、班级到「学生」页修改。</p>
      <template #footer>
        <el-button @click="editDlg = false">取消</el-button>
        <el-button type="primary" @click="saveInfo">保存</el-button>
      </template>
    </el-dialog>

    <el-drawer :model-value="!!detail" title="数据详情" size="480px" @update:model-value="v => { if (!v) detail = null }">
      <pre v-if="detail" class="raw">{{ JSON.stringify(detail.payload, null, 2) }}</pre>
    </el-drawer>
  </div>
</template>

<style scoped>
.si2 { max-width: none; }
.nc2 { display: flex; align-items: center; margin: 4px 0 20px; }
.nc2 .v2-av.big { width: 64px; height: 64px; margin-right: 18px; border-radius: 16px; font-size: 30px; }
.nc2 h1 { margin: 0; font-size: 28px; white-space: nowrap; }
.nc2 h1 .v2-st { margin-left: 10px; vertical-align: 5px; }
.nc2 p { margin: 6px 0 0; font-size: 15.5px; color: var(--el-text-color-secondary); }
.nc2 .grow { flex: 1; }
.si2 :deep(.el-tabs__item) { font-size: 17px; height: 46px; }
.si2 :deep(.el-tabs__item.is-active) { font-weight: 700; color: var(--el-text-color-primary); }
.si2 :deep(.el-tabs__header) { margin-bottom: 16px; }
.si2 :deep(.el-tabs__content) { overflow: visible; }
.si2 .bd2 { margin-left: 8px; padding: 0 7px; border-radius: 10px; background: var(--el-fill-color); font-size: 13px; font-weight: 400; color: var(--el-text-color-secondary); line-height: 20px; }
.si2 :deep(.el-table) { border-radius: 12px; }
.si2 .mod { border-radius: 12px; }
.rbar { display: inline-block; width: 70px; height: 6px; margin-right: 10px; border-radius: 3px; background: var(--el-fill-color); vertical-align: middle; overflow: hidden; }
.rbar i { display: block; height: 100%; background: var(--el-color-primary); }
.page { max-width: 1280px; margin: 0 auto; }
.head { display: flex; align-items: center; gap: 10px; }
.head h2 { margin: 6px 0; }
.head small { font-size: 14px; font-weight: normal; color: var(--el-text-color-secondary); margin-left: 8px; }
.kpis { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; margin: 10px 0 6px; }
.kpi { border: 1px solid var(--el-border-color-lighter); border-radius: 8px; padding: 10px 14px; display: flex; flex-direction: column; }
.kpi b { font-size: 22px; }
.kpi span { font-size: 12px; color: var(--el-text-color-secondary); }
.mods { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; margin-bottom: 12px; }
.mod { font-size: 13px; line-height: 1.8; }
.mod b { font-size: 15px; }
.clickable { cursor: pointer; }
.clickable :deep(tr) { cursor: pointer; }
.muted { color: var(--el-text-color-secondary); font-size: 13px; }
.small { font-size: 12px; }
.panel { margin-bottom: 12px; }
.raw { background: var(--el-fill-color-light); padding: 12px; border-radius: 6px; overflow: auto; font-size: 13px; }
</style>
