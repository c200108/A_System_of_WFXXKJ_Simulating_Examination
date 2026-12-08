<script setup>
/** 个人资料：看别人的名片（发消息），或者改自己的头像和简介 */
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { api } from '../api'
import { currentUser, setUser } from '../auth'
import { chatApi } from './chatApi'
import ChatAvatar from './ChatAvatar.vue'

const props = defineProps({ userId: { type: Number, default: 0 } })
const emit = defineEmits(['close', 'message'])

const u = ref(null)
const bio = ref('')
const saving = ref(false)
const fileInput = ref()
const isMe = computed(() => u.value && currentUser.value && u.value.id === currentUser.value.id)

watch(
  () => props.userId,
  async id => {
    u.value = null
    if (!id) return
    u.value = await chatApi.user(id)
    bio.value = u.value.bio || ''
  }
)

async function pickAvatar(e) {
  const f = e.target.files && e.target.files[0]
  e.target.value = ''
  if (!f) return
  const r = await chatApi.uploadAvatar(f)
  u.value.avatar = r.avatar
  setUser({ ...currentUser.value, avatar: r.avatar })
  ElMessage.success('头像已更换')
}
async function clearAvatar() {
  await chatApi.clearAvatar()
  u.value.avatar = ''
  setUser({ ...currentUser.value, avatar: '' })
}
async function saveBio() {
  saving.value = true
  try {
    const me = await api.updateMe({ bio: bio.value.trim() })
    setUser(me)
    u.value.bio = me.bio
    ElMessage.success('已保存')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog :model-value="!!userId" :title="isMe ? '我的资料' : '个人资料'" width="420px" append-to-body @close="emit('close')">
    <div v-if="u" class="cpf">
      <div class="cpf-top">
        <ChatAvatar :name="u.name" :avatar="u.avatar" :size="72" :online="u.online" />
        <div class="cpf-nm">
          <b>{{ u.name }}</b>
          <span>{{ u.username }} · {{ u.role === 'admin' ? '管理员' : '教师' }}{{ u.online ? ' · 在线' : '' }}</span>
          <div v-if="isMe" class="cpf-av">
            <el-button size="small" @click="fileInput.click()">换头像</el-button>
            <el-button v-if="u.avatar" size="small" text @click="clearAvatar">去掉头像</el-button>
            <input ref="fileInput" type="file" accept="image/*" hidden @change="pickAvatar" />
          </div>
        </div>
      </div>
      <div class="cpf-kv"><span>任教年级班级</span><b>{{ u.grade_class || '—' }}</b></div>
      <div class="cpf-kv"><span>联系方式</span><b>{{ u.contact || '—' }}</b></div>
      <div class="cpf-kv">
        <span>个人简介</span>
        <el-input v-if="isMe" v-model="bio" type="textarea" :rows="3" maxlength="255" show-word-limit placeholder="比如：信息科技教研组，负责七年级" />
        <b v-else class="cpf-bio">{{ u.bio || '—' }}</b>
      </div>
      <p v-if="isMe" class="csd-tip">姓名、任教年级班级、联系方式在「我的账号」里改。</p>
    </div>
    <template #footer>
      <template v-if="isMe">
        <el-button @click="emit('close')">关闭</el-button>
        <el-button type="primary" :loading="saving" @click="saveBio">保存简介</el-button>
      </template>
      <template v-else-if="u">
        <el-button @click="emit('close')">关闭</el-button>
        <el-button type="primary" :disabled="!u.active" @click="emit('message', u)">发消息</el-button>
      </template>
    </template>
  </el-dialog>
</template>
