<script setup>
/**
 * 学生平台外壳的切换器（2.35.0）：按界面版本挑 v1 或 v2 外壳，里面的页面是同一套。
 */
import { defineAsyncComponent } from 'vue'
import { isV2 } from '../uiLayout'
import StudentLayout from './StudentLayout.vue'

const StudentLayoutV2 = defineAsyncComponent(() => import('./StudentLayoutV2.vue'))
</script>

<template>
  <StudentLayoutV2 v-if="isV2" />
  <StudentLayout v-else />
</template>
