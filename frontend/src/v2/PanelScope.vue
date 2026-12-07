<script setup>
/** PanelGroup 的每个标签外面包一层：告诉里面的 V2Act 自己这页是不是当前标签（隐藏的标签不往页头送按钮） */
import { computed, provide } from 'vue'

const props = defineProps({ on: { type: Boolean, default: true } })
provide('v2PanelOn', computed(() => props.on))
</script>

<template>
  <slot />
</template>
