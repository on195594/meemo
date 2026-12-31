import { ref, shallowRef, computed } from 'vue';
import { api, type Thing, type AttachmentDescriptor, type NoteColor } from '../api/client';
import { buildNoteUpdate, mergeNoteUpdate, type NoteChanges, type NoteEdit } from '../domain/noteMutation';

// Module-level singleton state so App.vue header and NotesView share the same notes & search state
const things = shallowRef<Thing[]>([]);
const isLoading = ref(false);
const isLoadingMore = ref(false);
// undefined retries the first page; null means the server has no further page.
const nextCursor = ref<string | null>();
const hasMore = computed(() => nextCursor.value !== null);
const error = ref<string | null>(null);

const searchQuery = ref('');
const selectedTag = ref<string | null>(null);
const isArchived = ref(false);
const isDeleted = ref(false);

let userGeneration = 0;
let notesRequestGeneration = 0;
type MutationQueue = {
  tail: Promise<NoteMutationResult>;
  edits?: { confirmed: Thing };
};
const noteMutationQueues = new Map<string, MutationQueue>();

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
  nextCursor.value = undefined;
  noteMutationQueues.clear();
  things.value = [];
  isLoading.value = false;
  isLoadingMore.value = false;
  error.value = null;
  searchQuery.value = '';
  selectedTag.value = null;
  isArchived.value = false;
  isDeleted.value = false;
}

const activeFilter = computed(() => {
  if (selectedTag.value) {
    return '#' + selectedTag.value;
  }
  return searchQuery.value.trim() || null;
});

function compareNotes(a: Thing, b: Thing): number {
  if (!!a.sticky !== !!b.sticky) return a.sticky ? -1 : 1;
  const timeDiff = (b.modifiedAt || 0) - (a.modifiedAt || 0);
  if (timeDiff !== 0) return timeDiff;
  return b._id > a._id ? 1 : b._id < a._id ? -1 : 0;
}

export function useNotes() {

  // Drop in-flight page reads that could return stale copies and restart a pending reset.
  function supersedeListRequests(): void {
    const restartReset = isLoading.value;
    const requestGeneration = ++notesRequestGeneration;
    isLoadingMore.value = false;
    if (restartReset) {
      // Keep the reset loading; coalesce mutations and yield to newer filters/session resets.
      void Promise.resolve().then(() => {
        if (requestGeneration === notesRequestGeneration) return fetchPage();
      });
    }
  }

  async function fetchPage(cursor?: string): Promise<void> {
    const reset = !cursor;
    const requestGeneration = reset ? ++notesRequestGeneration : notesRequestGeneration;
    if (reset) {
      nextCursor.value = undefined;
      isLoading.value = true;
      error.value = null;
    } else {
      isLoadingMore.value = true;
    }

    try {
      const res = await api.things.list({
        filter: activeFilter.value || undefined,
        archived: isArchived.value,
        ...(isDeleted.value ? { deleted: true } : {}),
        ...(cursor ? { cursor } : {}),
        limit: 15,
      });
      if (requestGeneration !== notesRequestGeneration) return;

      const fetchedThings = res.things;
      nextCursor.value = res.nextCursor || null;
      if (reset) {
        things.value = fetchedThings;
      } else {
        const merged = new Map<string, Thing>();
        for (const thing of things.value) merged.set(thing._id, thing);
        for (const thing of fetchedThings) merged.set(thing._id, thing);
        things.value = [...merged.values()].sort(compareNotes);
      }
    } catch (err: any) {
      if (requestGeneration === notesRequestGeneration && err.status !== 401) {
        error.value = err.message || 'Failed to load notes';
      }
    } finally {
      if (requestGeneration === notesRequestGeneration) {
        isLoading.value = false;
        isLoadingMore.value = false;
      }
    }
  }

  async function fetchMore(): Promise<void> {
    if (isLoading.value || isLoadingMore.value || nextCursor.value === null) return;
    await fetchPage(nextCursor.value);
  }

  async function setFilters(filters: { search: string; tag: string | null; archived: boolean; deleted?: boolean }): Promise<void> {
    searchQuery.value = filters.search;
    selectedTag.value = filters.tag;
    isArchived.value = filters.archived;
    isDeleted.value = filters.deleted === true;
    await fetchPage();
  }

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
    mutation: (confirmed?: Thing) => Promise<NoteMutationResult>,
    base?: Thing
  ): Promise<NoteMutationResult> {
    const previous = noteMutationQueues.get(id);
    // Only successful writes in this burst can advance its baseline, never a list refresh.
    const edits = base && (previous?.edits?.confirmed.revision === base.revision
      ? previous.edits : { confirmed: base });
    const next = (previous?.tail ?? Promise.resolve()).then(async () => {
      if (generation !== userGeneration) throw new Error('Session changed');
      const result = await mutation(edits?.confirmed);
      if (edits && result.success && result.thing) edits.confirmed = result.thing;
      return result;
    }).catch((err: any): NoteMutationResult => ({
      success: false,
      error: err?.message || fallbackError,
      code: err?.code,
    }));
    const tracked = next.finally(() => {
      if (noteMutationQueues.get(id)?.tail === tracked) noteMutationQueues.delete(id);
    });
    noteMutationQueues.set(id, { tail: tracked, edits });
    return tracked;
  }

  async function updateNote(
    id: string,
    updates: NoteEdit,
    snapshot?: Thing
  ): Promise<NoteMutationResult> {
    const generation = userGeneration;
    const editSnapshot = snapshot?._id === id ? snapshot : undefined;
    const current = () => things.value.find(t => t._id === id);
    const task = 'taskIndex' in updates;
    const editsContent = task || updates.content !== undefined;
    const base = editsContent ? editSnapshot ?? current() : undefined;
    // Explicit editor drafts keep their original snapshot, even behind another local edit.
    const queueBase = task || !editSnapshot ? base : undefined;
    return enqueueNoteMutation(id, generation, 'Failed to update note', async confirmed => {
      const existing = editsContent ? confirmed ?? base : current() ?? editSnapshot;
      if (!existing) {
        return { success: false, error: 'Note is no longer available', code: 'not_found' };
      }
      const payload = buildNoteUpdate(existing, updates);
      if (!payload.content.trim()) {
        return { success: false, error: 'Content cannot be empty' };
      }

      try {
        let res;
        try {
          res = await api.things.update(id, payload);
        } catch (err: any) {
          if (err.code !== 'revision_conflict' || generation !== userGeneration) throw err;
          // Someone else (often the assistant) saved first; retry once if our fields don't overlap theirs.
          const latest = (await api.things.get(id)).thing;
          if (generation !== userGeneration) throw err;
          const merged = mergeNoteUpdate(existing, payload, latest);
          if (!merged) {
            if (!latest.assistant) throw err;
            placeNoteInCurrentView(latest);
            throw { code: 'revision_conflict', assistant: latest.assistant.client };
          }
          res = await api.things.update(id, merged);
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
    }, queueBase);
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
        things.value = things.value.filter((t) => t._id !== id);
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

  async function deleteNote(id: string, snapshot?: Thing): Promise<NoteMutationResult> {
    const generation = userGeneration;
    return enqueueNoteMutation(id, generation, 'Failed to delete note', async () => {
      const existing = things.value.find((t) => t._id === id) || (snapshot?._id === id ? snapshot : undefined);
      if (!existing) return { success: false, error: 'Note is no longer available', code: 'not_found' };
      try {
        await api.things.delete(id, existing.revision);
        if (generation !== userGeneration) return { success: false, error: 'Session changed' };
        supersedeListRequests();
        things.value = things.value.filter((t) => t._id !== id);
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

  // Search matching and ordering belong to the server: update loaded metadata edits in place
  // and refresh search results when content changes or an off-list note may join.
  function placeNoteInCurrentView(thing: Thing) {
    const prev = things.value.find((t) => t._id === thing._id);
    const others = things.value.filter((t) => t._id !== thing._id);
    const tag = selectedTag.value?.toLowerCase();
    if (thing.archived !== isArchived.value || isDeleted.value
      || (tag && !(thing.tags || []).some((t) => t.toLowerCase() === tag))) {
      supersedeListRequests();
      things.value = others;
      return;
    }
    if (searchQuery.value.trim() && !tag) {
      if (prev && prev.content === thing.content) {
        supersedeListRequests();
        things.value = [...others, thing].sort(compareNotes);
        return;
      }
      if (prev) {
        things.value = things.value.map((t) => (t._id === thing._id ? thing : t));
      }
      void fetchPage();
      return;
    }
    supersedeListRequests();
    things.value = [...others, thing].sort(compareNotes);
  }

  // `deleted` must be the snapshot deleteNote actually deleted (see its result.thing).
  async function undoDelete(deleted: Thing): Promise<NoteMutationResult> {
    const generation = userGeneration;
    return enqueueNoteMutation(deleted._id, generation, 'Failed to undo', async () => {
      // Soft delete bumps the revision by exactly one (database/things.ts del).
      const res = await api.things.restore(deleted._id, deleted.revision + 1);
      if (generation !== userGeneration) return { success: false, error: 'Session changed' };
      let restored = res.thing;
      if (deleted.sticky && !restored.sticky) {
        const pinned = await api.things.update(restored._id, buildNoteUpdate(restored, { sticky: true }));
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
      const res = await api.things.update(changed._id, buildNoteUpdate(changed, { archived: !changed.archived }));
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
    const successfulIds: string[] = [];
    const items: Thing[] = [];
    await Promise.all(ids.map(async id => {
      const result = await op(id);
      if (!result.success) return;
      successfulIds.push(id);
      if (result.thing) items.push(result.thing);
    }));
    const count = successfulIds.length;
    return { success: count === ids.length, count, failedCount: ids.length - count, successfulIds, items };
  }

  function batchUpdateNotes(ids: string[], updates: NoteChanges) {
    return runBatch(ids, id => updateNote(id, updates));
  }

  function batchDeleteNotes(ids: string[]) {
    return runBatch(ids, id => deleteNote(id));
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
    fetchNotes: () => fetchPage(),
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
