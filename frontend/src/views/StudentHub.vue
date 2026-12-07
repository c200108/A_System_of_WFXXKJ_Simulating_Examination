<script setup>
/**
 * 学生工作台。学生账号和班级是一件事的两面 —— 导名单要先有班、看班要看班里的人，
 * 以前分成两个顶栏菜单，来回跳。经典版收在一页里，摆法和「题库」「考试」一致；
 * v2 侧栏上本来就分开两项，这里只放学生管理，班级在 /js/classes。
 */
import { defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PanelGroup from '../components/PanelGroup.vue'
import { isV2 } from '../uiLayout'

// v2：学生、班级是侧栏上的两页，这里只放学生管理；老地址 ?panel=classes 转到班级页
const route = useRoute()
const router = useRouter()
if (isV2.value && route.query.panel === 'classes') {
  const { panel, ...rest } = route.query
  router.replace({ path: '/js/classes', query: rest })
}
const StudentsPage = defineAsyncComponent(() => import('./Students.vue'))

const panels = [
  {
    key: 'students',
    icon: '🧑',
    label: '学生管理',
    desc: '建号、导入名单、批量操作',
    component: defineAsyncComponent(() => import('./Students.vue'))
  },
  {
    key: 'classes',
    icon: '🏫',
    label: '班级管理',
    desc: '建班、分配老师、班级详情',
    component: defineAsyncComponent(() => import('./Classes.vue'))
  }
]
</script>

<template>
  <StudentsPage v-if="isV2" />
  <PanelGroup v-else :panels="panels" storage-key="student-hub" default-key="students" />
</template>
