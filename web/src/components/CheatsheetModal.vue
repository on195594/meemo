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
    aria-labelledby="cheatsheet-title"
  >
    <div class="modal-card">
      <header class="modal-header">
        <h2 id="cheatsheet-title" class="modal-title">Markdown & Shortcuts Cheatsheet</h2>
        <button type="button" class="close-btn" @click="handleClose" aria-label="Close modal">
          <UiIcon name="close" />
        </button>
      </header>

      <div class="modal-body">
        <section class="cheatsheet-section">
          <h3>Keyboard Shortcuts</h3>
          <table class="cheat-table">
            <tbody>
              <tr>
                <td><kbd>Ctrl</kbd> + <kbd>Enter</kbd> / <kbd>Cmd</kbd> + <kbd>Enter</kbd></td>
                <td>Save the new note, or save the open note without closing it</td>
              </tr>
              <tr>
                <td><kbd>Ctrl</kbd> + <kbd>S</kbd> / <kbd>Cmd</kbd> + <kbd>S</kbd></td>
                <td>Save the open note without closing it</td>
              </tr>
              <tr>
                <td><kbd>Esc</kbd></td>
                <td>Save and close the composer or note (empty drafts are discarded)</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="cheatsheet-section">
          <h3>Markdown Syntax</h3>
          <table class="cheat-table">
            <thead>
              <tr>
                <th>Element</th>
                <th>Markdown Syntax</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Headings</td>
                <td><code># Heading 1</code>, <code>## Heading 2</code></td>
              </tr>
              <tr>
                <td>Emphasis</td>
                <td><code>**bold**</code>, <code>*italic*</code>, <code>~~strike~~</code></td>
              </tr>
              <tr>
                <td>Tags</td>
                <td><code>#project</code>, <code>#meeting</code> (auto-linked)</td>
              </tr>
              <tr>
                <td>WikiLinks (Internal Links)</td>
                <td><code>[[Note Title]]</code>, <code>[[Target|Custom Label]]</code></td>
              </tr>
              <tr>
                <td>Lists</td>
                <td><code>- Item</code>, <code>1. Numbered</code>, <code>- [ ] Task</code></td>
              </tr>
              <tr>
                <td>Code</td>
                <td><code>`inline code`</code>, <code>```code block```</code></td>
              </tr>
              <tr>
                <td>Links & Images</td>
                <td><code>[link](url)</code>, <code>![alt](image-url)</code></td>
              </tr>
              <tr>
                <td>Blockquote</td>
                <td><code>> Quoted text</code></td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <footer class="modal-footer">
        <button type="button" class="btn-modal secondary" @click="handleClose">
          Close
        </button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import UiIcon from './UiIcon.vue';
import { useModalLayer } from '../composables/useModalLayer';

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
}>();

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

function handleClose() {
  emit('update:modelValue', false);
}
</script>

<style scoped>
.modal-card {
  max-width: 560px;
  max-height: 85vh;
}

.modal-body {
  padding: 18px 22px 22px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.cheatsheet-section h3 {
  font-size: var(--text-body);
  color: var(--md-sys-color-primary);
  margin: 0 0 10px;
  font-weight: 600;
}

.cheat-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-body);
}

.cheat-table th,
.cheat-table td {
  padding: 9px 10px;
  border-bottom: 1px solid var(--md-sys-color-outline-variant);
  text-align: left;
  vertical-align: top;
}

.cheat-table tr:last-child td {
  border-bottom: none;
}

.cheat-table th {
  color: var(--md-sys-color-on-surface);
  font-weight: 600;
}

.cheat-table td {
  color: var(--md-sys-color-on-surface-variant);
}

.cheat-table td:first-child {
  color: var(--md-sys-color-on-surface);
  white-space: nowrap;
}

.cheat-table code {
  background: var(--md-sys-color-surface-container-low);
  color: var(--md-sys-color-on-surface);
  border: 1px solid var(--md-sys-color-outline-variant);
  padding: 2px 6px;
  border-radius: 5px;
  font-family: var(--md-sys-typescale-font-mono);
  font-size: var(--text-sm);
}

kbd {
  background: var(--md-sys-color-surface-container-low);
  color: var(--md-sys-color-on-surface);
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 6px;
  padding: 2px 6px;
  font-size: var(--text-sm);
  font-family: var(--md-sys-typescale-font);
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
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
  background-color: transparent;
  color: var(--md-sys-color-on-surface);
  border: 1px solid var(--md-sys-color-outline-variant);
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.btn-modal:hover {
  background-color: var(--md-sys-state-hover);
}
</style>
