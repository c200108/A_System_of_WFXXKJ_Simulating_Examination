<script setup>
/**
 * 输入区：表情、图片、文件、@某人；回车发送、Shift+回车换行；可以直接粘贴截图。
 * 回复、编辑时上面多一条提示。
 */
import { computed, nextTick, ref, watch } from 'vue'
import V2Icon from '../v2/V2Icon.vue'
import ChatAvatar from './ChatAvatar.vue'
import { EMOJI } from './emoji'

const props = defineProps({
  conv: { type: Object, required: true },
  me: { type: Number, default: 0 },
  replyTo: { type: Object, default: null },
  editing: { type: Object, default: null }
})
const emit = defineEmits(['send', 'files', 'cancel-reply', 'save-edit', 'cancel-edit'])

const text = ref('')
const box = ref()
const imgInput = ref()
const fileInput = ref()
const showEmoji = ref(false)
const atOpen = ref(false)
const atQuery = ref('')
const atStart = ref(-1)
const atIndex = ref(0)

const canSend = computed(() => props.conv.can_send)
const isGroup = computed(() => props.conv.kind !== 'direct')
const others = computed(() => (props.conv.members || []).filter(m => m.id !== props.me))
const atList = computed(() => {
  const q = atQuery.value.trim()
  return others.value.filter(m => !q || (m.name || '').includes(q) || (m.username || '').includes(q)).slice(0, 8)
})

watch(
  () => props.editing,
  v => {
    if (v) {
      text.value = v.content || ''
      focus()
    }
  }
)
watch(
  () => props.replyTo,
  v => v && focus()
)
watch(
  () => props.conv.id,
  () => {
    text.value = ''
    atOpen.value = false
  }
)

function focus() {
  nextTick(() => box.value?.focus())
}

function insert(s) {
  const el = box.value
  if (!el) {
    text.value += s
    return
  }
  const a = el.selectionStart ?? text.value.length
  const b = el.selectionEnd ?? a
  text.value = text.value.slice(0, a) + s + text.value.slice(b)
  nextTick(() => {
    el.focus()
    el.selectionStart = el.selectionEnd = a + s.length
  })
}

function pickEmoji(e) {
  insert(e)
  showEmoji.value = false
}

// ------------------------------------------------ @某人
function onInput() {
  if (!isGroup.value) return
  const el = box.value
  const pos = el ? el.selectionStart : text.value.length
  const before = text.value.slice(0, pos)
  const i = before.lastIndexOf('@')
  if (i >= 0 && !/\s/.test(before.slice(i + 1)) && pos - i <= 12) {
    atStart.value = i
    atQuery.value = before.slice(i + 1)
    atOpen.value = atList.value.length > 0
    atIndex.value = 0
  } else {
    atOpen.value = false
  }
}
function pickAt(m) {
  const el = box.value
  const pos = el ? el.selectionStart : text.value.length
  const start = atStart.value >= 0 ? atStart.value : pos
  const s = `@${m.name} `
  text.value = text.value.slice(0, start) + s + text.value.slice(pos)
  atOpen.value = false
  nextTick(() => {
    el?.focus()
    if (el) el.selectionStart = el.selectionEnd = start + s.length
  })
}
function atButton() {
  atStart.value = -1
  insert('@')
  nextTick(onInput)
}

function mentionsOf(s) {
  return others.value.filter(m => s.includes('@' + m.name)).map(m => m.id)
}

// ------------------------------------------------ 发送
function submit() {
  const s = text.value.replace(/\s+$/, '')
  if (!s.trim()) return
  if (props.editing) {
    emit('save-edit', s)
  } else {
    emit('send', { content: s, mentions: mentionsOf(s), reply_to_id: props.replyTo ? props.replyTo.id : null })
  }
  text.value = ''
}

function onKey(e) {
  if (atOpen.value) {
    if (e.key === 'ArrowDown') {
      atIndex.value = (atIndex.value + 1) % atList.value.length
      e.preventDefault()
      return
    }
    if (e.key === 'ArrowUp') {
      atIndex.value = (atIndex.value - 1 + atList.value.length) % atList.value.length
      e.preventDefault()
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      pickAt(atList.value[atIndex.value])
      e.preventDefault()
      return
    }
    if (e.key === 'Escape') {
      atOpen.value = false
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.isComposing) {
    e.preventDefault()
    submit()
  } else if (e.key === 'Escape') {
    if (props.editing) emit('cancel-edit')
    else if (props.replyTo) emit('cancel-reply')
  }
}

function onPaste(e) {
  const items = (e.clipboardData && e.clipboardData.files) || []
  if (items.length) {
    e.preventDefault()
    emit('files', Array.from(items))
  }
}
function onPick(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  if (files.length) emit('files', files)
}
defineExpose({ focus, insert })
</script>

<template>
  <div class="cc">
    <div v-if="!canSend" class="cc-ro">
      <V2Icon name="info" :size="16" /> 这是只读频道，只有群主和管理员能发言
    </div>
    <template v-else>
      <div v-if="replyTo" class="cc-bar">
        <span>回复 <b>{{ replyTo.sender?.name }}</b>：{{ replyTo.kind === 'text' ? replyTo.content : replyTo.kind === 'image' ? '[图片]' : '[文件] ' + (replyTo.file?.name || '') }}</span>
        <a href="javascript:;" @click="emit('cancel-reply')"><V2Icon name="close" :size="15" /></a>
      </div>
      <div v-if="editing" class="cc-bar edit">
        <span>正在编辑消息（Esc 取消）</span>
        <a href="javascript:;" @click="emit('cancel-edit')"><V2Icon name="close" :size="15" /></a>
      </div>
      <div class="cc-tools">
        <el-popover v-model:visible="showEmoji" placement="top-start" :width="332" trigger="click">
          <template #reference>
            <button type="button" class="cc-tb" title="表情">😊</button>
          </template>
          <div class="cc-emoji">
            <span v-for="e in EMOJI" :key="e" @click="pickEmoji(e)">{{ e }}</span>
          </div>
        </el-popover>
        <button type="button" class="cc-tb" title="发送图片" :disabled="!!editing" @click="imgInput.click()">
          <V2Icon name="file" :size="18" /><i>图片</i>
        </button>
        <button type="button" class="cc-tb" title="发送文件（可以直接拖进聊天窗口）" :disabled="!!editing" @click="fileInput.click()">
          <V2Icon name="folder" :size="18" /><i>文件</i>
        </button>
        <button v-if="isGroup" type="button" class="cc-tb" title="@某人" @click="atButton"><b>@</b></button>
        <input ref="imgInput" type="file" accept="image/*" multiple hidden @change="onPick" />
        <input ref="fileInput" type="file" multiple hidden @change="onPick" />
      </div>
      <div class="cc-in">
        <div v-if="atOpen" class="cc-at">
          <div v-for="(m, i) in atList" :key="m.id" class="cc-ati" :class="{ on: i === atIndex }" @mousedown.prevent="pickAt(m)">
            <ChatAvatar :name="m.name" :avatar="m.avatar" :size="24" />
            <span>{{ m.name }}</span>
          </div>
        </div>
        <textarea
          ref="box"
          v-model="text"
          class="cc-box"
          :placeholder="editing ? '修改消息内容' : '输入消息，回车发送，Shift + 回车换行；可粘贴截图'"
          maxlength="5000"
          @keydown="onKey"
          @input="onInput"
          @paste="onPaste"
        />
      </div>
      <div class="cc-foot">
        <span class="cc-hint">{{ text.length > 4500 ? `${text.length} / 5000` : '' }}</span>
        <el-button v-if="editing" @click="emit('cancel-edit')">取消</el-button>
        <el-button type="primary" :disabled="!text.trim()" @click="submit">{{ editing ? '保存' : '发送' }}</el-button>
      </div>
    </template>
  </div>
</template>
