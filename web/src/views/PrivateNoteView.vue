<template>
  <div class="private-note-view">
    <div v-if="loading" class="status-indicator">Loading note...</div>
    <div v-else-if="error" class="error-banner" role="alert">{{ error }}</div>

    <main v-else-if="thing" class="private-note-content">
      <router-link to="/" class="back-link">← Back to notes</router-link>
      <NoteCard
        :thing="thing"
        :can-edit="false"
        @wikilink-click="handleWikilinkClick"
      />
    </main>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type Thing } from '../api/client';
import NoteCard from '../components/NoteCard.vue';

const route = useRoute();
const router = useRouter();
const thing = ref<Thing | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);

function handleWikilinkClick(target: string) {
  router.push({ path: '/', query: { q: target } });
}

async function loadThing(id: string): Promise<void> {
  loading.value = true;
  error.value = null;
  thing.value = null;
  try {
    const res = await api.things.get(id);
    thing.value = res.thing;
  } catch (err: any) {
    error.value = err.message || 'Note is private or does not exist';
  } finally {
    loading.value = false;
  }
}

watch(() => String(route.params.thingId), loadThing, { immediate: true });
</script>

<style scoped>
.private-note-view {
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
