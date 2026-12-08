/** 聊天文件的打开方式（2.36.0）：图片看大图、PDF 浏览器里看、Office 用 OnlyOffice 只读预览，别的下载。 */
import { reactive } from 'vue'
import { ElMessage } from 'element-plus'
import { chatApi } from './chatApi'

/** 图片大图查看器（Chat.vue 里放一个 el-image-viewer 绑它） */
export const viewer = reactive({ show: false, urls: [], index: 0 })

export const TYPE_ICON = { image: '🖼️', doc: '📄', sheet: '📊', slide: '📽️', pdf: '📕', zip: '🗜️', media: '🎞️', other: '📎' }
export const TYPE_COLOR = {
  image: '#7c4dff', doc: '#2b6cff', sheet: '#16a34a', slide: '#ea580c', pdf: '#dc2626', zip: '#a16207', media: '#0891b2', other: '#64748b'
}

async function linkOf(msgId, adminBlobId) {
  return adminBlobId ? chatApi.adminLink(adminBlobId) : chatApi.link(msgId)
}

export async function downloadFile(msgId, adminBlobId) {
  const l = await linkOf(msgId, adminBlobId)
  const a = document.createElement('a')
  a.href = l.download
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** 能不能在线预览（不看服务器有没有开 OnlyOffice，打开时再说） */
export function canPreview(type) {
  return ['image', 'pdf', 'doc', 'sheet', 'slide'].includes(type)
}

export async function previewFile(msgId, adminBlobId) {
  const l = await linkOf(msgId, adminBlobId)
  if (l.type === 'image') {
    viewer.urls = [l.inline]
    viewer.index = 0
    viewer.show = true
  } else if (l.type === 'pdf') {
    window.open(l.inline, '_blank', 'noopener')
  } else if (l.office) {
    window.open(l.office, '_blank', 'noopener')
  } else if (['doc', 'sheet', 'slide'].includes(l.type)) {
    ElMessage.info('服务器没有开启 Office 在线预览，已改为下载')
    downloadFile(msgId, adminBlobId)
  } else {
    downloadFile(msgId, adminBlobId)
  }
}

/** 图片消息的缩略图地址：签名链接一小时过期，按消息缓存 50 分钟 */
const thumbs = new Map()
export async function thumbOf(msgId) {
  const hit = thumbs.get(msgId)
  if (hit && Date.now() - hit.at < 50 * 60 * 1000) return hit
  const l = await chatApi.link(msgId)
  const v = { thumb: l.thumb || l.inline, inline: l.inline, at: Date.now() }
  thumbs.set(msgId, v)
  return v
}
