<script setup>
/** 把页面自己的主操作按钮送到 v2 外壳页头右侧（经典版不显示，按钮还在页面原处） */
import { inject } from 'vue'
import { isV2 } from '../uiLayout'

// 放在 PanelGroup 标签里时，只有当前标签的按钮送到页头；别的标签打开过也不送，免得几页的按钮挤在一起
// 模板里 panelOn 会自动解包成布尔值（没在标签里时是 null）
const panelOn = inject('v2PanelOn', null)
</script>

<template>
  <Teleport v-if="isV2" defer to="#v2-ph-act">
    <div v-if="panelOn === null || panelOn" class="v2-act"><slot /></div>
  </Teleport>
</template>
