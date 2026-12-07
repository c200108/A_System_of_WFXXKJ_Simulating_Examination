<script setup>
/**
 * 顶栏全局搜索（2.35.0）：Ctrl K 或点搜索框打开，搜学生、考试、试卷、题目。
 * ↑↓ 选，回车打开，Esc 关。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../api'
import V2Icon from './V2Icon.vue'

const router = useRouter()
const open = ref(false)
const q = ref('')
const groups = ref([])
const loading = ref(false)
const cur = ref(0)
const input = ref()
let timer = 0
let seq = 0

const flat = computed(() => groups.value.flatMap(g => g.items))

function show() {
  open.value = true
  nextTick(() => input.value?.focus())
}
function hide() {
  open.value = false
}
defineExpose({ show })

watch(q, v => {
  clearTimeout(timer)
  if (!v.trim()) {
    groups.value = []
    return
  }
  timer = setTimeout(async () => {
    const my = ++seq
    loading.value = true
    try {
      const r = await api.v2Search(v.trim())
      if (my === seq) {
        groups.value = r.groups || []
        cur.value = 0
      }
    } catch {
      /* 搜不到就空着 */
    } finally {
      if (my === seq) loading.value = false
    }
  }, 220)
})

function go(it) {
  if (!it) return
  hide()
  router.push(it.link)
}
function onKey(e) {
  if (e.key === 'ArrowDown') {
    cur.value = Math.min(flat.value.length - 1, cur.value + 1)
    e.preventDefault()
  } else if (e.key === 'ArrowUp') {
    cur.value = Math.max(0, cur.value - 1)
    e.preventDefault()
  } else if (e.key === 'Enter') {
    go(flat.value[cur.value])
  } else if (e.key === 'Escape') {
    hide()
  }
}
function idx(it) {
  return flat.value.indexOf(it)
}
function onGlobal(e) {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault()
    open.value ? hide() : show()
  }
}
onMounted(() => window.addEventListener('keydown', onGlobal))
onUnmounted(() => window.removeEventListener('keydown', onGlobal))
</script>

<template>
  <div v-if="open" class="v2-sch-mask" @click.self="hide">
    <div class="v2-sch">
      <div class="sch-in">
        <V2Icon name="search" :size="20" />
        <input ref="input" v-model="q" placeholder="搜索学生、考试、试卷、题目…" @keydown="onKey" />
        <kbd>Esc</kbd>
      </div>
      <div class="sch-body">
        <p v-if="!q.trim()" class="sch-empty">输入姓名、学号、考试名、试卷名或题号</p>
        <p v-else-if="loading && !groups.length" class="sch-empty">正在搜索…</p>
        <p v-else-if="!groups.length" class="sch-empty">没有找到「{{ q }}」</p>
        <div v-for="g in groups" :key="g.name" class="sch-g">
          <div class="sch-gl">{{ g.name }}</div>
          <div
            v-for="it in g.items"
            :key="it.link + it.title"
            class="sch-it"
            :class="{ on: idx(it) === cur }"
            @mouseenter="cur = idx(it)"
            @click="go(it)"
          >
            <b>{{ it.title }}</b><span>{{ it.sub }}</span>
          </div>
        </div>
      </div>
      <div class="sch-foot"><span>↑↓ 选择</span><span>回车 打开</span><span>Esc 关闭</span></div>
    </div>
  </div>
</template>
