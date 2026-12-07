<script setup>
/**
 * 考试工作台。把考试、打字学情两件事收在一页里，
 * 默认都收着，点按钮才展开。（练习文本挪到了题库工作台）
 *
 * 三个功能的代码原封不动 —— 这里只是换了个摆放方式。
 * 以后再加一个模块，往 panels 里加一项就行。
 */
import { defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PanelGroup from '../components/PanelGroup.vue'
import { isV2 } from '../uiLayout'

// v2：考试、打字学情是侧栏上的两页，这里只放考试管理；老地址 ?panel=typing 转到打字学情页
const route = useRoute()
const router = useRouter()
if (isV2.value && route.query.panel === 'typing') {
  const { panel, ...rest } = route.query
  router.replace({ path: '/js/typing', query: rest })
}
const ExamsPage = defineAsyncComponent(() => import('./Exams.vue'))

const panels = [
  {
    key: 'exams',
    icon: '📋',
    label: '考试管理',
    desc: '发布考试、看成绩、导出',
    component: defineAsyncComponent(() => import('./Exams.vue'))
  },
  {
    key: 'typing',
    icon: '⌨',
    label: '打字学情',
    desc: '成绩排名、正确率分布',
    component: defineAsyncComponent(() => import('./TypingAdmin.vue'))
  }
]
</script>

<template>
  <ExamsPage v-if="isV2" />
  <PanelGroup v-else :panels="panels" storage-key="exam-hub" default-key="exams" />
</template>
