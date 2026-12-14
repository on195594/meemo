<template>
  <div class="single-note-view">
    <div v-if="loading" class="status-indicator">
      {{ mode === 'private' ? 'Loading note...' : 'Loading shared note...' }}
    </div>
    <div v-else-if="error" class="error-banner" role="alert">{{ error }}</div>

    <main v-else-if="thing" class="single-note-content">
      <router-link v-if="mode === 'private'" to="/" class="back-link">← Back to notes</router-link>
      <NoteCard
        :thing="thing"
        :can-edit="false"
        @wikilink-click="handleWikilinkClick"
        @image-click="handleImageClick"
      />
    </main>

    <ImageLightbox
      :open="isLightboxOpen"
      :images="lightboxImages"
      :initial-index="lightboxIndex"
      @close="isLightboxOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type Thing } from '../api/client';
import NoteCard from '../components/NoteCard.vue';
import ImageLightbox, { type LightboxImage } from '../components/ImageLightbox.vue';

const props = defineProps<{ mode?: 'shared' | 'private' }>();

const route = useRoute();
const router = useRouter();
const mode = computed<'shared' | 'private'>(() =>
  props.mode || (route.name === 'private-note' ? 'private' : 'shared')
);

const isLightboxOpen = ref(false);
const lightboxImages = ref<LightboxImage[]>([]);
const lightboxIndex = ref(0);

function handleWikilinkClick(target: string) {
  router.push({ path: '/', query: { q: target } });
}

function handleImageClick(images: LightboxImage[], index: number) {
  lightboxImages.value = images;
  lightboxIndex.value = index;
  isLightboxOpen.value = true;
}

const thing = ref<Thing | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let loadSeq = 0;

async function loadThing(id: string, noteMode: 'shared' | 'private'): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = null;
  thing.value = null;
  try {
    const res = noteMode === 'private'
      ? await api.things.get(id)
      : await api.public.getThing('shared', id);
    if (seq !== loadSeq) return;
    thing.value = res.thing;
  } catch (err: any) {
    if (seq !== loadSeq) return;
    error.value = err.message || 'Note is private or does not exist';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => [String(route.params.thingId), mode.value] as const, ([id, noteMode]) => {
  void loadThing(id, noteMode);
}, { immediate: true });
</script>

<style scoped>
.single-note-view {
  max-width: 700px;
  margin: 28px auto;
  padding: 24px 20px;
}
.status-indicator {
  text-align: center;
  color: var(--md-sys-color-on-surface-variant);
  font-size: var(--text-body);
  margin-top: 32px;
}
.error-banner {
  background: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
  padding: 12px 16px;
  border-radius: 10px;
  font-size: var(--text-sm);
}
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  margin-bottom: 16px;
  padding: 4px 12px;
  border-radius: 10px;
  color: var(--md-sys-color-primary);
  font-size: var(--text-body);
  font-weight: 500;
  text-decoration: none;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}
.back-link:hover {
  background: color-mix(in srgb, var(--md-sys-color-primary) 8%, transparent);
}
</style>
