<script setup>
/** 一条消息：头像、姓名、气泡（文字 / 图片 / 文件）、引用、转发标记、已读回执，悬停出操作按钮 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import ChatAvatar from './ChatAvatar.vue'
import V2Icon from '../v2/V2Icon.vue'
import { TYPE_COLOR, TYPE_ICON, canPreview, thumbOf, viewer } from './files'
import { fmtSize } from './upload'
import { chatApi } from './chatApi'

const props = defineProps({
  msg: { type: Object, required: true },
  me: { type: Number, default: 0 },
  conv: { type: Object, required: true },
  highlight: { type: Boolean, default: false }
})
const emit = defineEmits(['reply', 'forward', 'edit', 'recall', 'hide', 'readers', 'jump', 'preview', 'download', 'user', 'copy'])

const mine = computed(() => props.msg.sender && props.msg.sender.id === props.me)
const isGroup = computed(() => props.conv.kind !== 'direct')
const byId = computed(() => {
  const o = {}
  for (const m of props.conv.members || []) o[m.id] = m
  return o
})
const myRole = computed(() => props.conv.role)

const time = computed(() => {
  const s = props.msg.created_at || ''
  return s.slice(11, 16)
})

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}
// 文字消息：转义后把网址变成链接、@ 到的人高亮
const html = computed(() => {
  let s = esc(props.msg.content || '')
  s = s.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>')
  for (const id of props.msg.mentions || []) {
    const m = byId.value[id]
    if (!m) continue
    const tag = esc('@' + m.name)
    s = s.split(tag).join(`<span class="cm-at${id === props.me ? ' me' : ''}">${tag}</span>`)
  }
  return s.replace(/\n/g, '<br>')
})

// 已读回执：自己发的消息显示「已读 / 未读」或「n 人已读」
const receipt = computed(() => {
  if (!mine.value || props.msg.recalled) return ''
  const others = (props.conv.members || []).filter(m => m.id !== props.me)
  if (!others.length) return ''
  const n = others.filter(m => (m.last_read_id || 0) >= props.msg.id).length
  if (!isGroup.value) return n ? '已读' : '未读'
  return n >= others.length ? '全部已读' : `${n} 人已读`
})

const canEdit = computed(() => mine.value && props.msg.kind === 'text' && !props.msg.recalled)
const canRecall = computed(() => {
  if (props.msg.recalled) return false
  if (mine.value) {
    if (['owner', 'admin'].includes(myRole.value) && isGroup.value) return true
    const t = new Date(String(props.msg.created_at).replace(' ', 'T')).getTime()
    return Date.now() - t < 120 * 1000
  }
  if (!isGroup.value) return false
  const sender = byId.value[props.msg.sender?.id]
  return myRole.value === 'owner' || (myRole.value === 'admin' && (!sender || sender.role === 'member'))
})

// 图片缩略图（签名链接）
const thumb = ref('')
async function loadThumb() {
  if (props.msg.kind !== 'image' || !props.msg.file || props.msg.file.expired || props.msg.recalled) return
  try {
    thumb.value = (await thumbOf(props.msg.id)).thumb
  } catch {
    thumb.value = ''
  }
}
onMounted(loadThumb)
watch(() => props.msg.file && props.msg.file.expired, loadThumb)
async function openImage() {
  try {
    const t = await thumbOf(props.msg.id)
    viewer.urls = [t.inline]
    viewer.index = 0
    viewer.show = true
  } catch {
    /* 链接拿不到时 thumbOf 已经弹过错了 */
  }
}

// 音视频在线播放（2.36.1）：点「播放」在气泡里展开播放器；浏览器放不了的格式服务器转好码再放
const media = reactive({ kind: '', url: '', tip: '', busy: false })
const PLAY_TIP = {
  working: '服务器正在转换格式，稍后再点播放',
  failed: '这个文件没法转换成可播放的格式，请下载后用播放器打开',
  unavailable: '服务器没有装转码组件，这种格式请下载后播放'
}
async function play() {
  if (media.kind) return closeMedia()
  media.busy = true
  try {
    const l = await chatApi.link(props.msg.id)
    if (l.play_state === 'ready') {
      Object.assign(media, { kind: l.play, url: l.play_url, tip: '' })
    } else {
      media.tip = PLAY_TIP[l.play_state] || '这个文件不能在线播放'
    }
  } catch {
    /* 拿不到链接时接口已经弹过错 */
  } finally {
    media.busy = false
  }
}
function closeMedia() {
  Object.assign(media, { kind: '', url: '', tip: '' })
}

function onCmd(cmd) {
  emit(cmd, props.msg)
}
</script>

<template>
  <!-- 系统提示 -->
  <div v-if="msg.kind === 'system'" class="cm-sys">{{ msg.content }}</div>
  <!-- 撤回 -->
  <div v-else-if="msg.recalled" class="cm-sys">{{ mine ? '你' : msg.sender?.name }} 撤回了一条消息</div>

  <div v-else class="cm" :class="{ mine, hl: highlight }" :data-mid="msg.id">
    <ChatAvatar class="cm-av" :name="msg.sender?.name" :avatar="msg.sender?.avatar" :size="36" @click="emit('user', msg.sender)" />
    <div class="cm-main">
      <div class="cm-meta">
        <span v-if="isGroup && !mine" class="cm-name" @click="emit('user', msg.sender)">{{ msg.sender?.name }}</span>
        <span v-if="byId[msg.sender?.id]?.role === 'owner' && isGroup" class="cm-role">群主</span>
        <span v-else-if="byId[msg.sender?.id]?.role === 'admin' && isGroup" class="cm-role adm">管理员</span>
        <span class="cm-time">{{ time }}</span>
      </div>
      <div class="cm-row">
        <div class="cm-bub" :class="['k-' + msg.kind]">
          <div v-if="msg.forward_from" class="cm-fwd">转发自 {{ msg.forward_from }}</div>
          <div v-if="msg.reply" class="cm-quote" @click="emit('jump', msg.reply.id)">
            <b>{{ msg.reply.sender_name }}</b>{{ msg.reply.sender_name ? '：' : '' }}{{ msg.reply.text }}
          </div>

          <div v-if="msg.kind === 'text'" class="cm-text" v-html="html" />

          <template v-else-if="msg.kind === 'image'">
            <div v-if="msg.file?.expired" class="cm-gone">图片已过期被清理</div>
            <img v-else-if="thumb" class="cm-img" :src="thumb" alt="" @click="openImage" />
            <div v-else class="cm-imgph">图片加载中…</div>
          </template>

          <div v-else-if="msg.kind === 'file'" class="cm-file" :class="{ gone: msg.file?.expired }">
            <span class="cf-ic" :style="{ background: TYPE_COLOR[msg.file?.type] || TYPE_COLOR.other }">{{ TYPE_ICON[msg.file?.type] || TYPE_ICON.other }}</span>
            <div class="cf-tx">
              <b :title="msg.file?.name">{{ msg.file?.name }}</b>
              <span v-if="msg.file?.expired">文件已过期被清理</span>
              <span v-else>{{ fmtSize(msg.file?.size) }}</span>
            </div>
            <div v-if="!msg.file?.expired" class="cf-btn">
              <a v-if="msg.file?.type === 'media'" href="javascript:;" @click="play">{{ media.kind ? '收起' : media.busy ? '打开中' : '播放' }}</a>
              <a v-else-if="canPreview(msg.file?.type)" href="javascript:;" @click="emit('preview', msg)">预览</a>
              <a href="javascript:;" @click="emit('download', msg)">下载</a>
            </div>
          </div>
          <video v-if="media.kind === 'video'" class="cm-video" :src="media.url" controls autoplay playsinline preload="metadata" />
          <audio v-else-if="media.kind === 'audio'" class="cm-audio" :src="media.url" controls autoplay preload="metadata" />
          <div v-if="media.tip" class="cm-mtip">{{ media.tip }}</div>
          <span v-if="msg.edited" class="cm-ed">（已编辑）</span>
        </div>

        <div class="cm-ops">
          <button type="button" title="回复" @click="emit('reply', msg)"><V2Icon name="back" :size="16" /></button>
          <el-dropdown trigger="click" @command="onCmd">
            <button type="button" title="更多"><V2Icon name="more" :size="16" /></button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="reply">回复</el-dropdown-item>
                <el-dropdown-item command="forward">转发</el-dropdown-item>
                <el-dropdown-item v-if="msg.kind === 'text'" command="copy">复制</el-dropdown-item>
                <el-dropdown-item v-if="canEdit" command="edit">编辑</el-dropdown-item>
                <el-dropdown-item v-if="canRecall" command="recall">撤回</el-dropdown-item>
                <el-dropdown-item command="hide">删除（只对自己）</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>
      <div v-if="receipt" class="cm-rc" :class="{ done: receipt === '已读' || receipt === '全部已读' }"
           @click="isGroup && emit('readers', msg)">{{ receipt }}</div>
    </div>
  </div>
</template>
