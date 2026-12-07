<script setup>
/** 把页面自己的主操作按钮送到 v2 外壳页头右侧（经典版不显示，按钮还在页面原处） */
import { isV2 } from '../uiLayout'
</script>

<template>
  <Teleport v-if="isV2" defer to="#v2-ph-act">
    <div class="v2-act"><slot /></div>
  </Teleport>
</template>
