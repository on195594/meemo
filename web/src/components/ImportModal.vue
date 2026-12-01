<template>
  <div
    v-if="modelValue"
    class="modal-overlay"
    @click.self="handleClose"
    role="dialog"
    aria-modal="true"
    aria-labelledby="import-title"
  >
    <div class="modal-card">
      <header class="modal-header">
        <h2 id="import-title" class="modal-title">Import Notes Archive</h2>
        <button type="button" class="close-btn" @click="handleClose" aria-label="Close modal">
          <UiIcon name="close" />
        </button>
      </header>

      <div class="modal-body">
        <p class="import-desc">
          Select or drop a <code>.tar</code> archive previously exported from Meemo. Notes and attachments will be merged into your account.
        </p>

        <!-- Drop Zone -->
        <div
          class="drop-zone"
          :class="{ dragging: isDragging }"
          @dragover.prevent="isDragging = true"
          @dragleave.prevent="isDragging = false"
          @drop.prevent="handleFileDrop"
          @click="triggerFileSelect"
        >
          <span class="drop-icon"><UiIcon name="archive" /></span>
          <span v-if="selectedFile" class="file-name">
            {{ selectedFile.name }} ({{ formatFileSize(selectedFile.size) || '0 B' }})
          </span>
          <span v-else class="drop-text">
            Drop your <code>meemo-export.tar</code> here, or click to browse
          </span>
        </div>
        <input
          ref="fileInputRef"
          type="file"
          class="hidden-file-input"
          accept=".tar,application/x-tar"
          @change="handleFileInputChange"
        />

        <!-- Upload & Extraction Progress Bar -->
        <div v-if="isImporting" class="progress-section">
          <div
            class="progress-bar-container"
            role="progressbar"
            aria-label="Import progress"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="uploadProgress"
          >
            <div class="progress-fill" :style="{ transform: `scaleX(${uploadProgress / 100})` }"></div>
          </div>
          <span class="progress-text">
            {{ uploadProgress < 100 ? `Uploading archive... ${uploadProgress}%` : 'Extracting and verifying notes...' }}
          </span>
        </div>

        <!-- Success Report -->
        <div v-if="successResult" class="success-banner" role="status">
          <strong>Import Complete!</strong>
          <p>
            Successfully imported {{ successResult.imported }} of {{ successResult.total }} notes from archive.
          </p>
        </div>

        <!-- Error Banner -->
        <div v-if="errorMessage" class="error-banner" role="alert">
          {{ errorMessage }}
        </div>
      </div>

      <footer class="modal-footer">
        <button
          type="button"
          class="btn-modal secondary"
          :disabled="isImporting"
          @click="handleClose"
        >
          {{ successResult ? 'Done' : 'Cancel' }}
        </button>
        <button
          v-if="!successResult"
          type="button"
          class="btn-modal primary"
          :disabled="!selectedFile || isImporting"
          @click="executeImport"
        >
          <span v-if="isImporting">Importing...</span>
          <span v-else>Start Import</span>
        </button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import UiIcon from './UiIcon.vue';
import { api } from '../api/client';
import { formatFileSize } from '../utils/attachments';

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'imported'): void;
}>();

const selectedFile = ref<File | null>(null);
const isDragging = ref(false);
const isImporting = ref(false);
const uploadProgress = ref(0);
const errorMessage = ref<string | null>(null);
const successResult = ref<{ total: number; imported: number; failed: number } | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);

function triggerFileSelect() {
  if (isImporting.value) return;
  fileInputRef.value?.click();
}

function handleFileInputChange(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (file) setFile(file);
}

function handleFileDrop(event: DragEvent) {
  isDragging.value = false;
  const file = event.dataTransfer?.files?.[0];
  if (file) setFile(file);
}

function setFile(file: File) {
  errorMessage.value = null;
  successResult.value = null;
  selectedFile.value = file;
}

function handleClose() {
  if (isImporting.value) return;
  selectedFile.value = null;
  successResult.value = null;
  errorMessage.value = null;
  uploadProgress.value = 0;
  emit('update:modelValue', false);
}

async function executeImport() {
  if (!selectedFile.value || isImporting.value) return;

  isImporting.value = true;
  uploadProgress.value = 0;
  errorMessage.value = null;
  successResult.value = null;

  try {
    const result = await api.transfer.importArchive(selectedFile.value, (pct) => {
      uploadProgress.value = pct;
    });
    successResult.value = result;
    emit('imported');
  } catch (err: any) {
    errorMessage.value = err.message || 'Import failed. Verify that archive is a valid Meemo tar file.';
  } finally {
    isImporting.value = false;
  }
}
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background-color: var(--md-sys-color-scrim);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1000;
  padding: 1rem;
  backdrop-filter: blur(6px);
}

.modal-card {
  background: var(--md-sys-color-surface-container);
  color: var(--md-sys-color-on-surface);
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 20px;
  width: 100%;
  max-width: 480px;
  box-shadow: var(--keep-shadow-dialog);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 18px 18px 14px 22px;
  border-bottom: 1px solid var(--md-sys-color-outline-variant);
}

.modal-title {
  font-size: var(--text-heading);
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--md-sys-color-on-surface);
  margin: 0;
}

.close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  background: none;
  border: none;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
  padding: 0;
  border-radius: 10px;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.close-btn .ui-icon {
  width: 18px;
  height: 18px;
}

.close-btn:hover {
  background-color: var(--md-sys-state-hover);
  color: var(--md-sys-color-on-surface);
}

.modal-body {
  padding: 18px 22px 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.import-desc {
  font-size: var(--text-body);
  color: var(--md-sys-color-on-surface-variant);
  line-height: 1.55;
  margin: 0;
}

.import-desc code {
  background: var(--md-sys-color-surface-container-low);
  color: var(--md-sys-color-on-surface);
  border: 1px solid var(--md-sys-color-outline-variant);
  padding: 1px 6px;
  border-radius: 5px;
  font-family: var(--md-sys-typescale-font-mono);
  font-size: var(--text-sm);
}

.drop-zone {
  border: 1.5px dashed var(--md-sys-color-outline-variant);
  border-radius: 12px;
  padding: 28px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  background-color: var(--md-sys-color-surface-container-low);
  transition: border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
  text-align: center;
}

.drop-zone:hover,
.drop-zone.dragging {
  border-color: var(--md-sys-color-primary);
  background-color: color-mix(in srgb, var(--md-sys-color-primary) 7%, var(--md-sys-color-surface-container-low));
}

.drop-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 10px;
  background-color: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-primary);
}

.drop-icon .ui-icon {
  width: 22px;
  height: 22px;
}

.drop-text {
  font-size: var(--text-body);
  color: var(--md-sys-color-on-surface-variant);
}

.drop-text code {
  font-family: var(--md-sys-typescale-font-mono);
  font-size: var(--text-sm);
  color: var(--md-sys-color-on-surface);
}

.file-name {
  font-size: var(--text-body);
  font-weight: 600;
  color: var(--md-sys-color-primary);
}

.hidden-file-input {
  display: none;
}

.progress-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.progress-bar-container {
  height: 6px;
  background-color: var(--md-sys-color-surface-container-high);
  border-radius: 6px;
  overflow: hidden;
}

.progress-fill {
  width: 100%;
  height: 100%;
  background-color: var(--md-sys-color-primary);
  transform-origin: left center;
  transition: transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.progress-text {
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  color: var(--md-sys-color-on-surface-variant);
  text-align: center;
}

.success-banner {
  background-color: var(--note-color-mint);
  border: 1px solid var(--note-tinted-border);
  color: var(--md-sys-color-on-surface);
  border-radius: 10px;
  padding: 12px 14px;
  font-size: var(--text-sm);
}

.error-banner {
  background-color: var(--md-sys-color-error-container);
  border: 1px solid color-mix(in srgb, var(--md-sys-color-error) 28%, transparent);
  color: var(--md-sys-color-on-error-container);
  border-radius: 10px;
  padding: 12px 14px;
  font-size: var(--text-sm);
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 22px 18px;
  border-top: 1px solid var(--md-sys-color-outline-variant);
}

.btn-modal {
  min-height: 40px;
  padding: 8px 18px;
  border-radius: 10px;
  font-size: var(--text-body);
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.btn-modal.primary {
  background-color: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  border: 1px solid transparent;
}

.btn-modal.primary:hover:not(:disabled) {
  background-color: color-mix(in srgb, var(--md-sys-color-primary) 88%, var(--md-sys-color-on-surface));
}

.btn-modal.secondary {
  background-color: transparent;
  color: var(--md-sys-color-on-surface);
  border: 1px solid var(--md-sys-color-outline-variant);
}

.btn-modal.secondary:hover:not(:disabled) {
  background-color: var(--md-sys-state-hover);
}

.btn-modal:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
