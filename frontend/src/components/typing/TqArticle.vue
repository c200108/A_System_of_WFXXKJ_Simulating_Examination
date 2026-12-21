<script setup>
/**
 * 打字「选文章」（中文 2.38.0，英文 2.39.0）：设置条里一个醒目的按钮，点开是面板 ——
 * 上方分类（中文：古诗词 / 古文启蒙 / 中小学课文 / 美文词句；英文：诗歌 / 寓言故事 / 经典名篇 / 名言美句），
 * 中间按难度筛，下方篇目卡片（标题、作者、篇幅：中文字数、英文词数）。
 * 点一篇即选定；「随机」就是原来那样每次随机给一段。选了一篇，难度跟着这一篇走。
 *
 * 篇目列表只有标题、作者、字数，正文开练时由服务端发（/typing/sessions 带 article_id）。
 * 样式只用 --tq-* 变量，跟着打字页主题变；为了老机房的 Chrome 69，不用 flex gap、clamp。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { api } from '../../api'

const props = defineProps({
  modelValue: { type: Object, default: null },   // 选中的篇目 {id,title,author,difficulty,chars,theme}，null = 随机
  mode: { type: String, default: 'chinese' },     // chinese / english：拉哪一种篇目，chars 是字数还是词数
  difficulty: { type: String, default: '' },
  difficulties: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false }
})
const emit = defineEmits(['update:modelValue', 'update:difficulty'])

const all = ref([])
const loaded = ref(false)
const open = ref(false)
const tab = ref('')
const lv = ref('')
const rootEl = ref(null)
const vars = ref({})
// 面板挂到 body 上（学生平台的外壳会把 position: fixed 限在内容区里），
// 打开时把打字页主题的 --tq-* 变量和字体抄过去，样子跟着主题走
const VARS = ['--tq-panel', '--tq-fg', '--tq-muted', '--tq-line', '--tq-soft', '--tq-acc', '--tq-acc-soft',
  '--tq-acc-rgb', '--tq-warn', '--tq-bad', '--tq-r', '--tq-r-sm', '--tq-shadow']
function copyVars() {
  const host = rootEl.value && rootEl.value.closest ? rootEl.value.closest('.tq') : null
  if (!host) return
  const cs = window.getComputedStyle(host)
  const out = { fontFamily: cs.fontFamily }
  for (const k of VARS) {
    const v = cs.getPropertyValue(k)
    if (v) out[k] = v.trim()
  }
  vars.value = out
}

const themes = computed(() => {
  const seen = []
  for (const a of all.value) if (seen.indexOf(a.theme) < 0) seen.push(a.theme)
  return seen
})
const inTab = computed(() => all.value.filter(a => a.theme === tab.value))
const shown = computed(() => inTab.value.filter(a => !lv.value || a.difficulty === lv.value))
const countOf = d => inTab.value.filter(a => a.difficulty === d).length
const unit = computed(() => (props.mode === 'english' ? '词' : '字'))
const hint = computed(() => (props.mode === 'english' ? '选一篇英文诗歌、寓言或名篇来练' : '选一篇古诗词、古文或课文来练'))

async function load() {
  try {
    all.value = (await api.typingArticles(props.mode)) || []
  } catch {
    all.value = []
  }
  loaded.value = true
  // 老师停用了已选的那篇：回到随机
  if (props.modelValue && !all.value.some(a => a.id === props.modelValue.id)) emit('update:modelValue', null)
}

function show(want) {
  if (props.disabled) return
  const cur = props.modelValue
  if (typeof want === 'string' && want) tab.value = want
  else tab.value = cur ? cur.theme : (tab.value && themes.value.indexOf(tab.value) >= 0 ? tab.value : themes.value[0] || '')
  lv.value = cur && cur.theme === tab.value ? cur.difficulty : props.difficulty
  // 这个分类在当前难度下没有篇目：先列全部，别让学生对着空白
  if (!shown.value.length) lv.value = ''
  copyVars()
  open.value = true
  if (!loaded.value) load()
}
function pick(a) {
  emit('update:modelValue', a)
  if (a && a.difficulty !== props.difficulty) emit('update:difficulty', a.difficulty)
  open.value = false
}
function pickRandomInTab() {
  const list = shown.value.length ? shown.value : inTab.value
  if (list.length) pick(list[Math.floor(Math.random() * list.length)])
}
function onKey(e) {
  if (open.value && (e.key === 'Escape' || e.key === 'Esc')) open.value = false
}

// 学生在外面改了难度，和已选篇目对不上：回到随机（不然「简单」档练的是一篇困难的）
watch(() => props.difficulty, d => {
  if (props.modelValue && props.modelValue.difficulty !== d) emit('update:modelValue', null)
})

onMounted(() => {
  load()
  window.addEventListener('keydown', onKey)
})
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div v-if="all.length" ref="rootEl" class="tq-art">
    <span class="tq-lbl">选文章</span>
    <button
      type="button"
      class="tq-art-btn"
      :class="{ picked: !!modelValue }"
      :disabled="disabled"
      :title="disabled ? '练习中不能换文章' : hint"
      @click="show()"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z" /><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" /></svg>
      <span v-if="modelValue" class="v">《{{ modelValue.title }}》</span>
      <span v-else class="v">随机 · 点这里选文章</span>
      <svg class="caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <button v-if="modelValue && !disabled" type="button" class="tq-art-x" title="不选了，回到随机" @click="pick(null)">换回随机</button>
    <span v-if="modelValue" class="tq-art-meta">{{ modelValue.author }} · {{ modelValue.difficulty }} · {{ modelValue.chars }} {{ unit }}</span>
    <!-- 四个分类直接摆出来：不点开也知道能选什么，点哪个就打开到哪一类 -->
    <span v-else class="tq-art-kinds">
      <button v-for="t in themes" :key="t" type="button" :disabled="disabled" @click="show(t)">
        {{ t }}<i>{{ all.filter(a => a.theme === t).length }}</i>
      </button>
    </span>

    <Teleport to="body">
    <div v-if="open" class="tq-art-mask" :style="vars" @click.self="open = false">
      <div class="tq-art-panel" role="dialog" aria-label="选文章">
        <div class="tq-art-head">
          <b>选一篇文章来练</b>
          <span class="tip">选好后点「开始」，整篇就是这次的练习文本；难度跟着这一篇走</span>
          <button type="button" class="close" aria-label="关闭" @click="open = false">×</button>
        </div>

        <div class="tq-art-tabs" role="tablist">
          <button
            v-for="t in themes"
            :key="t"
            type="button"
            role="tab"
            :aria-selected="tab === t"
            :class="{ on: tab === t }"
            @click="tab = t; lv = countOf(difficulty) ? difficulty : ''"
          >{{ t }}<i>{{ all.filter(a => a.theme === t).length }}</i></button>
        </div>

        <div class="tq-art-lv">
          <button type="button" :class="{ on: !lv }" @click="lv = ''">全部难度</button>
          <button
            v-for="d in difficulties"
            :key="d"
            type="button"
            :class="{ on: lv === d }"
            :disabled="!countOf(d)"
            @click="lv = d"
          >{{ d }} {{ countOf(d) }}</button>
          <span class="grow" />
          <button type="button" class="rnd" :disabled="!inTab.length" @click="pickRandomInTab">本类随机一篇</button>
          <button type="button" class="rnd" :class="{ on: !modelValue }" @click="pick(null)">随机文本（不指定）</button>
        </div>

        <div class="tq-art-grid">
          <button
            v-for="a in shown"
            :key="a.id"
            type="button"
            class="tq-art-card"
            :class="{ on: modelValue && modelValue.id === a.id }"
            @click="pick(a)"
          >
            <span class="t">{{ a.title }}</span>
            <span class="a">{{ a.author }}</span>
            <span class="m"><em :class="'d-' + a.difficulty">{{ a.difficulty }}</em>{{ a.chars }} {{ unit }}</span>
          </button>
          <p v-if="!shown.length" class="empty">这一类里还没有篇目</p>
        </div>
      </div>
    </div>
    </Teleport>
  </div>
</template>

<style>
.tq-art {
  display: flex; align-items: center; flex-wrap: wrap; margin-top: -6px;
  padding: 8px 12px; border-radius: var(--tq-r-sm); background: rgba(var(--tq-acc-rgb), .07);
  border: 1px dashed rgba(var(--tq-acc-rgb), .35);
}
.tq-art .tq-lbl { margin-right: 10px; font-weight: 600; color: var(--tq-fg); font-size: 13.5px; }
.tq-art-meta { margin-left: 12px; font-size: 13px; color: var(--tq-muted); }
.tq-art-kinds { margin-left: 6px; display: inline-flex; flex-wrap: wrap; align-items: center; }
.tq-art-kinds button {
  font: inherit; font-size: 13px; color: var(--tq-fg); background: var(--tq-panel); cursor: pointer;
  border: 1px solid var(--tq-line); border-radius: 999px; padding: 3px 11px; margin: 3px 0 3px 8px;
}
.tq-art-kinds button:hover:not(:disabled) { color: var(--tq-acc); border-color: var(--tq-acc); }
.tq-art-kinds button:disabled { opacity: .5; cursor: not-allowed; }
.tq-art-kinds i { font-style: normal; font-size: 11.5px; color: var(--tq-muted); margin-left: 4px; }
.tq-art-btn {
  display: inline-flex; align-items: center; font: inherit; font-size: 14.5px; font-weight: 600; cursor: pointer;
  color: var(--tq-acc); background: var(--tq-acc-soft); border: 2px solid rgba(var(--tq-acc-rgb), .55);
  border-radius: var(--tq-r-sm); padding: 6px 12px; max-width: 360px; line-height: 1.3;
}
.tq-art-btn:hover:not(:disabled) { border-color: var(--tq-acc); }
.tq-art-btn:focus-visible { outline: 2px solid var(--tq-acc); outline-offset: 2px; }
.tq-art-btn:disabled { opacity: .55; cursor: not-allowed; }
.tq-art-btn.picked { color: #fff; background: var(--tq-acc); border-color: var(--tq-acc); }
.tq-art-btn svg { width: 17px; height: 17px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.tq-art-btn .v { margin: 0 6px 0 7px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tq-art-btn .caret { width: 15px; height: 15px; }
.tq-art-x {
  margin-left: 8px; font: inherit; font-size: 12.5px; color: var(--tq-muted); background: none; border: 0; cursor: pointer;
  text-decoration: underline; padding: 4px;
}

.tq-art-mask {
  position: fixed; left: 0; top: 0; right: 0; bottom: 0; z-index: 3000; background: rgba(0, 0, 0, .38);
  display: flex; align-items: flex-start; justify-content: center; padding: 6vh 16px 16px; overflow-y: auto;
}
.tq-art-panel {
  width: 100%; max-width: 880px; padding: 18px 20px 20px; color: var(--tq-fg, #303133);
  background: var(--tq-panel, #fff); border: 1px solid var(--tq-line, #e4e7ed); border-radius: var(--tq-r, 14px);
  box-shadow: 0 18px 50px rgba(0, 0, 0, .22);
}
.tq-art-head { display: flex; align-items: baseline; flex-wrap: wrap; margin-bottom: 12px; }
.tq-art-head b { font-size: 18px; margin-right: 12px; }
.tq-art-head .tip { font-size: 12.5px; color: var(--tq-muted); flex: 1; }
.tq-art-head .close {
  font-size: 24px; line-height: 1; width: 36px; height: 36px; border: 0; background: none; color: var(--tq-muted); cursor: pointer;
}
.tq-art-tabs { display: flex; flex-wrap: wrap; border-bottom: 1px solid var(--tq-line); margin-bottom: 12px; }
.tq-art-tabs button {
  font: inherit; font-size: 15.5px; font-weight: 600; color: var(--tq-muted); background: none; cursor: pointer;
  border: 0; border-bottom: 3px solid transparent; padding: 8px 14px 9px; margin: 0 6px -1px 0;
}
.tq-art-tabs button.on { color: var(--tq-acc); border-bottom-color: var(--tq-acc); }
.tq-art-tabs i { font-style: normal; font-size: 12px; font-weight: 400; margin-left: 5px; opacity: .75; }
.tq-art-lv { display: flex; flex-wrap: wrap; align-items: center; margin-bottom: 6px; }
.tq-art-lv button {
  font: inherit; font-size: 13px; color: var(--tq-fg); background: var(--tq-soft); cursor: pointer;
  border: 1px solid var(--tq-line); border-radius: 999px; padding: 4px 12px; margin: 0 8px 8px 0;
}
.tq-art-lv button.on { color: #fff; background: var(--tq-acc); border-color: var(--tq-acc); }
.tq-art-lv button:disabled { opacity: .4; cursor: not-allowed; }
.tq-art-lv .grow { flex: 1; }
.tq-art-lv .rnd { color: var(--tq-acc); background: var(--tq-panel, #fff); border-color: rgba(var(--tq-acc-rgb), .55); }
.tq-art-lv .rnd.on { color: var(--tq-acc); background: var(--tq-acc-soft); border-color: rgba(var(--tq-acc-rgb), .55); }
.tq-art-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); grid-gap: 10px;
  max-height: 56vh; overflow-y: auto; padding: 2px;
}
.tq-art-card {
  display: flex; flex-direction: column; align-items: flex-start; text-align: left; font: inherit; cursor: pointer;
  color: var(--tq-fg); background: var(--tq-panel, #fff); border: 1px solid var(--tq-line); border-radius: var(--tq-r-sm);
  padding: 10px 12px; min-height: 84px;
}
.tq-art-card:hover { border-color: var(--tq-acc); }
.tq-art-card.on { border: 2px solid var(--tq-acc); background: var(--tq-acc-soft); padding: 9px 11px; }
.tq-art-card .t { font-size: 15px; font-weight: 600; line-height: 1.35; }
.tq-art-card .a { font-size: 12.5px; color: var(--tq-muted); margin-top: 3px; line-height: 1.4; }
.tq-art-card .m { font-size: 12.5px; color: var(--tq-muted); margin-top: auto; padding-top: 6px; }
.tq-art-card em { font-style: normal; font-size: 12px; border-radius: 4px; padding: 0 5px; margin-right: 6px; background: var(--tq-soft); }
.tq-art-card em.d-中等 { color: var(--tq-warn); }
.tq-art-card em.d-困难 { color: var(--tq-bad); }
.tq-art-grid .empty { grid-column: 1 / -1; color: var(--tq-muted); text-align: center; padding: 30px 0; }
/* 打字区上方一行小字：这次练的是哪一篇 */
.tq-art-cap { margin: 0 0 8px; font-size: 13px; color: var(--tq-muted); }
@media (max-width: 640px) {
  .tq-art-btn { max-width: 230px; }
  .tq-art-grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
}
</style>
