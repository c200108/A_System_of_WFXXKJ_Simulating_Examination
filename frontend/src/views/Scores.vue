<script setup>
/**
 * 成绩分析（2.35.0，v2 侧栏「数据 → 成绩分析」）：页头选考试，下面就是原来的成绩分析页。
 * 选择记在地址栏 ?exam=，从考试页、工作台点「分析」带过来；没带就选最近一场有人交卷的。
 * 经典版仍从成绩页新开标签页看 /js/analysis/:id，两边同一个组件。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../api'
import ExamAnalysis from './ExamAnalysis.vue'

const route = useRoute()
const router = useRouter()
const exams = ref([])
const loading = ref(true)

const examId = computed(() => Number(route.query.exam) || null)
const withSubs = computed(() => exams.value.filter(e => e.submission_count > 0))

function pick(id) {
  router.replace({ query: { exam: id } })
}

onMounted(async () => {
  try {
    exams.value = await api.exams()
  } finally {
    loading.value = false
  }
  if (!examId.value && withSubs.value.length) pick(withSubs.value[0].id)
})
</script>

<template>
  <div v-loading="loading" class="scores">
    <ExamAnalysis v-if="examId" :id="examId" :key="'a'" embedded>
      <template #picker>
        <el-select :model-value="examId" filterable placeholder="选择考试" class="pick" @update:model-value="pick">
          <el-option v-for="e in exams" :key="e.id" :label="e.title" :value="e.id" :disabled="!e.submission_count">
            <span>{{ e.title }}</span>
            <span class="n">{{ e.student_count }} 人交卷</span>
          </el-option>
        </el-select>
      </template>
    </ExamAnalysis>
    <div v-else-if="!loading" class="v2-card empty">
      <el-empty :description="exams.length ? '还没有考试收到答卷，交卷后这里就能看分析' : '还没有考试'" />
    </div>
  </div>
</template>

<style scoped>
.scores {
  min-height: 300px;
}
.pick {
  width: 260px;
  margin-right: 4px;
}
.n {
  float: right;
  margin-left: 16px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.empty {
  padding: 40px 0;
}
</style>
