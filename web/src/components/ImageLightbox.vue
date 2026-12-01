<template>
  <Teleport to="body">
    <Transition name="lightbox-fade">
      <div
        v-if="open && currentImage"
        ref="dialogRef"
        class="lightbox-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Image preview"
        tabindex="-1"
        @click="handleBackdropClick"
      >
        <!-- Top Toolbar -->
        <div class="lightbox-header" @click.stop>
          <div class="lightbox-counter" v-if="images.length > 1">
            {{ currentIndex + 1 }} / {{ images.length }}
          </div>
          <div class="lightbox-title" :title="currentImage.title || currentImage.alt">
            {{ currentImage.title || currentImage.alt || '' }}
          </div>
          <div class="lightbox-actions">
            <a
              :href="currentImage.src"
              target="_blank"
              rel="noopener noreferrer"
              class="lightbox-btn"
              title="Open original image in new tab"
              aria-label="Open original image in new tab"
            >
              <UiIcon name="external" />
            </a>
            <button
              ref="closeBtnRef"
              type="button"
              class="lightbox-btn close-btn"
              title="Close preview (Esc)"
              aria-label="Close image preview"
              @click="close"
            >
              <UiIcon name="close" />
            </button>
          </div>
        </div>

        <!-- Main Image Container -->
        <div class="lightbox-stage">
          <button
            v-if="images.length > 1"
            type="button"
            class="nav-btn prev-btn"
            title="Previous image (Left arrow)"
            aria-label="Previous image"
            @click.stop="prev"
          >
            <UiIcon name="chevronLeft" />
          </button>

          <div class="image-wrapper" @click.stop>
            <img
              :key="currentImage.src"
              :src="currentImage.src"
              :alt="currentImage.alt || 'Note image'"
              class="lightbox-img"
              loading="eager"
            />
          </div>

          <button
            v-if="images.length > 1"
            type="button"
            class="nav-btn next-btn"
            title="Next image (Right arrow)"
            aria-label="Next image"
            @click.stop="next"
          >
            <UiIcon name="chevronRight" />
          </button>
        </div>

        <!-- Bottom Caption -->
        <div v-if="currentImage.alt" class="lightbox-footer" @click.stop>
          <span class="lightbox-caption">{{ currentImage.alt }}</span>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, watch, onUnmounted, nextTick } from 'vue';
import UiIcon from './UiIcon.vue';

export interface LightboxImage {
  src: string;
  alt?: string;
  title?: string;
}

const props = withDefaults(
  defineProps<{
    open: boolean;
    images: LightboxImage[];
    initialIndex?: number;
  }>(),
  {
    initialIndex: 0,
  }
);

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const dialogRef = ref<HTMLElement | null>(null);
const closeBtnRef = ref<HTMLButtonElement | null>(null);
const currentIndex = ref(props.initialIndex);
let originalOverflow = '';
let previousActiveElement: HTMLElement | null = null;

watch(
  () => props.open,
  (isOpen) => {
    if (typeof document === 'undefined') return;
    if (isOpen) {
      previousActiveElement = document.activeElement as HTMLElement | null;
      originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeydown);
      nextTick(() => {
        closeBtnRef.value?.focus();
      });
    } else {
      document.body.style.overflow = originalOverflow;
      window.removeEventListener('keydown', handleKeydown);
      previousActiveElement?.focus();
    }
  },
  { immediate: true }
);

watch(
  () => [props.open, props.initialIndex, props.images.length],
  ([isOpen, newIndex]) => {
    if (isOpen) {
      const idx = typeof newIndex === 'number' ? newIndex : 0;
      currentIndex.value = Math.max(0, Math.min(idx, props.images.length - 1));
    }
  },
  { immediate: true }
);

const currentImage = computed(() => {
  if (!props.images || props.images.length === 0) return null;
  return props.images[currentIndex.value] || props.images[0];
});

function prev() {
  if (props.images.length <= 1) return;
  currentIndex.value = (currentIndex.value - 1 + props.images.length) % props.images.length;
}

function next() {
  if (props.images.length <= 1) return;
  currentIndex.value = (currentIndex.value + 1) % props.images.length;
}

function close() {
  emit('close');
}

function handleBackdropClick(event: MouseEvent) {
  if (event.target === event.currentTarget) {
    close();
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (!props.open) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    close();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    prev();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    next();
  } else if (event.key === 'Tab' && dialogRef.value) {
    const focusableEls = dialogRef.value.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    if (focusableEls.length === 0) return;
    const firstEl = focusableEls[0];
    const lastEl = focusableEls[focusableEls.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === firstEl) {
        event.preventDefault();
        lastEl.focus();
      }
    } else {
      if (document.activeElement === lastEl) {
        event.preventDefault();
        firstEl.focus();
      }
    }
  }
}

onUnmounted(() => {
  if (typeof document !== 'undefined' && props.open) {
    document.body.style.overflow = originalOverflow;
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown);
  }
});
</script>

<style scoped>
.lightbox-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  background-color: rgba(8, 10, 15, 0.92);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  user-select: none;
}

.lightbox-header {
  height: 60px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24px;
  color: #f3f6fc;
  z-index: 10;
}

.lightbox-counter {
  font-size: var(--text-sm);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
  min-width: 56px;
}

.lightbox-title {
  flex: 1;
  text-align: center;
  font-size: var(--text-body);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 0 16px;
  opacity: 0.9;
}

.lightbox-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.lightbox-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.08);
  color: #f3f6fc;
  cursor: pointer;
  text-decoration: none;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.lightbox-btn .ui-icon {
  width: 18px;
  height: 18px;
}

.lightbox-btn:hover {
  background: rgba(255, 255, 255, 0.18);
}

.lightbox-stage {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
  position: relative;
  overflow: hidden;
}

.image-wrapper {
  flex: 1;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px;
}

.lightbox-img {
  max-width: 90vw;
  max-height: calc(100vh - 136px);
  object-fit: contain;
  border-radius: 10px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.55);
  transition: opacity var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing),
              transform var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

.nav-btn {
  width: 44px;
  height: 44px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.08);
  color: #f3f6fc;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 10;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
  flex-shrink: 0;
}

.nav-btn .ui-icon {
  width: 22px;
  height: 22px;
}

.nav-btn:hover {
  background: rgba(255, 255, 255, 0.2);
}

.lightbox-footer {
  min-height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px 24px;
  color: rgba(243, 246, 252, 0.85);
  font-size: var(--text-sm);
  text-align: center;
}

.lightbox-caption {
  max-width: 80%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lightbox-fade-enter-active,
.lightbox-fade-leave-active {
  transition: opacity var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

.lightbox-fade-enter-from,
.lightbox-fade-leave-to {
  opacity: 0;
}

@media (max-width: 640px) {
  .nav-btn {
    width: 38px;
    height: 38px;
  }

  .lightbox-header {
    padding: 0 12px;
  }
}
</style>
