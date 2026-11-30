<script setup>
/**
 * 成绩卡：内容和原来的成绩区一一对应（速度/无效、正确率、用时、难度、评价星、全校排名、
 * 排名说明、练习/不计成绩/已提交提示），只是换了样子；chart 给了就多画一条练习中的速度曲线。
 */
defineProps({
  result: { type: Object, required: true },
  tutorTotal: { type: Number, default: 0 },
  chart: { type: Object, default: null },
  // 学生平台的提交提示和 /dazi 一样写「成绩已提交给老师」
  okText: { type: String, default: '✓ 成绩已提交给老师' }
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
    <svg v-if="chart" class="tq-chart" :viewBox="`0 0 ${chart.w} ${chart.h}`" preserveAspectRatio="none" aria-hidden="true">
      <polygon class="ar" :points="chart.area" />
      <polyline class="ln" :points="chart.line" />
    </svg>
    <p v-if="result.practice" class="tq-ok-note">练习结果只给你自己看，不交给老师，可以马上点「再练一次」</p>
    <p v-else-if="result.counted === false" class="tq-void-note">✗ {{ result.note || '正确率太低，这次不计成绩' }}</p>
    <p v-else class="tq-ok-note">{{ okText }}</p>
  </section>
</template>
