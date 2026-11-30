<script setup>
/** 分段选择（难度、限时）：v-model 绑值，format 决定按钮上的字 */
defineProps({
  modelValue: { type: [String, Number], default: null },
  options: { type: Array, default: () => [] },
  format: { type: Function, default: v => v },
  disabled: { type: Boolean, default: false },
  label: { type: String, default: '' }
})
defineEmits(['update:modelValue'])
</script>

<template>
  <div class="tq-field">
    <span v-if="label" class="tq-lbl">{{ label }}</span>
    <div class="tq-seg tq-seg-sm" role="radiogroup" :aria-label="label" :class="{ disabled }">
      <button
        v-for="o in options"
        :key="o"
        type="button"
        role="radio"
        :aria-checked="modelValue === o"
        :class="{ on: modelValue === o }"
        :disabled="disabled"
        @click="$emit('update:modelValue', o)"
      >{{ format(o) }}</button>
    </div>
  </div>
</template>
