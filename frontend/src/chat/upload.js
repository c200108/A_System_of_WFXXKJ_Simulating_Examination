/**
 * 发文件（2.36.0）：先算 sha256 → 服务器有同一个文件就秒传；没有就按分片传，
 * 断了重来时服务器告诉我们哪几片已经收到，只传剩下的（断点续传）。
 *
 * 用法：const task = uploadFile(file, p => …进度…)；await task.done 拿到 { blob_token, name, size }；
 * task.cancel() 取消（已传的分片留在服务器上，3 天内再发同一个文件接着传）。
 */
import { reactive } from 'vue'
import { chatApi } from './chatApi'
import { sha256File } from './sha256'

export function uploadFile(file) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const state = reactive({ stage: 'hash', progress: 0, error: '', instant: false })
  let cancelled = false

  const done = (async () => {
    const sha = await sha256File(file, p => (state.progress = p * 0.15), { get aborted() { return cancelled } })
    state.stage = 'upload'
    const init = await chatApi.uploadInit({ name: file.name, size: file.size, sha256: sha })
    if (init.instant) {
      state.instant = true
      state.progress = 1
      state.stage = 'done'
      return init
    }
    const have = new Set(init.received || [])
    const cs = init.chunk_size
    let sent = have.size
    for (let i = 0; i < init.chunks; i++) {
      if (have.has(i)) continue
      if (cancelled) throw new Error('已取消')
      const part = file.slice(i * cs, Math.min(file.size, (i + 1) * cs))
      let tries = 0
      for (;;) {
        try {
          await chatApi.uploadChunk(init.upload_id, i, part, ctrl?.signal)
          break
        } catch (e) {
          if (cancelled) throw new Error('已取消')
          if (++tries >= 4) throw e
          await new Promise(r => setTimeout(r, 1000 * tries))
        }
      }
      sent++
      state.progress = 0.15 + 0.8 * (sent / init.chunks)
    }
    state.stage = 'merge'
    const out = await chatApi.uploadComplete(init.upload_id)
    state.progress = 1
    state.stage = 'done'
    return out
  })()
  done.catch(e => {
    state.stage = 'error'
    state.error = e?.response?.data?.detail || e?.message || '上传失败'
  })
  return {
    state,
    done,
    cancel() {
      cancelled = true
      try {
        ctrl?.abort()
      } catch {
        /* 已经停了 */
      }
    }
  }
}

export const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp']
export function extOf(name) {
  const m = /\.([^.]+)$/.exec(name || '')
  return m ? m[1].toLowerCase() : ''
}
export function fmtSize(n) {
  if (!n && n !== 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
