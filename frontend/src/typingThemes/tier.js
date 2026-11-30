/**
 * 浏览器档次（2.30.0）：同一份代码发给所有电脑，在学生自己的浏览器里判断能力，
 * 新浏览器叠加额外效果，老浏览器（机房 Win7 上的 360、Chrome 109 及以下）保持通用样子。
 *
 * - plus：认 color-mix、容器查询、毛玻璃（大约 Chrome 111 / Edge 111 起），打开 typingThemes/plus.css 里的效果；
 * - base：其它浏览器，什么都不加，和通用版一模一样。
 *
 * 结果写在 <html data-tq-tier="plus|base">，样式只在 html[data-tq-tier='plus'] 下生效，
 * 老浏览器根本不会进到那些规则里，所以不会报错也不会少东西。
 * 调试：本机 localStorage 里 typingTier 写 base 或 plus 可以强制某一档。
 */
let cached = null

function sup(prop, val) {
  try {
    return !!(window.CSS && CSS.supports && CSS.supports(prop, val))
  } catch (e) {
    return false
  }
}

export function typingTier() {
  if (cached) return cached
  let force = ''
  try {
    force = localStorage.getItem('typingTier') || ''
  } catch (e) {
    /* 本机存储不可用就自动判断 */
  }
  if (force === 'base' || force === 'plus') cached = force
  else {
    const plus =
      sup('color', 'color-mix(in srgb, red, blue)') &&
      sup('container-type', 'inline-size') &&
      (sup('backdrop-filter', 'blur(2px)') || sup('-webkit-backdrop-filter', 'blur(2px)'))
    cached = plus ? 'plus' : 'base'
  }
  try {
    document.documentElement.setAttribute('data-tq-tier', cached)
  } catch (e) {
    /* 没有页面（例如测试环境）就算了 */
  }
  return cached
}

/** 切换模块时的平滑过渡：只有 plus 档且浏览器有 View Transitions 才用，否则直接切 */
export function withTransition(fn) {
  if (typingTier() === 'plus' && typeof document.startViewTransition === 'function' &&
      !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) {
    try {
      document.startViewTransition(fn)
      return
    } catch (e) {
      /* 失败就直接切 */
    }
  }
  fn()
}
