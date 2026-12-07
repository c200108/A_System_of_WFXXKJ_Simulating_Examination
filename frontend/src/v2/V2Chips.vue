<script setup>
/** 筛选胶囊：「全部 5」「进行中 3」……选中的是深色 */
defineProps({
  /** [{ key, label, count? }] */
  items: { type: Array, required: true },
  modelValue: { type: [String, Number], default: '' }
})
defineEmits(['update:modelValue'])
</script>

<template>
  <div class="v2-chips">
    <button
      v-for="it in items"
      :key="it.key"
      type="button"
      class="v2-chip"
      :class="{ on: modelValue === it.key }"
      @click="$emit('update:modelValue', it.key)"
    >
      {{ it.label }}<b v-if="it.count !== undefined && it.count !== null">{{ it.count }}</b>
    </button>
  </div>
</template>
