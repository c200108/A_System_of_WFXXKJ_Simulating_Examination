<script setup>
/** 转发：勾选要转发到的会话（只读频道里不是管理员的不能选） */
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { chatApi } from './chatApi'
import { chat } from './store'
import ChatAvatar from './ChatAvatar.vue'

const props = defineProps({ msg: { type: Object, default: null } })
const emit = defineEmits(['close'])
const picked = ref([])
const q = ref('')
const saving = ref(false)
watch(() => props.msg, () => (picked.value = []))
const list = computed(() => chat.convs.filter(c => (c.kind !== 'channel' || ['owner', 'admin'].includes(c.role)) && (!q.value.trim() || c.name.includes(q.value.trim()))))
function toggle(c) {
  const i = picked.value.indexOf(c.id)
  i >= 0 ? picked.value.splice(i, 1) : picked.value.push(c.id)
}
async function go() {
  saving.value = true
  try {
    const r = await chatApi.forward(props.msg.id, picked.value)
    ElMessage.success(`已转发到 ${r.sent} 个会话`)
    emit('close')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog :model-value="!!msg" title="转发到" width="440px" append-to-body @close="emit('close')">
    <el-input v-model="q" placeholder="查找会话" clearable />
    <div class="cpp-list" style="margin-top: 10px">
      <div v-for="c in list" :key="c.id" class="cpp-it" @click="toggle(c)">
        <el-checkbox :model-value="picked.includes(c.id)" @click.stop @change="toggle(c)" />
        <ChatAvatar :name="c.name" :avatar="c.peer?.avatar" :kind="c.kind === 'direct' ? 'user' : c.kind" :size="28" />
        <span class="cpp-nm">{{ c.name }}</span>
      </div>
    </div>
    <template #footer>
      <el-button @click="emit('close')">取消</el-button>
      <el-button type="primary" :disabled="!picked.length" :loading="saving" @click="go">转发（{{ picked.length }}）</el-button>
    </template>
  </el-dialog>
</template>
