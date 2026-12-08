<script setup>
/** 头像：上传了头像显示图片，没有就用姓名首字 + 按名字定的颜色；群聊、频道是方形图标 */
import { computed } from 'vue'

const props = defineProps({
  name: { type: String, default: '' },
  avatar: { type: String, default: '' },
  kind: { type: String, default: 'user' }, // user / group / channel
  size: { type: Number, default: 36 },
  online: { type: Boolean, default: false }
})

const COLORS = ['#2b6cff', '#7c4dff', '#16a34a', '#ea580c', '#0891b2', '#db2777', '#a16207', '#4f46e5']
const color = computed(() => {
  let h = 0
  for (const ch of props.name || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COLORS[h % COLORS.length]
})
const text = computed(() => {
  if (props.kind === 'channel') return '📢'
  return (props.name || '?').slice(0, 1)
})
const style = computed(() => ({
  width: props.size + 'px',
  height: props.size + 'px',
  lineHeight: props.size + 'px',
  fontSize: Math.round(props.size * (props.kind === 'channel' ? 0.5 : 0.42)) + 'px',
  background: props.avatar ? 'transparent' : color.value,
  borderRadius: props.kind === 'user' ? '50%' : Math.round(props.size * 0.28) + 'px'
}))
</script>

<template>
  <span class="cav" :style="style">
    <img v-if="avatar && kind === 'user'" :src="'/uploads/avatars/' + avatar" alt="" />
    <template v-else>{{ text }}</template>
    <i v-if="online" class="cav-on" />
  </span>
</template>

<style scoped>
.cav {
  position: relative;
  display: inline-block;
  flex: none;
  color: #fff;
  text-align: center;
  font-weight: 600;
  overflow: visible;
  user-select: none;
}
.cav img {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  object-fit: cover;
  display: block;
}
.cav-on {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #22c55e;
  border: 2px solid var(--el-bg-color);
}
</style>
