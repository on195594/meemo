import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';

const apiMock = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
  restore: vi.fn(),
}));

vi.mock('../api/client', () => ({
  api: {
    things: apiMock,
  },
}));

import { resetNotesState, useNotes } from './useNotes';
import type { Thing } from '../api/client';

function note(id: string, overrides: Record<string, unknown> = {}): Thing {
  return {
    _id: id,
    content: `note ${id}`,
    attachments: [],
    tags: [],
    public: false,
    shared: false,
    archived: false,
    sticky: false,
    createdAt: 1,
    modifiedAt: 1,
    revision: 1,
    ...overrides,
  } as unknown as Thing;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function encodeTestCursor(thing: Thing): string {
  return `${thing.sticky ? 1 : 0}:${thing.modifiedAt}:${thing._id}`;
}

function serveCursorPages(items: () => Thing[], filterFn?: (t: Thing) => boolean) {
  return async ({ cursor, limit = 15 }: { cursor?: string; limit?: number }) => {
    let list = [...items()];
    if (filterFn) list = list.filter(filterFn);
    list.sort((a, b) => {
      if (!!a.sticky !== !!b.sticky) return a.sticky ? -1 : 1;
      if ((b.modifiedAt || 0) !== (a.modifiedAt || 0)) return (b.modifiedAt || 0) - (a.modifiedAt || 0);
      return b._id > a._id ? 1 : b._id < a._id ? -1 : 0;
    });
    let start = 0;
    if (cursor) {
      const [stickyStr, modStr, id] = cursor.split(':');
      const sticky = stickyStr === '1';
      const mod = Number(modStr);
      start = list.findIndex((t) => {
        if (!!t.sticky !== sticky) return sticky && !t.sticky;
        if ((t.modifiedAt || 0) !== mod) return (t.modifiedAt || 0) < mod;
        return t._id < id;
      });
      if (start === -1) return { things: [], nextCursor: null };
    }
    const page = list.slice(start, start + limit);
    const hasMore = start + limit < list.length;
    return {
      things: page,
      nextCursor: hasMore ? encodeTestCursor(page[page.length - 1]) : null,
    };
  };
}

describe('useNotes behavior', () => {
  beforeEach(() => {
    resetNotesState();
    vi.resetAllMocks();
  });

  it.each([
    [new TypeError('Failed to fetch'), true],
    [{ status: 503, message: 'Unavailable' }, true],
    [{ status: 401, message: 'Unauthorized' }, false],
    [{ status: 400, message: 'Invalid request' }, false],
    [{ status: 409, code: 'revision_conflict', message: 'Conflict' }, false],
  ])('marks only transient update errors as retryable (%j)', async (failure, retryable) => {
    const store = useNotes();
    store.things.value = [note('one')];
    apiMock.update.mockRejectedValue(failure);
    apiMock.get.mockRejectedValue(failure);
    const result = await store.updateNote('one', { content: 'changed' });
    expect(result).toMatchObject({ success: false, retryable });
  });

  it('loads notes from the current route-owned filters', async () => {
    apiMock.list.mockResolvedValue({ things: [note('filtered')], nextCursor: null });
    const store = useNotes();

    await store.setFilters({ search: 'ignored while tagged', tag: 'work', archived: true });

    expect(apiMock.list).toHaveBeenCalledWith({
      filter: '#work',
      archived: true,
      limit: 15,
    });
    expect(store.things.value.map((thing) => thing._id)).toEqual(['filtered']);
    expect(store.hasMore.value).toBe(false);
  });

  it.each(['create', 'delete', 'delete-boundary'] as const)('keeps cursor pagination drift-free after a local %s without duplicate or missing notes', async (mutation) => {
    const remote = Array.from({ length: 31 }, (_, i) => note(String(i).padStart(2, '0'), { modifiedAt: 100 - i }));
    apiMock.list.mockImplementation(serveCursorPages(() => remote));
    const store = useNotes();
    await store.fetchNotes();
    const expectedCursor = encodeTestCursor(remote[14]);
    if (mutation === 'create') {
      const created = note('new', { modifiedAt: 200 });
      remote.unshift(created);
      apiMock.create.mockResolvedValue({ thing: created });
      await store.createNote(created.content);
    } else if (mutation === 'delete') {
      const target = remote.splice(3, 1)[0];
      apiMock.delete.mockResolvedValue({});
      await store.deleteNote(target._id);
    } else {
      const boundary = remote.splice(14, 1)[0];
      apiMock.delete.mockResolvedValue({});
      await store.deleteNote(boundary._id);
    }

    await store.fetchMore();
    expect(apiMock.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: expectedCursor, limit: 15 }));
    expect(apiMock.list).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 4 && store.hasMore.value; i++) await store.fetchMore();
    expect(store.hasMore.value).toBe(false);
    expect(store.things.value.map(t => t._id)).toEqual(remote.map(t => t._id));
  });

  it('reloads from the first page without cursor and clears error when fetchMore runs after a failed initial fetchNotes and createNote', async () => {
    const store = useNotes();
    apiMock.list.mockRejectedValueOnce(new TypeError('Offline'));
    await store.fetchNotes();
    expect(store.error.value).toBe('Offline');

    const created = note('created-offline-recovery', { sticky: false });
    apiMock.create.mockResolvedValueOnce({ thing: created });
    await store.createNote(created.content);

    const serverPage = [note('pinned-1', { sticky: true }), created];
    apiMock.list.mockResolvedValueOnce({ things: serverPage, nextCursor: null });
    await store.fetchMore();
    expect(apiMock.list).toHaveBeenLastCalledWith({ archived: false, limit: 15 });
    expect(store.error.value).toBeNull();
    expect(store.things.value.map(t => t._id)).toEqual(['pinned-1', 'created-offline-recovery']);
    expect(store.hasMore.value).toBe(false);
  });

  it('keeps pinned-boundary pagination consistent when creating unpinned or unpinning notes across pages', async () => {
    const pinned = Array.from({ length: 20 }, (_, i) =>
      note(`p-${String(i).padStart(2, '0')}`, { sticky: true, modifiedAt: 1000 - i })
    );
    const unpinned = Array.from({ length: 5 }, (_, i) =>
      note(`u-${String(i).padStart(2, '0')}`, { sticky: false, modifiedAt: 500 - i })
    );
    const remote = [...pinned, ...unpinned];
    const sortRemote = () => {
      remote.sort((a, b) => {
        if (a.sticky !== b.sticky) return a.sticky ? -1 : 1;
        if (a.modifiedAt !== b.modifiedAt) return b.modifiedAt - a.modifiedAt;
        return b._id > a._id ? 1 : b._id < a._id ? -1 : 0;
      });
    };
    apiMock.list.mockImplementation(serveCursorPages(() => remote));

    const store = useNotes();
    await store.fetchNotes();
    expect(store.things.value).toHaveLength(15);

    const created = note('u-new', { sticky: false, modifiedAt: 2000 });
    remote.push(created);
    sortRemote();
    apiMock.create.mockResolvedValueOnce({ thing: created });
    await store.createNote(created.content);

    const unpinnedFirst = { ...pinned[0], sticky: false, modifiedAt: 1900, revision: 2 };
    remote[0] = unpinnedFirst;
    sortRemote();
    apiMock.update.mockResolvedValueOnce({ thing: unpinnedFirst });
    await store.toggleSticky(pinned[0]);

    while (store.hasMore.value) await store.fetchMore();
    expect(store.things.value.map(t => t._id)).toEqual(remote.map(t => t._id));
    expect(store.things.value.some(t => t._id === 'p-15')).toBe(true);
  });

  it('keeps pagination consistent when creating notes sorted beyond the loaded cursor boundary', async () => {
    const remote = Array.from({ length: 16 }, (_, i) =>
      note(`future-${String(i).padStart(2, '0')}`, { sticky: false, modifiedAt: 9000 - i })
    );
    const sortRemote = () => {
      remote.sort((a, b) => {
        if (a.sticky !== b.sticky) return a.sticky ? -1 : 1;
        if (a.modifiedAt !== b.modifiedAt) return b.modifiedAt - a.modifiedAt;
        return b._id > a._id ? 1 : b._id < a._id ? -1 : 0;
      });
    };
    apiMock.list.mockImplementation(serveCursorPages(() => remote));

    const store = useNotes();
    await store.fetchNotes();
    expect(store.things.value).toHaveLength(15);
    const expectedCursor = encodeTestCursor(remote[14]);

    const created = note('current-note', { sticky: false, modifiedAt: 1000 });
    remote.push(created);
    sortRemote();
    apiMock.create.mockResolvedValueOnce({ thing: created });
    await store.createNote(created.content);

    await store.fetchMore();
    expect(apiMock.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: expectedCursor, limit: 15 }));
    expect(store.things.value.map(t => t._id)).toEqual(remote.map(t => t._id));
  });

  it('breaks modifiedAt ties by descending _id like the backend', async () => {
    const older = note('000000000000000000000001', { modifiedAt: 500 });
    const newer = note('000000000000000000000002', { modifiedAt: 500 });
    apiMock.list.mockResolvedValueOnce({ things: [older] });
    apiMock.create.mockResolvedValueOnce({ thing: newer });
    const store = useNotes();
    await store.fetchNotes();
    await store.createNote(newer.content);
    expect(store.things.value.map(t => t._id)).toEqual([newer._id, older._id]);
  });

  it('retries a failed filter reset as a replacement, not an append', async () => {
    const initial = Array.from({ length: 15 }, (_, i) => note(String(i)));
    apiMock.list.mockResolvedValueOnce({ things: initial, nextCursor: '0:1:14' });
    const store = useNotes();
    await store.fetchNotes();
    apiMock.list.mockRejectedValueOnce(new TypeError('Offline'));
    await store.setFilters({ search: '', tag: null, archived: true });
    apiMock.list.mockResolvedValueOnce({ things: [note('server-only', { archived: true })], nextCursor: null });
    await store.fetchMore();
    expect(store.things.value.map(t => t._id)).toEqual(['server-only']);
    expect(apiMock.list).toHaveBeenLastCalledWith({ archived: true, limit: 15 });
  });

  it('deduplicates overlapping pages and advances by server nextCursor', async () => {
    const first = Array.from({ length: 15 }, (_, i) => note(String(i).padStart(2, '0'), { modifiedAt: 100 - i }));
    const overlap = Array.from({ length: 15 }, (_, i) => note(String(i + 14).padStart(2, '0'), { modifiedAt: 100 - (i + 14) }));
    apiMock.list
      .mockResolvedValueOnce({ things: first, nextCursor: 'cursor-1' })
      .mockResolvedValueOnce({ things: overlap, nextCursor: 'cursor-2' })
      .mockResolvedValueOnce({ things: [], nextCursor: null });
    const store = useNotes();
    await store.fetchNotes();
    await store.fetchMore();
    expect(store.things.value).toHaveLength(29);
    expect(new Set(store.things.value.map(t => t._id)).size).toBe(29);
    await store.fetchMore();
    expect(apiMock.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-2', limit: 15 }));
    expect(store.hasMore.value).toBe(false);
  });

  it('ignores a pending pagination response superseded by a local mutation', async () => {
    const first = Array.from({ length: 15 }, (_, i) => note(String(i)));
    const pending = deferred<{ things: Thing[]; nextCursor?: string | null }>();
    apiMock.list.mockResolvedValueOnce({ things: first, nextCursor: 'cursor-1' }).mockReturnValueOnce(pending.promise);
    const store = useNotes();
    await store.fetchNotes();
    const loading = store.fetchMore();
    const created = note('new', { modifiedAt: 2 });
    apiMock.create.mockResolvedValue({ thing: created });
    await store.createNote(created.content);
    pending.resolve({ things: [note('stale')], nextCursor: null });
    await loading;
    expect(store.things.value.some(t => t._id === 'stale')).toBe(false);
    expect(store.things.value[0]._id).toBe('new');
    expect(store.isLoadingMore.value).toBe(false);
  });

  it.each(['create', 'update'] as const)('restarts an in-flight filter reset after a local %s', async (mutation) => {
    const stale = deferred<{ things: Thing[] }>();
    const replacement = deferred<{ things: Thing[] }>();
    apiMock.list.mockResolvedValueOnce({ things: [note('old-a'), note('old-b')] })
      .mockReturnValueOnce(stale.promise).mockReturnValueOnce(replacement.promise);
    const store = useNotes();
    await store.fetchNotes();
    const filtering = store.setFilters({ search: '', tag: null, archived: true });
    if (mutation === 'create') {
      apiMock.create.mockResolvedValue({ thing: note('created') });
      await store.createNote('created');
    } else {
      apiMock.update.mockResolvedValue({ thing: note('old-a', { content: 'edited', revision: 2 }) });
      await store.updateNote('old-a', { content: 'edited' });
    }
    await flushPromises();
    expect(apiMock.list).toHaveBeenCalledTimes(3);
    expect(apiMock.list).toHaveBeenLastCalledWith({ archived: true, limit: 15 });
    expect(store.isLoading.value).toBe(true);

    stale.resolve({ things: [note('obsolete', { archived: true })] });
    await filtering;
    expect(store.things.value.some(t => t._id === 'obsolete')).toBe(false);
    expect(store.isLoading.value).toBe(true);
    replacement.resolve({ things: [note('new-filter', { archived: true })] });
    await flushPromises();
    expect(store.things.value.map(t => t._id)).toEqual(['new-filter']);
    expect(store.isLoading.value).toBe(false);
  });

  it('coalesces reset replacements for mutations completing together', async () => {
    const stale = deferred<{ things: Thing[] }>();
    const replacement = deferred<{ things: Thing[] }>();
    apiMock.list.mockReturnValueOnce(stale.promise).mockReturnValueOnce(replacement.promise);
    apiMock.create.mockResolvedValueOnce({ thing: note('one') }).mockResolvedValueOnce({ thing: note('two') });
    const store = useNotes();
    const loading = store.fetchNotes();
    await Promise.all([store.createNote('one'), store.createNote('two')]);
    await flushPromises();
    expect(apiMock.list).toHaveBeenCalledTimes(2);
    stale.resolve({ things: [note('obsolete')] });
    await loading;
    expect(store.isLoading.value).toBe(true);
    replacement.resolve({ things: [note('two'), note('one')] });
    await flushPromises();
    expect(store.things.value.map(t => t._id)).toEqual(['two', 'one']);
    expect(store.isLoading.value).toBe(false);
  });

  it('cancels a queued reset replacement when the user state resets', async () => {
    const stale = deferred<{ things: Thing[] }>();
    apiMock.list.mockReturnValueOnce(stale.promise);
    apiMock.create.mockResolvedValue({ thing: note('created') });
    const store = useNotes();
    const loading = store.fetchNotes();
    const mutation = store.createNote('created');
    await Promise.resolve();
    resetNotesState();
    await mutation;
    await flushPromises();
    expect(apiMock.list).toHaveBeenCalledTimes(1);
    stale.resolve({ things: [note('obsolete')] });
    await loading;
    expect(store.things.value).toEqual([]);
    expect(store.isLoading.value).toBe(false);
  });

  it('lets a newer filter request supersede a queued reset replacement', async () => {
    const stale = deferred<{ things: Thing[] }>();
    apiMock.list.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ things: [note('latest')] });
    apiMock.create.mockResolvedValue({ thing: note('created') });
    const store = useNotes();
    const loading = store.fetchNotes();
    const mutation = store.createNote('created');
    await Promise.resolve();
    await store.setFilters({ search: 'latest', tag: null, archived: false });
    await mutation;
    stale.resolve({ things: [note('obsolete')] });
    await loading;
    await flushPromises();
    expect(apiMock.list).toHaveBeenCalledTimes(2);
    expect(apiMock.list).toHaveBeenLastCalledWith({ filter: 'latest', archived: false, limit: 15 });
    expect(store.things.value.map(t => t._id)).toEqual(['latest']);
    expect(store.isLoading.value).toBe(false);
  });

  it('resets all user-scoped note state', async () => {
    apiMock.list.mockResolvedValue({ things: [note('user-a')] });
    const store = useNotes();
    await store.setFilters({ search: 'secret', tag: null, archived: true });

    resetNotesState();

    expect(store.things.value).toEqual([]);
    expect(store.searchQuery.value).toBe('');
    expect(store.selectedTag.value).toBeNull();
    expect(store.isArchived.value).toBe(false);
    expect(store.error.value).toBeNull();
  });

  it('ignores a stale list response after the user state resets', async () => {
    const pending = deferred<{ things: ReturnType<typeof note>[] }>();
    apiMock.list.mockReturnValue(pending.promise);
    const store = useNotes();

    const request = store.fetchNotes();
    resetNotesState();
    pending.resolve({ things: [note('user-a')] });
    await request;

    expect(store.things.value).toEqual([]);
    expect(store.isLoading.value).toBe(false);
  });

  it('duplicates only content, color and independent attachment descriptors, preserving Markdown whitespace', async () => {
    const original = note('source', { content: '    code block\n', color: 'mint', public: true, shared: true, sticky: true, archived: true,
      attachments: [{ identifier: 'file-1', fileName: 'report.pdf', size: 12 }] });
    const created = note('copy', { content: original.content, color: 'mint', attachments: original.attachments });
    apiMock.create.mockResolvedValue({ thing: created });
    const store = useNotes();
    expect(await store.duplicateNote(original)).toEqual({ success: true, thing: created });
    const payload = apiMock.create.mock.calls[0][0];
    expect(payload).toEqual({ content: original.content, color: 'mint', attachments: original.attachments });
    expect(payload.attachments).not.toBe(original.attachments);
    expect(payload.attachments[0]).not.toBe(original.attachments[0]);
    expect(original).toMatchObject({ _id: 'source', revision: 1, public: true, shared: true, archived: true, sticky: true });
    expect(apiMock.update).not.toHaveBeenCalled();
    expect(store.things.value).toEqual([created]);
  });

  it('duplicates notes when attachments property is undefined', async () => {
    const original = note('source-no-attachments', { content: 'plain note', attachments: undefined });
    const created = note('copy-no-attachments', { content: 'plain note' });
    apiMock.create.mockResolvedValue({ thing: created });
    const store = useNotes();
    expect(await store.duplicateNote(original)).toEqual({ success: true, thing: created });
    expect(apiMock.create).toHaveBeenCalledWith({ content: 'plain note', attachments: [] });
  });

  it('keeps the source untouched and reports a failed duplicate', async () => {
    apiMock.create.mockRejectedValue(new Error('Copy failed'));
    const original = note('source');
    expect(await useNotes().duplicateNote(original)).toEqual({ success: false, error: 'Copy failed' });
    expect(original.content).toBe('note source');
    expect(apiMock.update).not.toHaveBeenCalled();
  });

  it('creates a trimmed note in the visible list', async () => {
    const created = note('new');
    apiMock.create.mockResolvedValue({ thing: created });
    const store = useNotes();

    const result = await store.createNote('  new note  ');

    expect(apiMock.create).toHaveBeenCalledWith({ content: 'new note', attachments: [] });
    expect(result).toEqual({ success: true, thing: created });
    expect(store.things.value).toEqual([created]);
  });

  it.each([
    { search: 'unmatched', tag: null, archived: false },
    { search: '', tag: 'other-label', archived: false },
    { search: '', tag: null, archived: true },
    { search: '', tag: null, archived: false, deleted: true },
  ])('places a delayed create in the current view, not the view it started in: %j', async (filters) => {
    const pending = deferred<{ thing: Thing }>();
    apiMock.create.mockReturnValue(pending.promise);
    apiMock.list.mockResolvedValue({ things: [] });
    const store = useNotes();
    const saving = store.createNote('new note');
    await store.setFilters(filters);

    pending.resolve({ thing: note('new') });
    expect((await saving).success).toBe(true);
    await Promise.resolve();
    expect(store.things.value).toEqual([]);
    expect(apiMock.list).toHaveBeenCalledTimes(filters.search ? 2 : 1);
  });

  it('updates loaded metadata in place during active search without refetching, and refreshes on content edits', async () => {
    const original = note('one', { content: 'important meeting notes', color: 'default', sticky: false });
    const recolored = note('one', { content: 'important meeting notes', color: 'mint', sticky: true, revision: 2 });
    const rewritten = note('one', { content: 'updated meeting notes', color: 'mint', sticky: true, revision: 3 });
    apiMock.list
      .mockResolvedValueOnce({ things: [original], nextCursor: null })
      .mockResolvedValueOnce({ things: [rewritten], nextCursor: null });
    apiMock.update
      .mockResolvedValueOnce({ thing: recolored })
      .mockResolvedValueOnce({ thing: rewritten });
    const store = useNotes();
    await store.setFilters({ search: 'meeting', tag: null, archived: false });
    expect(apiMock.list).toHaveBeenCalledTimes(1);

    expect((await store.updateNote('one', { color: 'mint', sticky: true })).success).toBe(true);
    expect(apiMock.list).toHaveBeenCalledTimes(1);
    expect(store.things.value[0]).toEqual(recolored);

    expect((await store.updateNote('one', { content: 'updated meeting notes' })).success).toBe(true);
    await Promise.resolve();
    expect(apiMock.list).toHaveBeenCalledTimes(2);
    expect(store.things.value).toEqual([rewritten]);
  });

  it('syncs updated revision before async search refresh finishes so immediate delete avoids revision_conflict', async () => {
    const original = note('one', { content: 'meeting notes', revision: 1 });
    const updated = note('one', { content: 'updated meeting notes', revision: 2 });
    const pendingRefresh = deferred<{ things: Thing[]; nextCursor?: string | null }>();
    apiMock.list
      .mockResolvedValueOnce({ things: [original], nextCursor: null })
      .mockReturnValueOnce(pendingRefresh.promise);
    apiMock.update.mockResolvedValueOnce({ thing: updated });
    apiMock.delete.mockResolvedValueOnce({});

    const store = useNotes();
    await store.setFilters({ search: 'meeting', tag: null, archived: false });

    expect((await store.updateNote('one', { content: 'updated meeting notes' })).success).toBe(true);
    expect((await store.deleteNote('one', original)).success).toBe(true);
    expect(apiMock.delete).toHaveBeenCalledWith('one', 2);

    pendingRefresh.resolve({ things: [updated], nextCursor: null });
    await flushPromises();
    expect(store.things.value).toEqual([]);
  });

  it('continues cursor pagination cleanly after deleting a search result without missing items', async () => {
    const remote = Array.from({ length: 16 }, (_, i) =>
      note(`w-${String(i).padStart(2, '0')}`, { content: `#work ${i}`, tags: ['work'], modifiedAt: 1000 - i })
    );
    const matching = () => remote.filter((t) => (t.tags || []).includes('work'));
    apiMock.list.mockImplementation(serveCursorPages(matching));
    const store = useNotes();
    await store.setFilters({ search: '#work', tag: null, archived: false });
    expect(store.things.value).toHaveLength(15);
    const expectedCursor = encodeTestCursor(remote[14]);

    remote.splice(0, 1);
    apiMock.delete.mockResolvedValueOnce({});
    await store.deleteNote('w-00');
    expect(store.things.value).toHaveLength(14);

    await store.fetchMore();
    expect(apiMock.list).toHaveBeenLastCalledWith(expect.objectContaining({ filter: '#work', cursor: expectedCursor, limit: 15 }));
    expect(store.things.value.map(t => t._id)).toEqual(matching().map(t => t._id));
    expect(store.things.value.some(t => t._id === 'w-15')).toBe(true);
  });

  it('refreshes active search on content changes, creates, undoDelete, and undoArchive', async () => {
    const one = note('one', { content: 'meeting' });
    const edited = note('one', { content: 'meeting updated', revision: 2 });
    const created = note('new', { content: 'meeting new' });
    const deleted = note('gone', { content: 'meeting deleted', revision: 1 });
    const restored = note('gone', { content: 'meeting deleted', revision: 3 });
    const archived = note('arch', { content: 'meeting arch', archived: true, revision: 2 });
    const unarchived = note('arch', { content: 'meeting arch', archived: false, revision: 3 });

    apiMock.list
      .mockResolvedValueOnce({ things: [one], nextCursor: null })
      .mockResolvedValueOnce({ things: [edited], nextCursor: null })
      .mockResolvedValueOnce({ things: [created, edited], nextCursor: null })
      .mockResolvedValueOnce({ things: [restored, created, edited], nextCursor: null })
      .mockResolvedValueOnce({ things: [unarchived, restored, created, edited], nextCursor: null });
    apiMock.update
      .mockResolvedValueOnce({ thing: edited })
      .mockResolvedValueOnce({ thing: unarchived });
    apiMock.create.mockResolvedValueOnce({ thing: created });
    apiMock.restore.mockResolvedValueOnce({ thing: restored });

    const store = useNotes();
    await store.setFilters({ search: 'meeting', tag: null, archived: false });

    expect((await store.updateNote('one', { content: 'meeting updated' })).success).toBe(true);
    await Promise.resolve();
    expect(apiMock.list).toHaveBeenCalledTimes(2);
    expect(store.things.value.map(t => t._id)).toEqual(['one']);

    expect((await store.createNote('meeting new')).success).toBe(true);
    await Promise.resolve();
    expect(apiMock.list).toHaveBeenCalledTimes(3);
    expect(store.things.value.map(t => t._id)).toEqual(['new', 'one']);

    expect((await store.undoDelete(deleted)).success).toBe(true);
    await Promise.resolve();
    expect(apiMock.list).toHaveBeenCalledTimes(4);
    expect(store.things.value.map(t => t._id)).toEqual(['gone', 'new', 'one']);

    expect((await store.undoArchive(archived)).success).toBe(true);
    await Promise.resolve();
    expect(apiMock.list).toHaveBeenCalledTimes(5);
    expect(store.things.value.map(t => t._id)).toEqual(['arch', 'gone', 'new', 'one']);
  });

  it('keeps the dialog snapshot revision for a note outside the current search results', async () => {
    apiMock.list.mockResolvedValue({ things: [] });
    apiMock.update
      .mockResolvedValueOnce({ thing: note('one', { content: 'unmatched', revision: 2 }) })
      .mockResolvedValueOnce({ thing: note('one', { content: 'newer draft', revision: 3 }) });
    apiMock.delete.mockResolvedValue({});
    const store = useNotes();
    await store.setFilters({ search: 'one', tag: null, archived: false });
    const first = await store.updateNote('one', { content: 'unmatched' }, note('one'));
    expect(apiMock.update).toHaveBeenLastCalledWith('one', expect.objectContaining({ expectedRevision: 1 }));
    expect(store.things.value).toEqual([]);

    const second = await store.updateNote('one', { content: 'newer draft' }, first.thing);
    expect(second.success).toBe(true);
    expect(apiMock.update).toHaveBeenLastCalledWith('one', expect.objectContaining({ expectedRevision: 2 }));
    expect(store.things.value).toEqual([]);
    const deleted = await store.deleteNote('one', second.thing);
    expect(apiMock.delete).toHaveBeenCalledWith('one', 3);
    expect(deleted).toEqual({ success: true, thing: second.thing });
  });

  it('does not use another note as an off-list mutation snapshot', async () => {
    const store = useNotes();
    expect((await store.updateNote('one', { content: 'edit' }, note('other'))).success).toBe(false);
    expect((await store.deleteNote('one', note('other'))).success).toBe(false);
    expect(apiMock.update).not.toHaveBeenCalled();
    expect(apiMock.delete).not.toHaveBeenCalled();
  });

  it('updates content and public state', async () => {
    const original = note('one');
    const updated = note('one', { content: 'edited', public: true, modifiedAt: 2 });
    apiMock.list.mockResolvedValue({ things: [original] });
    apiMock.update.mockResolvedValue({ thing: updated });
    const store = useNotes();
    await store.fetchNotes();

    await store.updateNote('one', { content: ' edited ', public: true });

    expect(apiMock.update).toHaveBeenCalledWith('one', expect.objectContaining({
      content: 'edited',
      public: true,
    }));
    expect(store.things.value).toEqual([updated]);
  });

  it('serializes same-note writes from the latest returned revision', async () => {
    const original = note('one');
    const firstResponse = deferred<{ thing: Thing }>();
    apiMock.list.mockResolvedValue({ things: [original] });
    apiMock.update
      .mockReturnValueOnce(firstResponse.promise)
      .mockImplementationOnce((_id, payload) => Promise.resolve({
        thing: note('one', { content: payload.content, revision: 3 }),
      }));
    const store = useNotes();
    await store.fetchNotes();

    const first = store.updateNote('one', { content: 'first' });
    const second = store.updateNote('one', { content: 'second' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(apiMock.update).toHaveBeenCalledTimes(1);
    firstResponse.resolve({ thing: note('one', { content: 'first', revision: 2 }) });
    await Promise.all([first, second]);

    expect(apiMock.update).toHaveBeenNthCalledWith(1, 'one', expect.objectContaining({
      content: 'first', expectedRevision: 1,
    }));
    expect(apiMock.update).toHaveBeenNthCalledWith(2, 'one', expect.objectContaining({
      content: 'second', expectedRevision: 2,
    }));
  });

  it('keeps the content edit snapshot revision even after the list refreshes', async () => {
    const base = note('one');
    const latest = note('one', { content: 'remote edit', revision: 2 });
    const store = useNotes();
    store.things.value = [latest];
    apiMock.update.mockRejectedValue({ code: 'revision_conflict' });
    apiMock.get.mockResolvedValue({ thing: latest });

    const result = await store.updateNote('one', { content: 'local draft' }, base);

    expect(apiMock.update).toHaveBeenCalledTimes(1);
    expect(apiMock.update).toHaveBeenCalledWith('one', expect.objectContaining({
      content: 'local draft', expectedRevision: 1,
    }));
    expect(result).toMatchObject({ success: false, code: 'revision_conflict', retryable: false });
    expect(store.things.value[0]).toEqual(latest);
  });

  it('uses the latest list revision for metadata-only writes, not a stale snapshot', async () => {
    const store = useNotes();
    const latest = note('one', { content: 'remote edit', revision: 2 });
    store.things.value = [latest];
    apiMock.update.mockResolvedValue({ thing: { ...latest, sticky: true, revision: 3 } });
    await store.updateNote('one', { sticky: true }, note('one'));
    expect(apiMock.update).toHaveBeenCalledWith('one', expect.objectContaining({
      content: 'remote edit', sticky: true, expectedRevision: 2,
    }));
  });

  it('keeps a draft and reports an explicit conflict on stale writes', async () => {
    apiMock.list.mockResolvedValue({ things: [note('one')] });
    apiMock.update.mockRejectedValue({ code: 'revision_conflict', message: 'stale revision' });
    apiMock.get.mockResolvedValue({ thing: note('one', { content: 'assistant rewrite', revision: 2 }) });
    const store = useNotes();
    await store.fetchNotes();

    const result = await store.updateNote('one', { content: 'draft kept' });

    expect(result).toEqual({
      success: false,
      code: 'revision_conflict',
      retryable: false,
      error: 'This note changed elsewhere. Your draft was kept; reload before retrying.',
    });
    expect(store.things.value[0].content).toBe('note one');
  });

  it('retries once with a field-level merge when a concurrent write touched other fields', async () => {
    apiMock.list.mockResolvedValue({ things: [note('one')] });
    apiMock.update
      .mockRejectedValueOnce({ code: 'revision_conflict', message: 'stale revision' })
      .mockResolvedValueOnce({ thing: note('one', { content: 'my edit', sticky: true, color: 'mint', revision: 3 }) });
    apiMock.get.mockResolvedValue({ thing: note('one', { sticky: true, color: 'mint', revision: 2 }) });
    const store = useNotes();
    await store.fetchNotes();

    const result = await store.updateNote('one', { content: 'my edit' });

    expect(result.success).toBe(true);
    expect(apiMock.update).toHaveBeenLastCalledWith('one', expect.objectContaining({
      content: 'my edit', sticky: true, expectedRevision: 2,
    }));
  });

  it('does not auto-merge over an assistant write and shows its trace instead', async () => {
    apiMock.list.mockResolvedValue({ things: [note('one')] });
    apiMock.update.mockRejectedValue({ code: 'revision_conflict', message: 'stale revision' });
    const assistant = { action: 'update', client: 'Gemini', at: 2, previous: { content: 'note one' } };
    apiMock.get.mockResolvedValue({ thing: note('one', { content: 'assistant rewrite', revision: 2, assistant }) });
    const store = useNotes();
    await store.fetchNotes();

    const result = await store.updateNote('one', { sticky: true });

    expect(result).toEqual({
      success: false,
      code: 'revision_conflict',
      retryable: false,
      error: 'Gemini just edited this note. Your draft was kept; review the change, then save again.',
    });
    expect(apiMock.update).toHaveBeenCalledTimes(1);
    expect(store.things.value[0].assistant).toEqual(assistant);
  });

  it("reorders the visible list after a color update changes modifiedAt", async () => {
    const first = note('first', { modifiedAt: 3 });
    const second = note('second', { modifiedAt: 2, color: 'default' });
    apiMock.list.mockResolvedValue({ things: [first, second] });
    apiMock.update.mockResolvedValue({ thing: { ...second, color: 'mint', modifiedAt: 4 } });
    const store = useNotes();
    await store.fetchNotes();

    await store.updateNote('second', { color: 'mint' });

    expect(apiMock.update).toHaveBeenCalledWith('second', expect.objectContaining({ color: 'mint' }));
    expect(store.things.value.map((thing) => thing._id)).toEqual(['second', 'first']);
  });

  it('moves sticky notes first and removes archived notes from the active view', async () => {
    const first = note('first', { modifiedAt: 3 });
    const second = note('second', { modifiedAt: 2 });
    apiMock.list.mockResolvedValue({ things: [first, second] });
    const store = useNotes();
    await store.fetchNotes();

    const sticky = note('second', { sticky: true, modifiedAt: 4 });
    apiMock.update.mockResolvedValueOnce({ thing: sticky });
    await store.toggleSticky(second);
    expect(store.things.value.map((thing) => thing._id)).toEqual(['second', 'first']);

    apiMock.update.mockResolvedValueOnce({ thing: { ...sticky, archived: true } });
    await store.toggleArchive(sticky);
    expect(store.things.value.map((thing) => thing._id)).toEqual(['first']);
  });

  it('restores a note from the trash list', async () => {
    const deleted = note('deleted', { deletedAt: 2 });
    apiMock.list.mockResolvedValue({ things: [deleted] });
    apiMock.restore.mockResolvedValue({ thing: note('deleted', { revision: 2 }) });
    const store = useNotes();
    await store.setFilters({ search: '', tag: null, archived: false, deleted: true });

    const result = await store.restoreNote('deleted');

    expect(result.success).toBe(true);
    expect(apiMock.restore).toHaveBeenCalledWith('deleted', 1);
    expect(store.things.value).toEqual([]);
  });

  it('deletes a note from the visible list', async () => {
    apiMock.list.mockResolvedValue({ things: [note('keep'), note('delete')] });
    apiMock.delete.mockResolvedValue(undefined);
    const store = useNotes();
    await store.fetchNotes();

    const result = await store.deleteNote('delete');

    expect(result).toMatchObject({ success: true, thing: { _id: 'delete', revision: 1 } });
    expect(apiMock.delete).toHaveBeenCalledWith('delete', 1);
    expect(store.things.value.map((thing) => thing._id)).toEqual(['keep']);
  });

  it('batch updates multiple notes', async () => {
    const n1 = note('n1', { color: 'default' });
    const n2 = note('n2', { color: 'default' });
    apiMock.list.mockResolvedValue({ things: [n1, n2] });
    apiMock.update.mockImplementation((id, payload) =>
      Promise.resolve({ thing: note(id, payload) })
    );
    const store = useNotes();
    await store.fetchNotes();

    const result = await store.batchUpdateNotes(['n1', 'n2'], { color: 'coral' });
    expect(result.success).toBe(true);
    expect(result.updatedCount).toBe(2);
    expect(result.successfulIds).toEqual(['n1', 'n2']);
    expect(result.failedIds).toEqual([]);
    expect(apiMock.update).toHaveBeenCalledTimes(2);
    expect(store.things.value.every((t) => t.color === 'coral')).toBe(true);
  });

  it('handles partial failure in batch update', async () => {
    const n1 = note('n1', { color: 'default' });
    const n2 = note('n2', { color: 'default' });
    apiMock.list.mockResolvedValue({ things: [n1, n2] });
    apiMock.update.mockImplementation((id, payload) => {
      if (id === 'n2') return Promise.reject(new Error('Update failed'));
      return Promise.resolve({ thing: note(id, payload) });
    });
    const store = useNotes();
    await store.fetchNotes();

    const result = await store.batchUpdateNotes(['n1', 'n2'], { color: 'coral' });
    expect(result.success).toBe(false);
    expect(result.updatedCount).toBe(1);
    expect(result.successfulIds).toEqual(['n1']);
    expect(result.failedIds).toEqual(['n2']);
  });

  it('batch deletes multiple notes', async () => {
    const n1 = note('n1');
    const n2 = note('n2');
    const n3 = note('n3');
    apiMock.list.mockResolvedValue({ things: [n1, n2, n3] });
    apiMock.delete.mockResolvedValue(undefined);
    const store = useNotes();
    await store.fetchNotes();

    const result = await store.batchDeleteNotes(['n1', 'n2']);
    expect(result.success).toBe(true);
    expect(result.deletedCount).toBe(2);
    expect(result.successfulIds).toEqual(['n1', 'n2']);
    expect(result.failedIds).toEqual([]);
    expect(apiMock.delete).toHaveBeenCalledTimes(2);
    expect(store.things.value.map((t) => t._id)).toEqual(['n3']);
  });

  it('undoes a delete by restoring the bumped revision and reinserting the pin', async () => {
    apiMock.list.mockResolvedValue({ things: [note('a', { sticky: true, revision: 3 })] });
    apiMock.delete.mockResolvedValue({});
    apiMock.restore.mockResolvedValue({ thing: note('a', { revision: 5 }) });
    apiMock.update.mockResolvedValue({ thing: note('a', { revision: 6, sticky: true }) });
    const store = useNotes();
    await store.setFilters({ search: '', tag: null, archived: false });

    const deleted = await store.deleteNote('a');
    expect(store.things.value).toHaveLength(0);

    const result = await store.undoDelete(deleted.thing!);
    expect(result.success).toBe(true);
    expect(apiMock.restore).toHaveBeenCalledWith('a', 4);
    expect(apiMock.update).toHaveBeenCalledWith('a', expect.objectContaining({ sticky: true, expectedRevision: 5 }));
    expect(store.things.value.map((t) => [t._id, t.sticky])).toEqual([['a', true]]);
  });

  it('undoes a delete using the revision current when the queued delete actually ran', async () => {
    apiMock.list.mockResolvedValue({ things: [note('a', { revision: 1 })] });
    apiMock.update.mockResolvedValue({ thing: note('a', { revision: 2, color: 'coral' }) });
    apiMock.delete.mockResolvedValue({});
    apiMock.restore.mockResolvedValue({ thing: note('a', { revision: 4 }) });
    const store = useNotes();
    await store.setFilters({ search: '', tag: null, archived: false });

    const colorChange = store.updateNote('a', { color: 'coral' });
    const deletion = store.deleteNote('a');
    await colorChange;
    const deleted = await deletion;

    expect(apiMock.delete).toHaveBeenCalledWith('a', 2);
    await store.undoDelete(deleted.thing!);
    expect(apiMock.restore).toHaveBeenCalledWith('a', 3);
  });

  it('undoes an archive from the active view even though the note left the list', async () => {
    apiMock.list.mockResolvedValue({ things: [note('a', { revision: 1 })] });
    apiMock.update
      .mockResolvedValueOnce({ thing: note('a', { revision: 2, archived: true }) })
      .mockResolvedValueOnce({ thing: note('a', { revision: 3, archived: false }) });
    const store = useNotes();
    await store.setFilters({ search: '', tag: null, archived: false });

    const archived = await store.toggleArchive(store.things.value[0]);
    expect(store.things.value).toHaveLength(0);

    const result = await store.undoArchive(archived.thing!);
    expect(result.success).toBe(true);
    expect(apiMock.update).toHaveBeenLastCalledWith('a', expect.objectContaining({ archived: false, expectedRevision: 2 }));
    expect(store.things.value.map((t) => t._id)).toEqual(['a']);
  });

  it('does not show a restored note in a label view it does not belong to', async () => {
    apiMock.list.mockResolvedValue({ things: [] });
    apiMock.restore.mockResolvedValue({ thing: note('a', { revision: 3, tags: ['work'] }) });
    const store = useNotes();
    await store.setFilters({ search: '', tag: 'home', archived: false });

    const result = await store.undoDelete(note('a', { revision: 2, tags: ['work'] }));
    expect(result.success).toBe(true);
    expect(store.things.value).toEqual([]);
  });

  it('requests only the next page using nextCursor after a create beyond 100 loaded notes', async () => {
    const remote = Array.from({ length: 125 }, (_, i) => note(String(i).padStart(3, '0'), { modifiedAt: 1000 - i }));
    apiMock.list.mockImplementation(serveCursorPages(() => remote));
    const store = useNotes();
    await store.fetchNotes();
    while (store.things.value.length < 105 && store.hasMore.value) await store.fetchMore();
    expect(store.things.value).toHaveLength(105);
    const expectedCursor = encodeTestCursor(remote[104]);

    const created = note('new', { modifiedAt: 2000 });
    remote.unshift(created);
    apiMock.create.mockResolvedValue({ thing: created });
    await store.createNote(created.content);
    apiMock.list.mockClear();

    await store.fetchMore();
    expect(apiMock.list).toHaveBeenCalledTimes(1);
    expect(apiMock.list).toHaveBeenCalledWith(expect.objectContaining({ cursor: expectedCursor, limit: 15 }));
    expect(store.things.value).toHaveLength(121);
    expect(new Set(store.things.value.map(t => t._id)).size).toBe(121);
    expect(store.things.value[0]._id).toBe('new');
    expect(store.hasMore.value).toBe(true);
  });
});
