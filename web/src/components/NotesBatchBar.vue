<template>
  <Transition name="batch-bar-slide">
    <aside v-if="count > 0" class="batch-action-bar" role="toolbar" aria-label="Batch actions">
      <div class="batch-bar-leading">
        <button
          type="button"
          class="batch-btn batch-close-btn"
          title="Clear selection (Esc)"
          aria-label="Clear selection"
          :disabled="isBatchMutating"
          @click="emit('clear')"
        >
          <UiIcon name="close" />
        </button>
        <span class="batch-count">{{ count }} selected</span>
        <button
          type="button"
          class="batch-text-btn"
          :disabled="isBatchMutating"
          @click="count === total ? emit('clear') : emit('selectAll')"
        >
          {{ count === total ? 'Deselect all' : 'Select all' }}
        </button>
      </div>

      <div class="batch-bar-actions">
        <!-- Color Picker Popover -->
        <div ref="batchColorWrapperRef" class="batch-color-wrapper">
          <button
            ref="batchColorTriggerRef"
            type="button"
            class="batch-btn"
            :class="{ active: showBatchColorPicker }"
            title="Change color for selected notes"
            aria-label="Change color for selected notes"
            aria-haspopup="true"
            :aria-expanded="showBatchColorPicker"
            :disabled="isBatchMutating"
            @click="toggleBatchColorPicker"
          >
            <UiIcon name="palette" />
          </button>
          <div
            v-if="showBatchColorPicker"
            ref="batchColorPaletteRef"
            class="batch-color-palette"
            role="group"
            aria-label="Select color for all"
          >
            <button
              v-for="(c, index) in NOTE_COLORS"
              :key="c.key"
              type="button"
              class="batch-swatch"
              :style="{ backgroundColor: 'var(--note-color-' + c.key + ')' }"
              :title="c.name"
              :aria-label="c.name"
              :tabindex="focusedBatchColorIndex === index ? 0 : -1"
              :disabled="isBatchMutating"
              @click="emit('color', c.key)"
              @keydown="handleBatchColorKeydown($event, index)"
            ></button>
          </div>
        </div>

        <!-- Pin / Unpin Toggle -->
        <button
          type="button"
          class="batch-btn"
          title="Toggle pin for selected notes"
          aria-label="Toggle pin for selected notes"
          :disabled="isBatchMutating"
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
          :disabled="isBatchMutating"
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
          :disabled="isBatchMutating"
          @click="emit('delete')"
        >
          <UiIcon name="trash" />
        </button>
      </div>
    </aside>
  </Transition>
</template>

<script setup lang="ts">
import { ref, nextTick, onUnmounted, watch } from 'vue';
import UiIcon from './UiIcon.vue';
import { NOTE_COLORS } from '../constants/noteColors';
import type { NoteColor } from '../api/client';

const props = defineProps<{ count: number; total: number; isBatchMutating: boolean; isArchived: boolean }>();
const emit = defineEmits<{
  (e: 'clear' | 'selectAll' | 'pin' | 'archive' | 'delete'): void;
  (e: 'color', color: NoteColor): void;
}>();

const showBatchColorPicker = ref(false);
const batchColorWrapperRef = ref<HTMLDivElement | null>(null);
const batchColorTriggerRef = ref<HTMLButtonElement | null>(null);
const batchColorPaletteRef = ref<HTMLDivElement | null>(null);
const focusedBatchColorIndex = ref(0);

function focusBatchColor(index: number) {
  focusedBatchColorIndex.value = index;
  nextTick(() => {
    batchColorPaletteRef.value?.querySelectorAll<HTMLButtonElement>('.batch-swatch')[index]?.focus();
  });
}

function closeBatchColorPicker(returnFocus = false) {
  showBatchColorPicker.value = false;
  document.removeEventListener('pointerdown', handleOutsideBatchColorPicker);
  if (returnFocus) {
    nextTick(() => {
      batchColorTriggerRef.value?.focus();
    });
  }
}

function toggleBatchColorPicker() {
  if (showBatchColorPicker.value) {
    closeBatchColorPicker();
    return;
  }
  showBatchColorPicker.value = true;
  document.addEventListener('pointerdown', handleOutsideBatchColorPicker);
  focusBatchColor(0);
}

function handleOutsideBatchColorPicker(event: PointerEvent) {
  if (showBatchColorPicker.value && !batchColorWrapperRef.value?.contains(event.target as Node)) {
    closeBatchColorPicker();
  }
}

function handleBatchColorKeydown(event: KeyboardEvent, index: number) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeBatchColorPicker(true);
    return;
  }

  const columnCount = 4;
  const offsets: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -columnCount,
    ArrowDown: columnCount,
  };
  if (offsets[event.key] === undefined && event.key !== 'Home' && event.key !== 'End') return;

  event.preventDefault();
  let nextIndex;
  if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = NOTE_COLORS.length - 1;
  else nextIndex = (index + offsets[event.key] + NOTE_COLORS.length) % NOTE_COLORS.length;
  focusBatchColor(nextIndex);
}

watch(() => props.count, (count) => {
  if (count <= 0) closeBatchColorPicker(false);
});

onUnmounted(() => document.removeEventListener('pointerdown', handleOutsideBatchColorPicker));

defineExpose({ closeColorPicker: closeBatchColorPicker, showColorPicker: showBatchColorPicker });
</script>

<style scoped>
.batch-action-bar {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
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

.batch-color-palette {
  position: absolute;
  bottom: 52px;
  left: 0;
  background-color: var(--md-sys-color-surface-container);
  padding: 10px;
  border-radius: var(--keep-card-radius);
  display: grid;
  grid-template-columns: repeat(4, 40px);
  gap: 6px;
  box-shadow: var(--keep-shadow-dialog);
  border: 1px solid var(--md-sys-color-outline-variant);
  z-index: 600;
}

.batch-swatch {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--md-sys-color-on-surface) 16%, transparent);
  cursor: pointer;
  transition: transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.batch-swatch:hover {
  transform: scale(1.1);
}

.batch-bar-slide-enter-active,
.batch-bar-slide-leave-active {
  transition: transform var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing),
              opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.batch-bar-slide-enter-from,
.batch-bar-slide-leave-to {
  transform: translate(-50%, 100%);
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
