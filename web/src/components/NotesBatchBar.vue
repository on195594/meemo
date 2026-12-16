<template>
  <Transition name="batch-bar-slide">
    <aside
      v-if="count > 0"
      class="batch-action-bar"
      role="toolbar"
      aria-label="Batch actions"
      :inert="suspended || undefined"
      :aria-hidden="suspended ? 'true' : undefined"
    >
      <div class="batch-bar-leading">
        <button
          type="button"
          class="batch-btn batch-close-btn"
          title="Clear selection (Esc)"
          aria-label="Clear selection"
          :disabled="controlsDisabled"
          @click="emit('clear')"
        >
          <UiIcon name="close" />
        </button>
        <span class="batch-count">{{ count }} selected</span>
        <button
          type="button"
          class="batch-text-btn"
          :disabled="controlsDisabled"
          @click="count === total ? emit('clear') : emit('selectAll')"
        >
          {{ count === total ? 'Deselect all' : 'Select all' }}
        </button>
      </div>

      <div class="batch-bar-actions">
        <!-- Color Picker Popover -->
        <div ref="colorWrapperRef" class="batch-color-wrapper">
          <button
            ref="colorTriggerRef"
            type="button"
            class="batch-btn"
            :class="{ active: showColorPicker }"
            title="Change color for selected notes"
            aria-label="Change color for selected notes"
            aria-haspopup="true"
            :aria-controls="showColorPicker ? colorPaletteId : undefined"
            :aria-expanded="showColorPicker"
            :disabled="controlsDisabled"
            @click="toggleColorPicker"
          >
            <UiIcon name="palette" />
          </button>
          <NoteColorPopover
            :id="colorPaletteId"
            :open="showColorPicker"
            label="Select color for all"
            :anchor="colorTriggerRef"
            :wrapper="colorWrapperRef"
            :disabled="controlsDisabled"
            modal
            @select="emit('color', $event)"
            @close="closeColorPicker"
          />
        </div>

        <!-- Pin / Unpin Toggle -->
        <button
          type="button"
          class="batch-btn"
          title="Toggle pin for selected notes"
          aria-label="Toggle pin for selected notes"
          :disabled="controlsDisabled"
          @click="emit('pin')"
        >
          <UiIcon name="pin" />
        </button>

        <!-- Archive / Restore Toggle -->
        <button
          type="button"
          class="batch-btn"
          :title="isArchived ? 'Restore selected notes' : 'Archive selected notes'"
          :aria-label="isArchived ? 'Restore selected notes' : 'Archive selected notes'"
          :disabled="controlsDisabled"
          @click="emit('archive')"
        >
          <UiIcon :name="isArchived ? 'restore' : 'archive'" />
        </button>

        <!-- Delete Button -->
        <button
          type="button"
          class="batch-btn batch-delete-btn"
          title="Delete selected notes"
          aria-label="Delete selected notes"
          :disabled="controlsDisabled"
          @click="emit('delete')"
        >
          <UiIcon name="trash" />
        </button>
      </div>
    </aside>
  </Transition>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, watch } from 'vue';
import UiIcon from './UiIcon.vue';
import NoteColorPopover from './NoteColorPopover.vue';
import type { NoteColor } from '../api/client';

const props = withDefaults(
  defineProps<{
    count: number;
    total: number;
    isBatchMutating: boolean;
    isArchived: boolean;
    suspended?: boolean;
  }>(),
  { suspended: false }
);
const controlsDisabled = computed(() => props.isBatchMutating || props.suspended);
const emit = defineEmits<{
  (e: 'clear' | 'selectAll' | 'pin' | 'archive' | 'delete'): void;
  (e: 'color', color: NoteColor): void;
}>();

const showColorPicker = ref(false);
const colorPaletteId = 'batch-color-palette';
const colorWrapperRef = ref<HTMLDivElement | null>(null);
const colorTriggerRef = ref<HTMLButtonElement | null>(null);

function closeColorPicker(returnFocus = false) {
  const shouldRestoreFocus = returnFocus && showColorPicker.value;
  showColorPicker.value = false;
  if (shouldRestoreFocus) {
    nextTick(() => {
      colorTriggerRef.value?.focus();
    });
  }
}

function toggleColorPicker() {
  if (controlsDisabled.value) return;
  if (showColorPicker.value) {
    closeColorPicker();
    return;
  }
  showColorPicker.value = true;
}

watch(() => props.count, (count) => {
  if (count <= 0) closeColorPicker(false);
});

watch(() => props.suspended, (isSuspended) => {
  if (isSuspended) closeColorPicker(false);
});

defineExpose({ closeColorPicker, showColorPicker });
</script>

<style scoped>
.batch-action-bar {
  position: fixed;
  bottom: 24px;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: fit-content;
  z-index: 500;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  background-color: var(--md-sys-color-surface-container);
  color: var(--md-sys-color-on-surface);
  padding: 6px 12px 6px 16px;
  border-radius: 14px;
  box-shadow: var(--keep-shadow-dialog);
  border: 1px solid var(--md-sys-color-outline-variant);
  max-width: 92vw;
}

.batch-bar-leading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.batch-count {
  font-size: var(--text-body);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.batch-text-btn {
  min-height: 40px;
  background: none;
  border: none;
  color: var(--md-sys-color-primary);
  font-size: var(--text-body);
  font-weight: 500;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 8px;
  white-space: nowrap;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.batch-text-btn:hover {
  background-color: var(--md-sys-state-hover);
}

.batch-bar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.batch-btn {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: 10px;
  border: none;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: var(--text-body);
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.batch-btn:hover {
  background-color: var(--md-sys-state-hover);
}

.batch-btn.active {
  background-color: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-on-primary-container);
}

.batch-delete-btn:hover {
  background-color: var(--md-sys-color-error-container);
  color: var(--md-sys-color-error);
}

.batch-color-wrapper {
  position: relative;
}

.batch-bar-slide-enter-active,
.batch-bar-slide-leave-active {
  transition: transform var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing),
              opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.batch-bar-slide-enter-from,
.batch-bar-slide-leave-to {
  transform: translateY(100%);
  opacity: 0;
}

@media (max-width: 640px) {
  .batch-action-bar {
    bottom: max(16px, env(safe-area-inset-bottom));
    width: calc(100% - 24px);
    max-width: 420px;
    padding: 8px 12px;
    flex-direction: column;
    gap: 6px;
    border-radius: 16px;
  }

  .batch-bar-leading,
  .batch-bar-actions {
    width: 100%;
    justify-content: space-between;
  }

  .batch-text-btn {
    margin-left: auto;
  }

  .batch-bar-actions {
    border-top: 1px solid var(--md-sys-color-outline-variant);
    padding-top: 6px;
  }
}
</style>
