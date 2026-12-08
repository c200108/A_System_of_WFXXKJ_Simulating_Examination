/**
 * 实时通讯的前端状态（2.36.0）：会话列表、未读数、WebSocket 连接、新消息提醒。
 *
 * 教师后台（v2 外壳）一登录就连上：侧栏「实时通讯」的红点、新消息声音和弹窗在任何页面都有。
 * 聊天页本身（views/Chat.vue）用 onEvent() 订阅同一条连接上的事件。
 *
 * 断线重连：1 秒起、最多 30 秒退避；连上后重新拉会话列表，聊天页重新拉当前会话的新消息，
 * 离线期间的消息就补齐了（消息都存在服务器上）。
 */
import { computed, reactive } from 'vue'
import { chatApi } from './chatApi'
import { currentUser } from '../auth'

export const chat = reactive({
  convs: [],
  loaded: false,
  online: false,
  activeId: 0, // 聊天页正在看的会话
  pageVisible: true
})

export const unreadTotal = computed(() =>
  chat.convs.reduce((n, c) => n + (c.muted && !c.at_me ? 0 : c.unread || 0), 0)
)

const listeners = new Set()
export function onEvent(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

let ws = null
let retry = 1000
let retryTimer = 0
let pingTimer = 0
let started = false
let reloadTimer = 0

export async function loadConvs() {
  try {
    const r = await chatApi.convs()
    chat.convs = r.items || []
    chat.loaded = true
  } catch {
    /* 拿不到就等下次 */
  }
}

function reloadSoon() {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(loadConvs, 300)
}

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${location.host}/api/chat/ws?token=${encodeURIComponent(localStorage.getItem('token') || '')}`
}

function connect() {
  if (!started || ws) return
  if (!localStorage.getItem('token')) return
  try {
    ws = new WebSocket(wsUrl())
  } catch {
    scheduleRetry()
    return
  }
  ws.onopen = () => {
    retry = 1000
    chat.online = true
    clearInterval(pingTimer)
    pingTimer = setInterval(() => {
      try {
        ws && ws.readyState === 1 && ws.send('ping')
      } catch {
        /* 下一轮重连 */
      }
    }, 25000)
  }
  ws.onmessage = e => {
    let ev
    try {
      ev = JSON.parse(e.data)
    } catch {
      return
    }
    handle(ev)
  }
  ws.onclose = e => {
    ws = null
    chat.online = false
    clearInterval(pingTimer)
    if (e.code === 4401) {
      started = false // 令牌失效：等重新登录
      return
    }
    scheduleRetry()
  }
  ws.onerror = () => {
    try {
      ws && ws.close()
    } catch {
      /* onclose 里重连 */
    }
  }
}

function scheduleRetry() {
  clearTimeout(retryTimer)
  if (!started) return
  retryTimer = setTimeout(connect, retry)
  retry = Math.min(30000, retry * 2)
}

/** 进教师后台时调一次（重复调没关系） */
export function startChat() {
  if (started) return
  started = true
  primeSound()
  loadConvs()
  connect()
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onVisible)
}

export function stopChat() {
  started = false
  clearTimeout(retryTimer)
  clearInterval(pingTimer)
  if (ws) {
    try {
      ws.close()
    } catch {
      /* 已经断了 */
    }
    ws = null
  }
  chat.convs = []
  chat.loaded = false
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('focus', onVisible)
}

function onVisible() {
  chat.pageVisible = !document.hidden
  if (!document.hidden) stopBlink()
}

// ---------------------------------------------------------------- 事件
function me() {
  return currentUser.value?.id
}

function handle(ev) {
  if (ev.type === 'hello') {
    loadConvs()
    listeners.forEach(fn => fn({ type: 'reconnected' }))
    return
  }
  if (ev.type === 'pong') return
  const d = ev.data || {}
  const conv = chat.convs.find(c => c.id === d.conv_id)
  if (ev.type === 'msg') {
    if (!conv) {
      reloadSoon()
    } else {
      conv.last_msg_id = d.id
      conv.last_at = d.created_at
      conv.last = { id: d.id, kind: d.kind, sender_id: d.sender?.id, sender_name: d.sender?.name || '', text: preview(d), at: d.created_at }
      const mine = d.sender && d.sender.id === me()
      const watching = chat.activeId === d.conv_id && chat.pageVisible
      if (!mine && d.kind !== 'system' && !watching) {
        conv.unread = (conv.unread || 0) + 1
        if ((d.mentions || []).includes(me())) conv.at_me = true
      }
      sortConvs()
    }
    maybeNotify(d, conv)
  } else if (ev.type === 'msg_upd') {
    if (conv && conv.last && conv.last.id === d.id) conv.last.text = preview(d)
  } else if (ev.type === 'read') {
    if (conv && d.user_id === me()) {
      conv.last_read_id = Math.max(conv.last_read_id || 0, d.last_read_id)
      if (d.last_read_id >= (conv.last_msg_id || 0)) {
        conv.unread = 0
        conv.at_me = false
      } else reloadSoon()
    }
  } else if (ev.type === 'me') {
    if (conv && d.pinned !== undefined) {
      conv.pinned = d.pinned
      conv.muted = d.muted
      sortConvs()
    }
  } else if (ev.type === 'conv') {
    reloadSoon()
  }
  listeners.forEach(fn => fn(ev))
}

function sortConvs() {
  chat.convs.sort((a, b) => (b.pinned - a.pinned) || ((b.last_msg_id || 0) - (a.last_msg_id || 0)) || (b.id - a.id))
}

export function preview(m) {
  if (m.recalled) return `${m.sender?.name || ''} 撤回了一条消息`
  if (m.kind === 'image') return '[图片]'
  if (m.kind === 'file') return `[文件] ${m.file?.name || ''}`
  return String(m.content || '').replace(/\n/g, ' ').slice(0, 80)
}

/** 本地把某个会话标成已读（聊天页看到最后一条时调），顺带告诉服务器 */
export function markRead(convId, lastId) {
  const conv = chat.convs.find(c => c.id === convId)
  if (conv) {
    if (lastId >= (conv.last_msg_id || 0)) {
      conv.unread = 0
      conv.at_me = false
    }
    if (lastId <= (conv.last_read_id || 0)) return
    conv.last_read_id = lastId
  }
  chatApi.read(convId, lastId).catch(() => {})
}

// ---------------------------------------------------------------- 提醒：声音、浏览器弹窗、标题闪烁
const PREF_KEY = 'chatNotify'
export const prefs = reactive(readPrefs())
function readPrefs() {
  try {
    return { sound: true, popup: true, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }
  } catch {
    return { sound: true, popup: true }
  }
}
export function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ sound: prefs.sound, popup: prefs.popup }))
  } catch {
    /* 隐私模式 */
  }
}

/** 浏览器弹窗只在 https 或本机地址下可用（机房 http 地址上浏览器不给权限，只能靠声音和标题闪烁） */
export const popupSupported = typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext !== false

export async function askPopupPermission() {
  if (!popupSupported) return 'unsupported'
  if (Notification.permission === 'default') {
    try {
      return await Notification.requestPermission()
    } catch {
      return Notification.permission
    }
  }
  return Notification.permission
}

let audio = null
function primeSound() {
  // 浏览器要求有过一次点击才能出声：第一次点页面时把声音准备好
  const unlock = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (Ctx && !audio) audio = new Ctx()
      if (audio && audio.state === 'suspended') audio.resume()
    } catch {
      /* 没有声卡也不影响 */
    }
    document.removeEventListener('click', unlock, true)
    document.removeEventListener('keydown', unlock, true)
  }
  document.addEventListener('click', unlock, true)
  document.addEventListener('keydown', unlock, true)
}

export function ding() {
  if (!audio) return
  try {
    const t = audio.currentTime
    ;[[880, 0], [1320, 0.12]].forEach(([f, dt]) => {
      const o = audio.createOscillator()
      const g = audio.createGain()
      o.type = 'sine'
      o.frequency.value = f
      g.gain.setValueAtTime(0.0001, t + dt)
      g.gain.exponentialRampToValueAtTime(0.18, t + dt + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.25)
      o.connect(g)
      g.connect(audio.destination)
      o.start(t + dt)
      o.stop(t + dt + 0.3)
    })
  } catch {
    /* 出不了声就算了 */
  }
}

let blinkTimer = 0
let baseTitle = ''
function blink(text) {
  if (blinkTimer) return
  baseTitle = document.title
  let on = false
  blinkTimer = setInterval(() => {
    on = !on
    document.title = on ? `【${text}】${baseTitle}` : baseTitle
  }, 1000)
}
function stopBlink() {
  if (!blinkTimer) return
  clearInterval(blinkTimer)
  blinkTimer = 0
  document.title = baseTitle
}

function maybeNotify(m, conv) {
  if (!m.sender || m.sender.id === me() || m.kind === 'system') return
  const atMe = (m.mentions || []).includes(me())
  if (conv && conv.muted && !atMe) return
  const watching = chat.activeId === m.conv_id && chat.pageVisible
  if (watching) return
  if (prefs.sound) ding()
  const title = conv ? (conv.kind === 'direct' ? conv.name : `${conv.name}`) : '新消息'
  const body = (conv && conv.kind !== 'direct' ? `${m.sender.name}：` : '') + (atMe ? '[有人@我] ' : '') + preview(m)
  if (document.hidden) blink(atMe ? '有人@我' : '新消息')
  if (prefs.popup && popupSupported && Notification.permission === 'granted' && document.hidden) {
    try {
      const n = new Notification(title, { body, tag: `chat-${m.conv_id}`, icon: '/favicon.ico' })
      n.onclick = () => {
        window.focus()
        import('../router').then(r => r.default.push({ path: '/js/chat', query: { c: m.conv_id } }))
        n.close()
      }
    } catch {
      /* 有的浏览器不让 */
    }
  }
}
