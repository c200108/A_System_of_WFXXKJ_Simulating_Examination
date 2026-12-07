<script setup>
/**
 * 顶栏消息铃铛（2.35.0）：近 3 天的交卷、快截止的考试、待审核反馈、系统更新。
 * 消息由服务端按现有数据现算，「已读」记在本浏览器：点过、或「全部标为已读」之后，
 * 这些消息不再亮红点；有新的（key 不同）才重新亮。每 2 分钟刷新一次。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../api'
import V2Icon from './V2Icon.vue'

const router = useRouter()
const items = ref([])
const open = ref(false)
const KEY = 'v2NoticeRead'
const read = ref(load())
let timer = 0

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]')
    return new Set(Array.isArray(v) ? v : [])
  } catch {
    return new Set()
  }
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify([...read.value].slice(-200)))
  } catch {
    /* 写不了就只在这次打开里生效 */
  }
}
const unread = computed(() => items.value.filter(i => !read.value.has(i.key)).length)

async function refresh() {
  try {
    items.value = (await api.v2Notices()).items || []
  } catch {
    /* 拿不到就保持原样 */
  }
}
function markAll() {
  items.value.forEach(i => read.value.add(i.key))
  read.value = new Set(read.value)
  save()
}
function go(it) {
  read.value.add(it.key)
  read.value = new Set(read.value)
  save()
  open.value = false
  router.push(it.link)
}
function fmt(t) {
  return t ? String(t).replace('T', ' ').slice(5, 16) : ''
}
function onDoc(e) {
  if (open.value && !e.target.closest?.('.v2-bell')) open.value = false
}
onMounted(() => {
  refresh()
  timer = setInterval(refresh, 120000)
  document.addEventListener('click', onDoc)
})
onUnmounted(() => {
  clearInterval(timer)
  document.removeEventListener('click', onDoc)
})
</script>

<template>
  <div class="v2-bell">
    <button type="button" class="v2-ib" :class="{ on: open }" title="消息提醒" @click="open = !open; open && refresh()">
      <V2Icon name="bell" :size="19" />
      <i v-if="unread" class="dot" />
    </button>
    <div v-if="open" class="bell-pop">
      <div class="bp-h">
        <b>消息</b>
        <a v-if="unread" href="javascript:;" @click="markAll">全部标为已读</a>
      </div>
      <div class="bp-list">
        <p v-if="!items.length" class="bp-empty">暂时没有新消息</p>
        <div
          v-for="it in items"
          :key="it.key"
          class="bp-it"
          :class="[it.kind, { unread: !read.has(it.key) }]"
          @click="go(it)"
        >
          <span class="tg">{{ it.tag }}</span>
          <div class="tx">
            <b>{{ it.title }}</b>
            <span>{{ it.desc }}</span>
          </div>
          <time>{{ fmt(it.at) }}</time>
        </div>
      </div>
    </div>
  </div>
</template>
