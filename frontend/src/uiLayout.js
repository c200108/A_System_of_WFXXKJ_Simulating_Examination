/**
 * 界面版本（2.35.0）：v1 经典版（顶栏菜单）、v2 新版（左侧导航 + 吸顶顶栏 + 页头）。
 *
 * 全站默认值由系统管理员在「我的账号 → 界面主题」里定，存在服务器（/api/config 的 ui.layout）；
 * 每台电脑还可以在右上角菜单里临时换成另一版，只记在本浏览器（localStorage 的 uiLayout）。
 *
 * 两版只换外壳和样式，各页面组件、接口完全一样，所以切换是即时的：不用刷新、不用重启服务。
 * /dazi 打字页、凭链接答题页不套任何外壳，两版都是原样。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { siteConfig } from './siteConfig'

const KEY = 'uiLayout'
const LAYOUTS = ['v1', 'v2']

function readLocal() {
  try {
    const v = localStorage.getItem(KEY)
    return LAYOUTS.includes(v) ? v : ''
  } catch {
    return ''
  }
}

/** 本浏览器自己选的版本；空 = 跟随全站 */
export const localLayout = ref(readLocal())

/** 全站默认版本 */
export const siteLayout = computed(() => (LAYOUTS.includes(siteConfig.ui?.layout) ? siteConfig.ui.layout : 'v1'))

/** 现在生效的版本 */
export const uiLayout = computed(() => localLayout.value || siteLayout.value)
export const isV2 = computed(() => uiLayout.value === 'v2')

/** 本机换版本。传 '' 表示跟随全站 */
export function setLocalLayout(v) {
  localLayout.value = LAYOUTS.includes(v) ? v : ''
  try {
    if (localLayout.value) localStorage.setItem(KEY, localLayout.value)
    else localStorage.removeItem(KEY)
  } catch {
    /* 隐私模式写不了就只在这次打开里生效 */
  }
}

/** 右上角「切换到另一版」：换成和现在相反的那一版；和全站一样时清掉本机设置 */
export function toggleLocalLayout() {
  const next = uiLayout.value === 'v2' ? 'v1' : 'v2'
  setLocalLayout(next === siteLayout.value ? '' : next)
}

/**
 * 不在外壳里的页面（两个登录页）用：v2 时给 <html> 挂上 ui-v2 类，
 * 字号、配色、弹窗样式就和外壳里一致；离开页面时摘掉。
 */
export function useV2Html() {
  const apply = () => document.documentElement.classList.toggle('ui-v2', isV2.value)
  onMounted(apply)
  const stop = watch(isV2, apply)
  onUnmounted(() => {
    stop()
    document.documentElement.classList.remove('ui-v2')
  })
}
