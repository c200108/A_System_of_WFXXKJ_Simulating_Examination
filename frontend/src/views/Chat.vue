<script setup>
/**
 * 实时通讯（2.36.0）：教师之间的私聊、群聊、只读频道，互传文件。
 *
 *   左：会话列表（置顶在前、未读数、@我）/ 通讯录
 *   中：消息（往上滚加载更早的）、输入区
 *   右：成员与设置 / 群文件（可收起）
 *
 * 连接、未读数、提醒在 chat/store.js（整个教师后台共用一条 WebSocket），这里只订阅事件。
 */
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { currentUser, isAdmin } from '../auth'
import { chatApi } from '../chat/chatApi'
import {
  askPopupPermission,
  chat,
  loadConvs,
  markRead,
  onEvent,
  popupSupported,
  prefs,
  savePrefs,
  startChat
} from '../chat/store'
import { uploadFile, IMAGE_EXTS, extOf, fmtSize } from '../chat/upload'
import { downloadFile, previewFile, viewer } from '../chat/files'
import ChatAvatar from '../chat/ChatAvatar.vue'
import MsgItem from '../chat/MsgItem.vue'
import Composer from '../chat/Composer.vue'
import SidePanel from '../chat/SidePanel.vue'
import PeoplePicker from '../chat/PeoplePicker.vue'
import ForwardDialog from '../chat/ForwardDialog.vue'
import SearchDialog from '../chat/SearchDialog.vue'
import ProfileDialog from '../chat/ProfileDialog.vue'
import AdminDialog from '../chat/AdminDialog.vue'
import { useV2Head } from '../v2/store'
import V2Icon from '../v2/V2Icon.vue'
import '../chat/chat.css'

// 不要页头标题和说明，整屏留给聊天窗口；原来页头上的按钮移到左栏标签那一行
useV2Head(() => ({ hide: true }))

const route = useRoute()
const router = useRouter()
const me = computed(() => currentUser.value?.id || 0)

// ------------------------------------------------ 左栏
const leftTab = ref('convs')
const filter = ref('')
const convs = computed(() => {
  const s = filter.value.trim()
  return chat.convs.filter(c => !s || (c.name || '').includes(s))
})
const contacts = ref([])
async function loadContacts() {
  contacts.value = await chatApi.contacts('')
}
const shownContacts = computed(() => {
  const s = filter.value.trim()
  return contacts.value.filter(u => !s || u.name.includes(s) || (u.username || '').includes(s))
})
watch(leftTab, t => t === 'contacts' && loadContacts())

function when(s) {
  if (!s) return ''
  const d = new Date(String(s).replace(' ', 'T'))
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return s.slice(11, 16)
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return '昨天'
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`
  return s.slice(0, 10)
}

// ------------------------------------------------ 当前会话
const conv = ref(null)
const msgs = ref([])
const hasMore = ref(false)
const hasNewer = ref(false)
const loadingMsgs = ref(false)
const loadingOlder = ref(false)
const highlightId = ref(0)
const replyTo = ref(null)
const editing = ref(null)
const side = ref(false)
const sideTab = ref('info')
const list = ref()
const composer = ref()

async function openConv(id, around = 0) {
  if (!id) return
  chat.activeId = id
  if (String(route.query.c || '') !== String(id)) router.replace({ query: { ...route.query, c: id } })
  replyTo.value = null
  editing.value = null
  loadingMsgs.value = true
  try {
    const [d, m] = await Promise.all([chatApi.conv(id), chatApi.messages(id, around ? { around, limit: 60 } : { limit: 50 })])
    if (chat.activeId !== id) return
    conv.value = d
    msgs.value = m.items
    hasMore.value = m.has_more
    hasNewer.value = !!m.has_newer
    await nextTick()
    stick = !around
    if (around) jumpTo(around)
    else scrollBottom()
    readIfVisible()
  } catch {
    if (chat.activeId === id) closeConv()
  } finally {
    loadingMsgs.value = false
  }
}
function closeConv() {
  chat.activeId = 0
  conv.value = null
  msgs.value = []
  const q = { ...route.query }
  delete q.c
  router.replace({ query: q })
}

function scrollBottom() {
  const el = list.value
  if (el) el.scrollTop = el.scrollHeight
}
function nearBottom() {
  const el = list.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120
}
function readIfVisible() {
  if (!conv.value || hasNewer.value || document.hidden) return
  const last = msgs.value[msgs.value.length - 1]
  if (last) markRead(conv.value.id, last.id)
}

async function loadOlder() {
  if (!conv.value || !hasMore.value || loadingOlder.value || !msgs.value.length) return
  loadingOlder.value = true
  const el = list.value
  const h = el.scrollHeight
  try {
    const r = await chatApi.messages(conv.value.id, { before: msgs.value[0].id, limit: 50 })
    msgs.value = r.items.concat(msgs.value)
    hasMore.value = r.has_more
    await nextTick()
    el.scrollTop = el.scrollHeight - h
  } finally {
    loadingOlder.value = false
  }
}
async function loadNewer() {
  if (!conv.value || !msgs.value.length) return
  const r = await chatApi.messages(conv.value.id, { after: msgs.value[msgs.value.length - 1].id, limit: 200 })
  const have = new Set(msgs.value.map(m => m.id))
  msgs.value = msgs.value.concat(r.items.filter(m => !have.has(m.id)))
  hasNewer.value = !!r.has_newer
  readIfVisible()
}
async function backToLatest() {
  await openConv(conv.value.id)
}
// 图片是后加载的：加载完把列表撑高了，原来停在最底下的要继续停在最底下
let stick = true
function onImgLoad() {
  if (stick) scrollBottom()
}
// 右栏展开、窗口变窄时文字重新换行，列表变高：同样保持在最底下（ResizeObserver Chrome 64 起就有）
const inner = ref()
let ro = null
watch(inner, el => {
  if (ro) ro.disconnect()
  if (el && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => stick && scrollBottom())
    ro.observe(el)
  }
})
function onScroll() {
  const el = list.value
  if (!el) return
  stick = nearBottom()
  if (el.scrollTop < 60) loadOlder()
  if (hasNewer.value && nearBottom()) loadNewer()
  else if (nearBottom()) readIfVisible()
}

async function jumpTo(id) {
  if (!msgs.value.find(m => m.id === id)) {
    await openConv(conv.value.id, id)
    return
  }
  await nextTick()
  const el = list.value?.querySelector(`[data-mid="${id}"]`)
  if (el) {
    el.scrollIntoView({ block: 'center' })
    highlightId.value = id
    setTimeout(() => highlightId.value === id && (highlightId.value = 0), 2000)
  } else {
    ElMessage.info('这条消息已删除或已过期')
  }
}

const dayOf = s => String(s || '').slice(0, 10)
function dayLabel(s) {
  const d = dayOf(s)
  const today = new Date()
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  return d === iso ? '今天' : d
}

// ------------------------------------------------ 实时事件
let off = null
function onEv(ev) {
  if (ev.type === 'reconnected') {
    if (conv.value) {
      chatApi.conv(conv.value.id).then(d => (conv.value = d)).catch(() => closeConv())
      if (!hasNewer.value) loadNewer()
    }
    return
  }
  const d = ev.data || {}
  if (!conv.value || d.conv_id !== conv.value.id) return
  if (ev.type === 'msg') {
    if (hasNewer.value || msgs.value.find(m => m.id === d.id)) return
    const stick = nearBottom() || (d.sender && d.sender.id === me.value)
    msgs.value.push(d)
    if (stick) nextTick(scrollBottom)
    if (!document.hidden) readIfVisible()
  } else if (ev.type === 'msg_upd') {
    const i = msgs.value.findIndex(m => m.id === d.id)
    if (i >= 0) msgs.value.splice(i, 1, d)
  } else if (ev.type === 'read') {
    const m = conv.value.members.find(x => x.id === d.user_id)
    if (m) m.last_read_id = Math.max(m.last_read_id || 0, d.last_read_id)
  } else if (ev.type === 'me') {
    if (d.hide) msgs.value = msgs.value.filter(m => m.id !== d.hide)
    if (d.pinned !== undefined) conv.value = { ...conv.value, pinned: d.pinned, muted: d.muted }
  } else if (ev.type === 'conv') {
    if (d.what === 'gone') {
      ElMessage.warning(d.dissolved ? `「${conv.value.name}」已解散` : `你已不在「${conv.value.name}」里`)
      closeConv()
    } else {
      chatApi.conv(conv.value.id).then(x => (conv.value = x)).catch(() => {})
    }
  }
}
function onVisible() {
  if (!document.hidden) readIfVisible()
}

// ------------------------------------------------ 发消息
async function send(body) {
  const id = conv.value.id
  const out = await chatApi.send(id, { kind: 'text', ...body })
  replyTo.value = null
  if (conv.value && conv.value.id === id && !msgs.value.find(m => m.id === out.id)) {
    if (hasNewer.value) await openConv(id)
    else {
      msgs.value.push(out)
      nextTick(scrollBottom)
    }
  }
}
async function saveEdit(content) {
  const out = await chatApi.edit(editing.value.id, content)
  const i = msgs.value.findIndex(m => m.id === out.id)
  if (i >= 0) msgs.value.splice(i, 1, out)
  editing.value = null
}

// 文件：先算校验值、能秒传就秒传，否则分片传，传完发消息
const uploads = ref([])
function sendFiles(files) {
  if (!conv.value || !conv.value.can_send) return
  const convId = conv.value.id
  for (const f of files) {
    if (!f.size) {
      ElMessage.warning(`「${f.name}」是空文件，没有发送`)
      continue
    }
    const name = f.name || `截图-${Date.now()}.png`
    const task = uploadFile(f)
    const item = reactive({ key: Math.random(), name, size: f.size, task })
    uploads.value.push(item)
    task.done
      .then(r =>
        chatApi.send(convId, {
          kind: IMAGE_EXTS.includes(extOf(name)) ? 'image' : 'file',
          blob_token: r.blob_token,
          file_name: name
        })
      )
      .then(out => {
        if (conv.value && conv.value.id === convId && !msgs.value.find(m => m.id === out.id) && !hasNewer.value) {
          msgs.value.push(out)
          nextTick(scrollBottom)
        }
        uploads.value = uploads.value.filter(x => x !== item)
      })
      .catch(() => {
        /* 出错留在列表里显示原因 */
      })
  }
}
function cancelUpload(item) {
  item.task.cancel()
  uploads.value = uploads.value.filter(x => x !== item)
}
const STAGE = { hash: '校验中', upload: '上传中', merge: '合并中', done: '完成', error: '失败' }

const dragOver = ref(false)
function onDrop(e) {
  dragOver.value = false
  const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
  if (files.length) sendFiles(files)
}

// ------------------------------------------------ 消息操作
const forwarding = ref(null)
const readersOf = ref(null)
const readers = ref({ read: [], unread: [] })
async function onAction(kind, m) {
  if (kind === 'reply') {
    editing.value = null
    replyTo.value = m
  } else if (kind === 'forward') {
    forwarding.value = m
  } else if (kind === 'copy') {
    copyText(m.content || '')
  } else if (kind === 'edit') {
    replyTo.value = null
    editing.value = m
  } else if (kind === 'recall') {
    await ElMessageBox.confirm('撤回后所有人都看不到这条消息。', '撤回消息', { type: 'warning', confirmButtonText: '撤回' })
    const out = await chatApi.recall(m.id)
    const i = msgs.value.findIndex(x => x.id === out.id)
    if (i >= 0) msgs.value.splice(i, 1, out)
  } else if (kind === 'hide') {
    await ElMessageBox.confirm('只从你这里删掉，别人仍然看得到。', '删除消息', { type: 'warning', confirmButtonText: '删除' })
    await chatApi.hide(m.id)
    msgs.value = msgs.value.filter(x => x.id !== m.id)
  } else if (kind === 'readers') {
    readersOf.value = m
    readers.value = await chatApi.readers(m.id)
  } else if (kind === 'preview') {
    previewFile(m.id)
  } else if (kind === 'download') {
    downloadFile(m.id)
  }
}
function copyText(s) {
  const ta = document.createElement('textarea')
  ta.value = s
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  try {
    document.execCommand('copy')
    ElMessage.success('已复制')
  } catch {
    ElMessage.warning('复制失败，请手动选中文字复制')
  }
  ta.remove()
}

// ------------------------------------------------ 新建会话、邀请
const creating = reactive({ show: false, kind: 'group', name: '', ids: [], saving: false })
const directPick = reactive({ show: false, ids: [] })
function onNew(cmd) {
  if (cmd === 'direct') {
    directPick.ids = []
    directPick.show = true
    loadContacts()
  } else {
    Object.assign(creating, { show: true, kind: cmd, name: '', ids: [] })
  }
}
async function createConv() {
  if (!creating.name.trim()) {
    ElMessage.warning('请填写名称')
    return
  }
  creating.saving = true
  try {
    const d = await chatApi.createGroup({ kind: creating.kind, name: creating.name.trim(), member_ids: creating.ids })
    creating.show = false
    await loadConvs()
    leftTab.value = 'convs'
    openConv(d.id)
  } finally {
    creating.saving = false
  }
}
async function startDirect(uid) {
  const d = await chatApi.openDirect(uid)
  directPick.show = false
  profileId.value = 0
  await loadConvs()
  leftTab.value = 'convs'
  openConv(d.id)
}
const inviting = reactive({ show: false, ids: [], saving: false })
async function doInvite() {
  inviting.saving = true
  try {
    const r = await chatApi.invite(conv.value.id, inviting.ids)
    conv.value = r
    inviting.show = false
    ElMessage.success(`已邀请 ${r.added} 人`)
  } finally {
    inviting.saving = false
  }
}

// ------------------------------------------------ 弹窗
const searching = ref(false)
const profileId = ref(0)
const adminOpen = ref(false)
function showUser(u) {
  if (u && u.id) profileId.value = u.id
}
async function onSearchJump(m) {
  searching.value = false
  if (!conv.value || conv.value.id !== m.conv_id) await openConv(m.conv_id, m.id)
  else jumpTo(m.id)
}

const perm = ref(popupSupported ? Notification.permission : 'unsupported')
async function enablePopup() {
  perm.value = await askPopupPermission()
  if (perm.value === 'denied') ElMessage.warning('浏览器拒绝了通知权限，可以在地址栏左边的站点设置里打开')
}

// ------------------------------------------------ 生命周期
const narrow = ref(false)
function syncWidth() {
  narrow.value = window.innerWidth < 900
}
onMounted(() => {
  startChat()
  off = onEvent(onEv)
  document.addEventListener('visibilitychange', onVisible)
  syncWidth()
  window.addEventListener('resize', syncWidth)
  const c = Number(route.query.c || 0)
  if (c) openConv(c)
})
onUnmounted(() => {
  if (ro) ro.disconnect()
  off && off()
  chat.activeId = 0
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('resize', syncWidth)
})
watch(
  () => route.query.c,
  c => {
    const id = Number(c || 0)
    if (id && (!conv.value || conv.value.id !== id)) openConv(id)
  }
)
function convAvatarKind(c) {
  return c.kind === 'direct' ? 'user' : c.kind
}
</script>

<template>
  <div class="cht-page">

    <div class="cht" :class="{ narrow, 'has-conv': !!conv }">
      <!-- 左：会话 / 通讯录 -->
      <section class="cht-l">
        <div class="cht-lt">
          <el-input v-model="filter" :placeholder="leftTab === 'convs' ? '查找会话' : '按姓名查找'" clearable>
            <template #prefix><V2Icon name="search" :size="16" /></template>
          </el-input>
          <el-dropdown trigger="click" @command="onNew">
            <el-button type="primary" class="cht-new" title="新建"><V2Icon name="plus" :size="18" /></el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="direct">发起私聊</el-dropdown-item>
                <el-dropdown-item command="group">新建群聊</el-dropdown-item>
                <el-dropdown-item command="channel">新建只读频道</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <div class="csd-tabs cht-ltab">
          <button type="button" :class="{ on: leftTab === 'convs' }" @click="leftTab = 'convs'">会话</button>
          <button type="button" :class="{ on: leftTab === 'contacts' }" @click="leftTab = 'contacts'">通讯录</button>
          <span class="v2-grow" />
          <button type="button" class="v2-ib" title="搜索聊天记录" @click="searching = true"><V2Icon name="search" :size="18" /></button>
          <el-popover placement="bottom-start" :width="330" trigger="click">
            <template #reference>
              <button type="button" class="v2-ib" title="提醒设置"><V2Icon name="bell" :size="18" /></button>
            </template>
            <div class="cnt-set">
              <div class="csd-kv"><span>新消息声音</span><el-switch v-model="prefs.sound" @change="savePrefs" /></div>
              <div class="csd-kv"><span>浏览器弹窗提醒</span><el-switch v-model="prefs.popup" @change="savePrefs" /></div>
              <template v-if="prefs.popup">
                <el-button v-if="perm === 'default'" size="small" type="primary" @click="enablePopup">允许浏览器通知</el-button>
                <p v-else-if="perm === 'denied'" class="csd-tip">浏览器已拒绝通知，可在地址栏左侧的站点设置里打开。</p>
                <p v-else-if="perm === 'unsupported'" class="csd-tip">网站是 http 地址时浏览器不允许弹窗，新消息改为响铃并在标签页标题闪烁提示；网站配置 https 后可用。</p>
                <p v-else class="csd-tip">已开启：切到别的标签页或窗口时，新消息会在屏幕右下角弹出。</p>
              </template>
              <p class="csd-tip">这些设置只对这台电脑的这个浏览器有效。免打扰的会话不提醒（有人 @ 你除外）。</p>
            </div>
          </el-popover>
          <button type="button" class="v2-ib" title="我的资料" @click="profileId = me"><V2Icon name="user" :size="18" /></button>
          <button v-if="isAdmin()" type="button" class="v2-ib" title="聊天管理" @click="adminOpen = true"><V2Icon name="set" :size="18" /></button>
        </div>

        <div v-if="leftTab === 'convs'" class="cht-ls">
          <p v-if="chat.loaded && !convs.length" class="csd-empty">{{ filter ? '没有找到' : '还没有会话，点右上角「+」发起私聊或新建群聊' }}</p>
          <div v-for="c in convs" :key="c.id" class="cht-ci" :class="{ on: conv && conv.id === c.id, pin: c.pinned }" @click="openConv(c.id)">
            <ChatAvatar :name="c.name" :avatar="c.peer?.avatar" :kind="convAvatarKind(c)" :size="42" />
            <div class="cht-cm">
              <div class="cht-c1">
                <b>{{ c.name }}</b>
                <el-tag v-if="c.kind === 'channel'" size="small" effect="plain" class="cht-tag">频道</el-tag>
                <span class="v2-grow" />
                <i>{{ when(c.last?.at || c.last_at) }}</i>
              </div>
              <div class="cht-c2">
                <span v-if="c.at_me" class="cht-atme">[有人@我]</span>
                <span class="cht-pv">{{ c.last ? (c.kind !== 'direct' && c.last.sender_name && c.last.kind !== 'system' && !c.last.text.includes('撤回') ? c.last.sender_name + '：' : '') + c.last.text : '' }}</span>
                <span class="v2-grow" />
                <V2Icon v-if="c.muted" name="sound" :size="14" class="cht-mute" />
                <span v-if="c.unread" class="cht-ub" :class="{ muted: c.muted && !c.at_me }">{{ c.unread > 99 ? '99+' : c.unread }}</span>
              </div>
            </div>
          </div>
        </div>

        <div v-else class="cht-ls">
          <div v-for="u in shownContacts" :key="u.id" class="cht-ci" @click="profileId = u.id">
            <ChatAvatar :name="u.name" :avatar="u.avatar" :size="40" :online="u.online" />
            <div class="cht-cm">
              <div class="cht-c1"><b>{{ u.name }}</b><span v-if="u.me" class="cht-me">我</span><span class="v2-grow" /><i>{{ u.online ? '在线' : '' }}</i></div>
              <div class="cht-c2"><span class="cht-pv">{{ u.bio || u.grade_class || u.username }}</span></div>
            </div>
          </div>
        </div>
      </section>

      <!-- 中：消息 -->
      <section v-if="conv" class="cht-m" @dragover.prevent="dragOver = conv.can_send" @dragleave.self="dragOver = false" @drop.prevent="onDrop">
        <header class="cht-mh">
          <button v-if="narrow" type="button" class="v2-ib" @click="closeConv"><V2Icon name="back" /></button>
          <div class="cht-mt">
            <b>{{ conv.name }}</b>
            <span v-if="conv.kind !== 'direct'">{{ conv.kind === 'channel' ? '只读频道' : '群聊' }} · {{ conv.members.length }} 人</span>
            <span v-else-if="conv.members.find(x => x.id !== me)?.bio">{{ conv.members.find(x => x.id !== me).bio }}</span>
          </div>
          <span class="v2-grow" />
          <button type="button" class="v2-ib" title="搜索聊天记录" @click="searching = true"><V2Icon name="search" :size="19" /></button>
          <button type="button" class="v2-ib" :class="{ on: side && sideTab === 'files' }" :title="conv.kind === 'direct' ? '聊天文件' : '群文件'" @click="side = !(side && sideTab === 'files'); sideTab = 'files'"><V2Icon name="folder" :size="19" /></button>
          <button type="button" class="v2-ib" :class="{ on: side && sideTab === 'info' }" title="成员与设置" @click="side = !(side && sideTab === 'info'); sideTab = 'info'"><V2Icon name="more" :size="19" /></button>
        </header>

        <div ref="list" v-loading="loadingMsgs" class="cht-list" @scroll="onScroll" @load.capture="onImgLoad">
          <div ref="inner">
          <div v-if="hasMore" class="cht-more">
            <a href="javascript:;" @click="loadOlder">{{ loadingOlder ? '加载中…' : '加载更早的消息' }}</a>
          </div>
          <template v-for="(m, i) in msgs" :key="m.id">
            <div v-if="i === 0 || dayOf(m.created_at) !== dayOf(msgs[i - 1].created_at)" class="cht-day"><span>{{ dayLabel(m.created_at) }}</span></div>
            <MsgItem
              :msg="m"
              :me="me"
              :conv="conv"
              :highlight="highlightId === m.id"
              @reply="onAction('reply', $event)"
              @forward="onAction('forward', $event)"
              @copy="onAction('copy', $event)"
              @edit="onAction('edit', $event)"
              @recall="onAction('recall', $event)"
              @hide="onAction('hide', $event)"
              @readers="onAction('readers', $event)"
              @preview="onAction('preview', $event)"
              @download="onAction('download', $event)"
              @jump="jumpTo"
              @user="showUser"
            />
          </template>
          <div v-if="hasNewer" class="cht-more"><a href="javascript:;" @click="backToLatest">回到最新消息</a></div>
          </div>
        </div>

        <div v-if="uploads.length" class="cht-ups">
          <div v-for="u in uploads" :key="u.key" class="cht-up" :class="{ err: u.task.state.stage === 'error' }">
            <span class="cht-upn" :title="u.name">{{ u.name }}</span>
            <span class="cht-ups2">{{ fmtSize(u.size) }}</span>
            <el-progress :percentage="Math.round(u.task.state.progress * 100)" :stroke-width="6" :show-text="false" class="cht-upb" :status="u.task.state.stage === 'error' ? 'exception' : undefined" />
            <span class="cht-upst">{{ u.task.state.stage === 'error' ? u.task.state.error : u.task.state.instant ? '秒传' : STAGE[u.task.state.stage] }}</span>
            <a href="javascript:;" @click="cancelUpload(u)">{{ u.task.state.stage === 'error' ? '关闭' : '取消' }}</a>
          </div>
        </div>

        <Composer
          ref="composer"
          :conv="conv"
          :me="me"
          :reply-to="replyTo"
          :editing="editing"
          @send="send"
          @files="sendFiles"
          @cancel-reply="replyTo = null"
          @save-edit="saveEdit"
          @cancel-edit="editing = null"
        />
        <div v-if="dragOver" class="cht-drop" @dragleave="dragOver = false">松开发送文件</div>
      </section>
      <section v-else class="cht-m cht-blank">
        <div>
          <V2Icon name="chat" :size="56" />
          <p>选择左侧的会话开始聊天</p>
          <p class="csd-tip">也可以在「通讯录」里找到同事发起私聊，或者点「+」新建群聊、只读频道。</p>
        </div>
      </section>

      <!-- 右：成员与设置 / 群文件 -->
      <SidePanel
        v-if="conv && side"
        v-model:tab="sideTab"
        :conv="conv"
        :me="me"
        @changed="d => (conv = { ...conv, ...d })"
        @gone="closeConv(); loadConvs()"
        @invite="inviting.ids = []; inviting.show = true"
        @user="showUser"
        @close="side = false"
      />
    </div>

    <!-- 新建群聊 / 频道 -->
    <el-dialog v-model="creating.show" :title="creating.kind === 'channel' ? '新建只读频道' : '新建群聊'" width="480px" append-to-body>
      <el-input v-model="creating.name" maxlength="64" :placeholder="creating.kind === 'channel' ? '频道名称，比如：信息科技教研组通知' : '群聊名称，比如：七年级备课组'" />
      <p v-if="creating.kind === 'channel'" class="csd-tip">只读频道里只有群主（你）和你设的管理员能发消息，其他成员只能看。</p>
      <div class="cht-pick"><PeoplePicker v-model="creating.ids" /></div>
      <template #footer>
        <el-button @click="creating.show = false">取消</el-button>
        <el-button type="primary" :loading="creating.saving" @click="createConv">创建</el-button>
      </template>
    </el-dialog>

    <!-- 发起私聊 -->
    <el-dialog v-model="directPick.show" title="发起私聊" width="440px" append-to-body>
      <div class="cpp-list tall">
        <div v-for="u in contacts.filter(x => !x.me)" :key="u.id" class="cpp-it" @click="startDirect(u.id)">
          <ChatAvatar :name="u.name" :avatar="u.avatar" :size="30" :online="u.online" />
          <span class="cpp-nm">{{ u.name }}</span>
          <span class="cpp-sub">{{ u.bio || u.grade_class }}</span>
        </div>
      </div>
    </el-dialog>

    <!-- 邀请入群 -->
    <el-dialog v-model="inviting.show" title="邀请成员" width="480px" append-to-body>
      <PeoplePicker v-if="conv" v-model="inviting.ids" :exclude="conv.members.map(m => m.id)" />
      <template #footer>
        <el-button @click="inviting.show = false">取消</el-button>
        <el-button type="primary" :disabled="!inviting.ids.length" :loading="inviting.saving" @click="doInvite">邀请（{{ inviting.ids.length }}）</el-button>
      </template>
    </el-dialog>

    <!-- 谁读了 -->
    <el-dialog :model-value="!!readersOf" title="消息接收情况" width="440px" append-to-body @close="readersOf = null">
      <div class="crd">
        <div>
          <b>已读（{{ readers.read.length }}）</b>
          <div v-for="u in readers.read" :key="u.id" class="crd-u"><ChatAvatar :name="u.name" :avatar="u.avatar" :size="24" />{{ u.name }}</div>
        </div>
        <div>
          <b>未读（{{ readers.unread.length }}）</b>
          <div v-for="u in readers.unread" :key="u.id" class="crd-u"><ChatAvatar :name="u.name" :avatar="u.avatar" :size="24" />{{ u.name }}</div>
        </div>
      </div>
    </el-dialog>

    <ForwardDialog :msg="forwarding" @close="forwarding = null" />
    <SearchDialog :show="searching" :conv="conv" @close="searching = false" @jump="onSearchJump" />
    <ProfileDialog :user-id="profileId" @close="profileId = 0" @message="u => startDirect(u.id)" />
    <AdminDialog v-if="isAdmin()" :show="adminOpen" @close="adminOpen = false" />
    <el-image-viewer v-if="viewer.show" :url-list="viewer.urls" :initial-index="viewer.index" hide-on-click-modal @close="viewer.show = false" />
  </div>
</template>
