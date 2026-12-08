<script setup>
/** 聊天管理（系统管理员）：查看、清理聊天文件（进回收站），设消息和文件的保存期限 */
import { onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { chatApi } from './chatApi'
import { api } from '../api'
import { TYPE_COLOR, TYPE_ICON, canPreview, downloadFile, previewFile } from './files'
import { fmtSize } from './upload'

const props = defineProps({ show: { type: Boolean, default: false } })
const emit = defineEmits(['close'])

const tab = ref('files')
const rows = ref([])
const total = ref(0)
const stats = ref({ count_all: 0, total_bytes: 0 })
const page = ref(1)
const q = ref('')
const uploader = ref(null)
const users = ref([])
const picked = ref([])
const loading = ref(false)
const cfg = ref({ msg_keep_days: 0, file_keep_days: 0 })
const msgForever = ref(true)
const fileForever = ref(true)

async function load() {
  loading.value = true
  try {
    const r = await chatApi.adminFiles({ q: q.value, uploader_id: uploader.value || undefined, page: page.value, size: 20 })
    rows.value = r.items
    total.value = r.total
    stats.value = r
  } finally {
    loading.value = false
  }
}
async function loadCfg() {
  cfg.value = await chatApi.adminSettings()
  msgForever.value = !cfg.value.msg_keep_days
  fileForever.value = !cfg.value.file_keep_days
}
watch(
  () => props.show,
  v => {
    if (v) {
      page.value = 1
      load()
      loadCfg()
    }
  }
)
watch([uploader, page], load)
onMounted(async () => {
  try {
    users.value = await api.listUsers()
  } catch {
    users.value = []
  }
})

async function remove(ids) {
  await ElMessageBox.confirm(
    `清理 ${ids.length} 个文件？聊天里会显示「文件已被清理」。清理的文件进数据回收站，7 天内可以还原，过期后从磁盘删除。`,
    '清理聊天文件',
    { type: 'warning', confirmButtonText: '清理' }
  )
  const r = await chatApi.adminDelete(ids)
  ElMessage.success(`已清理 ${r.deleted} 个文件`)
  picked.value = []
  load()
}

async function saveCfg() {
  const body = {
    msg_keep_days: msgForever.value ? 0 : cfg.value.msg_keep_days || 365,
    file_keep_days: fileForever.value ? 0 : cfg.value.file_keep_days || 180
  }
  cfg.value = await chatApi.saveAdminSettings(body)
  ElMessage.success('已保存，后台每小时清理一次过期的消息和文件')
}
</script>

<template>
  <el-dialog :model-value="show" title="聊天管理" width="1000px" append-to-body @close="emit('close')">
    <div class="v2-tabs">
      <button type="button" class="v2-tab" :class="{ on: tab === 'files' }" @click="tab = 'files'">聊天文件</button>
      <button type="button" class="v2-tab" :class="{ on: tab === 'keep' }" @click="tab = 'keep'">保存期限</button>
    </div>

    <template v-if="tab === 'files'">
      <div class="cad-bar">
        <span class="cad-sum">共 {{ stats.count_all }} 个文件，占 {{ fmtSize(stats.total_bytes) }}（同一个文件只存一份）</span>
        <span class="v2-grow" />
        <el-input v-model="q" placeholder="按文件名查找" clearable class="cad-q" @keyup.enter="page = 1; load()" @clear="load" />
        <el-select v-model="uploader" placeholder="上传人" clearable filterable class="cad-u">
          <el-option v-for="u in users" :key="u.id" :label="u.name || u.username" :value="u.id" />
        </el-select>
        <el-button type="danger" plain :disabled="!picked.length" @click="remove(picked)">清理选中（{{ picked.length }}）</el-button>
      </div>
      <el-table v-loading="loading" :data="rows" row-key="id" height="420" @selection-change="v => (picked = v.map(x => x.id))">
        <el-table-column type="selection" width="44" />
        <el-table-column label="文件" min-width="240">
          <template #default="{ row }">
            <div class="cad-f">
              <span class="cf-ic sm" :style="{ background: TYPE_COLOR[row.type] || TYPE_COLOR.other }">{{ TYPE_ICON[row.type] || TYPE_ICON.other }}</span>
              <span class="cad-fn" :title="row.name">{{ row.name }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="大小" width="100"><template #default="{ row }">{{ fmtSize(row.size) }}</template></el-table-column>
        <el-table-column label="上传人" width="110"><template #default="{ row }">{{ row.uploader?.name || '—' }}</template></el-table-column>
        <el-table-column label="所在会话" min-width="160">
          <template #default="{ row }"><span class="cad-w" :title="row.where.join('、')">{{ row.where.join('、') || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="上传时间" width="146"><template #default="{ row }">{{ (row.created_at || '').replace('T', ' ').slice(0, 16) }}</template></el-table-column>
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.msg_id && canPreview(row.type)" link type="primary" @click="previewFile(null, row.id)">{{ row.type === 'media' ? '播放' : '预览' }}</el-button>
            <el-button v-if="row.msg_id" link type="primary" @click="downloadFile(null, row.id)">下载</el-button>
            <el-button link type="danger" @click="remove([row.id])">清理</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination v-model:current-page="page" layout="total, prev, pager, next" :total="total" :page-size="20" class="cad-pg" />
    </template>

    <div v-else class="cad-keep">
      <div class="cad-row">
        <b>聊天消息</b>
        <el-radio-group v-model="msgForever">
          <el-radio :value="true">永久保存</el-radio>
          <el-radio :value="false">保存</el-radio>
        </el-radio-group>
        <el-input-number v-model="cfg.msg_keep_days" :min="1" :max="36500" :disabled="msgForever" />
        <span>天</span>
      </div>
      <div class="cad-row">
        <b>聊天文件</b>
        <el-radio-group v-model="fileForever">
          <el-radio :value="true">永久保存</el-radio>
          <el-radio :value="false">保存</el-radio>
        </el-radio-group>
        <el-input-number v-model="cfg.file_keep_days" :min="1" :max="36500" :disabled="fileForever" />
        <span>天</span>
      </div>
      <p class="csd-tip">超过期限的消息、文件由后台每小时清理一次，直接删除、不进回收站。文件过期后聊天里显示「文件已过期被清理」。</p>
      <el-button type="primary" @click="saveCfg">保存</el-button>
    </div>
  </el-dialog>
</template>
