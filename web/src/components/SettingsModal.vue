<template>
  <div
    v-if="modelValue"
    ref="overlayRef"
    class="modal-overlay"
    tabindex="-1"
    :style="{ zIndex: modalZIndex }"
    @click.self="handleClose"
    role="dialog"
    aria-modal="true"
    aria-labelledby="settings-title"
  >
    <div class="modal-card">
      <header class="modal-header">
        <h2 id="settings-title" class="modal-title">Settings</h2>
        <button type="button" class="close-btn" :disabled="isSaving" @click="handleClose" aria-label="Close modal">
          <UiIcon name="close" />
        </button>
      </header>

      <form @submit.prevent="handleSave" class="settings-form">
        <router-link
          to="/assistant/connections"
          class="settings-link-row"
          :aria-disabled="isSaving || undefined"
          :tabindex="isSaving ? -1 : undefined"
          @click.capture="handleConnectionsClick"
        >
          <span>Manage assistant connections</span>
          <UiIcon name="chevronRight" />
        </router-link>
        <!-- Error Banner -->
        <div v-if="errorMessage" class="error-banner" role="alert">
          {{ errorMessage }}
        </div>

        <!-- Section: General / Title & Theme -->
        <div class="form-group">
          <label for="settings-title-input" class="form-label">Application Title</label>
          <input
            id="settings-title-input"
            v-model="formTitle"
            type="text"
            class="form-input"
            :placeholder="APP_NAME"
            :disabled="isSaving"
          />
        </div>

        <div class="form-group">
          <label for="settings-theme-select" class="form-label">Theme Mode</label>
          <select
            id="settings-theme-select"
            v-model="formTheme"
            class="form-select"
            :disabled="isSaving"
          >
            <option value="auto">System (Auto)</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>

        <!-- Section: Layout & Display -->
        <div class="form-group">
          <span class="form-label">Display & Layout</span>
          <div class="checkbox-list">
            <label class="checkbox-label">
              <input type="checkbox" v-model="formWide" :disabled="isSaving" />
              <span>Wide notes container</span>
            </label>
          </div>
        </div>

        <!-- Section: Background Image -->
        <div class="form-group">
          <span class="form-label">Custom Background Image</span>
          <div
            class="image-picker-box"
            :style="pickerStyle"
            @click="triggerImageSelect"
            title="Click to select background image"
          >
            <span v-if="!formBackgroundUrl" class="picker-placeholder">
              <UiIcon name="image" />
              <span>Click to upload background image</span>
            </span>
          </div>
          <input
            ref="fileInputRef"
            type="file"
            class="hidden-file-input"
            accept="image/*"
            @change="handleImageSelected"
          />
          <div v-if="formBackgroundUrl" class="image-actions">
            <button type="button" class="btn-clear-bg" :disabled="isSaving" @click="formBackgroundUrl = ''">
              Remove background image
            </button>
          </div>
        </div>

        <footer class="modal-footer">
          <button type="button" class="btn-modal secondary" :disabled="isSaving" @click="handleClose">
            Cancel
          </button>
          <button type="submit" class="btn-modal primary" :disabled="isSaving">
            <span v-if="isSaving">Saving...</span>
            <span v-else>Save Settings</span>
          </button>
        </footer>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { APP_NAME } from '../../../shared/brand.ts';
import { ref, computed, watch } from 'vue';
import UiIcon from './UiIcon.vue';
import { useSettings, type ThemeMode, getStoredTheme } from '../composables/useSettings';
import { useModalLayer } from '../composables/useModalLayer';

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
}>();

const { settings, saveSettings } = useSettings();

const formTitle = ref<string>(APP_NAME);
const formTheme = ref<ThemeMode>('auto');
const formWide = ref(false);
const formBackgroundUrl = ref('');
const errorMessage = ref<string | null>(null);
const isSaving = ref(false);

const fileInputRef = ref<HTMLInputElement | null>(null);
const overlayRef = ref<HTMLElement | null>(null);

const { zIndex: modalZIndex } = useModalLayer({
  open: () => props.modelValue,
  containerRef: overlayRef,
  onEscape(event) {
    event.stopPropagation();
    event.preventDefault();
    handleClose();
  },
});

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      errorMessage.value = null;
      isSaving.value = false;
      formTitle.value = settings.value.title || APP_NAME;
      formTheme.value = settings.value.theme || getStoredTheme();
      formWide.value = !!settings.value.wide;
      formBackgroundUrl.value = settings.value.backgroundImageDataUrl || '';
    }
  },
  { immediate: true }
);

const pickerStyle = computed(() => {
  if (formBackgroundUrl.value) {
    return {
      backgroundImage: `url("${formBackgroundUrl.value}")`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
  }
  return {};
});

function triggerImageSelect() {
  if (isSaving.value) return;
  fileInputRef.value?.click();
}

function handleImageSelected(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;

  if (file.size > 2 * 1024 * 1024) {
    errorMessage.value = 'Background image must be smaller than 2MB';
    return;
  }

  const reader = new FileReader();
  reader.onload = (e) => {
    formBackgroundUrl.value = String(e.target?.result || '');
    errorMessage.value = null;
  };
  reader.onerror = () => {
    errorMessage.value = 'Failed to read image file';
  };
  reader.readAsDataURL(file);
}

function handleConnectionsClick(event: MouseEvent) {
  if (isSaving.value) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  handleClose();
}

function handleClose() {
  if (isSaving.value) return;
  emit('update:modelValue', false);
}

async function handleSave() {
  if (isSaving.value) return;
  errorMessage.value = null;
  isSaving.value = true;
  try {
    const result = await saveSettings({
      title: formTitle.value.trim() || APP_NAME,
      theme: formTheme.value,
      wide: formWide.value,
      backgroundImageDataUrl: formBackgroundUrl.value,
    });

    if (result.success) {
      emit('update:modelValue', false);
    } else {
      errorMessage.value = result.error || 'Failed to save settings';
    }
  } finally {
    isSaving.value = false;
  }
}
</script>

<style scoped>
.modal-card {
  max-width: 500px;
  max-height: 90vh;
}

.settings-form {
  padding: 18px 22px 22px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.settings-link-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--md-sys-color-outline-variant);
  background-color: var(--md-sys-color-surface-container-low);
  color: var(--md-sys-color-on-surface);
  font-size: var(--text-body);
  font-weight: 500;
  text-decoration: none;
  transition: border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.settings-link-row:hover {
  border-color: var(--md-sys-color-primary);
  background-color: var(--md-sys-state-hover);
}

.settings-link-row[aria-disabled="true"] {
  opacity: 0.6;
  cursor: not-allowed;
}

.settings-link-row .ui-icon {
  width: 16px;
  height: 16px;
  color: var(--md-sys-color-on-surface-variant);
}

.error-banner {
  padding: 10px 14px;
  background-color: var(--md-sys-color-error-container);
  border: 1px solid color-mix(in srgb, var(--md-sys-color-error) 28%, transparent);
  color: var(--md-sys-color-on-error-container);
  border-radius: 10px;
  font-size: var(--text-sm);
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-label {
  font-size: var(--text-body);
  font-weight: 600;
  color: var(--md-sys-color-on-surface);
}

.form-input,
.form-select {
  min-height: 42px;
  padding: 8px 12px;
  border: 1px solid var(--md-sys-color-outline);
  border-radius: 10px;
  font-size: var(--text-input);
  outline: none;
  background-color: var(--md-sys-color-surface-container-low);
  color: var(--md-sys-color-on-surface);
  transition: border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.form-input:hover,
.form-select:hover {
  border-color: var(--md-sys-color-on-surface);
}

.form-input:focus,
.form-select:focus {
  border-color: var(--md-sys-color-primary);
}

.checkbox-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 2px;
}

.checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-body);
  color: var(--md-sys-color-on-surface);
  cursor: pointer;
}

.checkbox-label input[type="checkbox"] {
  accent-color: var(--md-sys-color-primary);
}

.image-picker-box {
  width: 100%;
  height: 92px;
  border: 1.5px dashed var(--md-sys-color-outline-variant);
  border-radius: 10px;
  display: flex;
  justify-content: center;
  align-items: center;
  cursor: pointer;
  background-color: var(--md-sys-color-surface-container-low);
  transition: border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.image-picker-box:hover {
  border-color: var(--md-sys-color-primary);
}

.picker-placeholder {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-sm);
  color: var(--md-sys-color-on-surface-variant);
}

.picker-placeholder .ui-icon {
  width: 18px;
  height: 18px;
}

.hidden-file-input {
  display: none;
}

.image-actions {
  margin-top: 4px;
}

.btn-clear-bg {
  background: none;
  border: none;
  color: var(--md-sys-color-error);
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  text-decoration: underline;
  padding: 0;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
  padding-top: 14px;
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
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
