<script setup>
/**
 * 「数据备份与系统更新」里的「界面主题」（2.22.0）：选一套配色、一档字号，全站所有人都换。
 * 2.30.0 加「全站字体」：中文、英文分开选，英文默认 Times New Roman。
 * 点卡片先在自己这里预览，点「应用到全站」才存到服务器；不存就刷新回原样。
 */
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { api } from '../api'
import { siteConfig } from '../siteConfig'
import { EN_DEFAULT, EN_FONTS, FONTS, THEMES, ZH_DEFAULT, ZH_FONTS, applyTheme, fontStack, loadFontCss } from '../theme'

const cur = () => ({
  theme: siteConfig.ui?.theme || 'default',
  font: siteConfig.ui?.font || 'large',
  zh: siteConfig.ui?.font_zh || ZH_DEFAULT,
  en: siteConfig.ui?.font_en || EN_DEFAULT
})
const theme = ref(cur().theme)
const font = ref(cur().font)
const zh = ref(cur().zh)
const en = ref(cur().en)
const saving = ref(false)
const changed = computed(() => {
  const c = cur()
  return theme.value !== c.theme || font.value !== c.font || zh.value !== c.zh || en.value !== c.en
})

// 卡片上的样字要用各自的字体显示，这里把字体都挂上（只下载样字用到的那几小块）
onMounted(() => {
  ZH_FONTS.forEach(f => f.id !== 'system' && loadFontCss(f.id))
  EN_FONTS.forEach(f => f.id !== 'follow' && loadFontCss(f.id))
})

function preview() {
  applyTheme(theme.value, font.value, zh.value, en.value)
}
function pick(id) {
  theme.value = id
  preview()
}
function pickZh(id) {
  zh.value = id
  preview()
}
function pickEn(id) {
  en.value = id
  preview()
}
function revert() {
  const c = cur()
  theme.value = c.theme
  font.value = c.font
  zh.value = c.zh
  en.value = c.en
  preview()
}
async function save() {
  saving.value = true
  try {
    siteConfig.ui = await api.uiSave({ theme: theme.value, font: font.value, font_zh: zh.value, font_en: en.value })
    preview()
    ElMessage.success('已应用到全站，其他人刷新页面就是新样式')
  } finally {
    saving.value = false
  }
}

/** 卡片上的小样：主色、底色、文字色、圆角 */
const swatch = t => ({
  '--p': t.primary || '#409eff',
  '--bg': t.light?.['--el-bg-color-page'] || '#f2f3f5',
  '--tx': t.light?.['--el-text-color-primary'] || '#303133',
  '--bd': t.light?.['--el-border-color'] || '#dcdfe6',
  '--r': t.radius || '4px'
})
</script>

<template>
  <section class="tp">
    <div class="thead">
      <b>🎨 界面主题</b>
      <span class="muted">全站共用一套：学生平台、教师后台、手机 APP 内嵌页都跟着换。点一下先在你这里预览。</span>
    </div>

    <div class="grid">
      <button
        v-for="t in THEMES"
        :key="t.id"
        type="button"
        class="card"
        :class="{ on: theme === t.id }"
        :style="swatch(t)"
        @click="pick(t.id)"
      >
        <div class="mock">
          <div class="bar" />
          <div class="body">
            <div class="line w1" />
            <div class="line w2" />
            <div class="row">
              <span class="btn" />
              <span class="tag" />
            </div>
          </div>
        </div>
        <div class="name">
          {{ t.name }}
          <span v-if="t.id === 'default'" class="def">默认</span>
          <span v-if="siteConfig.ui?.theme === t.id" class="cur">在用</span>
        </div>
        <div class="desc">{{ t.desc }}</div>
      </button>
    </div>

    <div class="fhead">
      <b>🔤 全站字体</b>
      <span class="muted">中文、英文分开选：英文和数字用英文字体，汉字用中文字体。字体已打包在平台里，不用联网。
        打字小游戏、代码框这些自己定了字体的地方不受影响。</span>
    </div>
    <div class="fsub">中文字体</div>
    <div class="fgrid">
      <button
        v-for="f in ZH_FONTS"
        :key="f.id"
        type="button"
        class="fcard"
        :class="{ on: zh === f.id }"
        @click="pickZh(f.id)"
      >
        <div class="sample" :style="{ fontFamily: fontStack(f.id, 'follow') }">信息科技考试</div>
        <div class="name">
          {{ f.name }}
          <span v-if="f.id === 'system'" class="def">默认</span>
          <span v-if="cur().zh === f.id" class="cur">在用</span>
        </div>
        <div class="desc">{{ f.desc }}<template v-if="f.size">（{{ f.weights }}，按需下载）</template></div>
      </button>
    </div>
    <div class="fsub">英文字体</div>
    <div class="fgrid">
      <button
        v-for="f in EN_FONTS"
        :key="f.id"
        type="button"
        class="fcard"
        :class="{ on: en === f.id }"
        @click="pickEn(f.id)"
      >
        <div class="sample" :style="{ fontFamily: fontStack(zh, f.id) }">Hello 2026</div>
        <div class="name">
          {{ f.name }}
          <span v-if="f.id === 'times'" class="def">默认</span>
          <span v-if="cur().en === f.id" class="cur">在用</span>
        </div>
        <div class="desc">{{ f.desc }}</div>
      </button>
    </div>
    <div class="mixed" :style="{ fontFamily: fontStack(zh, en) }">
      效果：第 1 题（单选题，2 分）Python 中 print("Hello") 输出什么？ A. Hello　B. hello　<b>答案：A</b>
    </div>

    <div class="frow">
      <span>字号</span>
      <el-radio-group v-model="font" size="small" @change="preview">
        <el-radio-button v-for="f in FONTS" :key="f.id" :value="f.id">{{ f.name }}（{{ f.base }}px）</el-radio-button>
      </el-radio-group>
      <div class="flex-1" />
      <el-button v-if="changed" size="small" @click="revert">还原</el-button>
      <el-button type="primary" size="small" :disabled="!changed" :loading="saving" @click="save">应用到全站</el-button>
    </div>
  </section>
</template>

<style scoped>
.tp {
  margin-bottom: 18px;
  padding-bottom: 16px;
  border-bottom: 1px dashed var(--el-border-color);
}
.thead {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  margin-bottom: 12px;
}
.muted {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
}
.card {
  padding: 8px;
  border: 2px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-bg-color);
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.card:hover {
  border-color: var(--p);
}
.card.on {
  border-color: var(--p);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--p) 25%, transparent);
}
.mock {
  height: 64px;
  border-radius: var(--r);
  border: 1px solid var(--bd);
  background: var(--bg);
  overflow: hidden;
}
.bar {
  height: 12px;
  background: var(--p);
}
.body {
  padding: 6px 8px;
}
.line {
  height: 5px;
  margin-bottom: 5px;
  border-radius: 3px;
  background: var(--tx);
  opacity: 0.7;
}
.w1 {
  width: 70%;
}
.w2 {
  width: 45%;
  opacity: 0.35;
}
.row {
  display: flex;
  gap: 6px;
}
.btn {
  width: 32px;
  height: 12px;
  border-radius: var(--r);
  background: var(--p);
}
.tag {
  width: 24px;
  height: 12px;
  border-radius: var(--r);
  background: color-mix(in srgb, var(--p) 18%, #fff);
  border: 1px solid color-mix(in srgb, var(--p) 40%, #fff);
}
.name {
  margin-top: 6px;
  font-weight: 700;
  color: var(--el-text-color-primary);
}
.def,
.cur {
  margin-left: 4px;
  padding: 0 5px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 400;
}
.def {
  background: var(--el-fill-color);
  color: var(--el-text-color-secondary);
}
.cur {
  background: var(--el-color-success-light-8);
  color: var(--el-color-success);
}
.desc {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}
.fhead {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  margin: 18px 0 8px;
}
.fsub {
  margin: 10px 0 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-regular);
}
.fgrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 10px;
}
.fcard {
  padding: 8px 10px;
  border: 2px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-bg-color);
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.fcard:hover {
  border-color: var(--el-color-primary);
}
.fcard.on {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 3px var(--el-color-primary-light-8);
}
.sample {
  font-size: 20px;
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--el-text-color-primary);
}
.mixed {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
  font-size: 16px;
  line-height: 1.7;
}
.frow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
  font-size: 13px;
}
.flex-1 {
  flex: 1;
}
</style>
