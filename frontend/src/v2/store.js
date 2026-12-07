/**
 * v2 外壳和页面之间传话（2.35.0）。
 *
 * - head：页面可以换掉外壳页头的标题和说明（工作台的问候语、学情页的学生名片……），
 *   或者整个藏起来自己画（hide）。离开页面时自动还原。
 * - badges：标签页上的数量（「题库管理 336」），各面板自己报。
 */
import { onBeforeUnmount, reactive, watchEffect } from 'vue'

export const v2 = reactive({ head: null, badges: {} })

/** 页面里调用：fn 返回 { title, desc, hide } 或 null；页面卸载时还原 */
export function useV2Head(fn) {
  const stop = watchEffect(() => {
    v2.head = fn() || null
  })
  onBeforeUnmount(() => {
    stop()
    v2.head = null
  })
}

export function setBadge(key, n) {
  v2.badges[key] = n
}
