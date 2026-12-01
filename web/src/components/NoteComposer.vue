<template>
  <div
    ref="composerRef"
    @keydown.esc="handleKeyDown"
    class="note-composer-card"
    :class="{ focused: isExpanded, dragging: isDragging, 'is-tinted': selectedColor !== 'default' }"
    :style="{ backgroundColor: 'var(--note-color-' + selectedColor + ')' }"
    @dragover.prevent="isDragging = true"
    @dragleave.prevent="isDragging = false"
    @drop.prevent="handleDrop"
  >
    <input
      v-if="isExpanded"
      v-model="title"
      class="composer-title"
      type="text"
      placeholder="Title"
      aria-label="Title"
      :disabled="isSaving"
      @focus="isFocused = true"
      @blur="handleBlur"
      @keydown="handleKeyDown"
    />

    <div class="composer-body">
      <textarea
        ref="textareaRef"
        v-model="content"
        class="composer-textarea"
        placeholder="Take a note…"
        aria-label="Write a note"
        rows="1"
        :disabled="isSaving"
        @focus="isFocused = true"
        @blur="handleBlur"
        @keydown="handleKeyDown"
        @paste="handlePaste"
      ></textarea>

      <div v-if="!isExpanded" class="quick-actions">
        <button type="button" class="btn-icon" title="New list" aria-label="New list" @click="startChecklist">
          <UiIcon name="checkbox" />
        </button>
        <button type="button" class="btn-icon" title="New note with image" aria-label="New note with image" @click="triggerFileSelect">
          <UiIcon name="image" />
        </button>
      </div>
    </div>

    <!-- Upload Progress Indicator -->
    <div v-if="isUploading" class="upload-progress-box">
      <div class="progress-bar">
        <div class="progress-fill" :style="{ transform: `scaleX(${uploadProgress / 100})` }"></div>
      </div>
      <span class="progress-text">Uploading {{ uploadingFileName }}… {{ uploadProgress }}%</span>
    </div>

    <!-- Attached Files Preview List -->
    <div v-if="attachments.length > 0" class="composer-attachments">
      <div
        v-for="(att, idx) in attachments"
        :key="att.identifier"
        class="attachment-chip"
      >
        <UiIcon :name="isImageAttachment(att) ? 'image' : 'attach'" />
        <span class="chip-name">{{ att.fileName || att.identifier }}</span>
        <button
          type="button"
          class="chip-remove"
          title="Remove attachment"
          :aria-label="`Remove attachment ${att.fileName || att.identifier}`"
          @click="removeAttachment(idx)"
        >
          <UiIcon name="close" />
        </button>
      </div>
    </div>

    <!-- Error Banner -->
    <div v-if="error" class="composer-error" role="alert">
      {{ error }}
    </div>

    <input
      ref="fileInputRef"
      type="file"
      class="hidden-file-input"
      multiple
      @change="handleFileInputChange"
    />

    <!-- Toolbar (expanded) -->
    <div v-show="isExpanded" class="composer-actions">
      <div class="left-actions">
        <div ref="colorPickerWrapperRef" class="composer-color-wrapper">
          <button
            ref="colorTriggerRef"
            type="button"
            class="btn-icon"
            :class="{ active: showColorPicker }"
            title="Note color"
            aria-label="Note color"
            :aria-controls="showColorPicker ? colorPaletteId : undefined"
            :aria-expanded="showColorPicker"
            @click="toggleColorPicker"
          >
            <UiIcon name="palette" />
          </button>
          <NoteColorPopover
            :open="showColorPicker"
            :id="colorPaletteId"
            :color="selectedColor"
            label="Note color"
            :anchor="colorTriggerRef"
            :wrapper="colorPickerWrapperRef"
            @navigate="selectedColor = $event"
            @select="selectColor"
            @close="closeColorPicker"
          />
        </div>

        <button
          type="button"
          class="btn-icon"
          title="Add image or file"
          aria-label="Attach file or image"
          :disabled="isSaving || isUploading"
          @click="triggerFileSelect"
        >
          <UiIcon name="image" />
        </button>
        <button type="button" class="btn-icon" title="Add checkbox item" aria-label="Add checkbox item" @click="startChecklist">
          <UiIcon name="checkbox" />
        </button>
      </div>

      <button
        type="button"
        class="btn-close"
        :disabled="isSaving || isUploading"
        @click="closeComposer"
      >
        <span v-if="isSaving">Saving…</span>
        <span v-else>Close</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted, getCurrentInstance } from 'vue';
import UiIcon from './UiIcon.vue';
import NoteColorPopover from './NoteColorPopover.vue';
import { api, type AttachmentDescriptor, type NoteColor } from '../api/client';
import { joinTitle } from '../utils/noteTitle';
import { isImageAttachment } from '../utils/markdown';
import { createDraftScheduler, loadDraft } from '../utils/drafts';
import { shrinkImage } from '../utils/image';

const props = withDefaults(defineProps<{
  onSave: (content: string, attachments?: AttachmentDescriptor[], color?: NoteColor) => Promise<{ success: boolean; error?: string }>;
  // false while hidden (Archive/Trash) so clicks there don't trigger saves.
  active?: boolean;
  // Signed-in user ID; when set, the unsaved draft is kept on this device.
  draftScope?: string;
}>(), { active: true });

const emit = defineEmits<{
  (e: 'created'): void;
}>();

const selectedColor = ref<NoteColor>('default');
const showColorPicker = ref(false);
const composerRef = ref<HTMLElement | null>(null);
const colorPickerWrapperRef = ref<HTMLElement | null>(null);
const colorTriggerRef = ref<HTMLButtonElement | null>(null);
const colorPaletteId = `note-colors-${getCurrentInstance()!.uid}`;

const title = ref('');
const content = ref('');
const attachments = ref<AttachmentDescriptor[]>([]);
const isFocused = ref(false);
const isSaving = ref(false);
const isDragging = ref(false);
const isUploading = ref(false);
const uploadProgress = ref(0);
const uploadingFileName = ref('');
const error = ref<string | null>(null);

const textareaRef = ref<HTMLTextAreaElement | null>(null);

const hasDraft = computed(() => !!(title.value.trim() || content.value.trim() || attachments.value.length));

// Mirror the unsaved composer to this device and bring it back after a reload or re-login.
type ComposerDraft = { title: string; content: string; attachments: AttachmentDescriptor[]; color: NoteColor };
const draftKey = computed(() => (props.draftScope ? `composer:${props.draftScope}` : null));
watch(draftKey, (key) => {
  const saved = loadDraft<ComposerDraft>(key);
  if (!saved || hasDraft.value) return;
  title.value = saved.title || '';
  content.value = saved.content || '';
  attachments.value = Array.isArray(saved.attachments) ? saved.attachments : [];
  selectedColor.value = saved.color || 'default';
}, { immediate: true });
const draftScheduler = createDraftScheduler(300);
watch([title, content, () => attachments.value.length, selectedColor], () => {
  draftScheduler.schedule(draftKey.value, hasDraft.value
    ? { title: title.value, content: content.value, attachments: attachments.value, color: selectedColor.value }
    : null);
});
function handleVisibilityFlush() {
  if (document.visibilityState === 'hidden') draftScheduler.flush();
}
function handlePageHideFlush() {
  draftScheduler.flush();
}
onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityFlush);
  window.addEventListener('pagehide', handlePageHideFlush);
});
onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityFlush);
  window.removeEventListener('pagehide', handlePageHideFlush);
  draftScheduler.flush();
});
const isExpanded = computed(() => isFocused.value || hasDraft.value);

function autosize() {
  const el = textareaRef.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}
watch(content, () => nextTick(autosize));

// Keep behavior: clicking anywhere outside the open composer saves (or collapses) it.
function handleOutsidePointer(event: PointerEvent) {
  if (!props.active) return;
  if (!composerRef.value?.contains(event.target as Node)) closeComposer();
}

// Drop focus only if it is still ours; an outside click may have moved it elsewhere.
function blurIfInside() {
  const el = document.activeElement as HTMLElement | null;
  if (el && composerRef.value?.contains(el)) el.blur();
}
watch(isExpanded, (open) => {
  if (open) document.addEventListener('pointerdown', handleOutsidePointer);
  else document.removeEventListener('pointerdown', handleOutsidePointer);
});

async function closeComposer() {
  closeColorPicker();
  if (hasDraft.value) {
    await handleSubmit();
    return;
  }
  isFocused.value = false;
  error.value = null;
  blurIfInside();
}

function startChecklist() {
  isFocused.value = true;
  if (!/^\s*- \[[ x]\] /m.test(content.value.split('\n').pop() || '')) {
    content.value += (content.value && !content.value.endsWith('\n') ? '\n' : '') + '- [ ] ';
  }
  nextTick(() => {
    const el = textareaRef.value;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
}
const fileInputRef = ref<HTMLInputElement | null>(null);

function handleBlur() {
  setTimeout(() => {
    const inside = composerRef.value?.contains(document.activeElement);
    if (!inside && !hasDraft.value && !showColorPicker.value) {
      isFocused.value = false;
    }
  }, 200);
}

function closeColorPicker(returnFocus = false) {
  const shouldRestoreFocus = returnFocus && showColorPicker.value;
  showColorPicker.value = false;
  if (shouldRestoreFocus) nextTick(() => colorTriggerRef.value?.focus());
}

function toggleColorPicker() {
  if (showColorPicker.value) {
    closeColorPicker();
    return;
  }
  showColorPicker.value = true;
}

function selectColor(color: NoteColor) {
  selectedColor.value = color;
  closeColorPicker(true);
}

onUnmounted(() => {
  document.removeEventListener('pointerdown', handleOutsidePointer);
});

function handleKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    handleSubmit();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeComposer();
  }
}

function triggerFileSelect() {
  fileInputRef.value?.click();
}

function handleFileInputChange(event: Event) {
  const target = event.target as HTMLInputElement;
  const files = target.files;
  if (files && files.length > 0) {
    uploadFiles(Array.from(files));
  }
}

function handleDrop(event: DragEvent) {
  isDragging.value = false;
  const files = event.dataTransfer?.files;
  if (files && files.length > 0) {
    uploadFiles(Array.from(files));
  }
}

function handlePaste(event: ClipboardEvent) {
  const items = event.clipboardData?.items;
  if (!items) return;

  const filesToUpload: File[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'file') {
      const file = item.getAsFile();
      if (file) filesToUpload.push(file);
    }
  }

  if (filesToUpload.length > 0) {
    uploadFiles(filesToUpload);
  }
}

async function uploadFiles(files: File[]) {
  error.value = null;
  for (const file of files) {
    isUploading.value = true;
    uploadProgress.value = 0;
    uploadingFileName.value = file.name;

    try {
      const uploaded = await api.files.upload(await shrinkImage(file), (pct) => {
        uploadProgress.value = pct;
      });
      attachments.value.push(uploaded);

      // Append file reference token to content for non-image files (images display as Keep attachments)
      if (!isImageAttachment(uploaded)) {
        if (content.value.length > 0 && !content.value.endsWith(' ') && !content.value.endsWith('\n')) {
          content.value += ' ';
        }
        content.value += `[${uploaded.fileName || file.name}] `;
      }
    } catch (err: any) {
      error.value = err.message || `Failed to upload ${file.name}`;
      break;
    } finally {
      isUploading.value = false;
    }
  }
}

function removeAttachment(index: number) {
  const removed = attachments.value[index];
  attachments.value.splice(index, 1);
  if (removed?.fileName) {
    // Remove token from content if present
    content.value = content.value.replace(`[${removed.fileName}]`, '').trim();
  }
}

async function handleSubmit() {
  const trimmed = joinTitle(title.value, content.value);
  if (!trimmed || isSaving.value || isUploading.value) return;

  isSaving.value = true;
  error.value = null;

  const hasCustomColor = selectedColor.value && selectedColor.value !== 'default';
  const result = hasCustomColor
    ? await props.onSave(trimmed, attachments.value, selectedColor.value)
    : await props.onSave(trimmed, attachments.value);
  if (result.success) {
    title.value = '';
    content.value = '';
    attachments.value = [];
    selectedColor.value = 'default';
    showColorPicker.value = false;
    isFocused.value = false;
    blurIfInside();
    emit('created');
  } else {
    error.value = result.error || 'Failed to save note';
  }
  isSaving.value = false;
}

function focus() {
  textareaRef.value?.focus();
}

defineExpose({
  focus,
  content,
});
</script>

<style scoped>
.note-composer-card {
  position: relative;
  width: 100%;
  max-width: 620px;
  margin: 0 auto 28px;
  border: 1px solid var(--note-border-color);
  border-radius: var(--keep-card-radius);
  box-shadow: var(--keep-shadow-rest);
  transition: background-color var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.note-composer-card:not(.focused):hover {
  border-color: var(--note-border-hover);
  box-shadow: var(--keep-shadow-hover);
}

.note-composer-card.focused {
  border-color: color-mix(in srgb, var(--md-sys-color-primary) 55%, var(--note-border-color));
  box-shadow: var(--keep-shadow-raised);
}

.note-composer-card.is-tinted {
  border-color: var(--note-tinted-border);
}

.note-composer-card.focused.is-tinted {
  border-color: color-mix(in srgb, var(--md-sys-color-primary) 50%, var(--note-tinted-border));
}

.note-composer-card.dragging {
  outline: 2px dashed var(--md-sys-color-primary);
  outline-offset: -6px;
}

.composer-title {
  display: block;
  width: 100%;
  padding: 16px 18px 2px;
  border: none;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-heading);
  font-weight: 600;
  line-height: 1.4;
  letter-spacing: -0.015em;
}

.composer-body {
  display: flex;
  align-items: center;
}

.note-composer-card.focused .composer-body {
  align-items: flex-start;
}

.composer-textarea {
  flex: 1;
  min-width: 0;
  display: block;
  min-height: 48px;
  padding: 13px 18px;
  border: none;
  resize: none;
  overflow: hidden;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-input);
  line-height: 1.6;
}

.note-composer-card:not(.focused) .composer-textarea {
  font-size: var(--text-input);
  font-weight: 500;
  color: var(--md-sys-color-on-surface);
}

.composer-title:focus-visible,
.composer-textarea:focus-visible {
  outline: none;
}

.composer-title::placeholder,
.composer-textarea::placeholder {
  color: var(--md-sys-color-on-surface-variant);
  opacity: 0.9;
}

.quick-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 8px 2px 0;
}

.upload-progress-box {
  padding: 0 18px;
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.progress-bar {
  height: 4px;
  background-color: var(--md-sys-color-surface-container-high);
  border-radius: 4px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background-color: var(--md-sys-color-primary);
  transform-origin: left;
  transition: transform var(--md-sys-motion-duration-short) linear;
}

.progress-text {
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--md-sys-color-on-surface-variant);
}

.composer-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 4px 18px 0;
}

.attachment-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 7%, transparent);
  border-radius: var(--md-sys-shape-corner-full);
  padding: 4px 6px 4px 12px;
  font-size: var(--text-sm);
  color: var(--md-sys-color-on-surface);
}

.chip-remove {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: none;
  border: none;
  border-radius: 50%;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
}

.chip-remove .ui-icon,
.attachment-chip > .ui-icon {
  width: 14px;
  height: 14px;
}

.chip-remove:hover {
  color: var(--md-sys-color-error);
}

.composer-error {
  background-color: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: var(--text-sm);
  margin: 8px 18px 0;
}

.composer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 48px;
  padding: 6px 14px 8px 10px;
  border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
}

.left-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.btn-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.btn-icon .ui-icon {
  width: 19px;
  height: 19px;
}

.btn-icon:hover:not(:disabled),
.btn-icon.active {
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
  color: var(--md-sys-color-on-surface);
}

.btn-icon:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.composer-color-wrapper {
  position: relative;
  display: inline-flex;
}

.hidden-file-input {
  display: none;
}

.btn-close {
  min-height: 36px;
  padding: 0 18px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-body);
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.btn-close:hover:not(:disabled) {
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
}

.btn-close:disabled {
  opacity: 0.6;
  cursor: wait;
}

@media (max-width: 599px) {
  .note-composer-card {
    margin-bottom: 18px;
  }
}
</style>
