<template>
  <Teleport to="body">
    <Transition name="note-modal-fade">
      <div
        v-if="open && thing"
        ref="overlayRef"
        class="note-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Edit note"
        tabindex="-1"
        :style="{ zIndex: modalZIndex }"
        @click="handleBackdropClick"
      >
        <div
          class="note-modal-card"
          :class="{ 'is-tinted': (currentNote.color || 'default') !== 'default' }"
          :style="{ backgroundColor: 'var(--note-color-' + (currentNote.color || 'default') + ')' }"
          @click.stop
        >
          <div class="modal-scroll">
            <!-- Edge-to-edge image attachments -->
            <div v-if="imageAttachments.length > 0" class="modal-images">
              <a
                v-for="att in imageAttachments"
                :key="att.identifier"
                :href="attachmentUrl(att)"
                target="_blank"
                rel="noopener"
                class="modal-image-link"
                @click="handleAttachmentClick($event, att)"
              >
                <img :src="attachmentUrl(att)" :alt="att.fileName || ''" />
              </a>
            </div>

            <header class="modal-header">
              <input
                v-if="canEdit"
                v-model="titleDraft"
                class="modal-title-input"
                type="text"
                placeholder="Title"
                aria-label="Title"
                :disabled="busy"
                @keydown="handleTextareaKeydown"
                @input="handleTextareaInput"
                @blur="handleInputBlur"
              />
              <h2 v-else-if="titleDraft" class="modal-title-input">{{ titleDraft }}</h2>
              <span v-else class="modal-title-spacer"></span>

              <button
                v-if="canEdit"
                type="button"
                class="action-btn pin-btn"
                :class="{ active: currentNote.sticky }"
                :title="currentNote.sticky ? 'Unpin note' : 'Pin note'"
                :aria-label="currentNote.sticky ? 'Unpin note' : 'Pin note to top'"
                :aria-pressed="Boolean(currentNote.sticky)"
                :disabled="busy"
                @click="togglePin"
              >
                <UiIcon name="pin" />
              </button>
            </header>

            <!-- Error Alert Banner -->
            <div v-if="actionError" class="modal-error-banner" role="alert">
              {{ actionError }}
            </div>

            <main class="modal-body">
              <textarea
                v-if="canEdit"
                ref="textareaRef"
                v-model="bodyDraft"
                class="modal-textarea"
                placeholder="Note"
                aria-label="Note"
                rows="1"
                :disabled="busy"
                @keydown="handleTextareaKeydown"
                @input="handleTextareaInput"
                @blur="handleInputBlur"
              ></textarea>
              <div
                v-else
                ref="renderedBodyRef"
                class="modal-markdown-body markdown-body"
                :class="{ 'has-split-title': !!titleDraft }"
                v-html="renderedHtml"
                @click="handleBodyClick"
              ></div>

              <div v-if="fileAttachments.length > 0" class="modal-attachments">
                <a
                  v-for="att in fileAttachments"
                  :key="att.identifier"
                  :href="attachmentUrl(att)"
                  target="_blank"
                  rel="noopener"
                  class="attachment-anchor"
                  :title="att.fileName || att.identifier"
                >
                  <UiIcon name="attach" />
                  <span class="att-name">{{ att.fileName || att.identifier }}</span>
                  <span v-if="att.size" class="att-size">{{ formatFileSize(att.size) }}</span>
                </a>
              </div>

              <div v-if="currentNote.public || currentNote.shared || currentNote.assistant" class="modal-status">
                <span v-if="currentNote.public" class="status-chip"><UiIcon name="globe" /> Public</span>
                <span v-if="currentNote.shared" class="status-chip"><UiIcon name="attach" /> Shared</span>
                <span v-if="currentNote.assistant" class="status-chip"><UiIcon name="edit" /> {{ assistantLabel(currentNote) }}</span>
                <button
                  v-if="canUndoAssistant"
                  type="button"
                  class="status-chip undo-assistant-btn"
                  :disabled="busy || isSaving || hasUnsavedChanges"
                  :title="hasUnsavedChanges ? 'Save or discard your edits first' : 'Restore the fields the assistant changed'"
                  @click="undoAssistantEdit"
                >
                  <UiIcon name="restore" /> Undo
                </button>
              </div>

              <p v-if="restoredDraft && hasUnsavedChanges" class="edited-at">
                Restored unsaved edits from this device
                <button
                  type="button"
                  class="discard-draft-btn"
                  :disabled="busy || isSaving"
                  @click="discardRestoredDraft"
                >
                  Discard
                </button>
              </p>
              <time class="edited-at" :datetime="isoDate" :title="fullDate">{{ editedLabel }}</time>
            </main>
          </div>

          <!-- Keep-style bottom toolbar -->
          <footer class="modal-footer">
            <div v-if="canEdit" class="footer-actions">
              <div ref="colorWrapperRef" class="color-picker-wrapper">
                <button
                  ref="colorTriggerRef"
                  type="button"
                  class="action-btn color-btn"
                  :class="{ active: showColorPicker }"
                  title="Note color"
                  aria-label="Note color"
                  :aria-controls="showColorPicker ? colorPaletteId : undefined"
                  :aria-expanded="showColorPicker"
                  :disabled="isColorSaving || busy"
                  @click="toggleColorPicker"
                >
                  <UiIcon name="palette" />
                </button>
                <Teleport to="body">
                  <NoteColorPopover
                    ref="colorPopoverRef"
                    :open="showColorPicker"
                    :id="colorPaletteId"
                    :color="currentNote.color || 'default'"
                    label="Note modal color"
                    :anchor="colorTriggerRef"
                    :wrapper="colorWrapperRef"
                    :disabled="isColorSaving"
                    modal
                    @select="selectColor"
                    @close="closeColorPicker"
                  />
                </Teleport>
              </div>

              <ActionMenu ref="moreMenuRef" v-model:open="showMoreMenu" label="More note actions" :disabled="busy || isSaving || isColorSaving" @update:open="onMoreMenuChange">
                <template #trigger><UiIcon name="more" /></template>
                <button v-if="onDuplicate" type="button" role="menuitem" tabindex="-1" aria-label="Make a copy" @click="makeCopy">
                  <UiIcon name="copy" /> Make a copy
                </button>
                <button type="button" role="menuitem" tabindex="-1" :aria-label="currentNote.archived ? 'Restore note from archive' : 'Archive note'" @click="toggleArchive">
                  <UiIcon :name="currentNote.archived ? 'restore' : 'archive'" /> {{ currentNote.archived ? 'Unarchive' : 'Archive' }}
                </button>
                <button type="button" role="menuitem" tabindex="-1" :aria-label="currentNote.public ? 'Make note private' : 'Make note public'" @click="togglePublic">
                  <UiIcon name="globe" /> {{ currentNote.public ? 'Make private' : 'Make public' }}
                </button>
                <button type="button" role="menuitem" tabindex="-1" class="menu-danger delete-btn" aria-label="Move note to trash" @click="requestDelete">
                  <UiIcon name="trash" /> Delete note
                </button>
              </ActionMenu>
            </div>
            <div v-else class="footer-placeholder"></div>

            <div class="footer-right">
              <span v-if="isSaving || busy" class="save-status" role="status">{{ duplicating ? 'Creating copy…' : 'Saving…' }}</span>
              <button
                type="button"
                class="done-btn"
                :disabled="isClosing || busy"
                @click="closeWithSave"
              >
                Close
              </button>
            </div>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick, onUnmounted, getCurrentInstance } from 'vue';
import type { Thing, AttachmentDescriptor, NoteColor } from '../api/client';
import type { NoteChanges } from '../domain/noteMutation';
import { useModalLayer } from '../composables/useModalLayer';
import { renderMarkdown, stripImageAttachmentReferences } from '../utils/markdown';
import type { LightboxImage } from './ImageLightbox.vue';
import { attachmentUrl as getAttachmentUrl, imageAttachments as getImageAttachments, fileAttachments as getFileAttachments, formatFileSize } from '../utils/attachments';
import { useNoteBodyInteraction } from '../composables/useNoteBodyInteraction';
import UiIcon from './UiIcon.vue';
import ActionMenu from './ActionMenu.vue';
import NoteColorPopover from './NoteColorPopover.vue';
import { splitTitle, joinTitle } from '../utils/noteTitle';
import { assistantLabel } from '../utils/assistant';
import { createDraftScheduler, loadDraft } from '../utils/drafts';

const props = withDefaults(
  defineProps<{
    open: boolean;
    thing: Thing | null;
    canEdit?: boolean;
    busy?: boolean;
    duplicating?: boolean;
    onDuplicate?: (thing: Thing) => Promise<{ success: boolean; error?: string }>;
    onSaveEdit?: (id: string, updates: NoteChanges, snapshot?: Thing) => Promise<{ success: boolean; thing?: Thing; error?: string; retryable?: boolean }>;
    // Signed-in user ID; when set, unsaved edits are kept on this device.
    draftScope?: string;
    externalError?: string | null;
  }>(),
  {
    canEdit: true,
  }
);

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'toggleSticky', thing: Thing): void;
  (e: 'togglePublic', thing: Thing): void;
  (e: 'toggleArchive', thing: Thing): void;
  (e: 'delete', thing: Thing): void;
  (e: 'tagClick', tag: string): void;
  (e: 'wikilinkClick', target: string): void;
  (e: 'imageClick', images: LightboxImage[], index: number): void;
}>();

const currentNote = ref<Thing>({
  _id: '',
  ownerId: '',
  content: '',
  richContent: '',
  createdAt: Date.now(),
  modifiedAt: Date.now(),
  revision: 1,
  tags: [],
  attachments: [],
  public: false,
  shared: false,
  archived: false,
  sticky: false,
  color: 'default',
});

// Keep-style editing: the leading `# ` line is edited as a separate title field.
const titleDraft = ref('');
const bodyDraft = ref('');
// Field values as last loaded from the server; any difference from them is an unsaved edit.
const baseline = reactive({ title: '', body: '' });
const draftSnapshot = ref<Thing>({ ...currentNote.value });
function setDraft(content: string) {
  draftSnapshot.value = { ...currentNote.value };
  const parts = splitTitle(content);
  titleDraft.value = baseline.title = parts.title;
  bodyDraft.value = baseline.body = parts.body;
  nextTick(autosize);
}
function discardRestoredDraft() {
  clearAutoSaveTimer();
  restoredDraft.value = false;
  autoSavePaused = false;
  autoSaveRetryCount = 0;
  actionError.value = null;
  setDraft(currentNote.value.content || '');
  draftScheduler.schedule(noteDraftKey.value, null);
  draftScheduler.flush();
}
const isSaving = ref(false);
const isColorSaving = ref(false);
const actionError = ref<string | null>(null);
watch(
  () => props.externalError,
  (err) => {
    if (err) actionError.value = err;
  },
  { flush: 'sync' }
);
let draftGeneration = 0;

const showColorPicker = ref(false);
const showMoreMenu = ref(false);

const overlayRef = ref<HTMLElement | null>(null);
const colorPopoverRef = ref<InstanceType<typeof NoteColorPopover> | null>(null);
const moreMenuRef = ref<InstanceType<typeof ActionMenu> | null>(null);
const textareaRef = ref<HTMLTextAreaElement | null>(null);

function autosize() {
  const el = textareaRef.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}
const renderedBodyRef = ref<HTMLElement | null>(null);
const colorWrapperRef = ref<HTMLElement | null>(null);
const colorTriggerRef = ref<HTMLButtonElement | null>(null);

function onMoreMenuChange(open: boolean) {
  if (open) closeColorPicker();
}

const hasUnsavedChanges = computed(() => {
  if (!props.canEdit || !currentNote.value) return false;
  return titleDraft.value !== baseline.title || bodyDraft.value !== baseline.body;
});

const editDraft = computed(() => hasUnsavedChanges.value
  ? joinTitle(titleDraft.value, bodyDraft.value)
  : currentNote.value.content);

// Unsaved edits survive a closed tab or expired session on this device.
const noteDraftKey = computed(() => (props.draftScope && currentNote.value._id ? `note:${props.draftScope}:${currentNote.value._id}` : null));
const restoredDraft = ref(false);
const draftScheduler = createDraftScheduler(300);
watch([editDraft, hasUnsavedChanges, draftSnapshot], () => {
  if (!props.open) return;
  draftScheduler.schedule(noteDraftKey.value, hasUnsavedChanges.value && editDraft.value.trim() ? {
    content: editDraft.value,
    baseline: {
      content: draftSnapshot.value.content,
      revision: draftSnapshot.value.revision,
    },
  } : null);
});

// Phones may discard a backgrounded tab, so save when the page is hidden instead of waiting for close.
function handleVisibilityChange() {
  draftScheduler.flush();
  if (document.visibilityState === 'hidden' && hasUnsavedChanges.value) saveContent(false);
}

const dateValue = computed(() => {
  return currentNote.value.modifiedAt || currentNote.value.createdAt || Date.now();
});

const isoDate = computed(() => {
  return new Date(dateValue.value).toISOString();
});

const fullDate = computed(() => {
  return new Date(dateValue.value).toLocaleString();
});

const editedLabel = computed(() => {
  const d = new Date(dateValue.value);
  if (isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === new Date().toDateString();
  return 'Edited ' + (sameDay
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }));
});

const attachmentUrl = (att: AttachmentDescriptor) => getAttachmentUrl(currentNote.value, att);
const imageAttachments = computed(() => getImageAttachments(currentNote.value));
const fileAttachments = computed(() => getFileAttachments(currentNote.value));

const renderedHtml = computed(() => {
  const raw = currentNote.value.richContent || currentNote.value.content || '';
  const stripped = stripImageAttachmentReferences(raw, imageAttachments.value);
  return renderMarkdown(stripped);
});

const instance = getCurrentInstance();
const colorPaletteId = `note-colors-${instance!.uid}`;
const hasImageClickListener = computed(() => Boolean(instance?.vnode.props?.onImageClick));

const { handleBodyClick, handleAttachmentClick } = useNoteBodyInteraction({
  canEdit: () => props.canEdit,
  hasImageClickListener: () => hasImageClickListener.value,
  attachmentUrl,
  getThing: () => currentNote.value,
  getBody: () => renderedBodyRef.value,
  onImageClick: (images, index) => { emit('imageClick', images, index); },
  onTag: (tag) => { closeWithSave(); emit('tagClick', tag); },
  onWikilink: (query) => { closeWithSave(); emit('wikilinkClick', query); },
});

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let autoSavePaused = false;
let autoSaveRetryCount = 0;

function clearAutoSaveTimer() {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
}

function scheduleAutoSave(delay = 1000) {
  clearAutoSaveTimer();
  if (!props.canEdit || props.busy || !props.open || autoSavePaused) return;
  autoSaveTimer = setTimeout(() => {
    if (hasUnsavedChanges.value && !isSaving.value && !isClosing.value && props.open) {
      saveContent(false);
    }
  }, delay);
}

function handleInputBlur() {
  draftScheduler.flush();
  clearAutoSaveTimer();
  if (hasUnsavedChanges.value && !isSaving.value && !isClosing.value && props.open) {
    saveContent(false);
  }
}

function handleTextareaInput() {
  draftGeneration++;
  if (!autoSavePaused) actionError.value = null;
  autosize();
  scheduleAutoSave();
}

function handleTextareaKeydown(e: KeyboardEvent) {
  if (((e.ctrlKey || e.metaKey) && e.key === 'Enter') || ((e.ctrlKey || e.metaKey) && e.key === 's')) {
    e.preventDefault();
    saveContent();
  }
}

let activeSavePromise: Promise<boolean> | null = null;

async function saveContent(manual = true): Promise<boolean> {
  if (!props.canEdit || props.busy || !currentNote.value || (!manual && autoSavePaused)) return false;
  if (activeSavePromise) return activeSavePromise;
  if (manual) {
    autoSavePaused = false;
    autoSaveRetryCount = 0;
  }

  if (!hasUnsavedChanges.value) return true;
  const content = editDraft.value;
  if (!content.trim()) {
    actionError.value = 'Note content cannot be empty';
    return false;
  }

  if (content === currentNote.value.content) {
    draftSnapshot.value = { ...currentNote.value };
    baseline.title = titleDraft.value;
    baseline.body = bodyDraft.value;
    return true;
  }

  const promise = (async () => {
    isSaving.value = true;
    actionError.value = null;
    const saveGeneration = draftGeneration;
    let retryDelay = 1000;

    try {
      if (!props.onSaveEdit) return true;
      const result = await props.onSaveEdit(currentNote.value._id, { content }, draftSnapshot.value);
      if (result.success) {
        autoSaveRetryCount = 0;
        if (result.thing) currentNote.value = { ...result.thing };
        else currentNote.value.content = content;
        draftSnapshot.value = { ...currentNote.value };
        if (saveGeneration === draftGeneration) {
          baseline.title = titleDraft.value;
          baseline.body = bodyDraft.value;
        }
        return true;
      } else {
        actionError.value = result.error || 'Failed to save note';
        autoSavePaused = !result.retryable || autoSaveRetryCount >= 3;
        if (!autoSavePaused) retryDelay *= 2 ** autoSaveRetryCount++;
        return false;
      }
    } catch (err: any) {
      actionError.value = err.message || 'Failed to save note';
      autoSavePaused = true;
      return false;
    } finally {
      isSaving.value = false;
      activeSavePromise = null;
      if (hasUnsavedChanges.value && !isClosing.value && props.open) {
        scheduleAutoSave(retryDelay);
      }
    }
  })();

  activeSavePromise = promise;
  return promise;
}

const isClosing = ref(false);

const canUndoAssistant = computed(() => props.canEdit && !!props.onSaveEdit &&
  currentNote.value.assistant?.action === 'update' && !!currentNote.value.assistant.previous);

// An ordinary revision-checked save of the previous values; it also clears the marker.
async function undoAssistantEdit() {
  const previous = currentNote.value.assistant?.previous;
  if (!previous || !props.onSaveEdit || isSaving.value || hasUnsavedChanges.value) return;
  isSaving.value = true;
  actionError.value = null;
  try {
    const result = await props.onSaveEdit(currentNote.value._id, { ...previous });
    if (result.success && result.thing) {
      currentNote.value = { ...result.thing };
      setDraft(result.thing.content || '');
    } else if (!result.success) {
      actionError.value = result.error || 'Failed to undo the assistant edit';
    }
  } finally {
    isSaving.value = false;
  }
}

async function savePendingDraft(): Promise<boolean> {
  clearAutoSaveTimer();
  if (props.busy) return false;
  if (!hasUnsavedChanges.value) return true;
  const generation = draftGeneration;
  return await saveContent() && generation === draftGeneration;
}

async function closeWithSave() {
  if (props.busy || isClosing.value) return;
  draftScheduler.flush();
  clearAutoSaveTimer();
  isClosing.value = true;
  try {
    if (activeSavePromise) {
      const ok = await activeSavePromise;
      if (!ok) return;
      if (hasUnsavedChanges.value && editDraft.value.trim() && !await savePendingDraft()) return;
      emit('close');
      return;
    }
    // Keep the dialog open if saving failed or the user typed during the save.
    if (editDraft.value.trim() && !await savePendingDraft()) return;
    emit('close');
  } finally {
    isClosing.value = false;
  }
}

function handleBackdropClick() {
  closeWithSave();
}

// Color Picker

function closeColorPicker(returnFocus = false) {
  const shouldRestoreFocus = returnFocus && showColorPicker.value;
  showColorPicker.value = false;
  if (shouldRestoreFocus) nextTick(() => colorTriggerRef.value?.focus());
}

function toggleColorPicker() {
  if (props.busy) return;
  if (showColorPicker.value) {
    closeColorPicker();
    return;
  }
  actionError.value = null;
  showColorPicker.value = true;
}

async function selectColor(color: NoteColor) {
  if (props.busy || isColorSaving.value || !currentNote.value) return;
  if (color === (currentNote.value.color || 'default')) {
    closeColorPicker(true);
    return;
  }
  actionError.value = null;
  isColorSaving.value = true;

  try {
    if (!props.onSaveEdit) {
      closeColorPicker(true);
      return;
    }
    const result = await props.onSaveEdit(currentNote.value._id, { color });
    if (result.success) {
      if (result.thing) currentNote.value = { ...result.thing };
      else currentNote.value.color = color;
      closeColorPicker(true);
    } else {
      actionError.value = result.error || 'Failed to update note color';
    }
  } catch (err: any) {
    actionError.value = err.message || 'Failed to update color';
  } finally {
    isColorSaving.value = false;
  }
}

// Action Toggles
function togglePin() {
  if (props.busy || !currentNote.value || !props.canEdit) return;
  actionError.value = null;
  emit('toggleSticky', props.thing || currentNote.value);
}

function togglePublic() {
  if (props.busy || !currentNote.value || !props.canEdit) return;
  actionError.value = null;
  emit('togglePublic', props.thing || currentNote.value);
}

async function makeCopy() {
  if (!props.canEdit || !props.onDuplicate || props.busy || props.duplicating || isSaving.value) return;
  actionError.value = null;
  try {
    const result = await props.onDuplicate({ ...currentNote.value, content: editDraft.value });
    if (!result.success) actionError.value = result.error || 'Could not create copy. Try again.';
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : 'Could not create copy. Try again.';
  }
  await nextTick();
  if (props.open && document.activeElement === document.body) {
    overlayRef.value?.querySelector<HTMLButtonElement>('[aria-label="More note actions"]')?.focus();
  }
}

async function toggleArchive() {
  if (!currentNote.value || !props.canEdit || isSaving.value || isClosing.value) return;
  actionError.value = null;
  if (!await savePendingDraft()) return;
  emit('toggleArchive', currentNote.value);
}

async function requestDelete() {
  if (!currentNote.value || isSaving.value || isClosing.value) return;
  actionError.value = null;
  if (!await savePendingDraft()) return;
  emit('delete', currentNote.value);
}

const { zIndex: modalZIndex } = useModalLayer({
  open: () => Boolean(props.open && props.thing),
  containerRef: overlayRef,
  initialFocus: () => overlayRef.value || undefined,
  paused: () => showMoreMenu.value || showColorPicker.value,
  pausedContainers: () => [colorPopoverRef.value?.paletteRef, moreMenuRef.value?.panelRef],
  onEscape(event) {
    event.stopPropagation();
    event.preventDefault();
    if (showColorPicker.value) {
      closeColorPicker(true);
      return;
    }
    closeWithSave();
  },
});

// Lifecycle and Sync
watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      if (props.thing) {
        currentNote.value = { ...props.thing };
        setDraft(props.thing.content || '');
        draftGeneration = 0;
        autoSavePaused = false;
        autoSaveRetryCount = 0;
        const saved = props.canEdit ? loadDraft<{
          content?: unknown; baseline?: { content?: unknown; revision?: unknown };
        }>(noteDraftKey.value) : null;
        const base = saved?.baseline;
        const hasValidBaseline = Boolean(
          base && typeof base.content === 'string' && typeof base.revision === 'number' &&
          Number.isSafeInteger(base.revision) && base.revision >= 1
        );
        restoredDraft.value = typeof saved?.content === 'string' && !!saved.content
          && saved.content !== props.thing.content && hasValidBaseline;
        if (saved && restoredDraft.value && typeof saved.content === 'string' && hasValidBaseline) {
          draftSnapshot.value = {
            ...currentNote.value,
            content: base!.content as string,
            revision: base!.revision as number,
          };
          const parts = splitTitle(saved.content);
          titleDraft.value = parts.title;
          bodyDraft.value = parts.body;
          nextTick(autosize);
        }
      }
    } else {
      draftScheduler.flush();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      restoredDraft.value = false;
      closeColorPicker();
      showMoreMenu.value = false;
      actionError.value = null;
      isClosing.value = false;
      isSaving.value = false;
    }
  },
  { immediate: true }
);

watch(
  () => props.thing,
  (newThing) => {
    if (newThing && props.open) {
      currentNote.value = { ...newThing };
      // Only overwrite edit draft if user has not typed unsaved changes
      if (!hasUnsavedChanges.value) {
        setDraft(newThing.content || '');
      }
    }
  }
);

onUnmounted(() => {
  draftScheduler.flush();
  clearAutoSaveTimer();
  document.removeEventListener('visibilitychange', handleVisibilityChange);
});
</script>

<style scoped>
.note-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background-color: var(--md-sys-color-scrim);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  overflow: hidden;
}

.note-modal-overlay:focus {
  outline: none;
}

.note-modal-card {
  width: min(660px, 100%);
  max-height: calc(100vh - 40px);
  display: flex;
  flex-direction: column;
  color: var(--md-sys-color-on-surface);
  border: 1px solid var(--note-border-color);
  border-radius: var(--md-sys-shape-corner-lg);
  box-shadow: var(--keep-shadow-dialog);
  position: relative;
  overflow: hidden;
  transition: background-color var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

.note-modal-card.is-tinted {
  border-color: var(--note-tinted-border);
}

.modal-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.modal-images {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 2px;
}

.modal-image-link img {
  display: block;
  width: 100%;
  max-height: 420px;
  object-fit: cover;
  cursor: zoom-in;
}

.modal-header {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 18px 14px 4px 22px;
}

.modal-title-input {
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 4px 0;
  border: none;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font-family: var(--md-sys-typescale-font-serif);
  font-size: var(--text-heading);
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
}

.modal-title-spacer {
  flex: 1;
}

.modal-title-input:focus-visible,
.modal-textarea:focus-visible {
  outline: none;
}

.modal-title-input::placeholder,
.modal-textarea::placeholder {
  color: var(--md-sys-color-on-surface-variant);
  opacity: 1;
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

.action-btn:disabled {
  cursor: wait;
}

.pin-btn.active :deep(path) {
  fill: currentColor;
}

.pin-btn .ui-icon {
  width: 20px;
  height: 20px;
}

.modal-error-banner {
  margin: 8px 22px 0;
  padding: 10px 14px;
  border-radius: 10px;
  background-color: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
  font-size: var(--text-sm);
}

.modal-body {
  display: flex;
  flex-direction: column;
  padding: 4px 22px 0;
}

.modal-textarea {
  display: block;
  width: 100%;
  min-height: 60px;
  padding: 8px 0 14px;
  border: none;
  resize: none;
  overflow: hidden;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-input);
  line-height: 1.65;
}

.modal-markdown-body {
  padding: 8px 0 14px;
  font-size: var(--text-body);
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.modal-markdown-body.has-split-title :deep(h1:first-child) {
  display: none;
}

.modal-markdown-body :deep(h1) {
  margin: 0.75rem 0 0.4rem;
}

.modal-markdown-body :deep(:is(h2, h3, h4, h5, h6)) {
  margin: 0.65rem 0 0.35rem;
}

.modal-markdown-body :deep(> * + *) {
  margin-top: 0.55rem;
}

.modal-markdown-body :deep(ul),
.modal-markdown-body :deep(ol) {
  padding-left: 1.5rem;
}

.modal-attachments {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 10px;
}

.attachment-anchor {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-body);
  text-decoration: none;
}

.attachment-anchor:hover .att-name {
  text-decoration: underline;
}

.att-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.att-size {
  flex-shrink: 0;
  color: var(--md-sys-color-on-surface-variant);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.modal-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  padding-bottom: 10px;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--md-sys-color-on-surface-variant);
}

.status-chip .ui-icon {
  width: 14px;
  height: 14px;
}

.undo-assistant-btn {
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--md-sys-color-on-surface) 14%, transparent);
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 5%, transparent);
  color: var(--md-sys-color-on-surface);
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.undo-assistant-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 11%, transparent);
}

.undo-assistant-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.edited-at {
  align-self: flex-end;
  padding: 4px 0 10px;
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--md-sys-color-on-surface-variant);
}

.discard-draft-btn {
  margin-left: 8px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.discard-draft-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.modal-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 50px;
  padding: 6px 16px 8px 12px;
  border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
}

.footer-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.color-picker-wrapper {
  position: relative;
}

.footer-right {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
}

.save-status {
  font-size: var(--text-sm);
  color: var(--md-sys-color-on-surface-variant);
}

.done-btn {
  min-height: 36px;
  padding: 0 18px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-body);
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.done-btn:hover {
  background-color: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent);
}

.done-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.note-modal-fade-enter-active,
.note-modal-fade-leave-active {
  transition: opacity var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

.note-modal-fade-enter-active .note-modal-card,
.note-modal-fade-leave-active .note-modal-card {
  transition: transform var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

.note-modal-fade-enter-from,
.note-modal-fade-leave-to {
  opacity: 0;
}

.note-modal-fade-enter-from .note-modal-card,
.note-modal-fade-leave-to .note-modal-card {
  transform: scale(0.97) translateY(6px);
}

@media (max-width: 600px) {
  .note-modal-overlay {
    padding: 0;
    align-items: stretch;
  }

  .note-modal-card {
    width: 100%;
    max-height: none;
    border-radius: 0;
    border: none;
  }
}
</style>
