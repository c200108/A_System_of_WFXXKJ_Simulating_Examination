<script setup>
/**
 * 趣味打字游戏总开关（2.37.3）：管理员在「系统设置」（经典版在「我的账号」）里开关，全站生效。
 * 关着时学生打字页只有专注模式，不下载小游戏的代码和素材；学生点「专注模式」会提示老师没开。
 */
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { api } from '../api'

const on = ref(false)
const ready = ref(false)
const saving = ref(false)

onMounted(async () => {
  try {
    on.value = !!(await api.typingGamesSwitch()).enabled
    ready.value = true
  } catch (e) {
    /* 读不到就不让改，免得误关 */
  }
})

async function change(v) {
  saving.value = true
  try {
    on.value = !!(await api.setTypingGamesSwitch(v)).enabled
    ElMessage.success(on.value ? '已开启趣味打字游戏' : '已关闭趣味打字游戏')
  } catch (e) {
    on.value = !v
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="tgs">
    <el-switch :model-value="on" :disabled="!ready" :loading="saving" @update:model-value="change" />
    <span>{{ on ? '已开启：学生可以关掉专注模式，右边出现闯关小游戏' : '已关闭：打字页只有专注模式，不加载小游戏' }}</span>
  </div>
</template>

<style scoped>
.tgs {
  display: flex;
  align-items: center;
}
.tgs span {
  margin-left: 12px;
  color: var(--el-text-color-regular);
}
</style>
