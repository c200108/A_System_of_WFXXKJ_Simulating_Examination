/**
 * 全站界面主题、字号（2.22.0）。
 *
 * 系统管理员在「我的账号 → 数据备份与系统更新」里选，存在服务器上（/api/config 的 ui），
 * 所有人打开网页都是这一套。默认主题就是原来的样子（Element Plus 默认蓝），只是字号默认稍大一号。
 *
 * 做法：Element Plus 的颜色、圆角、字号全是 CSS 变量，这里生成一段覆盖它们的 CSS 挂到 <head>。
 * 主色的浅色 / 深色梯度（light-3 … light-9、dark-2）按 Element Plus 自己的算法（和白 / 黑混色）算出来，
 * 按钮悬停、标签底色这些就都跟着主色走。底色、文字色只在浅色模式下改，深色模式仍用 Element Plus 自带的深色。
 *
 * 几套配色参考了常用的开源组件库 / 设计系统（只借配色思路，没有引用它们的代码或资源）：
 * Ant Design、GitHub Primer、Naive UI、Tailwind CSS（Indigo）、Material Design 3，另加一套机房投影用的高对比。
 */

export const THEMES = [
  {
    id: 'default',
    name: '默认',
    desc: '原来的样子：Element Plus 默认蓝，干净中性',
    vars: {}
  },
  {
    id: 'ant',
    name: '明快蓝',
    desc: '参考 Ant Design：亮蓝主色、浅灰底、卡片更分明',
    primary: '#1677ff',
    success: '#52c41a',
    warning: '#faad14',
    danger: '#ff4d4f',
    radius: '6px',
    light: {
      '--el-bg-color-page': '#f0f2f5',
      '--el-border-color': '#d9d9d9',
      '--el-border-color-light': '#e4e7ed',
      '--el-text-color-primary': '#1f1f1f'
    }
  },
  {
    id: 'primer',
    name: '代码灰蓝',
    desc: '参考 GitHub Primer：灰白底、细边框、偏工程风',
    primary: '#0969da',
    success: '#1a7f37',
    warning: '#bf8700',
    danger: '#cf222e',
    radius: '6px',
    light: {
      '--el-bg-color-page': '#f6f8fa',
      '--el-border-color': '#d0d7de',
      '--el-border-color-light': '#d8dee4',
      '--el-border-color-lighter': '#e6eaef',
      '--el-text-color-primary': '#1f2328',
      '--el-text-color-regular': '#424a53',
      '--el-text-color-secondary': '#59636e'
    }
  },
  {
    id: 'naive',
    name: '薄荷绿',
    desc: '参考 Naive UI：清新的绿色主调、圆角稍大',
    primary: '#18a058',
    success: '#18a058',
    warning: '#f0a020',
    danger: '#d03050',
    radius: '8px',
    light: {
      '--el-bg-color-page': '#f4f8f6',
      '--el-border-color': '#d6e2dc',
      '--el-border-color-light': '#e0ebe5',
      '--el-text-color-primary': '#1f2d26'
    }
  },
  {
    id: 'indigo',
    name: '靛紫',
    desc: '参考 Tailwind CSS：靛紫主色、冷灰底、大圆角',
    primary: '#4f46e5',
    success: '#16a34a',
    warning: '#d97706',
    danger: '#dc2626',
    radius: '10px',
    light: {
      '--el-bg-color-page': '#f1f5f9',
      '--el-border-color': '#cbd5e1',
      '--el-border-color-light': '#e2e8f0',
      '--el-text-color-primary': '#0f172a',
      '--el-text-color-regular': '#334155',
      '--el-text-color-secondary': '#64748b'
    }
  },
  {
    id: 'warm',
    name: '暖橙',
    desc: '参考 Material Design 3：暖橙主色、米色底、圆润',
    primary: '#e8590c',
    success: '#2f9e44',
    warning: '#f08c00',
    danger: '#e03131',
    radius: '12px',
    light: {
      '--el-bg-color-page': '#fbf7f2',
      '--el-border-color': '#e6d9cc',
      '--el-border-color-light': '#efe6dc',
      '--el-text-color-primary': '#2b1d12'
    }
  },
  {
    id: 'contrast',
    name: '高对比',
    desc: '机房投影、后排看得清：纯白底、深色字、粗边框',
    primary: '#0040c1',
    success: '#0a7a2f',
    warning: '#a85a00',
    danger: '#c00018',
    radius: '4px',
    light: {
      '--el-bg-color-page': '#ffffff',
      '--el-border-color': '#6b7280',
      '--el-border-color-light': '#8b919a',
      '--el-border-color-lighter': '#a4a9b1',
      '--el-text-color-primary': '#000000',
      '--el-text-color-regular': '#111111',
      '--el-text-color-secondary': '#333333'
    },
    extra: `html:not(.dark) .el-card{border-width:2px}
html:not(.dark) .el-button{font-weight:600}`
  }
]

/** 字号：Element Plus 的几档字号一起放大。默认「稍大」（比原来大 1 号） */
export const FONTS = [
  { id: 'normal', name: '标准', base: 14 },
  { id: 'large', name: '稍大', base: 15 },
  { id: 'larger', name: '大', base: 16 },
  { id: 'huge', name: '特大', base: 17 }
]

/**
 * 全站字体（2.30.0）：中文、英文分开选。字体文件都打包在 public/fonts/<id>/ 里，不用联网；
 * 只有选中的那一款才加载它的 font.css，中文字体按字切成上百个小块（unicode-range），
 * 浏览器只下载页面上真用到的那几块，第一次打开一般只多几百 KB。
 *
 * 做法：英文字体放在 font-family 最前面、并且只声明了拉丁字母的 unicode-range，
 * 汉字它没有，浏览器自然落到后面的中文字体上，于是「英文 / 数字用 A、汉字用 B」。
 *
 * 只改 body 的默认字体。组件里自己写了 font-family 的地方（打字小游戏、代码等宽框、
 * 试卷标题的黑体……）都不受影响 —— 这是用户定的规则：单独设置过字体的模块保持原样。
 *
 * Times New Roman / Arial 是 Windows 自带字体，开源许可不允许打包；所以先用电脑上装的，
 * 没装（Linux、部分平板）时用度量完全一致的开源替身 Tinos / Arimo，排版不会跑。
 */
const ZH_SYSTEM = "'PingFang SC','Hiragino Sans GB','Microsoft YaHei','微软雅黑','Noto Sans CJK SC','WenQuanYi Micro Hei'"

export const ZH_FONTS = [
  { id: 'system', name: '系统默认', desc: '微软雅黑 / 苹方，电脑自带，不用下载', size: 0 },
  { id: 'noto-sans-sc', name: '思源黑体', desc: 'Google 与 Adobe 出品，端正清晰，最通用', size: 5.1, weights: '常规 + 粗体' },
  { id: 'noto-serif-sc', name: '思源宋体', desc: '印刷宋体，像正式试卷，适合配新罗马', size: 6.6, weights: '常规 + 粗体', serif: true },
  { id: 'lxgw-wenkai', name: '霞鹜文楷', desc: '楷书风格，屏幕阅读版，亲切好读', size: 4.6, weights: '常规' },
  { id: 'zcool-xiaowei', name: '站酷小薇', desc: '纤细的宋楷，文艺清秀', size: 3.4, weights: '常规', serif: true },
  { id: 'zcool-kuaile', name: '站酷快乐体', desc: '圆滚滚的手写体，适合低年级', size: 1.1, weights: '常规' },
  { id: 'smiley-sans', name: '得意黑', desc: '斜体窄黑，醒目有个性，适合标题和投影', size: 1.5, weights: '常规' }
]

export const EN_FONTS = [
  { id: 'times', name: 'Times New Roman', desc: '新罗马，经典衬线；没装时用 Tinos', serif: true },
  { id: 'follow', name: '跟中文一样', desc: '不单独设英文字体，字母也用中文字体里的' },
  { id: 'arial', name: 'Arial', desc: '最常见的无衬线；没装时用 Arimo' },
  { id: 'inter', name: 'Inter', desc: '屏幕界面专用，数字整齐' },
  { id: 'roboto', name: 'Roboto', desc: '安卓系统字体，圆润耐看' },
  { id: 'lexend', name: 'Lexend', desc: '为易读设计，字距宽，适合学生' },
  { id: 'comic-neue', name: 'Comic Neue', desc: '手写感，活泼可爱' },
  { id: 'source-serif-4', name: 'Source Serif 4', desc: 'Adobe 的屏幕衬线体', serif: true },
  { id: 'merriweather', name: 'Merriweather', desc: '厚实的衬线体，小字号也清楚', serif: true }
]

export const ZH_DEFAULT = 'system'
export const EN_DEFAULT = 'times'

const loaded = new Set()
export function loadFontCss(id) {
  if (!id || loaded.has(id)) return
  loaded.add(id)
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = `/fonts/${id}/font.css`
  link.dataset.siteFont = id
  document.head.appendChild(link)
}

/** 拼出全站的 font-family：英文 → 中文 → 系统中文兜底 → 通用族 */
export function fontStack(zhId, enId) {
  const zh = ZH_FONTS.find(x => x.id === zhId) || ZH_FONTS[0]
  const en = EN_FONTS.find(x => x.id === enId) || EN_FONTS[0]
  const parts = []
  if (en.id !== 'follow') parts.push(`'WF ${en.id}'`)
  if (zh.id !== 'system') parts.push(`'WF ${zh.id}'`)
  parts.push(ZH_SYSTEM)
  parts.push(zh.serif ? 'serif' : 'sans-serif')
  return parts.join(',')
}

function mix(hex, other, weight) {
  const a = hex.replace('#', '')
  const b = other.replace('#', '')
  const ch = i => {
    const x = parseInt(a.slice(i, i + 2), 16)
    const y = parseInt(b.slice(i, i + 2), 16)
    return Math.round(x * (1 - weight) + y * weight)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${ch(0)}${ch(2)}${ch(4)}`
}

/** 一个颜色的整套梯度变量（和 Element Plus 自己生成的一样：light-N = 和白色混 N/10，dark-2 = 和黑色混 20%） */
function palette(name, color) {
  if (!color) return ''
  const out = [`--el-color-${name}:${color}`]
  for (const n of [3, 5, 7, 8, 9]) out.push(`--el-color-${name}-light-${n}:${mix(color, '#ffffff', n / 10)}`)
  out.push(`--el-color-${name}-dark-2:${mix(color, '#000000', 0.2)}`)
  return out.join(';')
}

export function themeCss(themeId, fontId, zhId, enId) {
  const t = THEMES.find(x => x.id === themeId) || THEMES[0]
  const f = FONTS.find(x => x.id === fontId) || FONTS[1]
  const b = f.base
  const parts = []
  // 字号：大字 / 中 / 小 / 更小四档跟着放大（Element Plus 的默认是 16 / 14 / 13 / 12）
  parts.push(
    `:root{--el-font-size-extra-large:${b + 6}px;--el-font-size-large:${b + 4}px;--el-font-size-medium:${b + 2}px;` +
      `--el-font-size-base:${b}px;--el-font-size-small:${b - 1}px;--el-font-size-extra-small:${b - 2}px}`
  )
  parts.push(`body{font-size:${b}px}`)
  // v2 界面（2.35.0）整体再大一号：正文 16px（「稍大」档）起步，标题、表格跟着放大
  const v = b + 1
  parts.push(
    `html.ui-v2{--el-font-size-extra-large:${v + 6}px;--el-font-size-large:${v + 4}px;--el-font-size-medium:${v + 2}px;` +
      `--el-font-size-base:${v}px;--el-font-size-small:${v - 1}px;--el-font-size-extra-small:${v - 2}px}`
  )
  parts.push(`html.ui-v2 body{font-size:${v}px}`)
  // 全站字体：Element Plus 的组件大多是 font-family:inherit，跟着 body 走
  parts.push(`:root{--el-font-family:${fontStack(zhId, enId)}}`)
  parts.push(`body{font-family:var(--el-font-family)}`)
  parts.push(`button,input,textarea,select,optgroup{font-family:inherit}`)
  if (t.id !== 'default') {
    const colors = [
      palette('primary', t.primary),
      palette('success', t.success),
      palette('warning', t.warning),
      palette('danger', t.danger),
      palette('error', t.danger),
      t.radius ? `--el-border-radius-base:${t.radius};--el-border-radius-small:${t.radius}` : ''
    ]
      .filter(Boolean)
      .join(';')
    parts.push(`:root{${colors}}`)
    if (t.light) {
      const light = Object.entries(t.light)
        .map(([k, v]) => `${k}:${v}`)
        .join(';')
      parts.push(`html:not(.dark){${light}}`)
    }
    if (t.extra) parts.push(t.extra)
  }
  return parts.join('\n')
}

let styleEl = null
export function applyTheme(themeId, fontId, zhId = ZH_DEFAULT, enId = EN_DEFAULT) {
  if (zhId && zhId !== 'system' && ZH_FONTS.some(x => x.id === zhId)) loadFontCss(zhId)
  if (enId && enId !== 'follow' && EN_FONTS.some(x => x.id === enId)) loadFontCss(enId)
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.id = 'ui-theme'
    document.head.appendChild(styleEl)
  }
  styleEl.textContent = themeCss(themeId, fontId, zhId, enId)
  document.documentElement.dataset.theme = themeId || 'default'
}
