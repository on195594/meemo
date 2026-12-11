<template>
  <article
    class="note-card"
    :data-note-id="thing._id"
    :class="{
      'is-sticky': thing.sticky,
      'is-selected': selected,
      'is-selecting': selectable,
      'is-tinted': (thing.color || 'default') !== 'default',
      'is-clickable': hasOpenDetailListener,
      'has-menu-open': showColorPicker || showMoreMenu
    }"
    :style="{ backgroundColor: 'var(--note-color-' + (thing.color || 'default') + ')' }"
    :tabindex="hasOpenDetailListener ? 0 : undefined"
    :aria-haspopup="hasOpenDetailListener ? 'dialog' : undefined"
    @click="handleCardClick"
    @keydown="handleCardKeydown"
    @touchstart.passive="handleTouchStart"
    @touchmove.passive="handleTouchMove"
    @touchend="handleTouchEnd"
    @touchcancel="handleTouchCancel"
  >
    <!-- Keep-style edge-to-edge image attachments -->
    <div v-if="imageAttachments.length > 0" class="card-images" :class="{ 'is-multi': imageAttachments.length > 1 }">
      <a
        v-for="att in imageAttachments"
        :key="att.identifier"
        :href="attachmentUrl(att)"
        target="_blank"
        rel="noopener"
        class="attachment-link card-image-link"
        @click="handleAttachmentClick($event, att)"
      >
        <img :src="attachmentUrl(att)" :alt="att.fileName || ''" loading="lazy" decoding="async" />
      </a>
    </div>

    <!-- Selection Checkbox Button -->
    <button
      v-if="canEdit"
      type="button"
      class="card-select-btn"
      :class="{ 'is-selected': selected, 'is-visible': selectable || selected }"
      :title="selected ? 'Deselect note' : 'Select note'"
      :aria-label="selected ? 'Deselect note' : 'Select note'"
      :aria-pressed="selected"
      @click.stop="$emit('toggleSelect', thing)"
    >
      <UiIcon name="check" />
    </button>

    <!-- Pin Toggle (top-right, Keep style) -->
    <button
      v-if="canEdit"
      type="button"
      class="action-btn card-pin-btn"
      :class="{ active: thing.sticky }"
      :title="thing.sticky ? 'Unpin note' : 'Pin note'"
      :aria-label="thing.sticky ? 'Unpin note' : 'Pin note'"
      :aria-pressed="!!thing.sticky"
      @click.stop="$emit('toggleSticky', thing)"
    >
      <UiIcon name="pin" />
    </button>

    <div v-if="actionError" class="action-error" role="alert">
      {{ actionError }}
    </div>

    <div v-if="renderedBody || !imageAttachments.length" ref="cardBodyRef" class="card-body markdown-body" v-html="renderedBody" @click="handleBodyClick"></div>
    <p v-if="bodyPreview.truncated" class="card-preview-hint">Open note to read more</p>

    <!-- Non-image attachments -->
    <div v-if="fileAttachments.length > 0" class="card-attachments">
      <a
        v-for="att in fileAttachments"
        :key="att.identifier"
        :href="attachmentUrl(att)"
        target="_blank"
        rel="noopener"
        class="attachment-link"
        @click="handleAttachmentClick($event, att)"
      >
        <UiIcon name="attach" />
        <span class="attachment-name">{{ att.fileName || att.identifier }}</span>
        <span v-if="att.size" class="attachment-size">{{ formatFileSize(att.size) }}</span>
      </a>
    </div>

    <!-- Status chips -->
    <footer v-if="thing.public || thing.shared || thing.assistant || !canEdit" class="card-footer">
      <span v-if="thing.assistant" class="status-chip" :title="`${assistantLabel(thing)} this note; open it to review`">
        <UiIcon name="edit" /> {{ assistantLabel(thing) }}
      </span>
      <span v-if="thing.public" class="status-chip" title="Visible on your public stream">
        <UiIcon name="globe" /> Public
      </span>
      <span v-if="thing.shared" class="status-chip" title="Shared by link">
        <UiIcon name="attach" /> Shared
      </span>
      <time v-if="!canEdit" :datetime="isoDate" :title="fullDate" class="note-time">{{ relativeDate }}</time>
    </footer>

    <!-- Hover toolbar -->
    <div v-if="canEdit || onRestore" class="card-actions" role="group" aria-label="Note actions" @click.stop>
      <button
        v-if="onRestore"
        type="button"
        class="action-btn"
        title="Restore note"
        aria-label="Restore note"
        @click="onRestore(thing)"
      >
        <UiIcon name="restore" />
      </button>

      <template v-if="canEdit">
        <!-- Color Picker Popover -->
        <div ref="colorPickerWrapperRef" class="color-picker-wrapper">
          <button
            ref="colorTriggerRef"
            type="button"
            class="action-btn color-btn"
            :class="{ active: showColorPicker }"
            title="Note color"
            aria-label="Note color"
            :aria-controls="showColorPicker ? colorPaletteId : undefined"
            :aria-expanded="showColorPicker"
            :disabled="isColorSaving"
            @click="toggleColorPicker"
          >
            <UiIcon name="palette" />
          </button>
          <NoteColorPopover
            :open="showColorPicker"
            :id="colorPaletteId"
            :color="thing.color || 'default'"
            label="Note card color"
            :anchor="colorTriggerRef"
            :wrapper="colorPickerWrapperRef"
            :disabled="isColorSaving"
            wait-cursor
            @select="selectColor"
            @close="closeColorPicker"
          />
        </div>

        <ActionMenu v-model:open="showMoreMenu" label="More note actions" :disabled="isColorSaving || duplicating" @update:open="onMoreMenuChange">
          <template #trigger><UiIcon name="more" /></template>
          <button v-if="onDuplicate" type="button" role="menuitem" tabindex="-1" aria-label="Make a copy" @click="makeCopy">
            <UiIcon name="copy" /> Make a copy
          </button>
          <button type="button" role="menuitem" tabindex="-1" :aria-label="thing.archived ? 'Unarchive note' : 'Archive note'" @click="$emit('toggleArchive', thing)">
            <UiIcon :name="thing.archived ? 'restore' : 'archive'" /> {{ thing.archived ? 'Unarchive' : 'Archive' }}
          </button>
          <button type="button" role="menuitem" tabindex="-1" :aria-label="thing.public ? 'Make private' : 'Make public'" @click="$emit('togglePublic', thing)">
            <UiIcon name="globe" /> {{ thing.public ? 'Make private' : 'Make public' }}
          </button>
          <button type="button" role="menuitem" tabindex="-1" class="menu-danger delete-btn" aria-label="Delete note" @click="$emit('delete', thing)">
            <UiIcon name="trash" /> Delete note
          </button>
        </ActionMenu>
      </template>
    </div>
  </article>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onUnmounted, getCurrentInstance } from 'vue';
import { attachmentUrl as getAttachmentUrl, imageAttachments as getImageAttachments, fileAttachments as getFileAttachments, collectImages as collectNoteImages, formatFileSize } from '../utils/attachments';
import { useNoteBodyInteraction } from '../composables/useNoteBodyInteraction';
import UiIcon from './UiIcon.vue';
import ActionMenu from './ActionMenu.vue';
import NoteColorPopover from './NoteColorPopover.vue';
import type { Thing, AttachmentDescriptor, NoteColor } from '../api/client';
import { renderMarkdown, highlightKeyword, toggleTaskItem, stripImageAttachmentReferences } from '../utils/markdown';
import type { LightboxImage } from './ImageLightbox.vue';
import { assistantLabel } from '../utils/assistant';

const showColorPicker = ref(false);
const showMoreMenu = ref(false);
const isColorSaving = ref(false);
const actionError = ref<string | null>(null);
async function makeCopy() {
  if (!props.canEdit || !props.onDuplicate || props.duplicating) return;
  actionError.value = null;
  try {
    const result = await props.onDuplicate(props.thing);
    if (!result.success) actionError.value = result.error || 'Could not create copy. Try again.';
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Could not create copy. Try again.';
  }
  await nextTick();
  if (document.activeElement === document.body && !document.querySelector('.note-modal-overlay')) {
    const card = document.querySelector(`[data-note-id="${props.thing._id}"]`);
    card?.querySelector<HTMLButtonElement>('[aria-label="More note actions"]')?.focus();
  }
}
const colorPickerWrapperRef = ref<HTMLElement | null>(null);
const colorTriggerRef = ref<HTMLButtonElement | null>(null);

function onMoreMenuChange(open: boolean) {
  if (open) closeColorPicker();
}

function closeColorPicker(returnFocus = false) {
  const shouldRestoreFocus = returnFocus && showColorPicker.value;
  showColorPicker.value = false;
  if (shouldRestoreFocus) nextTick(() => {
    // Saving can move the note between masonry columns and replace its card.
    const card = Array.from(document.querySelectorAll<HTMLElement>('.note-card')).find(el => el.dataset.noteId === props.thing._id);
    const liveTrigger = colorTriggerRef.value?.isConnected ? colorTriggerRef.value : null;
    (liveTrigger || card?.querySelector<HTMLButtonElement>('.color-btn'))?.focus();
  });
}

function toggleColorPicker() {
  if (showColorPicker.value) {
    closeColorPicker();
    return;
  }
  actionError.value = null;
  showColorPicker.value = true;
}

async function selectColor(color: NoteColor) {
  if (isColorSaving.value) return;
  if (color === (props.thing.color || 'default')) {
    closeColorPicker(true);
    return;
  }
  actionError.value = null;
  if (!props.onSaveEdit) {
    emit('update', props.thing._id, { color });
    closeColorPicker(true);
    return;
  }

  isColorSaving.value = true;
  try {
    const result = await props.onSaveEdit(props.thing._id, { color });
    if (result.success) closeColorPicker(true);
    else actionError.value = result.error || 'Failed to update note color';
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Failed to update note color';
  } finally {
    isColorSaving.value = false;
  }
}

onUnmounted(() => {
  clearTouchTimer();
  if (touchResetTimer) clearTimeout(touchResetTimer);
});

const props = withDefaults(
  defineProps<{
    thing: Thing;
    canEdit?: boolean;
    selectable?: boolean;
    selected?: boolean;
    highlightQuery?: string;
    duplicating?: boolean;
    onDuplicate?: (thing: Thing) => Promise<{ success: boolean; error?: string }>;
    onSaveEdit?: (id: string, updates: Partial<Thing>) => Promise<{ success: boolean; error?: string }>;
    onRestore?: (thing: Thing) => void | Promise<void>;
  }>(),
  {
    canEdit: true,
    selectable: false,
    selected: false,
    highlightQuery: '',
  }
);

const emit = defineEmits<{
  (e: 'tagClick', tag: string): void;
  (e: 'wikilinkClick', target: string): void;
  (e: 'toggleSticky', thing: Thing): void;
  (e: 'togglePublic', thing: Thing): void;
  (e: 'toggleArchive', thing: Thing): void;
  (e: 'toggleSelect', thing: Thing): void;
  (e: 'imageClick', images: LightboxImage[], initialIndex: number): void;
  (e: 'update', id: string, updates: Partial<Thing>): void;
  (e: 'delete', thing: Thing): void;
  (e: 'openDetail', thing: Thing): void;
}>();

const dateValue = computed(() => {
  return props.thing.modifiedAt || props.thing.createdAt || Date.now();
});

const isoDate = computed(() => {
  return new Date(dateValue.value).toISOString();
});

const fullDate = computed(() => {
  return new Date(dateValue.value).toLocaleString();
});

const relativeDate = computed(() => {
  const d = new Date(dateValue.value);
  const now = Date.now();
  const diffMs = now - d.getTime();
  if (diffMs < 0 || isNaN(diffMs)) return d.toLocaleDateString();

  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
});

const attachmentUrl = (att: AttachmentDescriptor) => getAttachmentUrl(props.thing, att);
const imageAttachments = computed(() => getImageAttachments(props.thing));
const fileAttachments = computed(() => getFileAttachments(props.thing));

const bodyPreview = computed(() => {
  const raw = props.thing.richContent || props.thing.content || '';
  const stripped = stripImageAttachmentReferences(raw, imageAttachments.value);
  if (!hasOpenDetailListener.value) return { content: stripped, truncated: false };
  // Bound parsing and DOM work when saves move cards between masonry columns.
  const content = stripped.slice(0, 4000).split('\n', 40).join('\n').replace(/[\uD800-\uDBFF]$/, '');
  return { content, truncated: content.length < stripped.trimEnd().length };
});
const renderedMarkdown = computed(() => renderMarkdown(bodyPreview.value.content));
const renderedBody = computed(() => {
  const html = renderedMarkdown.value;
  return props.highlightQuery ? highlightKeyword(html, props.highlightQuery) : html;
});

const instance = getCurrentInstance();
const colorPaletteId = `note-colors-${instance!.uid}`;
const hasOpenDetailListener = computed(() => Boolean(instance?.vnode.props?.onOpenDetail));

let touchTimer: ReturnType<typeof setTimeout> | null = null;
let touchResetTimer: ReturnType<typeof setTimeout> | null = null;
let touchStartX = 0;
let touchStartY = 0;
let didLongPress = false;

function handleTouchStart(event: TouchEvent) {
  if (event.touches.length !== 1 || !props.canEdit) return;
  const target = event.target as Element | null;
  if (target?.closest('button, a, input, .card-actions') ||
      (target?.closest('img') && hasImageClickListener.value)) return;
  const touch = event.touches[0];
  touchStartX = touch.clientX;
  touchStartY = touch.clientY;
  clearTouchTimer();
  touchTimer = setTimeout(() => {
    touchTimer = null;
    didLongPress = true;
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try { navigator.vibrate(40); } catch (_) {}
    }
    emit('toggleSelect', props.thing);
  }, 500);
}

function handleTouchMove(event: TouchEvent) {
  if (!touchTimer || event.touches.length !== 1) return;
  const touch = event.touches[0];
  if (Math.abs(touch.clientX - touchStartX) > 10 || Math.abs(touch.clientY - touchStartY) > 10) {
    clearTouchTimer();
  }
}

function handleTouchEnd() {
  clearTouchTimer();
  if (didLongPress) {
    if (touchResetTimer) clearTimeout(touchResetTimer);
    touchResetTimer = setTimeout(() => {
      didLongPress = false;
      touchResetTimer = null;
    }, 400);
  }
}

function handleTouchCancel() {
  clearTouchTimer();
  didLongPress = false;
  if (touchResetTimer) {
    clearTimeout(touchResetTimer);
    touchResetTimer = null;
  }
}

function clearTouchTimer() {
  if (touchTimer) {
    clearTimeout(touchTimer);
    touchTimer = null;
  }
}

function handleCardClick(event: MouseEvent) {
  if (didLongPress) {
    didLongPress = false;
    if (touchResetTimer) {
      clearTimeout(touchResetTimer);
      touchResetTimer = null;
    }
    return;
  }
  if (!hasOpenDetailListener.value) return;
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;

  // Don't open detail if user was selecting text within this card
  const selection = window.getSelection();
  if (selection && selection.toString().trim().length > 0) {
    const card = event.currentTarget as HTMLElement | null;
    const anchor = selection.anchorNode;
    if (!anchor || (card && card.contains(anchor))) return;
  }

  const target = event.target as HTMLElement | null;
  if (!target) return;

  if (
    target.closest('.card-select-btn') ||
    target.closest('.card-pin-btn') ||
    target.closest('.card-actions') ||
    target.closest('.task-list-item-checkbox') ||
    target.closest('.attachment-link') ||
    target.closest('a')
  ) {
    return;
  }

  if (target.closest('img') && hasImageClickListener.value) {
    return;
  }

  emit('openDetail', props.thing);
}

function handleCardKeydown(event: KeyboardEvent) {
  if (event.target !== event.currentTarget || !hasOpenDetailListener.value) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    emit('openDetail', props.thing);
  }
}

const cardBodyRef = ref<HTMLElement | null>(null);

const collectImages = () => collectNoteImages(props.thing, cardBodyRef.value);

function openLightbox(src: string) {
  const images = collectImages();
  if (images.length === 0) return;
  const index = images.findIndex((img) => img.src === src);
  emit('imageClick', images, index >= 0 ? index : 0);
}

const hasImageClickListener = computed(() => Boolean(instance?.vnode.props?.onImageClick));
const isTaskSaving = ref(false);
const taskOverrides = new Map<number, boolean>();
let activeTaskSaves = 0;

function applyTaskOverrides(base: string): string {
  let content = base;
  for (const [idx, checked] of taskOverrides.entries()) {
    content = toggleTaskItem(content, idx, checked);
  }
  return content;
}

async function toggleBodyTask(checkbox: HTMLInputElement, taskIndex: number) {
  const targetChecked = checkbox.checked;
  taskOverrides.set(taskIndex, targetChecked);

  const updatedContent = applyTaskOverrides(props.thing.content || '');
  const wasChecked = !targetChecked;
  isTaskSaving.value = true;
  activeTaskSaves++;
  actionError.value = null;

  try {
    if (props.onSaveEdit) {
      const result = await props.onSaveEdit(props.thing._id, { content: updatedContent });
      if (!result.success) {
        taskOverrides.delete(taskIndex);
        checkbox.checked = wasChecked;
        actionError.value = result.error || 'Failed to update task';
      } else {
        taskOverrides.delete(taskIndex);
      }
    } else {
      taskOverrides.delete(taskIndex);
      emit('update', props.thing._id, { content: updatedContent });
    }
  } catch (err: any) {
    taskOverrides.delete(taskIndex);
    checkbox.checked = wasChecked;
    actionError.value = err.message || 'Failed to update task';
  } finally {
    activeTaskSaves--;
    if (activeTaskSaves <= 0) {
      activeTaskSaves = 0;
      isTaskSaving.value = false;
      taskOverrides.clear();
    }
  }
}

const { handleBodyClick, handleAttachmentClick } = useNoteBodyInteraction({
  canEdit: () => props.canEdit,
  hasImageClickListener: () => hasImageClickListener.value,
  attachmentUrl,
  onTask: toggleBodyTask,
  onImage: openLightbox,
  onTag: (tag) => { emit('tagClick', tag); },
  onWikilink: (query) => { emit('wikilinkClick', query); },
});

</script>

<style scoped>
.note-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--note-border-color);
  border-radius: var(--keep-card-radius);
  color: var(--md-sys-color-on-surface);
  box-shadow: var(--keep-shadow-rest);
  transition: transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.note-card.is-tinted {
  border-color: var(--note-tinted-border);
}

.note-card:hover,
.note-card:focus-within,
.note-card.has-menu-open {
  transform: translateY(-2px);
  box-shadow: var(--keep-shadow-hover);
  border-color: var(--note-border-hover);
  z-index: 1;
}

.note-card.is-tinted:hover,
.note-card.is-tinted:focus-within,
.note-card.is-tinted.has-menu-open {
  border-color: color-mix(in srgb, var(--md-sys-color-on-surface) 20%, transparent);
}

.note-card.is-clickable {
  cursor: default;
}

.note-card.is-clickable .card-body {
  max-height: 400px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 340px, transparent 400px);
  mask-image: linear-gradient(to bottom, #000 340px, transparent 400px);
}

.note-card.has-menu-open {
  z-index: 10;
}

.note-card:focus-visible {
  outline: 2px solid var(--md-sys-color-primary);
  outline-offset: 2px;
}

.note-card.is-selected,
.note-card.is-tinted.is-selected {
  border-color: var(--md-sys-color-primary);
  box-shadow: inset 0 0 0 1px var(--md-sys-color-primary), var(--keep-shadow-hover);
}

.card-images {
  display: grid;
  grid-template-columns: 1fr;
  gap: 2px;
  overflow: hidden;
  border-radius: calc(var(--keep-card-radius) - 1px) calc(var(--keep-card-radius) - 1px) 0 0;
}

.card-images.is-multi {
  grid-template-columns: 1fr 1fr;
}

.card-image-link,
.card-image-link img {
  display: block;
  width: 100%;
}

.card-image-link img {
  max-height: 320px;
  object-fit: cover;
  cursor: zoom-in;
}

.card-body {
  padding: 16px 18px 0;
  min-height: 48px;
}

.card-body:empty {
  display: none;
}

.card-body :deep(> :first-child) {
  padding-right: 32px;
}

.note-card:has(.card-images) .card-body :deep(> :first-child) {
  padding-right: 0;
}

.action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--keep-control-size);
  height: var(--keep-control-size);
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.action-btn:hover {
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 9%, transparent);
  color: var(--md-sys-color-on-surface);
}

.action-btn.active {
  color: var(--md-sys-color-primary);
}

.note-card.is-tinted .action-btn {
  color: color-mix(in srgb, var(--md-sys-color-on-surface) 74%, transparent);
}

.note-card.is-tinted .action-btn:hover,
.note-card.is-tinted .action-btn.active {
  color: var(--md-sys-color-on-surface);
}

.action-btn:disabled {
  cursor: wait;
}

.card-pin-btn,
.card-select-btn,
.card-actions {
  opacity: 0;
  transition: opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.note-card:hover :is(.card-pin-btn, .card-select-btn, .card-actions),
.note-card:focus-within :is(.card-pin-btn, .card-select-btn, .card-actions),
.note-card.has-menu-open :is(.card-pin-btn, .card-select-btn, .card-actions),
.card-select-btn.is-visible,
.note-card.is-selecting .card-select-btn {
  opacity: 1;
}

.card-pin-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
}

.card-pin-btn.active :deep(path) {
  fill: currentColor;
}

.note-card.is-sticky .card-pin-btn {
  opacity: 1;
}

.note-card:has(.card-images) .card-pin-btn {
  background: color-mix(in srgb, var(--md-sys-color-surface) 80%, transparent);
  backdrop-filter: blur(6px);
}

.note-card:has(.card-images) .card-pin-btn:hover {
  background: var(--md-sys-color-surface);
}

.card-select-btn {
  position: absolute;
  top: -9px;
  left: -9px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 2px solid var(--md-sys-color-surface);
  border-radius: var(--md-sys-shape-corner-full);
  background: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  cursor: pointer;
  box-shadow: var(--keep-shadow-rest);
}

.card-select-btn .ui-icon {
  width: 14px;
  height: 14px;
  stroke-width: 2.5;
}

.card-select-btn:not(.is-selected) {
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 70%, transparent);
  color: var(--md-sys-color-surface);
}

.card-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: var(--keep-control-size);
  margin: 6px 0 4px;
  padding: 0 10px;
}

.action-btn .ui-icon {
  width: 18px;
  height: 18px;
}

.color-picker-wrapper {
  position: relative;
  display: inline-flex;
}

.action-error {
  margin: 12px 18px 0;
  background-color: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
  border-radius: 10px;
  padding: 8px 12px;
  font-size: var(--text-sm);
}

.card-body {
  font-size: var(--text-body);
  line-height: 1.55;
  color: var(--md-sys-color-on-surface);
  word-break: break-word;
  overflow-wrap: break-word;
}

.card-preview-hint {
  margin: 10px 18px 0;
  color: var(--md-sys-color-on-surface-variant);
  font-size: var(--text-sm);
  font-weight: 500;
}

.card-body :deep(h1) {
  font-size: var(--text-heading);
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: -0.015em;
  margin: 0;
}

.card-body :deep(h2),
.card-body :deep(h3),
.card-body :deep(h4),
.card-body :deep(h5),
.card-body :deep(h6) {
  font-size: var(--text-body);
  font-weight: 600;
  line-height: 1.45;
  margin: 0;
}

.card-body :deep(> * + *) {
  margin-top: 0.5rem;
}

.card-body :deep(ul),
.card-body :deep(ol) {
  padding-left: 1.25rem;
}

.card-body :deep(blockquote) {
  padding: 0.25rem 0.75rem;
  border-left: 2px solid var(--md-sys-color-outline);
  color: var(--md-sys-color-on-surface-variant);
  margin: 0.5rem 0;
  font-style: italic;
}

.card-body :deep(hr) {
  border: none;
  border-top: 1px solid var(--md-sys-color-outline-variant);
  margin: 0.75rem 0;
}

.card-body :deep(:not(pre) > code) {
  font-family: var(--md-sys-typescale-font-mono);
  font-size: var(--text-sm);
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 7%, transparent);
  padding: 0.1em 0.35em;
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--md-sys-color-on-surface) 9%, transparent);
}

.card-body :deep(mark) {
  background: var(--md-sys-color-secondary-container);
  color: var(--md-sys-color-on-secondary-container);
  border-radius: 4px;
  padding: 0 3px;
}

.card-body :deep(.wikilink) {
  display: inline;
  color: var(--md-sys-color-primary);
  background-color: color-mix(in srgb, var(--md-sys-color-primary) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--md-sys-color-primary) 22%, transparent);
  border-radius: 6px;
  padding: 1px 6px;
  font-size: var(--text-sm);
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.card-body :deep(.wikilink):hover {
  text-decoration: underline;
  background-color: color-mix(in srgb, var(--md-sys-color-primary) 16%, transparent);
}

.card-body :deep(img),
.card-body :deep(picture),
.card-body :deep(video) {
  max-width: 100%;
  height: auto;
  border-radius: 10px;
  display: block;
  margin: 0.75rem 0;
}

.card-body :deep(pre) {
  max-width: 100%;
  overflow-x: auto;
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 5%, transparent);
  color: var(--md-sys-color-on-surface);
  border-radius: 8px;
  padding: 0.65rem 0.85rem;
  font-size: var(--text-sm);
  font-family: var(--md-sys-typescale-font-mono);
  line-height: 1.5;
  border: 1px solid color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
}

.card-body :deep(table) {
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  display: block;
  border-collapse: collapse;
  border-spacing: 0;
  margin: 0.5rem 0;
  font-size: var(--text-sm);
}

.card-body :deep(th),
.card-body :deep(td) {
  padding: 6px 10px;
  border: 1px solid var(--md-sys-color-outline-variant);
  text-align: left;
}

.card-body :deep(th) {
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 5%, transparent);
  font-weight: 600;
}

.card-body :deep(tr:nth-child(even) td) {
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 2.5%, transparent);
}

.card-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 18px 0;
}

.attachment-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-sm);
  text-decoration: none;
}

.attachment-link:not(.card-image-link) {
  padding: 4px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 5%, transparent);
  border: 1px solid color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent);
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.attachment-link:not(.card-image-link):hover {
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent);
}

.attachment-link:not(.card-image-link):hover .attachment-name {
  text-decoration: underline;
}

.attachment-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.attachment-size {
  flex-shrink: 0;
  color: var(--md-sys-color-on-surface-variant);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.card-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  padding: 12px 18px 0;
}

.card-footer:last-child {
  padding-bottom: 14px;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--md-sys-color-on-surface-variant);
}

.status-chip .ui-icon {
  width: 14px;
  height: 14px;
}

.note-time {
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--md-sys-color-on-surface-variant);
}

.card-body:last-child {
  padding-bottom: 14px;
}

.card-body :deep(a) {
  color: inherit;
  text-underline-offset: 2px;
}

.card-body :deep(a[href^="#search?#"]) {
  display: inline-block;
  vertical-align: baseline;
  margin: 1px 2px;
  padding: 1px 7px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 7%, transparent);
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.45;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.card-body :deep(a[href^="#search?#"]):hover {
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 13%, transparent);
}

.card-body :deep(ul.task-list),
:deep(.task-list) {
  list-style: none;
  padding-left: 0;
  margin: 0.25rem 0;
}

:deep(.task-list-item) {
  display: flex;
  align-items: flex-start;
  margin-bottom: 0.35rem;
  line-height: 1.5;
}

:deep(.task-list-item.is-completed) {
  text-decoration: line-through;
  opacity: 0.65;
}

:deep(.task-list-item-checkbox) {
  appearance: auto;
  width: 1.1rem;
  height: 1.1rem;
  margin-right: 0.5rem;
  margin-top: 0.2rem;
  cursor: pointer;
  accent-color: var(--md-sys-color-primary);
  flex-shrink: 0;
}

:deep(.markdown-body img) {
  cursor: zoom-in;
  border-radius: 10px;
  max-width: 100%;
  transition: transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

:deep(.markdown-body img:hover) {
  transform: scale(1.01);
}

@media (hover: none) {
  .card-actions,
  .card-pin-btn {
    opacity: 1;
  }
}

@media (pointer: coarse) {
  .card-actions {
    gap: 0;
    padding: 0 6px;
  }
}
</style>
