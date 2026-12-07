<script setup>
/**
 * 学生平台里的答题页。
 *
 * 和 /take/:token 那个公开页最大的不同：**身份来自账号**，学生不用也不能
 * 填姓名班级 —— 交卷时后端直接按令牌里的学生写库，成绩不会张冠李戴。
 * 相同的一点：这个页面永远拿不到答案，取卷接口不下发，判分在后端做。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api } from '../../api'
import { optionText } from '../../optionText'
import { applyShuffle } from '../../shuffle'
import { currentStudent } from '../../auth'
import { useSubmitGate } from '../../submitGate'
import SimHost from '../../components/sim/SimHost.vue'
import ObjectiveAnswer from '../../components/ObjectiveAnswer.vue'
import { useExamGuard } from '../../examGuard'
import { perQuestion } from '../../scoreNote'
import { isV2 } from '../../uiLayout'
import BrandLogo from '../../components/BrandLogo.vue'
import V2Icon from '../../v2/V2Icon.vue'

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const route = useRoute()
const router = useRouter()
const examId = route.params.id

const me = currentStudent
const paper = ref(null)
const loadError = ref('')
const loading = ref(true)
const submitting = ref(false)
const result = ref(null)
const answers = reactive({})

// 临时保存（2.28.0）：作答存在这台电脑上，交卷前刷新原样回来；交卷成功就删掉。
// 学生平台的题序按「考试 + 学号」固定，刷新本来就不变，存的只是作答
const SAVE_KEY = `exam-save-${examId}-${currentStudent.value?.student_no || ''}`
const savedAt = ref('')
function tempSave() {
  if (!paper.value || result.value) return
  const now = new Date()
  const at = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ answers: { ...answers }, at }))
    savedAt.value = at
    ElMessage.success('已临时保存：交卷前刷新页面，已选内容不变')
  } catch {
    ElMessage.error('这台电脑的浏览器存不了（可能开着无痕模式），请直接作答交卷')
  }
}
function restoreSave() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null')
    if (!saved) return
    const ids = new Set(paper.value.groups.flatMap(g => g.items.map(q => String(q.id))))
    Object.entries(saved.answers || {}).forEach(([k, v]) => ids.has(String(k)) && (answers[k] = v))
    savedAt.value = saved.at || ''
  } catch {
    /* 存的东西坏了就当没有 */
  }
}
function clearSave() {
  try {
    localStorage.removeItem(SAVE_KEY)
  } catch {
    /* 无痕模式 */
  }
}

// 防开发者工具、防脚本代答（examGuard.js）
const { tampered } = useExamGuard()

/** 交卷当场只算得出客观题那一段，标题就照实说，别让学生以为总分就这么多。 */
const resultTitle = computed(() => {
  const r = result.value
  if (!r || r.score === null || r.score === undefined) return '交卷成功'
  if (r.full_score && r.pending_manual) return `客观题得分 ${r.objective_score} / ${r.objective_total}`
  return r.full_score ? `得分 ${r.score} / ${r.full_score}` : `得分 ${r.score}`
})

const resultIcon = computed(() => {
  const r = result.value
  if (!r || r.score === null || r.score === undefined || r.pending_manual) return 'success'
  const full = r.full_score || 100
  return (r.score / full) * 100 >= 60 ? 'success' : 'info'
})

const numbering = computed(() => {
  const map = {}
  let n = 0
  ;(paper.value?.groups || []).forEach(g => g.items.forEach(q => (map[q.id] = ++n)))
  return map
})

const answered = computed(() => Object.values(answers).filter(v => String(v || '').trim()).length)
// 交卷门槛：考试时间过一半、且答完一半的题
const gate = useSubmitGate(`student-${examId}`, paper, answered, () => api.studentExamLive(examId))

/** 交卷后按题号取回判分明细（老师开了「显示答案」才有） */
const detailOf = computed(() => {
  const map = {}
  ;(result.value?.detail || []).forEach(d => (map[d.id] = d))
  return map
})

onMounted(async () => {
  try {
    // 选择判断题乱序：按「考试 + 学号」打乱，刷新、换台电脑登录都是同一套顺序
    paper.value = applyShuffle(await api.studentPaper(examId),
      `exam-${examId}-${me.value?.student_no || ''}`)
    restoreSave()
    gate.start()            // 学生平台的卷子按「考试 + 学号」固定，不会换
  } catch (e) {
    loadError.value = e.response?.data?.detail || '打不开这场考试，回列表看看还在不在'
  } finally {
    loading.value = false
  }
})

const asking = ref(false)

// 考试时间到：不用学生确认，直接交卷（2.29.1）。门槛、「还有几题没做」都不问了
watch(
  () => gate.timeUp.value,
  up => {
    if (up && paper.value && !result.value) submit(true)
  }
)

/** force：时间到了自动交 —— 不过交卷门槛、不弹「还有几题没做」，开着的确认框也关掉 */
async function submit(force = false) {
  force = force === true || gate.timeUp.value
  if (force && asking.value) {
    ElMessageBox.close()
    asking.value = false
  }
  // 学生紧张时容易连点，挡住重复弹窗和重复提交
  if (asking.value || submitting.value || result.value) return
  if (!force && !gate.canSubmit.value) {
    // 被门槛拦住时当场再问一次：老师刚打开「允许提前交卷」，不用等下一个 60 秒
    await gate.sync()
  }
  if (!force && !gate.canSubmit.value) {
    ElMessage.warning(gate.reason.value)
    return
  }

  if (!force && tampered.value) {
    ElMessage.error('检测到开发者工具开着，关掉以后才能交卷')
    return
  }

  const blank = paper.value.total - answered.value
  if (!force && blank > 0) {
    asking.value = true
    try {
      await ElMessageBox.confirm(
        `还有 ${blank} 道题没做，确定要交卷吗？交卷后不能再改。`,
        '确认交卷',
        { type: 'warning', confirmButtonText: '确定交卷', cancelButtonText: '再检查一下' }
      )
    } catch {
      return
    } finally {
      asking.value = false
    }
  }

  submitting.value = true
  try {
    result.value = await api.studentSubmit(examId, answers, gate.seconds())
    clearSave()
    gate.done()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  } finally {
    submitting.value = false
  }
}

// ---------- v2（2.35.0）：答题卡 + 一屏一题 + 标记 ----------
const flat = computed(() => {
  const out = []
  ;(paper.value?.groups || []).forEach((g, gi) => g.items.forEach(q => out.push({ q, g, gi })))
  return out
})
const cur = ref(0)
const curItem = computed(() => flat.value[cur.value] || null)
const marked = ref(new Set())
function toggleMark(id) {
  const s = new Set(marked.value)
  s.has(id) ? s.delete(id) : s.add(id)
  marked.value = s
}
const isDone = id => !!String(answers[id] || '').trim()
function go(i) {
  cur.value = Math.max(0, Math.min(flat.value.length - 1, i))
  window.scrollTo({ top: 0 })
}
const indexOf = id => flat.value.findIndex(x => x.q.id === id)
const progressPct = computed(() => (paper.value?.total ? Math.round((answered.value / paper.value.total) * 100) : 0))
const remainShort = computed(() => String(gate.remainText.value || '').replace('剩余时间 ', ''))

function back() {
  if (!result.value && answered.value > 0) {
    return ElMessageBox.confirm('还没交卷，现在离开这些作答就没了。确定要走吗？', '提示', {
      type: 'warning',
      confirmButtonText: '离开',
      cancelButtonText: '继续答题'
    }).then(() => router.push('/exam'))
  }
  router.push('/exam')
}
</script>

<template>
  <!-- ============ v2（2.35.0）：顶栏 + 左答题卡 + 右一屏一题 ============ -->
  <div v-if="isV2" v-loading="loading" class="et2">
    <div v-if="tampered && !result" class="guard">
      检测到开发者工具（F12）开着。<br />考试期间不能用，请关掉它，关掉后自动恢复答题。
    </div>
    <el-result v-if="loadError" icon="warning" title="无法进入考试" :sub-title="loadError">
      <template #extra>
        <el-button type="primary" @click="router.push('/exam')">返回考试列表</el-button>
      </template>
    </el-result>

    <template v-else-if="paper">
      <header class="et2-top">
        <button type="button" class="bk" title="返回考试列表" @click="back"><V2Icon name="back" :size="20" /></button>
        <BrandLogo :size="38" :radius="0.27" />
        <div class="tt">
          <b :title="paper.title">{{ paper.title }}</b>
          <span>
            {{ me?.name }} · {{ me?.student_class || '未分班' }} · 学号 {{ me?.student_no }} · {{ paper.total }} 题<template
              v-if="paper.full_score"> · 满分 {{ paper.full_score }}</template><template v-if="paper.duration"> · {{ paper.duration }} 分钟</template>
          </span>
        </div>
        <template v-if="!result">
          <div class="pg">
            <span class="l">已答</span>
            <span class="pbar"><i :style="{ width: progressPct + '%' }" /></span>
            <b>{{ answered }} / {{ paper.total }}</b>
          </div>
          <div v-if="remainShort" class="tm" :class="{ late: gate.late.value }">
            <span>剩余</span><b>{{ remainShort }}</b>
          </div>
          <el-button class="sv" :title="savedAt ? savedAt + ' 已临时保存' : ''" @click="tempSave">
            <V2Icon name="check" :size="16" />临时保存
          </el-button>
          <el-button type="primary" class="sb" :loading="submitting" @click="submit">交卷</el-button>
        </template>
        <span v-else class="v2-st green done">已交卷</span>
      </header>

      <div class="et2-body">
        <aside class="v2-card et2-card">
          <div class="v2-card-h">
            <h3>答题卡</h3>
            <span v-if="marked.size" class="r mk">已标记 {{ marked.size }} 题</span>
          </div>
          <div class="v2-card-b">
            <div v-for="(g, gi) in paper.groups" :key="gi" class="grp">
              <div class="gh">
                <b>{{ CN[gi] || gi + 1 }}、{{ g.name || g.type }}</b>
                <span>{{ g.items.length }} 题<template v-if="g.score"> · {{ g.score }} 分</template></span>
              </div>
              <div class="nums">
                <button
                  v-for="q in g.items"
                  :key="q.id"
                  type="button"
                  class="n"
                  :class="{
                    on: curItem && curItem.q.id === q.id,
                    done: isDone(q.id),
                    mk: marked.has(q.id),
                    ok: detailOf[q.id] && detailOf[q.id].scored && detailOf[q.id].ok,
                    no: detailOf[q.id] && detailOf[q.id].scored && !detailOf[q.id].ok
                  }"
                  @click="go(indexOf(q.id))"
                >{{ numbering[q.id] }}</button>
              </div>
            </div>
            <div class="lg">
              <span><i class="done" />已答</span>
              <span><i />未答</span>
              <span><i class="mk" />标记</span>
            </div>
          </div>
        </aside>

        <main class="et2-main">
          <!-- 交卷结果 -->
          <div v-if="result" class="v2-card et2-res">
            <el-result :icon="resultIcon" :title="resultTitle">
              <template #sub-title>
                <p class="rsub">{{ result.message }}</p>
                <p v-if="result.full_score" class="rsub">
                  客观题 <b>{{ result.objective_score }}</b> / {{ result.objective_total }} 分
                  （答对 {{ result.right_count }} / {{ result.objective_count }} 题）
                  <template v-if="result.subjective_total">　·　操作题 {{ result.subjective_total }} 分待老师评阅</template>
                </p>
                <p v-else-if="result.score !== null && result.score !== undefined" class="rsub">
                  客观题答对 {{ result.right_count }} / {{ result.objective_count }}
                </p>
                <p v-if="result.rank" class="rsub rank">
                  当前排名：第 <b>{{ result.rank }}</b> 名 / 共 {{ result.rank_total }} 人
                  <span class="tbar">（每人取最高一次的分；后面还有同学交卷，名次会变）</span>
                </p>
              </template>
              <template #extra>
                <el-button type="primary" @click="router.push('/exam')">返回考试列表</el-button>
              </template>
            </el-result>
          </div>

          <div v-if="curItem" class="v2-card et2-q">
            <div class="qh">
              <span class="v2-st blue">{{ CN[curItem.gi] || curItem.gi + 1 }}、{{ curItem.g.name || curItem.g.type }}</span>
              <span class="qn">第 {{ cur + 1 }} 题 / 共 {{ flat.length }} 题<template v-if="curItem.q.score"> · {{ curItem.q.score }} 分</template></span>
              <span
                v-if="detailOf[curItem.q.id] && detailOf[curItem.q.id].scored"
                class="badge"
                :class="detailOf[curItem.q.id].ok ? 'b-ok' : 'b-no'"
              >{{ detailOf[curItem.q.id].ok ? '✓ 答对' : '✕ 答错' }}</span>
              <span class="grow" />
              <a v-if="!result" class="mkb" :class="{ on: marked.has(curItem.q.id) }" @click="toggleMark(curItem.q.id)">
                <V2Icon name="flag" :size="16" />{{ marked.has(curItem.q.id) ? '取消标记' : '标记本题' }}
              </a>
            </div>
            <div class="stem">{{ curItem.q.stem }}</div>
            <img v-if="curItem.q.image_url" :src="curItem.q.image_url" class="img" alt="配图" />
            <div v-if="curItem.q.sim" class="body">
              <SimHost :key="curItem.q.id" v-model="answers[curItem.q.id]" :sim="curItem.q.sim" :readonly="!!result" />
            </div>
            <div v-else-if="curItem.q.type === '操作题'" class="body">
              <el-input
                v-model="answers[curItem.q.id]"
                type="textarea"
                :rows="5"
                :disabled="!!result || gate.timeUp.value"
                placeholder="写下你的操作步骤"
              />
              <p class="sd">操作题由老师评阅</p>
            </div>
            <div v-else class="body">
              <ObjectiveAnswer
                :key="curItem.q.id"
                v-model="answers[curItem.q.id]"
                :q="curItem.q"
                :disabled="!!result || gate.timeUp.value"
                guard
              />
            </div>
            <div v-if="detailOf[curItem.q.id] && detailOf[curItem.q.id].scored && !detailOf[curItem.q.id].ok" class="key">
              正确答案：{{ optionText(curItem.q.options, detailOf[curItem.q.id].answer) }}
            </div>
            <div class="qf">
              <el-button :disabled="cur === 0" @click="go(cur - 1)">‹ 上一题</el-button>
              <span class="grow" />
              <el-button v-if="cur < flat.length - 1" type="primary" @click="go(cur + 1)">下一题 ›</el-button>
              <el-button v-else-if="!result" type="primary" :loading="submitting" @click="submit">交卷</el-button>
            </div>
          </div>
        </main>
      </div>
    </template>
  </div>

  <div v-else class="wrap" v-loading="loading">
    <!-- 开发者工具开着：盖住整页，不让交卷（examGuard.js） -->
    <!-- 剩余答题时间：左下角固定显示（2.29.0） -->
    <div v-if="paper && !result && gate.remainText.value" class="clock" :class="{ late: gate.late.value }">
      {{ gate.remainText.value }}
    </div>
    <div v-if="tampered && !result" class="guard">
      检测到开发者工具（F12）开着。<br />考试期间不能用，请关掉它，关掉后自动恢复答题。
    </div>
    <el-result v-if="loadError" icon="warning" title="无法进入考试" :sub-title="loadError">
      <template #extra>
        <el-button type="primary" @click="router.push('/exam')">返回考试列表</el-button>
      </template>
    </el-result>

    <template v-else-if="paper">
      <!-- 卷头 -->
      <div class="head">
        <h1>{{ paper.title }}</h1>
        <div class="meta">
          <span v-if="paper.school">{{ paper.school }}　·　</span>
          <span v-if="paper.duration">{{ paper.duration }} 分钟　·　</span>
          <span v-if="paper.full_score">满分 {{ paper.full_score }} 分　·　</span>
          <span>{{ paper.code }}</span>
        </div>
        <!-- 身份从账号来，学生改不了，所以只显示不给编辑 -->
        <div class="who">
          <span class="idcard">{{ me?.name }}</span>
          <span class="idcard">{{ me?.student_class || '未分班' }}</span>
          <span class="idcard">学号 {{ me?.student_no }}</span>
        </div>
      </div>

      <!-- 交卷结果 -->
      <el-result v-if="result" :icon="resultIcon" :title="resultTitle">
        <template #sub-title>
          <p class="rsub">{{ result.message }}</p>
          <p v-if="result.full_score" class="rsub">
            客观题 <b>{{ result.objective_score }}</b> / {{ result.objective_total }} 分
            （答对 {{ result.right_count }} / {{ result.objective_count }} 题）
            <template v-if="result.subjective_total">
              　·　操作题 {{ result.subjective_total }} 分待老师评阅
            </template>
          </p>
          <p v-else-if="result.score !== null && result.score !== undefined" class="rsub">
            客观题答对 {{ result.right_count }} / {{ result.objective_count }}
          </p>
          <!-- 在全部交卷同学里排第几（每人取最高分，2.28.0） -->
          <p v-if="result.rank" class="rsub rank">
            当前排名：第 <b>{{ result.rank }}</b> 名 / 共 {{ result.rank_total }} 人
            <span class="tbar">（每人取最高一次的分；后面还有同学交卷，名次会变）</span>
          </p>
        </template>
        <template #extra>
          <el-button type="primary" @click="router.push('/exam')">返回考试列表</el-button>
        </template>
      </el-result>

      <!-- 题目 -->
      <template v-for="(g, gi) in paper.groups" :key="gi">
        <div class="sect">
          {{ CN[gi] || gi + 1 }}、{{ g.name || g.type }}（共 {{ g.items.length }} 题<template
            v-if="g.score"
          >，{{ perQuestion(g.items) }}，共 {{ g.score }} 分</template>）
          <span v-if="g.items.some(q => q.type === '操作题')" class="sd">操作题由老师评阅</span>
        </div>

        <div v-for="q in g.items" :key="q.id" class="q">
          <div class="stem">
            <span class="no">{{ numbering[q.id] }}.</span>{{ q.stem }}
            <span v-if="q.score" class="pt">（{{ q.score }} 分）</span>
            <span
              v-if="detailOf[q.id] && detailOf[q.id].scored"
              class="badge"
              :class="detailOf[q.id].ok ? 'b-ok' : 'b-no'"
            >{{ detailOf[q.id].ok ? '✓' : '✕' }}</span>
          </div>

          <img v-if="q.image_url" :src="q.image_url" class="img" alt="配图" />

          <!-- 挂了仿真任务的操作题：在网页里真做一遍，交卷后按检查点自动判分 -->
          <div v-if="q.sim" class="body">
            <SimHost v-model="answers[q.id]" :sim="q.sim" :readonly="!!result" />
          </div>
          <div v-else-if="q.type === '操作题'" class="body">
            <el-input
              v-model="answers[q.id]"
              type="textarea"
              :rows="3"
              :disabled="!!result || gate.timeUp.value"
              placeholder="写下你的操作步骤"
            />
          </div>
          <div v-else class="body">
            <!-- 单选 / 多选（复选框）/ 判断 / 填空（每空一个输入框），见 ObjectiveAnswer.vue -->
            <ObjectiveAnswer v-model="answers[q.id]" :q="q" :disabled="!!result || gate.timeUp.value" guard />
          </div>

          <div v-if="detailOf[q.id] && detailOf[q.id].scored && !detailOf[q.id].ok" class="key">
            正确答案：{{ optionText(q.options, detailOf[q.id].answer) }}
          </div>
        </div>
      </template>

      <!-- 底部操作条 -->
      <div class="bar">
        <el-button link @click="back">← 返回列表</el-button>
        <span class="grow" />
        <template v-if="!result">
          <span class="prog">已作答 {{ answered }} / {{ paper.total }}</span>
          <el-button size="large" @click="tempSave">临时保存</el-button>
          <span v-if="savedAt" class="tbar">{{ savedAt }} 已临时保存</span>
          <el-button type="primary" size="large" :loading="submitting" @click="submit">
            交卷
          </el-button>
        </template>
        <span v-else class="prog">已交卷</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.et2 { min-height: 100vh; background: var(--v2-bg, #f4f5f8); }
.et2-top { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; height: 70px; padding: 0 28px;
  background: var(--el-bg-color); border-bottom: 1px solid var(--el-border-color-lighter); white-space: nowrap; }
.et2-top .bk { border: 0; background: none; padding: 6px; margin-right: 12px; cursor: pointer; color: var(--el-text-color-regular); display: flex; }
.et2-top .tt { flex: 1; min-width: 0; display: flex; flex-direction: column; margin: 0 20px 0 12px; }
.et2-top .tt b { font-size: 19px; overflow: hidden; text-overflow: ellipsis; }
.et2-top .tt span { font-size: 13px; color: var(--el-text-color-secondary); overflow: hidden; text-overflow: ellipsis; }
.et2-top .pg { display: flex; align-items: center; margin-right: 16px; }
.et2-top .pg .l { font-size: 14px; color: var(--el-text-color-secondary); }
.et2-top .pg .pbar { display: block; width: 160px; height: 6px; margin: 0 12px; border-radius: 3px; background: #eceef2; overflow: hidden; }
.et2-top .pg .pbar i { display: block; height: 100%; background: var(--el-color-primary); }
.et2-top .pg b { font-size: 15px; }
.et2-top .tm { display: flex; align-items: baseline; padding: 6px 14px; margin-right: 14px; border-radius: 8px; background: #fdf3e3; color: #c27c0e; }
.et2-top .tm span { font-size: 13px; margin-right: 6px; }
.et2-top .tm b { font-size: 22px; font-family: Inter, var(--el-font-family); }
.et2-top .tm.late { background: #fdecec; color: var(--el-color-danger); }
.et2-top .sv, .et2-top .sb { height: 40px; font-size: 16px; }
.et2-top .sv svg, .et2-top .sv .v2-icon { margin-right: 4px; }
.et2-top .sb { min-width: 96px; }
.et2-top .done { font-size: 15px; }
.et2-body { display: flex; align-items: flex-start; max-width: 1320px; margin: 0 auto; padding: 22px 28px 60px; }
.et2-card { flex: none; width: 280px; margin: 0 22px 0 0; position: sticky; top: 92px; max-height: calc(100vh - 110px); overflow-y: auto; }
.et2-card .mk { color: #d48806; font-size: 14px; }
.et2-card .grp + .grp { margin-top: 16px; }
.et2-card .gh { margin-bottom: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.et2-card .gh span { margin-left: 6px; font-size: 13px; color: var(--el-text-color-secondary); }
.et2-card .nums { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); grid-gap: 8px; }
.et2-card .n { height: 38px; border: 1px solid var(--el-border-color); border-radius: 8px; background: var(--el-bg-color);
  font: inherit; font-size: 15px; color: var(--el-text-color-regular); cursor: pointer; }
.et2-card .n.done { background: var(--el-color-primary-light-9); border-color: var(--el-color-primary-light-5); color: var(--el-color-primary); }
.et2-card .n.mk { border: 2px solid #e6a23c; }
.et2-card .n.ok { background: #e7f6ec; border-color: #9fd8b1; color: #2f9e57; }
.et2-card .n.no { background: #fdecec; border-color: #f3b4b4; color: #e05252; }
.et2-card .n.on { background: var(--el-color-primary); border-color: var(--el-color-primary); color: #fff; font-weight: 700; }
.et2-card .lg { display: flex; margin-top: 16px; font-size: 13px; color: var(--el-text-color-secondary); }
.et2-card .lg span { display: inline-flex; align-items: center; margin-right: 16px; }
.et2-card .lg i { width: 12px; height: 12px; margin-right: 5px; border: 1px solid var(--el-border-color); border-radius: 3px; }
.et2-card .lg i.done { background: var(--el-color-primary-light-9); border-color: var(--el-color-primary-light-5); }
.et2-card .lg i.mk { border: 2px solid #e6a23c; }
.et2-main { flex: 1; min-width: 0; }
.et2-res { margin-bottom: 16px; }
.et2-q { margin: 0; padding: 28px 34px; }
.et2-q .qh { display: flex; align-items: center; white-space: nowrap; }
.et2-q .qh > * + * { margin-left: 12px; }
.et2-q .qh .v2-st { font-size: 15px; line-height: 30px; padding: 0 12px; }
.et2-q .qn { font-size: 15px; color: var(--el-text-color-secondary); }
.et2-q .grow { flex: 1; }
.et2-q .mkb { display: inline-flex; align-items: center; font-size: 15px; color: var(--el-text-color-regular); cursor: pointer; }
.et2-q .mkb svg, .et2-q .mkb .v2-icon { margin-right: 6px; }
.et2-q .mkb.on { color: #d48806; }
.et2-q .stem { margin: 22px 0 18px; font-size: 22px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
.et2-q .img { max-width: 100%; max-height: 360px; margin-bottom: 16px; border-radius: 8px; }
.et2-q .sd { margin: 8px 0 0; font-size: 13px; color: var(--el-text-color-secondary); }
.et2-q .key { margin-top: 12px; color: #2f9e57; font-size: 16px; }
.et2-q .qf { display: flex; margin-top: 24px; padding-top: 24px; border-top: 1px solid var(--el-border-color-lighter); }
.et2-q .qf .el-button { min-width: 128px; height: 44px; font-size: 16px; }
/* 选项做成大块：一行一个，字母圆圈 */
.et2-q :deep(label.op) { position: relative; align-items: center; margin: 0 0 12px; padding: 14px 18px; border: 1px solid var(--el-border-color-light);
  border-radius: 10px; font-size: 19px; cursor: pointer; background: var(--el-bg-color); }
.et2-q :deep(label.op + label.op) { margin-top: 0; }
.et2-q :deep(label.op:hover) { border-color: var(--el-color-primary-light-5); }
.et2-q :deep(label.op.picked) { border: 2px solid var(--el-color-primary); padding: 13px 17px; background: var(--el-color-primary-light-9); }
.et2-q :deep(label.op input) { position: absolute; opacity: 0; width: 0; height: 0; }
.et2-q :deep(label.op .L) { flex: none; width: 34px; height: 34px; line-height: 34px; margin-right: 14px; text-align: center;
  border-radius: 50%; background: #f1f3f6; font-weight: 700; font-size: 16px; font-family: Inter, var(--el-font-family); color: var(--el-text-color-regular); }
.et2-q :deep(label.op.picked .L) { background: var(--el-color-primary); color: #fff; }
.et2-q :deep(.mtip) { font-size: 14px; margin-bottom: 10px; }
.et2-q :deep(.bin) { font-size: 18px; height: 42px; }
@media (max-width: 1100px) {
  .et2-top .pg .pbar { width: 90px; }
  .et2-card { width: 230px; }
  .et2-card .nums { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}

.gate {
  font-size: 12px;
  color: var(--el-color-warning);
  margin: 0 10px;
  max-width: 420px;
  line-height: 1.5;
}
.wrap {
  max-width: 880px;
  margin: 0 auto;
  padding: 24px 18px 110px;
  min-height: 100vh;
}
.head {
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
  padding: 22px;
  text-align: center;
}
.head h1 {
  margin: 0 0 6px;
  font-size: 22px;
  font-family: 'Heiti SC', 'SimHei', 'Microsoft YaHei', sans-serif;
  letter-spacing: 0.05em;
}
.meta {
  color: var(--el-text-color-secondary);
  font-size: 12.5px;
}
.who {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: center;
  margin-top: 14px;
}
.pt {
  color: var(--el-text-color-secondary);
  font-size: 12.5px;
  white-space: nowrap;
}
.rank b {
  font-size: 18px;
  color: var(--el-color-primary);
}
.tbar {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.clock {
  position: fixed;
  left: 16px;
  bottom: 16px;
  z-index: 2000;
  padding: 8px 14px;
  border-radius: 8px;
  background: var(--el-bg-color-overlay, #fff);
  border: 1px solid var(--el-border-color);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12);
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-primary);
}
@media (max-width: 760px) {
  .clock {
    bottom: 84px;     /* 窄屏时交卷栏会占满底部，挪到它上面 */
  }
}
.clock.late {
  color: var(--el-color-danger);
  border-color: var(--el-color-danger-light-5);
}
.guard {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0; /* 不用 inset：Chrome 69 不认 */
  z-index: 5000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.72);
  color: #fff;
  font-size: 18px;
  text-align: center;
  line-height: 1.8;
  padding: 20px;
}
.rsub {
  margin: 4px 0;
  line-height: 1.8;
}
.sect {
  margin: 26px 0 8px;
  font-size: 17px;
  font-family: 'Heiti SC', 'SimHei', 'Microsoft YaHei', sans-serif;
}
.sd {
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
  margin-left: 8px;
}
.q {
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 10px;
  padding: 15px 17px;
  margin-bottom: 10px;
}
.stem {
  white-space: pre-wrap;
  line-height: 1.8;
}
.no {
  font-weight: 600;
  margin-right: 5px;
}
.img {
  max-width: 100%;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  margin-top: 9px;
}
.body {
  margin-top: 6px;
}
label.op {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid transparent;
  cursor: pointer;
}
label.op:hover {
  background: var(--el-fill-color-light);
}
label.op.picked {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
}
label.op.disabled {
  cursor: default;
}
.L {
  font-family: ui-monospace, Consolas, monospace;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  min-width: 18px;
}
.key {
  margin-top: 10px;
  background: var(--el-color-danger-light-9);
  border-left: 3px solid var(--el-color-danger);
  border-radius: 0 7px 7px 0;
  padding: 7px 11px;
  font-size: 13.5px;
  color: var(--el-color-danger);
}
.badge {
  font-size: 12px;
  font-weight: 600;
  border-radius: 5px;
  padding: 1px 8px;
  margin-left: 8px;
}
.b-ok {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
}
.b-no {
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}
.bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  background: var(--el-bg-color);
  border-top: 1px solid var(--el-border-color-light);
  padding: 12px 18px;
  display: flex;
  gap: 16px;
  align-items: center;
  justify-content: center;
}
.prog {
  font-family: ui-monospace, Consolas, monospace;
  color: var(--el-text-color-regular);
}
.tip {
  color: var(--el-text-color-secondary);
  font-size: 13px;
  margin: 4px 0;
}

/* 学生平台特有的几条：身份是只读的，底部条多了返回按钮 */
.idcard {
  display: inline-block;
  font-size: 13px;
  padding: 4px 12px;
  border-radius: 12px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-regular);
}
.bar .grow {
  flex: 1;
}
</style>
