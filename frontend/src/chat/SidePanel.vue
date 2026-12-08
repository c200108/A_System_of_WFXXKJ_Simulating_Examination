<script setup>
/** 聊天窗右侧：会话设置与成员（置顶、免打扰、改名、邀请、移出、管理员、导出、解散）、群文件 */
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { chatApi } from './chatApi'
import ChatAvatar from './ChatAvatar.vue'
import V2Icon from '../v2/V2Icon.vue'
import { TYPE_COLOR, TYPE_ICON, canPreview, downloadFile, previewFile } from './files'
import { fmtSize } from './upload'
import { download } from '../api'

const props = defineProps({
  conv: { type: Object, required: true },
  me: { type: Number, default: 0 },
  tab: { type: String, default: 'info' }
})
const emit = defineEmits(['update:tab', 'changed', 'gone', 'invite', 'user', 'close'])

const KIND = { direct: '私聊', group: '群聊', channel: '只读频道' }
const ROLE = { owner: '群主', admin: '管理员', member: '' }
const isGroup = computed(() => props.conv.kind !== 'direct')
const isOwner = computed(() => props.conv.role === 'owner')
const isManager = computed(() => ['owner', 'admin'].includes(props.conv.role))
const canInvite = computed(() => props.conv.kind === 'group' || (props.conv.kind === 'channel' && isManager.value))

// ------------------------------------------------ 设置
const editingName = ref(false)
const newName = ref('')
function startRename() {
  newName.value = props.conv.name
  editingName.value = true
}
async function saveName() {
  const n = newName.value.trim()
  if (!n || n === props.conv.name) {
    editingName.value = false
    return
  }
  emit('changed', await chatApi.rename(props.conv.id, n))
  editingName.value = false
}
async function setMine(key, val) {
  await chatApi.setMine(props.conv.id, { [key]: val })
  emit('changed', { ...props.conv, [key]: val })
}
async function toggleAdmin(m) {
  const role = m.role === 'admin' ? 'member' : 'admin'
  emit('changed', await chatApi.setRole(props.conv.id, m.id, role))
}
async function kick(m) {
  await ElMessageBox.confirm(`把 ${m.name} 移出「${props.conv.name}」？`, '移出成员', { type: 'warning' })
  emit('changed', await chatApi.removeMember(props.conv.id, m.id))
  ElMessage.success('已移出')
}
async function dissolve() {
  await ElMessageBox.confirm(
    `解散后所有成员都看不到这个${KIND[props.conv.kind]}和它的聊天记录。解散的会话进数据回收站，7 天内可以还原。`,
    `解散「${props.conv.name}」`,
    { type: 'warning', confirmButtonText: '解散', confirmButtonClass: 'el-button--danger' }
  )
  await chatApi.dissolve(props.conv.id)
  ElMessage.success('已解散')
  emit('gone')
}

const exportRange = ref([])
const exporting = ref(false)
async function exportXlsx() {
  exporting.value = true
  try {
    const [a, b] = exportRange.value || []
    await download(chatApi.exportXlsx(props.conv.id, { date_from: a || '', date_to: b || '' }),
      `聊天记录-${props.conv.name}.xlsx`)
  } finally {
    exporting.value = false
  }
}

// ------------------------------------------------ 群文件
const files = ref([])
const types = ref({})
const fSender = ref(null)
const fType = ref('')
const fQ = ref('')
const loadingFiles = ref(false)
async function loadFiles() {
  loadingFiles.value = true
  try {
    const r = await chatApi.files(props.conv.id, { sender_id: fSender.value || undefined, type: fType.value, q: fQ.value })
    files.value = r.items
    types.value = r.types
  } finally {
    loadingFiles.value = false
  }
}
watch(
  () => [props.tab, props.conv.id],
  () => props.tab === 'files' && loadFiles(),
  { immediate: true }
)
watch([fSender, fType], loadFiles)
defineExpose({ loadFiles })
</script>

<template>
  <aside class="csd">
    <div class="csd-hd">
      <div class="csd-tabs">
        <button type="button" :class="{ on: tab === 'info' }" @click="emit('update:tab', 'info')">{{ isGroup ? '成员与设置' : '设置' }}</button>
        <button type="button" :class="{ on: tab === 'files' }" @click="emit('update:tab', 'files')">{{ isGroup ? '群文件' : '聊天文件' }}</button>
      </div>
      <button type="button" class="v2-ib" title="收起" @click="emit('close')"><V2Icon name="close" :size="17" /></button>
    </div>

    <div v-if="tab === 'info'" class="csd-bd">
      <div class="csd-sec">
        <div class="csd-kv">
          <span>名称</span>
          <template v-if="editingName">
            <el-input v-model="newName" maxlength="64" size="small" @keyup.enter="saveName" />
            <el-button size="small" type="primary" @click="saveName">保存</el-button>
          </template>
          <template v-else>
            <b class="csd-nm">{{ conv.name }}</b>
            <a v-if="isGroup && isManager" href="javascript:;" @click="startRename">改名</a>
          </template>
        </div>
        <div class="csd-kv"><span>类型</span><b>{{ KIND[conv.kind] }}</b></div>
        <div class="csd-kv"><span>置顶会话</span><el-switch :model-value="conv.pinned" @change="v => setMine('pinned', v)" /></div>
        <div class="csd-kv">
          <span>消息免打扰</span><el-switch :model-value="conv.muted" @change="v => setMine('muted', v)" />
        </div>
        <p v-if="conv.muted" class="csd-tip">免打扰时不响铃、不弹窗，未读数不算进导航栏红点；有人 @ 你仍会提醒。</p>
      </div>

      <div v-if="isGroup" class="csd-sec">
        <div class="csd-st">
          <b>成员（{{ conv.members.length }}）</b>
          <el-button v-if="canInvite" size="small" @click="emit('invite')"><V2Icon name="plus" :size="15" />邀请</el-button>
        </div>
        <div v-for="m in conv.members" :key="m.id" class="csd-mem">
          <ChatAvatar :name="m.name" :avatar="m.avatar" :size="30" @click="emit('user', m)" />
          <span class="csd-mn" @click="emit('user', m)">{{ m.name }}<i v-if="m.id === me">（我）</i></span>
          <el-tag v-if="ROLE[m.role]" size="small" :type="m.role === 'owner' ? 'warning' : 'primary'" effect="plain">{{ ROLE[m.role] }}</el-tag>
          <el-dropdown v-if="m.id !== me && m.role !== 'owner' && (isOwner || (conv.role === 'admin' && m.role === 'member'))" trigger="click">
            <button type="button" class="v2-ib sm"><V2Icon name="more" :size="16" /></button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-if="isOwner" @click="toggleAdmin(m)">{{ m.role === 'admin' ? '取消管理员' : '设为管理员' }}</el-dropdown-item>
                <el-dropdown-item @click="kick(m)">移出{{ conv.kind === 'channel' ? '频道' : '群聊' }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>

      <div class="csd-sec">
        <div class="csd-st"><b>导出聊天记录</b></div>
        <el-date-picker
          v-model="exportRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          size="small"
          style="width: 100%"
        />
        <el-button size="small" class="csd-btn" :loading="exporting" @click="exportXlsx">
          <V2Icon name="down" :size="15" />导出 Excel{{ exportRange && exportRange.length ? '' : '（全部）' }}
        </el-button>
      </div>

      <div v-if="isOwner && isGroup" class="csd-sec">
        <el-button type="danger" plain size="small" class="csd-btn" @click="dissolve">解散{{ conv.kind === 'channel' ? '频道' : '群聊' }}</el-button>
      </div>
    </div>

    <div v-else class="csd-bd">
      <div class="csd-filter">
        <el-input v-model="fQ" size="small" placeholder="按文件名查找" clearable @keyup.enter="loadFiles" @clear="loadFiles" />
        <div class="csd-f2">
          <el-select v-model="fType" size="small" placeholder="全部类型" clearable>
            <el-option v-for="(v, k) in types" :key="k" :label="v" :value="k" />
          </el-select>
          <el-select v-model="fSender" size="small" placeholder="全部发送人" clearable filterable>
            <el-option v-for="m in conv.members" :key="m.id" :label="m.name" :value="m.id" />
          </el-select>
        </div>
      </div>
      <div v-loading="loadingFiles" class="csd-files">
        <p v-if="!files.length" class="csd-empty">还没有文件</p>
        <div v-for="f in files" :key="f.id" class="csd-file">
          <span class="cf-ic sm" :style="{ background: TYPE_COLOR[f.file?.type] || TYPE_COLOR.other }">{{ TYPE_ICON[f.file?.type] || TYPE_ICON.other }}</span>
          <div class="csd-ft">
            <b :title="f.file?.name">{{ f.file?.name }}</b>
            <span>{{ f.file?.expired ? '已过期被清理' : fmtSize(f.file?.size) }} · {{ f.sender?.name }} · {{ (f.created_at || '').slice(0, 10) }}</span>
          </div>
          <div v-if="!f.file?.expired" class="csd-fb">
            <a v-if="canPreview(f.file?.type)" href="javascript:;" @click="previewFile(f.id)">{{ f.file?.type === 'media' ? '播放' : '预览' }}</a>
            <a href="javascript:;" @click="downloadFile(f.id)">下载</a>
          </div>
        </div>
      </div>
    </div>
  </aside>
</template>
