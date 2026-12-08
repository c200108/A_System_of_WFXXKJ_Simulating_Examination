<script setup>
/** 选人：通讯录列表 + 按姓名查找 + 勾选（建群、邀请入群用）。exclude 里的人显示「已在会话中」不能选。 */
import { computed, onMounted, ref } from 'vue'
import { chatApi } from './chatApi'
import ChatAvatar from './ChatAvatar.vue'

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  exclude: { type: Array, default: () => [] }
})
const emit = defineEmits(['update:modelValue'])

const all = ref([])
const q = ref('')
onMounted(async () => {
  all.value = (await chatApi.contacts('')).filter(u => !u.me)
})
const shown = computed(() => {
  const s = q.value.trim()
  return all.value.filter(u => !s || u.name.includes(s) || (u.username || '').includes(s))
})
function toggle(u) {
  if (props.exclude.includes(u.id)) return
  const set = new Set(props.modelValue)
  set.has(u.id) ? set.delete(u.id) : set.add(u.id)
  emit('update:modelValue', [...set])
}
</script>

<template>
  <div class="cpp">
    <el-input v-model="q" placeholder="按姓名查找" clearable />
    <div class="cpp-n">已选 {{ modelValue.length }} 人</div>
    <div class="cpp-list">
      <div v-for="u in shown" :key="u.id" class="cpp-it" :class="{ dis: exclude.includes(u.id) }" @click="toggle(u)">
        <el-checkbox :model-value="exclude.includes(u.id) || modelValue.includes(u.id)" :disabled="exclude.includes(u.id)" @click.stop @change="toggle(u)" />
        <ChatAvatar :name="u.name" :avatar="u.avatar" :size="28" :online="u.online" />
        <span class="cpp-nm">{{ u.name }}</span>
        <span class="cpp-sub">{{ exclude.includes(u.id) ? '已在会话中' : u.bio || u.grade_class }}</span>
      </div>
      <p v-if="!shown.length" class="csd-empty">没有找到</p>
    </div>
  </div>
</template>
