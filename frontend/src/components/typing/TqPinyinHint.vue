<script setup>
/**
 * 中文打字的键盘提示：下一个字的拼音，以及键盘上该按哪个键。
 *
 * - 拼音由 pinyin-pro（MIT，随网站打包、不联网）按整篇文章算，多音字按上下文取（银行 hang、行人 xing）。
 *   这个库约 300 KB，只在中文打字打开「键盘提示」时才下载。
 * - text 是这篇文章，pos 是已经上屏的字数，comp 是输入法里正在拼的字母（compositionupdate 的内容）。
 *   拼音按顺序接起来比对：学生一口气拼整个词（zhongguo）也能跟上，拼到哪个字就提示哪个字。
 * - ü 按输入法习惯打 v；标点按中文输入法下的按键提示（，→ 逗号键，？→ Shift + /）。
 */
import { computed, ref, watch } from 'vue'
import TqKeyboard from './TqKeyboard.vue'

const props = defineProps({
  text: { type: String, default: '' },
  pos: { type: Number, default: 0 },
  comp: { type: String, default: '' },
  active: { type: Boolean, default: false }
})

// 中文标点 → [键, 是否要按 Shift]
const PUNCT = {
  '，': [',', 0], '。': ['.', 0], '、': ['\\', 0], '；': [';', 0], '：': [';', 1], '？': ['/', 1], '！': ['1', 1],
  '“': ["'", 1], '”': ["'", 1], '‘': ["'", 0], '’': ["'", 0], '（': ['9', 1], '）': ['0', 1], '《': [',', 1], '》': ['.', 1],
  '…': ['6', 1], '—': ['-', 1], '·': ['`', 0], '【': ['[', 0], '】': [']', 0], '「': ['[', 0], '」': [']', 0]
}
const SHIFTED = { '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`' }

let lib = null
let loading = null
const ready = ref(false)
const failed = ref(false)
function load() {
  if (lib || loading) return loading
  loading = import('pinyin-pro')
    .then(m => {
      lib = m
      ready.value = true
    })
    .catch(() => {
      failed.value = true
      loading = null
    })
  return loading
}

// 每个字一项：{ ch, py（汉字的拼音，ü 写成 v）, key, shift }
const items = ref([])
function build() {
  const t = props.text || ''
  if (!t || !lib) {
    items.value = []
    return
  }
  const r = lib.pinyin(t, { type: 'all', toneType: 'none', v: true })
  items.value = r.map(x => {
    const ch = x.origin
    if (x.isZh && x.pinyin) return { ch, py: x.pinyin.toLowerCase().replace(/[^a-z]/g, '') }
    if (PUNCT[ch]) return { ch, key: PUNCT[ch][0], shift: !!PUNCT[ch][1] }
    if (/[A-Z]/.test(ch)) return { ch, key: ch.toLowerCase(), shift: true }
    if (SHIFTED[ch]) return { ch, key: SHIFTED[ch], shift: true }
    if (ch === '\n') return { ch, key: '' }
    return { ch, key: ch.toLowerCase() }
  })
}
watch(
  () => [props.active, props.text],
  () => {
    if (!props.active) return
    if (lib) build()
    else load()?.then(build)
  },
  { immediate: true }
)

// 现在提示到哪个字、拼音拼到第几个字母
const state = computed(() => {
  const list = items.value
  let i = props.pos
  if (!list.length || i >= list.length) return null
  const typed = (props.comp || '').toLowerCase().replace(/[^a-z]/g, '')
  if (!list[i].py) {
    // 标点、数字、英文：直接提示按键
    return { i, letters: [], next: list[i].key, shift: list[i].shift, wrong: false, pick: false }
  }
  // 从当前字往后把拼音接起来，看输入法里的字母拼到了哪
  let left = typed
  while (left && i < list.length && list[i].py && left.length >= list[i].py.length && left.startsWith(list[i].py)) {
    left = left.slice(list[i].py.length)
    i++
  }
  const cur = list[i] && list[i].py ? list[i] : null
  const wrong = !!left && !(cur && cur.py.startsWith(left))
  const done = wrong ? 0 : left.length
  // 拼完了当前词（后面没有正在拼的字母）：按空格或数字键选字
  const pick = !!typed && !left && !wrong
  if (pick) {
    // 拼音刚好拼完一个字或一个词：还停在这个词上，提示按空格选字（学生也可以接着拼下一个字）
    const start = props.pos
    const word = list.slice(start, i)
    const letters = word.map(x => x.py).join('').split('').map(c => ({ c, st: 'done' }))
    return { i: start, word: word.map(x => x.ch).join(''), letters, next: ' ', shift: false, wrong: false, pick: true }
  }
  const letters = cur ? cur.py.split('').map((c, k) => ({ c, st: k < done ? 'done' : k === done ? 'next' : '' })) : []
  const next = cur && !wrong ? cur.py[done] || ' ' : ''
  return { i: cur ? i : Math.min(i, list.length - 1), letters, next, shift: false, wrong, pick: false }
})
const curChar = computed(() => (state.value ? state.value.word || items.value[state.value.i]?.ch || '' : ''))
const keyLabel = k => (k === ' ' ? '空格' : k === '\\' ? '\\' : k.toUpperCase())
</script>

<template>
  <div class="tq-pyhint">
    <div class="tq-pyline" aria-live="polite">
      <template v-if="failed">拼音提示加载失败，刷新页面再试</template>
      <template v-else-if="!ready">拼音提示加载中…</template>
      <template v-else-if="state">
        <span class="tq-pych">{{ curChar === ' ' ? '空格' : curChar }}</span>
        <template v-if="state.letters.length">
          <span class="tq-pyletters" :class="{ wrong: state.wrong }">
            <b v-for="(l, k) in state.letters" :key="k" :class="l.st">{{ l.c }}</b>
          </span>
          <span v-if="state.wrong" class="tq-pytip bad">拼音不对，删掉重拼</span>
          <span v-else-if="state.pick" class="tq-pytip">按空格或数字键选字</span>
        </template>
        <span v-else-if="state.next" class="tq-pytip">按 <kbd v-if="state.shift">Shift</kbd><template v-if="state.shift"> + </template><kbd>{{ keyLabel(state.next) }}</kbd></span>
      </template>
      <template v-else>已经打到最后了</template>
    </div>
    <TqKeyboard :next="state ? state.next : ''" />
  </div>
</template>
