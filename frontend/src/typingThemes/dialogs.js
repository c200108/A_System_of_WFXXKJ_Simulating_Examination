/**
 * 打字页的弹窗和顶部提示，换成当前主题的样子（2.30.0）。
 *
 * 和 element-plus 的 ElMessage / ElMessageBox 用法完全一样，页面只换一行 import，
 * 弹什么、什么时候弹、点了按钮之后做什么都不变。弹窗是挂在 body 上的，不在 .tq 里面，
 * 所以靠 customClass 打上 tq-pop tq-pop--主题名 tq-pop-类型，样式写在各主题的 css 里。
 */
import { ElMessage as Msg, ElMessageBox as Box } from 'element-plus'
import { typingTheme } from './index'

const cls = (type, extra) => ['tq-pop', `tq-pop--${typingTheme()}`, type ? `tq-pop-${type}` : '', extra || ''].filter(Boolean).join(' ')

const boxOpts = (o = {}) => ({
  ...o,
  customClass: cls(o.type, o.customClass),
  modalClass: cls('', o.modalClass) + ' tq-pop-mask',
  roundButton: false
})

export const ElMessageBox = {
  alert: (msg, title, o) => Box.alert(msg, title, boxOpts(o)),
  confirm: (msg, title, o) => Box.confirm(msg, title, boxOpts(o)),
  prompt: (msg, title, o) => Box.prompt(msg, title, boxOpts(o)),
  close: () => Box.close()
}

const toast = type => o => {
  const opt = typeof o === 'string' ? { message: o } : { ...o }
  return Msg({ ...opt, type: opt.type || type, customClass: cls(opt.type || type, opt.customClass), offset: opt.offset || 24 })
}

export const ElMessage = Object.assign(toast('info'), {
  success: toast('success'),
  warning: toast('warning'),
  info: toast('info'),
  error: toast('error'),
  closeAll: () => Msg.closeAll()
})
