<script setup>
/** 搜索聊天记录：关键词、发送人、日期；范围可选当前会话或全部会话。点结果跳到那条消息。 */
import { computed, onMounted, ref, watch } from 'vue'
import { chatApi } from './chatApi'
import ChatAvatar from './ChatAvatar.vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  conv: { type: Object, default: null }
})
const emit = defineEmits(['close', 'jump'])

const scope = ref('all')
const q = ref('')
const sender = ref(null)
const range = ref([])
const items = ref([])
const searched = ref(false)
const loading = ref(false)
const people = ref([])

watch(
  () => props.show,
  v => {
    if (v) {
      scope.value = props.conv ? 'conv' : 'all'
      items.value = []
      searched.value = false
    }
  }
)
onMounted(async () => {
  people.value = await chatApi.contacts('')
})
const senders = computed(() => (scope.value === 'conv' && props.conv ? props.conv.members : people.value))

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}
function mark(text) {
  const s = esc(text || '')
  const k = q.value.trim()
  if (!k) return s
  return s.split(esc(k)).join(`<mark>${esc(k)}</mark>`)
}

async function go() {
  loading.value = true
  try {
    const [a, b] = range.value || []
    const r = await chatApi.search({
      q: q.value.trim(),
      sender_id: sender.value || undefined,
      date_from: a || '',
      date_to: b || '',
      conv_id: scope.value === 'conv' && props.conv ? props.conv.id : undefined
    })
    items.value = r.items
    searched.value = true
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <el-dialog :model-value="show" title="搜索聊天记录" width="640px" append-to-body @close="emit('close')">
    <div class="csr-f">
      <el-radio-group v-model="scope" size="small">
        <el-radio-button v-if="conv" value="conv">当前会话</el-radio-button>
        <el-radio-button value="all">全部会话</el-radio-button>
      </el-radio-group>
      <el-input v-model="q" placeholder="关键词（消息内容或文件名）" clearable class="csr-q" @keyup.enter="go" />
    </div>
    <div class="csr-f">
      <el-select v-model="sender" placeholder="发送人" clearable filterable class="csr-s">
        <el-option v-for="m in senders" :key="m.id" :label="m.name" :value="m.id" />
      </el-select>
      <el-date-picker v-model="range" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" class="csr-d" />
      <el-button type="primary" :loading="loading" @click="go">搜索</el-button>
    </div>
    <div class="csr-list">
      <p v-if="searched && !items.length" class="csd-empty">没有找到</p>
      <div v-for="m in items" :key="m.id" class="csr-it" @click="emit('jump', m)">
        <ChatAvatar :name="m.sender?.name" :avatar="m.sender?.avatar" :size="30" />
        <div class="csr-tx">
          <div class="csr-h"><b>{{ m.sender?.name }}</b><span v-if="scope === 'all'"> · {{ m.conv_name }}</span><i>{{ (m.created_at || '').replace('T', ' ').slice(0, 16) }}</i></div>
          <div class="csr-c" v-html="m.kind === 'text' ? mark(m.content) : (m.kind === 'image' ? '[图片] ' : '[文件] ') + mark(m.file?.name)" />
        </div>
      </div>
    </div>
  </el-dialog>
</template>
