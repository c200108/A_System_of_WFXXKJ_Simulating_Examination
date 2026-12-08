/** 实时通讯的接口（2.36.0，后端 routers/chat.py） */
import http from '../api'

export const chatApi = {
  contacts: q => http.get('/chat/contacts', { params: { q } }),
  user: id => http.get(`/chat/users/${id}`),
  uploadAvatar: file => {
    const fd = new FormData()
    fd.append('file', file)
    return http.post('/chat/me/avatar', fd)
  },
  clearAvatar: () => http.delete('/chat/me/avatar'),

  convs: () => http.get('/chat/convs', { silent: true }),
  createGroup: body => http.post('/chat/convs', body),
  openDirect: userId => http.post('/chat/direct', { user_id: userId }),
  conv: id => http.get(`/chat/convs/${id}`),
  rename: (id, name) => http.patch(`/chat/convs/${id}`, { name }),
  dissolve: id => http.delete(`/chat/convs/${id}`),
  invite: (id, userIds) => http.post(`/chat/convs/${id}/members`, { user_ids: userIds }),
  removeMember: (id, uid) => http.delete(`/chat/convs/${id}/members/${uid}`),
  setRole: (id, uid, role) => http.patch(`/chat/convs/${id}/members/${uid}`, { role }),
  setMine: (id, body) => http.patch(`/chat/convs/${id}/me`, body),
  read: (id, lastId) => http.post(`/chat/convs/${id}/read`, { last_id: lastId }, { silent: true }),

  messages: (id, params) => http.get(`/chat/convs/${id}/messages`, { params, silent: true }),
  send: (id, body) => http.post(`/chat/convs/${id}/messages`, body),
  edit: (mid, content) => http.patch(`/chat/messages/${mid}`, { content }),
  recall: mid => http.post(`/chat/messages/${mid}/recall`),
  hide: mid => http.post(`/chat/messages/${mid}/hide`),
  forward: (mid, convIds) => http.post(`/chat/messages/${mid}/forward`, { conv_ids: convIds }),
  readers: mid => http.get(`/chat/messages/${mid}/readers`),
  link: mid => http.get(`/chat/messages/${mid}/link`),

  search: params => http.get('/chat/search', { params }),
  exportXlsx: (id, params) => http.get(`/chat/convs/${id}/export`, { params, responseType: 'blob', timeout: 0 }),
  files: (id, params) => http.get(`/chat/convs/${id}/files`, { params }),

  uploadInit: body => http.post('/chat/upload/init', body),
  uploadChunk: (uploadId, index, blob, signal) =>
    http.put(`/chat/upload/${uploadId}/${index}`, blob, {
      headers: { 'Content-Type': 'application/octet-stream' },
      timeout: 0,
      signal,
      silent: true
    }),
  uploadComplete: uploadId => http.post(`/chat/upload/${uploadId}/complete`, null, { timeout: 0 }),

  adminSettings: () => http.get('/chat/admin/settings'),
  saveAdminSettings: body => http.put('/chat/admin/settings', body),
  adminFiles: params => http.get('/chat/admin/files', { params }),
  adminDelete: ids => http.post('/chat/admin/files/delete', { ids }),
  adminLink: blobId => http.get(`/chat/admin/files/${blobId}/link`)
}
