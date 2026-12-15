import { ref, shallowRef, computed } from 'vue';
import { api, type Thing, type AttachmentDescriptor, type NoteColor } from '../api/client';

// Module-level singleton state so App.vue header and NotesView share the same notes & search state
const things = shallowRef<Thing[]>([]);
const isLoading = ref(false);
const isLoadingMore = ref(false);
const hasMore = ref(true);
const error = ref<string | null>(null);

const searchQuery = ref('');
const selectedTag = ref<string | null>(null);
const isArchived = ref(false);
const isDeleted = ref(false);

const skip = ref(0);
const limit = ref(15);
let userGeneration = 0;
let notesRequestGeneration = 0;
let hasLoadedPage = false;
let lastServerBoundary: Thing | null = null;
const localTailIds = new Set<string>();
const noteMutationQueues = new Map<string, Promise<unknown>>();

type NoteMutationResult = {
  success: boolean;
  thing?: Thing;
  error?: string;
  code?: string;
  retryable?: boolean;
};

export function getNotesGeneration(): number {
  return userGeneration;
}

export function resetNotesState(): void {
  userGeneration++;
  notesRequestGeneration++;
  hasLoadedPage = false;
  lastServerBoundary = null;
  localTailIds.clear();
  noteMutationQueues.clear();
  things.value = [];
  isLoading.value = false;
  isLoadingMore.value = false;
  hasMore.value = true;
  error.value = null;
  searchQuery.value = '';
  selectedTag.value = null;
  isArchived.value = false;
  isDeleted.value = false;
  skip.value = 0;
}

const activeFilter = computed(() => {
  if (selectedTag.value) {
    return '#' + selectedTag.value;
  }
  return searchQuery.value.trim() || null;
});

const MERGE_FIELDS = ['content', 'attachments', 'public', 'shared', 'archived', 'sticky', 'color'] as const;
type MergeField = typeof MERGE_FIELDS[number];

function fieldValue(thing: Record<string, any>, field: MergeField): unknown {
  if (field === 'content') return (thing.content || '').trim();
  if (field === 'attachments') return thing.attachments || [];
  if (field === 'color') return thing.color || 'default';
  return !!thing[field];
}

// Field-level three-way merge of a full PUT body; null when both sides changed the same field differently.
function mergeUpdate(base: Thing, mine: Record<string, any>, theirs: Thing): Record<string, any> | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const merged: Record<string, any> = { expectedRevision: theirs.revision };
  for (const field of MERGE_FIELDS) {
    if (!(field in mine)) continue;
    const b = fieldValue(base, field);
    const m = fieldValue(mine, field);
    const t = fieldValue(theirs, field);
    if (same(m, b)) merged[field] = t;
    else if (same(t, b) || same(t, m)) merged[field] = m;
    else return null;
  }
  return merged;
}

const WORD_CHAR_PATTERN = /[a-z0-9_\u4e00-\u9fa5\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]/;

function compareNotes(a: Thing, b: Thing): number {
  if (!!a.sticky !== !!b.sticky) return a.sticky ? -1 : 1;
  const timeDiff = (b.modifiedAt || 0) - (a.modifiedAt || 0);
  if (timeDiff !== 0) return timeDiff;
  return b._id > a._id ? 1 : b._id < a._id ? -1 : 0;
}

function isWithinLoadedPrefix(thing: Thing): boolean {
  if (!hasLoadedPage) return false;
  if (!hasMore.value) return true;
  return lastServerBoundary !== null && compareNotes(thing, lastServerBoundary) <= 0;
}

function searchMatchesLocally(query: string, thing: Thing): boolean | null {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (!WORD_CHAR_PATTERN.test(q)) return null;
  if (q.startsWith('#') && !/[\s,，、；;"'\[\]]/.test(q)) {
    const searchedTag = q.replace(/^#+/, '');
    if (searchedTag && WORD_CHAR_PATTERN.test(searchedTag)) {
      return (thing.tags || []).some((t) => t.toLowerCase() === searchedTag);
    }
    return null;
  }
  if (!/[\s,，、；;"'\-\[\]#]/.test(q)) {
    return (thing.content || '').toLowerCase().includes(q)
      || (thing.tags || []).some((t) => t.toLowerCase() === q);
  }
  return null;
}

export function useNotes() {

  // A local mutation shifts later server offsets: drop pending page reads and restart a pending reset.
  function supersedeListRequests(): void {
    const restartReset = isLoading.value;
    const requestGeneration = ++notesRequestGeneration;
    isLoadingMore.value = false;
    if (restartReset) {
      // Keep the reset loading; coalesce mutations and yield to newer filters/session resets.
      void Promise.resolve().then(() => {
        if (requestGeneration === notesRequestGeneration) return fetchNotes(true);
      });
    }
  }

  // Offsets count server rows inside the loaded prefix [0, skip).
  function adjustSkip(wasInServerPrefix: boolean, nowInServerPrefix: boolean): void {
    skip.value = Math.max(0, skip.value + (nowInServerPrefix ? 1 : 0) - (wasInServerPrefix ? 1 : 0));
  }

  async function fetchNotes(reset = true): Promise<void> {
    const generation = userGeneration;
    const requestGeneration = reset ? ++notesRequestGeneration : notesRequestGeneration;
    if (reset) {
      hasLoadedPage = false;
      lastServerBoundary = null;
      localTailIds.clear();
      skip.value = 0;
      hasMore.value = true;
      isLoading.value = true;
      error.value = null;
    } else {
      if (isLoadingMore.value || !hasMore.value) return;
      isLoadingMore.value = true;
    }

    try {
      const res = await api.things.list({
        filter: activeFilter.value || undefined,
        archived: isArchived.value,
        ...(isDeleted.value ? { deleted: true } : {}),
        skip: skip.value,
        limit: limit.value,
      });

      if (generation !== userGeneration || requestGeneration !== notesRequestGeneration) return;

      const fetchedThings = res.things || [];
      hasLoadedPage = true;
      if (fetchedThings.length > 0) {
        const pageLast = fetchedThings[fetchedThings.length - 1];
        if (reset || !lastServerBoundary || compareNotes(pageLast, lastServerBoundary) > 0) {
          lastServerBoundary = pageLast;
        }
      }
      const existing = reset ? [] : things.value;
      const merged = new Map<string, Thing>();
      const trailing: Thing[] = [];
      for (const thing of existing) {
        if (localTailIds.has(thing._id)) trailing.push(thing);
        else merged.set(thing._id, thing);
      }
      for (const thing of fetchedThings) {
        localTailIds.delete(thing._id);
        merged.delete(thing._id);
        merged.set(thing._id, thing);
      }

      // Offsets count server rows, not deduplicated client entries.
      skip.value += fetchedThings.length;
      if (fetchedThings.length < limit.value) {
        hasMore.value = false;
      }

      for (const thing of trailing) {
        if (!merged.has(thing._id)) merged.set(thing._id, thing);
      }
      things.value = [...merged.values()];
    } catch (err: any) {
      if (generation !== userGeneration || requestGeneration !== notesRequestGeneration) return;
      if (err.status !== 401) {
        error.value = err.message || 'Failed to load notes';
      }
    } finally {
      if (generation !== userGeneration || requestGeneration !== notesRequestGeneration) return;
      isLoading.value = false;
      isLoadingMore.value = false;
    }
  }

  async function fetchMore(): Promise<void> {
    if (isLoading.value || isLoadingMore.value || !hasMore.value) return;
    // Nothing loaded for this view (e.g. its reset failed): load the first page as a replacement.
    await fetchNotes(!hasLoadedPage || skip.value === 0);
  }

  async function setFilters(filters: { search: string; tag: string | null; archived: boolean; deleted?: boolean }): Promise<void> {
    searchQuery.value = filters.search;
    selectedTag.value = filters.tag;
    isArchived.value = filters.archived;
    isDeleted.value = filters.deleted === true;
    await fetchNotes(true);
  }

  // Write path operations (RF-504)
  function createNote(content: string, attachments: AttachmentDescriptor[] = [], color?: NoteColor) {
    return addNote(content?.trim(), attachments, color);
  }

  function duplicateNote(thing: Thing) {
    return addNote(thing.content, (thing.attachments || []).map(attachment => ({ ...attachment })), thing.color);
  }

  async function addNote(
    content: string,
    attachments: AttachmentDescriptor[] = [],
    color?: NoteColor
  ): Promise<{ success: boolean; thing?: Thing; error?: string }> {
    if (!content || !content.trim()) {
      return { success: false, error: 'Content cannot be empty' };
    }

    const generation = userGeneration;
    try {
      const payload: any = { content, attachments };
      if (color !== undefined) {
        payload.color = color;
      }
      const res = await api.things.create(payload);
      if (generation !== userGeneration) return { success: false, error: 'Session changed' };
      placeNoteInCurrentView(res.thing);
      return { success: true, thing: res.thing };
    } catch (err: any) {
      if (generation !== userGeneration) return { success: false, error: 'Session changed' };
      return { success: false, error: err.message || 'Failed to create note' };
    }
  }

  function enqueueNoteMutation(
    id: string,
    generation: number,
    fallbackError: string,
    mutation: () => Promise<NoteMutationResult>
  ): Promise<NoteMutationResult> {
    const previous = noteMutationQueues.get(id) || Promise.resolve();
    const next = previous.catch(() => undefined).then(() => {
      if (generation !== userGeneration) return Promise.reject(new Error('Session changed'));
      return mutation();
    }).catch((err: any): NoteMutationResult => ({
      success: false,
      error: err?.message || fallbackError,
      code: err?.code,
    }));
    const tracked = next.finally(() => {
      if (noteMutationQueues.get(id) === tracked) noteMutationQueues.delete(id);
    });
    noteMutationQueues.set(id, tracked);
    return tracked;
  }

  async function updateNote(
    id: string,
    updates: Partial<Thing>,
    snapshot?: Thing
  ): Promise<NoteMutationResult> {
    const generation = userGeneration;
    return enqueueNoteMutation(id, generation, 'Failed to update note', async () => {
      const current = things.value.find((t) => t._id === id);
      const editSnapshot = snapshot?._id === id ? snapshot : undefined;
      const existing = updates.content !== undefined && editSnapshot ? editSnapshot : (current || editSnapshot);
      if (!existing) {
        return { success: false, error: 'Note is no longer available', code: 'not_found' };
      }
      const content = updates.content !== undefined ? updates.content : existing.content;
      if (!content || !content.trim()) {
        return { success: false, error: 'Content cannot be empty' };
      }

      const payload: any = {
        content: content.trim(),
        attachments: updates.attachments !== undefined ? updates.attachments : (existing.attachments || []),
        public: updates.public !== undefined ? updates.public : (existing.public || false),
        shared: updates.shared !== undefined ? updates.shared : (existing.shared || false),
        archived: updates.archived !== undefined ? updates.archived : (existing.archived || false),
        sticky: updates.sticky !== undefined ? updates.sticky : (existing.sticky || false),
        expectedRevision: existing.revision,
      };
      if (updates.color !== undefined) payload.color = updates.color;

      try {
        let res;
        try {
          res = await api.things.update(id, payload);
        } catch (err: any) {
          if (err.code !== 'revision_conflict' || generation !== userGeneration) throw err;
          // Someone else (often the assistant) saved first; retry once if our fields don't overlap theirs.
          const latest = (await api.things.get(id)).thing;
          if (generation !== userGeneration) throw err;
          // Never auto-merge over an assistant write: our save would clear its trace before the owner saw it.
          if (latest.assistant) {
            placeNoteInCurrentView(latest);
            throw { code: 'revision_conflict', assistant: latest.assistant.client };
          }
          const merged = mergeUpdate(existing, payload, latest);
          if (!merged) throw err;
          res = await api.things.update(id, merged as typeof payload);
        }
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        const updated = res.thing;

        placeNoteInCurrentView(updated);
        return { success: true, thing: updated };
      } catch (err: any) {
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        const error = err.assistant
          ? `${err.assistant} just edited this note. Your draft was kept; review the change, then save again.`
          : err.code === 'revision_conflict'
            ? 'This note changed elsewhere. Your draft was kept; reload before retrying.'
            : (err.message || 'Failed to update note');
        return {
          success: false, error, code: err.code,
          retryable: err.code !== 'revision_conflict' &&
            (err instanceof TypeError || (err.status >= 500 && err.status <= 599)),
        };
      }
    });
  }

  async function restoreNote(id: string): Promise<NoteMutationResult> {
    const generation = userGeneration;
    return enqueueNoteMutation(id, generation, 'Failed to restore note', async () => {
      const existing = things.value.find((t) => t._id === id);
      if (!existing) return { success: false, error: 'Note is no longer available', code: 'not_found' };
      try {
        const res = await api.things.restore(id, existing.revision);
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        supersedeListRequests();
        const loaded = things.value.find((t) => t._id === id);
        const wasInPrefix = Boolean(loaded) && hasLoadedPage && !localTailIds.has(id);
        localTailIds.delete(id);
        things.value = things.value.filter((t) => t._id !== id);
        if (loaded) adjustSkip(wasInPrefix, false);
        return { success: true, thing: res.thing };
      } catch (err: any) {
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        const error = err.code === 'revision_conflict'
          ? 'This note changed elsewhere. Reload before restoring.'
          : (err.message || 'Failed to restore note');
        return { success: false, error, code: err.code };
      }
    });
  }

  async function deleteNote(id: string, snapshot?: Thing): Promise<{ success: boolean; thing?: Thing; error?: string; code?: string }> {
    const generation = userGeneration;
    return enqueueNoteMutation(id, generation, 'Failed to delete note', async () => {
      const existing = things.value.find((t) => t._id === id) || (snapshot?._id === id ? snapshot : undefined);
      if (!existing) return { success: false, error: 'Note is no longer available', code: 'not_found' };
      try {
        await api.things.delete(id, existing.revision);
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        supersedeListRequests();
        const loaded = things.value.find((t) => t._id === id);
        const wasInPrefix = Boolean(loaded) && hasLoadedPage && !localTailIds.has(id);
        localTailIds.delete(id);
        things.value = things.value.filter((t) => t._id !== id);
        if (loaded) adjustSkip(wasInPrefix, false);
        // Return the exact snapshot that was deleted so Undo can use its revision.
        return { success: true, thing: existing };
      } catch (err: any) {
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        const error = err.code === 'revision_conflict'
          ? 'This note changed elsewhere. Reload before retrying deletion.'
          : (err.message || 'Failed to delete note');
        return { success: false, error, code: err.code };
      }
    });
  }

  // Full PUT body rebuilt from a server snapshot, so Undo does not depend on list membership.
  function snapshotPayload(thing: Thing, overrides: { archived?: boolean; sticky?: boolean }) {
    return {
      content: thing.content,
      attachments: thing.attachments || [],
      public: !!thing.public,
      shared: !!thing.shared,
      archived: !!thing.archived,
      sticky: !!thing.sticky,
      expectedRevision: thing.revision,
      ...overrides,
    };
  }

  // Search matching and relevance order belong to the server; verify simple search membership
  // locally when unambiguous and refresh search results when membership or order may shift.
  function placeNoteInCurrentView(thing: Thing) {
    supersedeListRequests();
    const prev = things.value.find((t) => t._id === thing._id);
    const wasInPrefix = Boolean(prev) && hasLoadedPage && !localTailIds.has(thing._id);
    const others = things.value.filter((t) => t._id !== thing._id);
    const tag = selectedTag.value?.toLowerCase();
    if (thing.archived !== isArchived.value || isDeleted.value
      || (tag && !(thing.tags || []).some((t) => t.toLowerCase() === tag))) {
      localTailIds.delete(thing._id);
      things.value = others;
      adjustSkip(wasInPrefix, false);
      return;
    }
    if (searchQuery.value.trim() && !tag) {
      const match = searchMatchesLocally(searchQuery.value, thing);
      if (match === false) {
        localTailIds.delete(thing._id);
        things.value = others;
        adjustSkip(wasInPrefix, false);
        return;
      }
      if (prev) {
        const stickyChanged = !!prev.sticky !== !!thing.sticky;
        const leftPrefix = hasMore.value && !isWithinLoadedPrefix(thing);
        const contentChanged = prev.content !== thing.content;
        if ((match === true && !stickyChanged && !leftPrefix)
          || (match === null && !contentChanged && !stickyChanged && !leftPrefix)) {
          things.value = things.value.map((t) => (t._id === thing._id ? thing : t));
          return;
        }
        void fetchNotes(true);
        return;
      }
      void fetchNotes(true);
      return;
    }
    const nowInPrefix = isWithinLoadedPrefix(thing);
    if (nowInPrefix) localTailIds.delete(thing._id);
    else localTailIds.add(thing._id);
    things.value = [...others, thing].sort(compareNotes);
    adjustSkip(wasInPrefix, nowInPrefix);
  }

  // `deleted` must be the snapshot deleteNote actually deleted (see its result.thing).
  async function undoDelete(deleted: Thing): Promise<NoteMutationResult> {
    const generation = userGeneration;
    return enqueueNoteMutation(deleted._id, generation, 'Failed to undo', async () => {
      // Soft delete bumps the revision by exactly one (database/things.js del).
      const res = await api.things.restore(deleted._id, deleted.revision + 1);
      if (generation !== userGeneration) return { success: false, error: 'Session changed' };
      let restored = res.thing;
      if (deleted.sticky && !restored.sticky) {
        const pinned = await api.things.update(restored._id, snapshotPayload(restored, { sticky: true }));
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        restored = pinned.thing;
      }
      placeNoteInCurrentView(restored);
      return { success: true, thing: restored };
    });
  }

  // `changed` is the server copy returned by the archive toggle being undone.
  async function undoArchive(changed: Thing): Promise<NoteMutationResult> {
    const generation = userGeneration;
    return enqueueNoteMutation(changed._id, generation, 'Failed to undo', async () => {
      const res = await api.things.update(changed._id, snapshotPayload(changed, { archived: !changed.archived }));
      if (generation !== userGeneration) return { success: false, error: 'Session changed' };
      placeNoteInCurrentView(res.thing);
      return { success: true, thing: res.thing };
    });
  }

  async function toggleSticky(thing: Thing) {
    return updateNote(thing._id, { sticky: !thing.sticky }, thing);
  }

  async function togglePublic(thing: Thing) {
    return updateNote(thing._id, { public: !thing.public }, thing);
  }

  async function toggleArchive(thing: Thing) {
    return updateNote(thing._id, { archived: !thing.archived }, thing);
  }

  async function runBatch(
    ids: string[],
    op: (id: string) => Promise<NoteMutationResult>
  ) {
    const errors: Record<string, string> = {};
    const successfulIds: string[] = [];
    const items: Thing[] = [];
    const failedIds: string[] = [];
    await Promise.all(
      ids.map(async (id) => {
        const res = await op(id);
        if (res.success) {
          successfulIds.push(id);
          if (res.thing) items.push(res.thing);
        } else {
          failedIds.push(id);
          if (res.error) errors[id] = res.error;
        }
      })
    );
    return {
      success: failedIds.length === 0,
      successfulIds,
      items,
      failedIds,
      errors: Object.keys(errors).length > 0 ? errors : undefined,
    };
  }

  async function batchUpdateNotes(ids: string[], updates: Partial<Thing>) {
    const res = await runBatch(ids, (id) => updateNote(id, updates));
    return {
      success: res.success,
      updatedCount: res.successfulIds.length,
      successfulIds: res.successfulIds,
      updatedThings: res.items,
      failedIds: res.failedIds,
      errors: res.errors,
    };
  }

  async function batchDeleteNotes(ids: string[]) {
    const res = await runBatch(ids, (id) => deleteNote(id));
    return {
      success: res.success,
      deletedCount: res.successfulIds.length,
      successfulIds: res.successfulIds,
      deletedThings: res.items,
      failedIds: res.failedIds,
      errors: res.errors,
    };
  }

  return {
    // State
    things,
    isLoading,
    isLoadingMore,
    hasMore,
    error,
    searchQuery,
    selectedTag,
    isArchived,
    isDeleted,
    activeFilter,

    // Read Actions
    fetchNotes,
    fetchMore,
    setFilters,

    // Write Actions
    createNote,
    duplicateNote,
    updateNote,
    deleteNote,
    restoreNote,
    batchUpdateNotes,
    batchDeleteNotes,
    toggleSticky,
    togglePublic,
    toggleArchive,
    undoArchive,
    undoDelete,
  };
}
