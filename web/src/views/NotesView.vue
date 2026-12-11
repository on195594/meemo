<template>
  <div class="notes-view" :class="{ 'is-wide': settings.wide, 'is-selecting': isSelectionMode, 'is-guest': !isAuthenticated }">
    <!-- Unauthenticated View States -->
    <template v-if="!isAuthenticated">
      <div v-if="authLoading" class="loading-state">
        <span class="spinner"></span>
        <p>Loading Meemo...</p>
      </div>

      <!-- Guest Welcome / Sign In Prompt -->
      <section
        v-else
        class="auth-hero"
        :class="isFirstUser ? 'first-user-hero' : 'login-hero'"
        :aria-labelledby="isFirstUser ? 'welcome-heading' : 'signin-heading'"
      >
        <div class="hero-copy">
          <template v-if="isFirstUser">
            <h1 id="welcome-heading">Welcome to Meemo</h1>
            <p>Create your administrator account to capture markdown notes, checklists, and files in a calm workspace.</p>
            <button type="button" class="hero-btn primary" @click="triggerAuthModal('register')">
              Create Administrator Account
            </button>
          </template>
          <template v-else>
            <h1 id="signin-heading">Quiet space for your notes</h1>
            <p>Sign in to open your markdown notes, checklists, attachments, and personal stream.</p>
            <button type="button" class="hero-btn primary" @click="triggerAuthModal('login')">
              Log In
            </button>
          </template>
        </div>
        <div class="hero-stage" aria-hidden="true">
          <div class="stage-sheet sheet-left">
            <div class="sheet-title-bar"></div>
            <div class="sheet-line w-85"></div>
            <div class="sheet-line w-60"></div>
            <div class="sheet-checks">
              <span class="sheet-check checked"></span><span class="sheet-line w-70"></span>
              <span class="sheet-check"></span><span class="sheet-line w-55"></span>
            </div>
          </div>
          <div class="stage-sheet sheet-center">
            <div class="sheet-title-bar wide"></div>
            <div class="sheet-line w-90"></div>
            <div class="sheet-line w-75"></div>
            <div class="sheet-line w-45"></div>
            <div class="sheet-divider"></div>
            <div class="sheet-line w-65"></div>
          </div>
          <div class="stage-sheet sheet-right">
            <div class="sheet-title-bar"></div>
            <div class="sheet-line w-80"></div>
            <div class="sheet-line w-50"></div>
          </div>
        </div>
      </section>
    </template>

    <!-- Authenticated Notes Workspace -->
    <template v-else>
      <!-- Search Results Banner -->
      <div v-if="searchQuery" class="active-filter-bar">
        <span class="filter-label">Results for “{{ searchQuery }}”</span>
        <button type="button" class="clear-all-link" @click="handleQueryRemove">Clear search</button>
      </div>

      <!-- Error Notice -->
      <div v-if="error" class="error-banner" role="alert">
        {{ error }}
      </div>

      <!-- Main Cards Stream -->
      <main ref="streamRef" class="stream-column">
        <h1 class="workspace-title" :class="{ 'is-named-view': viewTitle !== 'Notes' }">{{ viewTitle }}</h1>
        <!-- Note Composer (visible in active notes view) -->
        <!-- v-show keeps an unsaved draft alive while browsing Archive/Trash -->
        <NoteComposer
          v-show="!isArchived && !isDeleted"
          :active="!isArchived && !isDeleted"
          :on-save="createNote"
          :draft-scope="user?.id"
        />

        <!-- Top Search/Filter Loading Bar when updating existing notes -->
        <div v-if="isLoading && things.length > 0" class="search-progress-bar" role="progressbar" aria-label="Updating notes">
          <div class="progress-indicator"></div>
        </div>

        <div v-if="isLoading && things.length === 0" class="loading-state">
          <span class="spinner"></span>
          <p>Loading notes...</p>
        </div>

        <!-- Notes Card List -->
        <div v-else-if="things.length > 0" class="notes-card-list" :class="{ 'is-refreshing': isLoading }" :style="{ '--grid-width': gridWidth }">
          <!-- Pinned Section -->
          <section v-if="pinnedThings.length > 0" class="notes-section" aria-labelledby="pinned-heading">
            <h2 id="pinned-heading" class="section-label">Pinned</h2>
            <div
              class="m3-notes-masonry"
              :class="{ 'is-list': useListLayout, 'is-compact': isCompact }"
              :style="!useListLayout ? { height: `${pinnedLayout.height}px` } : undefined"
            >
              <NoteCard
                v-for="entry in pinnedLayout.placements"
                :key="entry.item._id"
                :thing="entry.item"
                :data-column="entry.column"
                :style="cardPlacementStyle(entry)"
                :can-edit="!isDeleted"
                :selectable="isSelectionMode"
                :selected="selectedIds.has(entry.item._id)"
                :highlight-query="activeFilter || ''"
                :on-save-edit="updateNote"
                :on-duplicate="handleDuplicateNote"
                :duplicating="copyingIds.has(entry.item._id)"
                :on-restore="isDeleted ? handleRestoreNote : undefined"
                @open-detail="openNoteModal"
                @delete="handleDeleteNote"
                @toggle-sticky="handleToggleSticky"
                @toggle-public="handleTogglePublic"
                @toggle-archive="handleToggleArchive"
                @toggle-select="handleToggleSelect"
                @image-click="handleImageClick"
                @tag-click="handleTagClick"
                @wikilink-click="handleWikilinkClick"
              />
            </div>
          </section>

          <!-- Others Section -->
          <section v-if="otherThings.length > 0" class="notes-section" :aria-labelledby="pinnedThings.length > 0 ? 'others-heading' : undefined">
            <h2 v-if="pinnedThings.length > 0" id="others-heading" class="section-label">Others</h2>
            <div
              class="m3-notes-masonry"
              :class="{ 'is-list': useListLayout, 'is-compact': isCompact }"
              :style="!useListLayout ? { height: `${otherLayout.height}px` } : undefined"
            >
              <NoteCard
                v-for="entry in otherLayout.placements"
                :key="entry.item._id"
                :thing="entry.item"
                :data-column="entry.column"
                :style="cardPlacementStyle(entry)"
                :can-edit="!isDeleted"
                :selectable="isSelectionMode"
                :selected="selectedIds.has(entry.item._id)"
                :highlight-query="activeFilter || ''"
                :on-save-edit="updateNote"
                :on-duplicate="handleDuplicateNote"
                :duplicating="copyingIds.has(entry.item._id)"
                :on-restore="isDeleted ? handleRestoreNote : undefined"
                @open-detail="openNoteModal"
                @delete="handleDeleteNote"
                @toggle-sticky="handleToggleSticky"
                @toggle-public="handleTogglePublic"
                @toggle-archive="handleToggleArchive"
                @toggle-select="handleToggleSelect"
                @image-click="handleImageClick"
                @tag-click="handleTagClick"
                @wikilink-click="handleWikilinkClick"
              />
            </div>
          </section>

          <!-- Infinite Scroll / Load More Footer -->
          <div ref="loadMoreTrigger" class="load-more-section">
            <button
              v-if="hasMore"
              type="button"
              class="load-more-btn"
              :disabled="isLoadingMore"
              @click="fetchMore"
            >
              <span v-if="isLoadingMore">Loading more notes...</span>
              <span v-else>Load more notes</span>
            </button>
          </div>
        </div>

        <!-- Empty Results State -->
        <div v-else class="empty-state">
          <div class="empty-icon"><UiIcon :name="isDeleted ? 'trash' : (isArchived ? 'archive' : (selectedTag ? 'label' : (activeFilter ? 'search' : 'bulb')))" /></div>
          <h2 v-if="activeFilter && !selectedTag">No matching results</h2>
          <h2 v-else-if="isDeleted">No notes in Trash</h2>
          <h2 v-else-if="isArchived">Your archived notes appear here</h2>
          <h2 v-else-if="selectedTag">No notes with this label yet</h2>
          <h2 v-else>Notes you add appear here</h2>
        </div>
      </main>

      <!-- Floating Batch Action Bar -->
      <NotesBatchBar
        ref="batchBarRef"
        :count="selectedIds.size"
        :total="things.length"
        :is-batch-mutating="isBatchMutating"
        :is-archived="isArchived"
        @clear="handleClearSelection"
        @select-all="handleSelectAll"
        @pin="handleBatchPin"
        @archive="handleBatchArchive"
        @delete="handleBatchDelete"
        @color="handleBatchColor"
      />

      <!-- Fullscreen Image Lightbox -->
      <ImageLightbox
        v-if="hasOpenedLightbox"
        :open="isLightboxOpen"
        :images="lightboxImages"
        :initial-index="lightboxIndex"
        @close="isLightboxOpen = false"
      />

      <!-- Google Keep Style Note Detail Modal -->
      <NoteDetailModal
        v-if="hasOpenedNoteModal"
        :open="isNoteModalOpen"
        :thing="activeModalNote"
        :can-edit="!isDeleted"
        :busy="isModalMutating || copyingIds.has(activeModalNoteId || '')"
        :duplicating="copyingIds.has(activeModalNoteId || '')"
        :on-duplicate="handleDuplicateNote"
        :on-save-edit="saveModalNote"
        :draft-scope="user?.id"
        @close="closeNoteModal"
        @delete="handleModalDelete"
        @toggle-sticky="handleToggleSticky"
        @toggle-public="handleTogglePublic"
        @toggle-archive="handleModalArchive"
        @image-click="handleImageClick"
        @tag-click="handleTagClick"
        @wikilink-click="handleWikilinkClick"
      />

      <!-- Keep-style snackbar with optional Undo -->
      <Transition name="snackbar">
        <div v-if="snackbar" class="snackbar" role="status" aria-live="polite">
          <span class="snackbar-text">{{ snackbar.message }}</span>
          <button v-if="snackbar.undo" type="button" class="snackbar-action" @click="runUndo">Undo</button>
          <button type="button" class="snackbar-close" aria-label="Dismiss" @click="dismissSnackbar">
            <UiIcon name="close" />
          </button>
        </div>
      </Transition>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, watch, nextTick, onMounted, onUnmounted, inject, defineAsyncComponent, type Ref, type CSSProperties } from 'vue';
import UiIcon from '../components/UiIcon.vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuth, hasSessionHint } from '../composables/useAuth';
import { useNotes, getNotesGeneration } from '../composables/useNotes';
import { useSettings } from '../composables/useSettings';
import type { Thing, NoteColor } from '../api/client';
import NotesBatchBar from '../components/NotesBatchBar.vue';
import NoteComposer from '../components/NoteComposer.vue';
import NoteCard from '../components/NoteCard.vue';
import type { LightboxImage } from '../components/ImageLightbox.vue';
import { layoutMasonry, columnCountFor, estimateItemHeight, type MasonryPlacement } from '../utils/masonry';

const loadNoteDetailModal = () => import('../components/NoteDetailModal.vue');
const NoteDetailModal = defineAsyncComponent(loadNoteDetailModal);
const ImageLightbox = defineAsyncComponent(() => import('../components/ImageLightbox.vue'));

const { isAuthenticated, isLoading: authLoading, isFirstUser, user } = useAuth();
const { settings } = useSettings();
const route = useRoute();
const router = useRouter();
const openAuthModal = inject<((tab?: 'login' | 'register') => void) | undefined>('openAuthModal', undefined);

const {
  things,
  isLoading,
  isLoadingMore,
  hasMore,
  error,
  searchQuery,
  selectedTag,
  activeFilter,
  isArchived,
  isDeleted,
  fetchNotes,
  fetchMore,
  setFilters,
  createNote,
  duplicateNote,
  updateNote,
  deleteNote,
  batchUpdateNotes,
  batchDeleteNotes,
  restoreNote,
  toggleSticky,
  togglePublic,
  toggleArchive,
  undoArchive,
  undoDelete,
} = useNotes();

const viewMode = inject<Ref<'grid' | 'list'>>('viewMode', ref('grid'));
const viewTitle = computed(() => {
  if (isDeleted.value) return 'Trash';
  if (isArchived.value) return 'Archive';
  if (selectedTag.value) return selectedTag.value;
  return 'Notes';
});

const useListLayout = computed(() => viewMode.value === 'list' || typeof ResizeObserver === 'undefined');
const gridWidth = computed(() => {
  if (useListLayout.value) return settings.value.wide ? '760px' : '640px';
  if (isCompact.value) return '100%';
  return `${columnCount.value * 268 + (columnCount.value - 1) * 20}px`;
});

// Column count follows the stream width; desktop uses 268px sheets (160px on phones).
const streamRef = ref<HTMLElement | null>(null);
const streamWidth = ref(0);
let resizeObserver: ResizeObserver | null = null;
// Compact mode follows the stream width (not the viewport) so an expanded sidebar can't overflow fixed columns.
const isCompact = computed(() => streamWidth.value > 0 && streamWidth.value < 600);
const columnCount = computed(() => {
  if (useListLayout.value) return 1;
  return columnCountFor(streamWidth.value, isCompact.value ? 160 : 268, isCompact.value ? 10 : 20);
});

const categorizedThings = computed(() => {
  const pinned: Thing[] = [];
  const other: Thing[] = [];
  const list = things.value;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item.sticky) pinned.push(item);
    else other.push(item);
  }
  return { pinned, other };
});
const pinnedThings = computed(() => categorizedThings.value.pinned);
const otherThings = computed(() => categorizedThings.value.other);
const measuredHeights = shallowRef<Record<string, number>>({});
const masonryGap = computed(() => (isCompact.value ? 10 : 20));
function cardHeight(item: Thing): number {
  return measuredHeights.value[item._id] || estimateItemHeight(item);
}
const pinnedLayout = computed(() => layoutMasonry(pinnedThings.value, columnCount.value, masonryGap.value, cardHeight));
const otherLayout = computed(() => layoutMasonry(otherThings.value, columnCount.value, masonryGap.value, cardHeight));

function cardPlacementStyle(entry: MasonryPlacement<Thing>): CSSProperties | undefined {
  if (useListLayout.value) return undefined;
  if (isCompact.value) {
    const n = columnCount.value;
    const widthExpr = `calc((100% - ${(n - 1) * 10}px) / ${n})`;
    return {
      position: 'absolute',
      top: `${entry.top}px`,
      width: widthExpr,
      left: `calc(${entry.column} * (${widthExpr} + 10px))`,
    };
  }
  return {
    position: 'absolute',
    top: `${entry.top}px`,
    left: `${entry.column * 288}px`,
    width: '268px',
  };
}

const loadMoreTrigger = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

type Snackbar = { message: string; undo?: () => Promise<unknown> };
const snackbar = ref<Snackbar | null>(null);
let snackbarTimer: number | null = null;

function showToast(message: string, undo?: () => Promise<unknown>) {
  snackbar.value = { message, undo };
  if (snackbarTimer) clearTimeout(snackbarTimer);
  snackbarTimer = window.setTimeout(dismissSnackbar, undo ? 6000 : 3000);
}

function dismissSnackbar() {
  if (snackbarTimer) clearTimeout(snackbarTimer);
  snackbarTimer = null;
  snackbar.value = null;
}

async function runUndo() {
  const undo = snackbar.value?.undo;
  dismissSnackbar();
  if (!undo) return;
  const failed = await undo();
  if (failed) showToast(String(failed));
}

// Each undo returns an error message, or nothing on success.
async function undoMany(notes: Thing[], reverse: (t: Thing) => Promise<{ success: boolean; error?: string }>) {
  const results = await Promise.all(notes.map(reverse));
  const failure = results.find((r) => !r.success);
  return failure ? (failure.error || "Couldn't undo. Check Archive or Trash.") : undefined;
}


function triggerAuthModal(tab: 'login' | 'register') {
  if (openAuthModal) {
    openAuthModal(tab);
  }
}

async function handleToggleSticky(thing: Thing) {
  const result = await toggleSticky(thing);
  if (!result.success && result.error) showToast(result.error);
}

async function handleTogglePublic(thing: Thing) {
  const result = await togglePublic(thing);
  if (result.success) {
    showToast(thing.public ? 'Note is now private' : 'Note is now public');
  }
}

async function handleToggleArchive(thing: Thing) {
  const result = await toggleArchive(thing);
  if (result.success && result.thing) {
    const changed = result.thing;
    showToast(thing.archived ? 'Note unarchived' : 'Note archived', () => undoMany([changed], undoArchive));
  } else if (result.error) {
    showToast(result.error);
  }
  return result.success;
}

async function handleModalArchive(thing: Thing) {
  if (isModalMutating.value) return;
  isModalMutating.value = true;
  try {
    if (await handleToggleArchive(thing)) closeNoteModal();
  } finally {
    isModalMutating.value = false;
  }
}

async function handleDeleteNote(thing: Thing): Promise<boolean> {
  const result = await deleteNote(thing._id, thing);
  if (result.success) {
    const deleted = result.thing || thing;
    showToast('Note moved to Trash', () => undoMany([deleted], undoDelete));
  } else if (result.error) {
    showToast(result.error);
  }
  return result.success;
}

// Close only after the delete lands, so a failed delete keeps the open draft.
async function handleModalDelete(thing: Thing) {
  if (isModalMutating.value) return;
  isModalMutating.value = true;
  try {
    if (await handleDeleteNote(thing)) closeNoteModal();
  } finally {
    isModalMutating.value = false;
  }
}

const copyingIds = ref(new Set<string>());
async function handleDuplicateNote(thing: Thing) {
  if (copyingIds.value.has(thing._id)) return { success: false, error: 'A copy is already being created' };
  copyingIds.value.add(thing._id);
  showToast('Creating copy…');
  try {
    const result = await duplicateNote(thing);
    showToast(result.success ? 'Copy created in Notes' : result.error || 'Could not create copy. Try again.');
    return result;
  } finally {
    copyingIds.value.delete(thing._id);
  }
}

async function handleRestoreNote(thing: Thing) {
  const result = await restoreNote(thing._id);
  if (result.success) showToast('Note restored');
  else if (result.error) showToast(result.error);
}

const isModalMutating = ref(false);
const hasOpenedNoteModal = ref(false);
const isNoteModalOpen = ref(false);
const activeModalNoteId = ref<string | null>(null);
const fallbackModalNote = ref<Thing | null>(null);

const activeModalNote = computed<Thing | null>(() => {
  if (!activeModalNoteId.value) return null;
  return things.value.find((t) => t._id === activeModalNoteId.value) || fallbackModalNote.value;
});

async function saveModalNote(id: string, updates: Partial<Thing>, snapshot?: Thing) {
  const result = await updateNote(id, updates, snapshot || activeModalNote.value || undefined);
  if (result.success && result.thing) fallbackModalNote.value = result.thing;
  return result;
}

function openNoteModal(thing: Thing) {
  if (isSelectionMode.value) {
    handleToggleSelect(thing);
    return;
  }
  hasOpenedNoteModal.value = true;
  activeModalNoteId.value = thing._id;
  fallbackModalNote.value = thing;
  isNoteModalOpen.value = true;
}

function closeNoteModal() {
  isNoteModalOpen.value = false;
  activeModalNoteId.value = null;
  fallbackModalNote.value = null;
}

function handleQueryRemove() {
  const query = { ...route.query };
  delete query.q;
  router.replace({ query });
}

function handleTagClick(tag: string) {
  router.replace({ query: { ...route.query, q: undefined, tag } });
}

function handleWikilinkClick(target: string) {
  router.push({ query: { ...route.query, tag: undefined, q: target } });
}

let lastSyncedFilterKey = '';

function syncRouteFilters() {
  const q = typeof route.query.q === 'string' ? route.query.q : '';
  const tag = typeof route.query.tag === 'string' ? route.query.tag : null;
  const archived = route.query.archived === '1' || route.query.archived === 'true';
  const deleted = route.query.deleted === '1' || route.query.deleted === 'true';
  const filterKey = JSON.stringify([getNotesGeneration(), q, tag, archived, deleted]);
  if (filterKey === lastSyncedFilterKey) return;
  lastSyncedFilterKey = filterKey;
  setFilters({ search: q, tag, archived, deleted });
}

function setupIntersectionObserver() {
  if (observer) {
    observer.disconnect();
    observer = null;
  }

  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver((entries) => {
      const target = loadMoreTrigger.value;
      const hit = entries.some((entry) => (!entry.target || entry.target === target) && entry.isIntersecting);
      if (hit && hasMore.value && !isLoading.value && !isLoadingMore.value) {
        fetchMore();
      }
    }, { rootMargin: '200px' });

    if (loadMoreTrigger.value) {
      observer.observe(loadMoreTrigger.value);
    }
  }
}

// Fullscreen Image Lightbox
const hasOpenedLightbox = ref(false);
const isLightboxOpen = ref(false);
const lightboxImages = ref<LightboxImage[]>([]);
const lightboxIndex = ref(0);

function handleImageClick(images: LightboxImage[], index: number) {
  hasOpenedLightbox.value = true;
  lightboxImages.value = images;
  lightboxIndex.value = index;
  isLightboxOpen.value = true;
}

// Batch Selection & Operations
const selectedIds = ref<Set<string>>(new Set());
const isSelectionMode = computed(() => selectedIds.value.size > 0);
const isBatchDeleting = ref(false);

const isBatchColorSaving = ref(false);
const isBatchUpdating = ref(false);
const isBatchMutating = computed(
  () => isBatchDeleting.value || isBatchColorSaving.value || isBatchUpdating.value
);
const batchBarRef = ref<InstanceType<typeof NotesBatchBar> | null>(null);

function handleToggleSelect(thing: Thing) {
  if (isBatchMutating.value) return;
  const next = new Set(selectedIds.value);
  if (next.has(thing._id)) {
    next.delete(thing._id);
  } else {
    next.add(thing._id);
  }
  selectedIds.value = next;
}

function handleSelectAll() {
  if (isBatchMutating.value) return;
  selectedIds.value = new Set(things.value.map((t) => t._id));
}

function handleClearSelection() {
  if (isBatchMutating.value) return;
  selectedIds.value = new Set();
  batchBarRef.value?.closeColorPicker(false);
}

async function handleBatchColor(color: NoteColor) {
  if (isBatchMutating.value || selectedIds.value.size === 0) return;
  isBatchColorSaving.value = true;
  try {
    const ids = Array.from(selectedIds.value);
    const res = await batchUpdateNotes(ids, { color });
    batchBarRef.value?.closeColorPicker(true);
    for (const id of res.successfulIds) {
      selectedIds.value.delete(id);
    }
    selectedIds.value = new Set(selectedIds.value);
    if (res.success) {
      showToast(`Updated color for ${res.updatedCount} note${res.updatedCount > 1 ? 's' : ''}`);
    } else {
      showToast(`Updated ${res.updatedCount} notes. ${res.failedIds.length} failed.`);
    }
  } finally {
    isBatchColorSaving.value = false;
  }
}

async function handleBatchPin() {
  if (isBatchMutating.value || selectedIds.value.size === 0) return;
  isBatchUpdating.value = true;
  try {
    const ids = Array.from(selectedIds.value);
    const selectedNotes = things.value.filter((t) => selectedIds.value.has(t._id));
    const shouldPin = selectedNotes.some((t) => !t.sticky);
    const res = await batchUpdateNotes(ids, { sticky: shouldPin });
    for (const id of res.successfulIds) {
      selectedIds.value.delete(id);
    }
    selectedIds.value = new Set(selectedIds.value);
    if (res.success) {
      showToast(`${shouldPin ? 'Pinned' : 'Unpinned'} ${res.updatedCount} note${res.updatedCount > 1 ? 's' : ''}`);
    } else {
      showToast(`${shouldPin ? 'Pinned' : 'Unpinned'} ${res.updatedCount} notes. ${res.failedIds.length} failed.`);
    }
  } finally {
    isBatchUpdating.value = false;
  }
}

async function handleBatchArchive() {
  if (isBatchMutating.value || selectedIds.value.size === 0) return;
  isBatchUpdating.value = true;
  try {
    const ids = Array.from(selectedIds.value);
    const shouldArchive = !isArchived.value;
    const res = await batchUpdateNotes(ids, { archived: shouldArchive });
    for (const id of res.successfulIds) {
      selectedIds.value.delete(id);
    }
    selectedIds.value = new Set(selectedIds.value);
    const changed = res.updatedThings;
    if (res.success) {
      showToast(`${shouldArchive ? 'Archived' : 'Unarchived'} ${res.updatedCount} note${res.updatedCount > 1 ? 's' : ''}`, () => undoMany(changed, undoArchive));
    } else {
      showToast(`${shouldArchive ? 'Archived' : 'Restored'} ${res.updatedCount} notes. ${res.failedIds.length} failed.`);
    }
  } finally {
    isBatchUpdating.value = false;
  }
}

async function handleBatchDelete() {
  if (isBatchMutating.value || selectedIds.value.size === 0) return;
  isBatchDeleting.value = true;
  try {
    const ids = Array.from(selectedIds.value);
    const res = await batchDeleteNotes(ids);
    for (const id of res.successfulIds) {
      selectedIds.value.delete(id);
    }
    selectedIds.value = new Set(selectedIds.value);
    const deleted = res.deletedThings;
    if (res.success) {
      showToast(`Moved ${res.deletedCount} note${res.deletedCount > 1 ? 's' : ''} to Trash`, () => undoMany(deleted, undoDelete));
    } else {
      showToast(`Moved ${res.deletedCount} notes to Trash. ${res.failedIds.length} failed.`);
    }
  } finally {
    isBatchDeleting.value = false;
  }
}

watch(things, (current) => {
  if (selectedIds.value.size === 0) return;
  const validIds = new Set(current.map((t) => t._id));
  const next = new Set([...selectedIds.value].filter((id) => validIds.has(id)));
  if (next.size !== selectedIds.value.size) {
    selectedIds.value = next;
  }
});

function handleGlobalKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (batchBarRef.value?.showColorPicker) {
      batchBarRef.value?.closeColorPicker(true);
    } else if (isSelectionMode.value && !isLightboxOpen.value) {
      handleClearSelection();
    }
  }
}

function resetViewUiState() {
  closeNoteModal();
  hasOpenedNoteModal.value = false;
  hasOpenedLightbox.value = false;
  isLightboxOpen.value = false;
  lightboxImages.value = [];
  lightboxIndex.value = 0;
  selectedIds.value = new Set();
  batchBarRef.value?.closeColorPicker(false);
  dismissSnackbar();
}

watch(() => user.value?.id, (nextUserId, prevUserId) => {
  if (prevUserId) resetViewUiState();
  if (nextUserId || hasSessionHint()) syncRouteFilters();
  else lastSyncedFilterKey = '';
}, { immediate: true });

watch(
  () => [route.query.q, route.query.tag, route.query.archived, route.query.deleted],
  () => {
    handleClearSelection();
    if (isAuthenticated.value || hasSessionHint()) syncRouteFilters();
  },
);

watch([hasMore, loadMoreTrigger], ([more, nextEl], [, prevEl]) => {
  if (prevEl && prevEl !== nextEl) observer?.unobserve(prevEl);
  if (nextEl && observer && more) observer.observe(nextEl);
});

let cardObserver: ResizeObserver | null = null;
const observedCards = new Set<Element>();

function disconnectCardObserver() {
  cardObserver?.disconnect();
  observedCards.clear();
}

function syncCardObserver() {
  if (useListLayout.value || !streamRef.value) {
    disconnectCardObserver();
    return;
  }
  if (!cardObserver) {
    cardObserver = new ResizeObserver((entries) => {
      let next: Record<string, number> | null = null;
      for (const entry of entries) {
        const el = entry.target as HTMLElement | undefined;
        if (!el) continue;
        const id = el.dataset.noteId;
        const blockSize = entry.borderBoxSize?.[0]?.blockSize;
        const h = blockSize && blockSize > 0 ? Math.round(blockSize) : el.offsetHeight;
        if (id && h > 0 && measuredHeights.value[id] !== h) {
          if (!next) next = { ...measuredHeights.value };
          next[id] = h;
        }
      }
      if (next) measuredHeights.value = next;
    });
  }
  const currentCards = new Set<Element>(streamRef.value.querySelectorAll('.note-card'));
  for (const el of observedCards) {
    if (!currentCards.has(el)) {
      if (typeof cardObserver.unobserve === 'function') cardObserver.unobserve(el);
      observedCards.delete(el);
    }
  }
  for (const el of currentCards) {
    if (!observedCards.has(el)) {
      cardObserver.observe(el);
      observedCards.add(el);
    }
  }
}

watch([things, viewMode], (current) => {
  const valid = new Set(current[0].map((t) => t._id));
  const prev = measuredHeights.value;
  let pruned: Record<string, number> | null = null;
  for (const id of Object.keys(prev)) {
    if (!valid.has(id)) {
      if (!pruned) pruned = { ...prev };
      delete pruned[id];
    }
  }
  if (pruned) measuredHeights.value = pruned;
  void nextTick(syncCardObserver);
});

function handleImportEvent() {
  fetchNotes(true);
  showToast('Notes refreshed after import');
}

watch(streamRef, (el) => {
  resizeObserver?.disconnect();
  if (!el || typeof ResizeObserver === 'undefined') {
    disconnectCardObserver();
    return;
  }
  if (el.clientWidth > 0) streamWidth.value = el.clientWidth;
  resizeObserver = new ResizeObserver(([entry]) => {
    streamWidth.value = entry.contentRect.width;
  });
  resizeObserver.observe(el);
  void nextTick(syncCardObserver);
});

let cancelIdlePrefetch: (() => void) | null = null;

function scheduleModalPrefetch() {
  if (hasOpenedNoteModal.value || cancelIdlePrefetch || typeof window === 'undefined') return;
  const run = () => {
    cancelIdlePrefetch = null;
    void loadNoteDetailModal().catch(() => {});
  };
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(run, { timeout: 2000 });
    cancelIdlePrefetch = () => window.cancelIdleCallback(id);
  } else {
    const id = window.setTimeout(run, 1500);
    cancelIdlePrefetch = () => clearTimeout(id);
  }
}

const stopModalPrefetchWatch = watch([isAuthenticated, isLoading, () => things.value.length], ([authed, loading, count]) => {
  if (authed && !loading && count > 0) {
    scheduleModalPrefetch();
    stopModalPrefetchWatch();
  }
});

onMounted(() => {
  setupIntersectionObserver();
  window.addEventListener('meemo:imported', handleImportEvent);
  window.addEventListener('keydown', handleGlobalKeydown);
});

onUnmounted(() => {
  if (observer) {
    observer.disconnect();
  }
  if (snackbarTimer) clearTimeout(snackbarTimer);
  cancelIdlePrefetch?.();
  cancelIdlePrefetch = null;
  resizeObserver?.disconnect();
  disconnectCardObserver();
  window.removeEventListener('meemo:imported', handleImportEvent);
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>

<style scoped>
.notes-view {
  padding: 28px 24px 96px;
}

.notes-view.is-guest {
  padding: 0 24px 72px;
}

.notes-view.is-selecting {
  padding-bottom: 12rem;
}

/* Visually hidden by default; mobile shows it for Archive/Trash/label views. */
.workspace-title {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.search-progress-bar {
  position: relative;
  width: 100%;
  height: 3px;
  background-color: var(--md-sys-color-surface-container-high);
  overflow: hidden;
  border-radius: 2px;
  margin-bottom: 0.75rem;
}

.search-progress-bar .progress-indicator {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  width: 40%;
  background-color: var(--md-sys-color-primary);
  border-radius: 2px;
  animation: search-indeterminate 1.2s var(--md-sys-motion-easing) infinite;
}

@keyframes search-indeterminate {
  0% {
    left: -40%;
  }
  100% {
    left: 100%;
  }
}

.notes-card-list.is-refreshing {
  opacity: 0.75;
  transition: opacity var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

@media (prefers-reduced-motion: reduce) {
  .search-progress-bar .progress-indicator {
    animation: none;
    width: 100%;
    opacity: 0.6;
  }
}

.loading-state {
  text-align: center;
  padding: 4rem 1rem;
  color: var(--md-sys-color-on-surface-variant);
  font-size: var(--text-body);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
}

.spinner {
  width: 26px;
  height: 26px;
  border: 2.5px solid var(--md-sys-color-outline-variant);
  border-top-color: var(--md-sys-color-primary);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* Guest opening stage: bleeds behind the borderless top nav to y = 0 */
.auth-hero {
  position: relative;
  margin: -64px -24px 0;
  padding: calc(64px + clamp(2.25rem, 6vh, 4.5rem)) 24px 2rem;
  min-height: calc(100dvh - 16px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(2.5rem, 5vh, 3.75rem);
  text-align: center;
  background: radial-gradient(
    ellipse 78% 52% at 50% 0%,
    color-mix(in srgb, var(--md-sys-color-primary) 11%, transparent),
    transparent 72%
  );
  overflow: hidden;
}

.hero-copy {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1.125rem;
  max-width: min(820px, 100%);
}

.auth-hero h1 {
  font-size: var(--text-display);
  font-weight: 700;
  line-height: 1.0;
  letter-spacing: -0.035em;
  color: var(--md-sys-color-on-surface);
  max-width: 16ch;
}

.auth-hero p {
  color: var(--md-sys-color-on-surface-variant);
  max-width: 44ch;
  font-size: var(--text-body);
  line-height: 1.6;
}

.hero-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  padding: 0 28px;
  border-radius: 10px;
  font-size: var(--text-body);
  font-weight: 600;
  border: none;
  cursor: pointer;
  margin-top: 0.375rem;
  transition: transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              box-shadow var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.hero-btn.primary {
  background-color: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary);
  box-shadow: var(--keep-shadow-rest);
}

.hero-btn.primary:hover {
  transform: translateY(-1px);
  box-shadow: var(--keep-shadow-hover);
}

.hero-stage {
  display: grid;
  grid-template-columns: minmax(0, 220px) minmax(0, 280px) minmax(0, 220px);
  align-items: end;
  gap: 18px;
  width: min(760px, 100%);
  padding-top: 0.5rem;
}

.stage-sheet {
  border-radius: var(--keep-card-radius);
  padding: 18px;
  border: 1px solid var(--note-tinted-border);
  box-shadow: var(--keep-shadow-raised);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.stage-sheet.sheet-left {
  background-color: var(--note-color-fog);
  transform: translateY(-8px);
}

.stage-sheet.sheet-center {
  background-color: var(--note-color-default);
  border-color: var(--note-border-color);
  padding: 22px;
  min-height: 188px;
}

.stage-sheet.sheet-right {
  background-color: var(--note-color-mint);
  transform: translateY(-4px);
}

.sheet-title-bar {
  width: 52%;
  height: 10px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 22%, transparent);
  margin-bottom: 4px;
}

.sheet-title-bar.wide {
  width: 64%;
  height: 12px;
  background: color-mix(in srgb, var(--md-sys-color-primary) 38%, var(--md-sys-color-on-surface) 18%);
}

.sheet-line {
  height: 7px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 12%, transparent);
}

.sheet-line.w-90 { width: 90%; }
.sheet-line.w-85 { width: 85%; }
.sheet-line.w-80 { width: 80%; }
.sheet-line.w-75 { width: 75%; }
.sheet-line.w-70 { width: 70%; }
.sheet-line.w-65 { width: 65%; }
.sheet-line.w-60 { width: 60%; }
.sheet-line.w-55 { width: 55%; }
.sheet-line.w-50 { width: 50%; }
.sheet-line.w-45 { width: 45%; }

.sheet-divider {
  height: 1px;
  background: var(--md-sys-color-outline-variant);
  margin: 4px 0;
}

.sheet-checks {
  display: grid;
  grid-template-columns: 12px 1fr;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

.sheet-check {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  border: 1.5px solid color-mix(in srgb, var(--md-sys-color-on-surface) 32%, transparent);
}

.sheet-check.checked {
  background: var(--md-sys-color-primary);
  border-color: var(--md-sys-color-primary);
}

/* Search results banner */
.active-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  max-width: 640px;
  margin: 0 auto 1.25rem;
  padding: 0.5rem 0.25rem;
  border-bottom: 1px solid var(--md-sys-color-outline-variant);
  font-size: var(--text-body);
  color: var(--md-sys-color-on-surface-variant);
}

.filter-label {
  overflow-wrap: anywhere;
}

.clear-all-link {
  min-height: 36px;
  padding: 0 0.75rem;
  border: none;
  border-radius: var(--md-sys-shape-corner-sm);
  background: none;
  color: var(--md-sys-color-primary);
  font-size: var(--text-body);
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.clear-all-link:hover {
  background: var(--md-sys-state-hover);
}

.error-banner {
  max-width: 640px;
  margin: 0 auto 1.25rem;
  background: var(--md-sys-color-error-container);
  color: var(--md-sys-color-on-error-container);
  padding: 0.75rem 1rem;
  border-radius: var(--keep-card-radius);
  font-size: var(--text-body);
}

/* Snackbar */
.snackbar {
  position: fixed;
  left: 24px;
  bottom: 24px;
  z-index: 700;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 288px;
  max-width: min(568px, calc(100vw - 48px));
  min-height: 48px;
  padding: 6px 10px 6px 18px;
  border-radius: 10px;
  background: var(--keep-snackbar);
  color: var(--keep-on-snackbar);
  font-size: var(--text-body);
  box-shadow: var(--keep-shadow-dialog);
}

.snackbar-text {
  flex: 1;
  padding: 6px 0;
}

.snackbar-action {
  min-height: 36px;
  padding: 0 12px;
  border: none;
  border-radius: var(--md-sys-shape-corner-xs);
  background: transparent;
  color: var(--keep-accent);
  font-size: var(--text-body);
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.snackbar-action:hover,
.snackbar-close:hover {
  background: color-mix(in srgb, currentColor 12%, transparent);
}

.snackbar-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: none;
  border-radius: var(--md-sys-shape-corner-sm);
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.snackbar-enter-active,
.snackbar-leave-active {
  transition: transform var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing),
              opacity var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing);
}

.snackbar-enter-from,
.snackbar-leave-to {
  transform: translateY(16px);
  opacity: 0;
}

/* Layout */
.stream-column {
  min-width: 0;
  width: 100%;
}

/* Flat masonry: 268px architectural sheets, centered. */
.m3-notes-masonry {
  position: relative;
  width: 100%;
  max-width: var(--grid-width, 100%);
  margin: 0 auto;
}

.m3-notes-masonry.is-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 640px;
}

.notes-view.is-wide .m3-notes-masonry.is-list {
  max-width: 760px;
}

.m3-notes-masonry.is-list.is-compact {
  gap: 10px;
}

.notes-section + .notes-section {
  margin-top: 36px;
}

.section-label {
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: var(--grid-width, 100%);
  margin: 0 auto 14px;
  padding-left: 2px;
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.3;
  color: var(--md-sys-color-on-surface-variant);
  user-select: none;
}

.section-label::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--md-sys-color-outline-variant);
}

.load-more-section {
  text-align: center;
  padding: 2rem 0 0.5rem;
}

.load-more-btn {
  min-height: 42px;
  background-color: var(--md-sys-color-surface-container);
  border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 10px;
  padding: 0.55rem 1.5rem;
  font-size: var(--text-body);
  font-weight: 600;
  color: var(--md-sys-color-on-surface);
  cursor: pointer;
  box-shadow: var(--keep-shadow-rest);
  transition: background-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              border-color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              color var(--md-sys-motion-duration-short) var(--md-sys-motion-easing),
              transform var(--md-sys-motion-duration-short) var(--md-sys-motion-easing);
}

.load-more-btn:hover:not(:disabled) {
  background-color: var(--md-sys-color-primary-container);
  border-color: var(--md-sys-color-primary);
  color: var(--md-sys-color-on-primary-container);
  transform: translateY(-1px);
}

.load-more-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 16vh 1.5rem 3rem;
  text-align: center;
  color: var(--md-sys-color-on-surface-variant);
}

.empty-icon .ui-icon {
  width: 72px;
  height: 72px;
  stroke-width: 1.2;
  margin-bottom: 1.25rem;
  opacity: 0.35;
  color: var(--md-sys-color-on-surface-variant);
}

.empty-state h2 {
  font-size: var(--text-heading);
  font-weight: 500;
  color: var(--md-sys-color-on-surface-variant);
}

@media (max-width: 767px) {
  .notes-view.is-guest {
    padding: 0 16px 56px;
  }

  .auth-hero {
    margin: -64px -16px 0;
    padding: calc(64px + 2.5rem) 16px 2rem;
    gap: 2.25rem;
  }

  .hero-stage {
    grid-template-columns: 1fr;
    max-width: 340px;
  }

  .stage-sheet.sheet-left,
  .stage-sheet.sheet-right {
    display: none;
  }

  .workspace-title.is-named-view {
    position: static;
    width: auto;
    height: auto;
    overflow: visible;
    clip-path: none;
    margin: 0 4px 16px;
    font-size: var(--text-heading);
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }
}

@media (max-width: 599px) {
  .notes-view {
    padding: 16px 12px 96px;
  }

  .snackbar {
    left: 10px;
    right: 10px;
    bottom: max(10px, env(safe-area-inset-bottom));
    min-width: 0;
    max-width: none;
  }
}

</style>
