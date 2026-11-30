/**
 * 打字页主题（2.30.0）。
 *
 * 打字页拆成三层，换主题不动功能：
 * 1. 页面（views/Typing.vue、views/student/Typing.vue）：计时、对名单、防作弊、交成绩，全部逻辑在这里；
 * 2. 展示组件（components/typing/Tq*.vue）：只有结构，没有样式，类名统一 tq- 开头；
 * 3. 主题（本目录）：base.css 管布局，每套主题一个 css，只在 .tq[data-tq-theme="xxx"] 下改变量和外观。
 *
 * 加一套新主题：复制 fun.css 改名、改里面的变量和装饰，在下面 THEMES 里登记一行即可。
 * 现在默认用「趣味轻游」；「经典」是原来的样子，留着随时能切回去。
 */
import './base.css'
import './split.css'
import './classic.css'
import './fun.css'
import './plus.css'
import { typingTier } from './tier'

// 一加载就判断浏览器档次，写到 <html data-tq-tier>，plus.css 靠它决定开不开额外效果
typingTier()
export { typingTier }

export const THEMES = [
  { id: 'fun', name: '趣味轻游' },
  { id: 'classic', name: '经典' }
]

export const DEFAULT_THEME = 'fun'

/** 当前用哪套：以后要让管理员在后台选，就改这里从站点配置读 */
export function typingTheme() {
  return DEFAULT_THEME
}
