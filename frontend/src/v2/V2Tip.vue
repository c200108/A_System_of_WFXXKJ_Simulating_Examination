<script setup>
/** 一行提示条（替代原来的大段灰色说明）：info 蓝 / warn 橙；右侧可放一个链接 */
import V2Icon from './V2Icon.vue'

defineProps({
  tone: { type: String, default: 'info' },
  link: { type: String, default: '' }
})
defineEmits(['link'])
</script>

<template>
  <div class="v2-tip" :class="'v2-tip--' + tone">
    <V2Icon name="info" :size="17" />
    <div class="t-x"><slot /></div>
    <a v-if="link" class="t-a" href="javascript:;" @click="$emit('link')">{{ link }}</a>
    <slot name="right" />
  </div>
</template>
