<script setup>
/**
 * 教师后台外壳的切换器（2.35.0）：按界面版本挑 v1 经典顶栏或 v2 侧栏外壳。
 * 两个外壳里放的是同一套页面（router-view），功能、接口完全一样。
 */
import { defineAsyncComponent } from 'vue'
import { isV2 } from '../uiLayout'
import TeacherLayout from './TeacherLayout.vue'

const TeacherLayoutV2 = defineAsyncComponent(() => import('./TeacherLayoutV2.vue'))
</script>

<template>
  <TeacherLayoutV2 v-if="isV2" />
  <TeacherLayout v-else />
</template>
