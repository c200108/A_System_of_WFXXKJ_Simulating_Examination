<script setup>
/**
 * 成绩卡：内容和原来的成绩区一一对应（速度/无效、正确率、用时、难度、评价星、全校排名、
 * 排名说明、练习/不计成绩/已提交提示），只是换了样子；chart 给了就多画一条练习中的速度曲线
 * （瞬时速度折线 + 平均速度虚线，标出最高点和横纵坐标，数据由 typingFx.js 的 chart() 算好）。
 * 右边是历次成绩（2.37.4）：交成绩时服务端带回本人同模块同难度最近 30 次 history [{at, speed}]，
 * 按先后等距排开画速度折线，横轴标日期，最后一个点是这次。
 */
import { computed } from 'vue'

const props = defineProps({
  result: { type: Object, required: true },
  tutorTotal: { type: Number, default: 0 },
  chart: { type: Object, default: null },
  // 学生平台的提交提示和 /dazi 一样写「成绩已提交给老师」
  okText: { type: String, default: '✓ 成绩已提交给老师' }
})

// 历次成绩折线：横轴按次数等距（一天练好几次也分得开），刻度写日期；纵轴取整，最多 4 格
const hist = computed(() => {
  const h = (props.result.history || []).filter(p => p && p.at)
  if (!h.length || props.result.counted === false) return null
  const n = h.length
  const max = Math.max(10, ...h.map(p => p.speed || 0)) * 1.18
  const step = [5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 200, 250, 300, 400, 500].find(v => max / v <= 4) || 1000
  const top = Math.ceil(max / step) * step
  const X = i => (n === 1 ? 50 : (i / (n - 1)) * 100)
  const Y = v => 100 - (v / top) * 100
  const day = at => {
    const [y, m, d] = at.slice(0, 10).split('-')
    return y === h[n - 1].at.slice(0, 4) ? `${+m}-${+d}` : `${y.slice(2)}-${+m}-${+d}`
  }
  const pts = h.map((p, i) => ({ x: X(i), y: Y(p.speed || 0), v: p.speed || 0, day: day(p.at), time: p.at.slice(11, 16) }))
  const line = pts.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')
  const yTicks = []
  for (let v = 0; v <= top + 1e-6; v += step) yTicks.push({ v, y: Y(v) })
  // 日期刻度：首、尾，中间再取一个；和首尾同一天就不重复写
  const idx = n === 1 ? [0] : n === 2 ? [0, 1] : [0, Math.floor((n - 1) / 2), n - 1]
  const xTicks = []
  idx.forEach((i, k) => {
    const label = pts[i].day
    if (xTicks.some(t => t.label === label)) return
    xTicks.push({ x: pts[i].x, label, cls: n === 1 ? 'a1' : k === 0 ? 'a0' : i === n - 1 ? 'a2' : 'a1' })
  })
  const last = pts[n - 1]
  const best = Math.max(...pts.map(p => p.v))
  return {
    n,
    pts,
    line,
    area: n > 1 ? `0,100 ${line} 100,100` : '',
    yTicks,
    xTicks,
    last: { ...last, side: n === 1 ? 'c' : 'r' },
    best,
    first: pts[0].v
  }
})

function fmt(s) {
  s = Math.max(0, Math.floor(s || 0))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
</script>

<template>
  <section class="tq-result" :class="{ void: result.counted === false, practice: result.practice }">
    <header class="tq-result-head">
      <h3>本次成绩 · {{ result.module === '键盘' ? '打字入门' : result.module }}</h3>
      <div class="tq-stars" :aria-label="`${result.stars} 星`">
        <i v-for="i in 3" :key="i" :class="{ off: i > result.stars }" :style="{ animationDelay: `${0.12 + i * 0.14}s` }">★</i>
      </div>
    </header>
    <div class="tq-rgrid">
      <div v-if="result.counted === false && result.module !== '键盘'"><span>打字速度</span><b class="void">无效</b></div>
      <div v-else-if="result.speed"><span>打字速度</span><b>{{ result.speed }}<small> 字/分</small></b></div>
      <div v-else><span>敲击键数</span><b>{{ tutorTotal }}<small> 键</small></b></div>
      <div><span>正确率</span><b>{{ result.accuracy }}%</b></div>
      <div><span>用时</span><b>{{ fmt(result.duration) }}</b></div>
      <div><span>难度</span><b>{{ result.difficulty }}</b></div>
      <div v-if="result.rank" class="tq-rank">
        <span>全校排名 · {{ result.module }} · {{ result.difficulty }}</span>
        <b>第 {{ result.rank }} 名<small> / {{ result.rank_total }} 人</small></b>
      </div>
    </div>
    <p v-if="result.rank" class="tq-rank-note">
      这次 {{ result.speed }} 字/分，在全校练过「{{ result.module }} · {{ result.difficulty }}」的
      {{ result.rank_total }} 个同学里排第 {{ result.rank }}。
      <template v-if="result.best_speed > result.speed">
        你最好的一次是 {{ result.best_speed }} 字/分，排第 {{ result.best_rank }}。
      </template>
      <span class="muted">（每人只按自己最好的一次排名）</span>
    </p>
    <div v-if="chart || hist" class="tq-charts" :class="{ two: chart && hist }">
    <div v-if="chart" class="tq-chart" :class="{ flat: !chart.peak.v }">
      <div class="tq-chart-head">
        <span>速度曲线<small>（字/分）</small></span>
        <span class="tq-chart-legend"><i class="lg-ln" />瞬时速度<template v-if="chart.avg"><i class="lg-avg" />平均</template></span>
      </div>
      <div class="tq-chart-body">
        <div class="tq-chart-y" aria-hidden="true">
          <span v-for="t in chart.yTicks" :key="t.v" :style="{ top: t.y + '%' }">{{ t.v }}</span>
        </div>
        <div class="tq-plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line v-for="t in chart.yTicks" :key="t.v" class="grid" :class="{ base: !t.v }" x1="0" x2="100" :y1="t.y" :y2="t.y" />
          </svg>
          <!-- 曲线单独一层 div：动画用 clip-path 从左往右揭开，套在 div 上老浏览器也认 -->
          <div class="tq-chart-draw">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <polygon class="ar" :points="chart.area" />
              <polyline class="ln" :points="chart.line" />
              <line v-if="chart.avg" class="avg" x1="0" x2="100" :y1="chart.avg.y" :y2="chart.avg.y" />
            </svg>
          </div>
          <span v-if="chart.avg" class="tq-avg-tag" :class="chart.avg.side" :style="{ top: chart.avg.y + '%' }">平均 {{ chart.avg.v }}</span>
          <template v-if="chart.peak.v">
            <i class="tq-peak-dot" :style="{ left: chart.peak.x + '%', top: chart.peak.y + '%' }" />
            <span class="tq-peak-tag" :class="chart.peak.side" :style="{ left: chart.peak.x + '%', top: chart.peak.y + '%' }">
              最高 <b>{{ chart.peak.v }}</b> 字/分<small> · {{ chart.peak.at }}</small>
            </span>
          </template>
        </div>
        <div class="tq-chart-x" aria-hidden="true">
          <span v-for="(t, k) in chart.xTicks" :key="k" :class="['a' + k]" :style="{ left: t.x + '%' }">{{ t.label }}</span>
        </div>
      </div>
      <p class="sr-only">这次最高瞬时速度 {{ chart.peak.v }} 字/分，出现在第 {{ chart.peak.at }}。</p>
    </div>
    <div v-if="hist" class="tq-chart tq-hist">
      <div class="tq-chart-head">
        <span>历次成绩<small>（{{ result.module }} · {{ result.difficulty }}，最近 {{ hist.n }} 次，字/分）</small></span>
      </div>
      <div class="tq-chart-body">
        <div class="tq-chart-y" aria-hidden="true">
          <span v-for="t in hist.yTicks" :key="t.v" :style="{ top: t.y + '%' }">{{ t.v }}</span>
        </div>
        <div class="tq-plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line v-for="t in hist.yTicks" :key="t.v" class="grid" :class="{ base: !t.v }" x1="0" x2="100" :y1="t.y" :y2="t.y" />
          </svg>
          <div class="tq-chart-draw">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <polygon v-if="hist.area" class="ar" :points="hist.area" />
              <polyline v-if="hist.n > 1" class="ln" :points="hist.line" />
            </svg>
          </div>
          <i
            v-for="(p, i) in hist.pts"
            :key="i"
            class="tq-hist-dot"
            :style="{ left: p.x + '%', top: p.y + '%' }"
            :title="`${p.day} ${p.time}　${p.v} 字/分`"
          />
          <i class="tq-peak-dot" :style="{ left: hist.last.x + '%', top: hist.last.y + '%' }" />
          <span class="tq-peak-tag" :class="hist.last.side" :style="{ left: hist.last.x + '%', top: hist.last.y + '%' }">
            本次 <b>{{ hist.last.v }}</b> 字/分
          </span>
        </div>
        <div class="tq-chart-x" aria-hidden="true">
          <span v-for="(t, k) in hist.xTicks" :key="k" :class="t.cls" :style="{ left: t.x + '%' }">{{ t.label }}</span>
        </div>
      </div>
      <p class="sr-only">最近 {{ hist.n }} 次成绩，第一次 {{ hist.first }} 字/分，最好 {{ hist.best }} 字/分，这次 {{ hist.last.v }} 字/分。</p>
    </div>
    </div>
    <p v-if="result.practice" class="tq-ok-note">练习结果只给你自己看，不交给老师，可以马上点「再练一次」</p>
    <p v-else-if="result.counted === false" class="tq-void-note">✗ {{ result.note || '正确率太低，这次不计成绩' }}</p>
    <p v-else class="tq-ok-note">{{ okText }}</p>
  </section>
</template>
