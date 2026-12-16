import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App.vue';
import type { Thing } from '../api/client';
import { useAuth } from '../composables/useAuth';
import { useNotes } from '../composables/useNotes';
import NotesView from './NotesView.vue';

const NOTE: Thing = {
  _id: 'note-1',
  ownerId: 'user-a',
  content: 'Synthetic note #work',
  richContent: '',
  attachments: [],
  tags: ['work'],
  public: false,
  shared: false,
  archived: false,
  sticky: false,
  createdAt: 1,
  modifiedAt: 1,
  revision: 1,
};

function json(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as Response;
}

function backend(settings: Record<string, unknown> = {}) {
  const state = { deleted: false, archived: false, failDelete: false, content: NOTE.content, revision: NOTE.revision };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method || 'GET';
    if (url === '/api/profile') return json({ user: { id: 'user-a', username: 'alice', displayName: 'Alice' } });
    if (url === '/api/settings') return json({ settings });
    if (url.startsWith('/api/things?')) {
      const wantsArchived = url.includes('archived=true');
      return json({ things: state.deleted || state.archived !== wantsArchived ? [] : [{ ...NOTE, ...state }] });
    }
    if (url === '/api/things/note-1' && method === 'DELETE') {
      if (state.failDelete) return json({ code: 'revision_conflict', message: 'Changed elsewhere' }, 409);
      state.deleted = true;
      state.revision++;
      return json({});
    }
    if (url === '/api/things/note-1' && method === 'PUT') {
      const body = JSON.parse(String(init?.body));
      state.archived = body.archived;
      state.content = body.content;
      state.revision = body.expectedRevision + 1;
      return json({ thing: { ...NOTE, ...state } });
    }
    if (url === '/api/things/note-1/restore' && method === 'POST') {
      state.deleted = false;
      state.revision++;
      return json({ thing: { ...NOTE, ...state } });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  });
  return { state, fetchMock };
}

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

async function dialogAction(action: string) {
  (document.querySelector('.note-modal-card [aria-label="More note actions"]') as HTMLButtonElement).click();
  await settle();
  return document.querySelector(`[role="menu"] [aria-label="${action}"]`) as HTMLButtonElement;
}

async function renderApp(fetchMock: ReturnType<typeof backend>['fetchMock']) {
  vi.stubGlobal('fetch', fetchMock);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: NotesView }] });
  await router.push('/');
  await router.isReady();
  const wrapper = mount(App, { global: { plugins: [router] }, attachTo: document.body });
  await settle();
  return { wrapper, router };
}

describe('Keep-style notes workspace', () => {
  let wrapper: VueWrapper | undefined;

  beforeEach(() => {
    useAuth()._resetState();
    localStorage.clear();
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
    document.body.style.overflow = '';
    vi.unstubAllGlobals();
  });

  it.each([
    ['pin', 'Toggle pin for selected notes', { sticky: true }, 'Pinned 2 notes'],
    ['archive', 'Archive selected notes', { archived: true }, 'Archived 2 notes'],
    ['color', 'Change color for selected notes', { color: 'coral' }, 'Updated color for 2 notes'],
    ['delete', 'Delete selected notes', {}, 'Moved 2 notes to Trash'],
  ] as const)('applies batch %s only to selected notes and clears selection', async (action, label, updates, message) => {
    const { fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    const notes = [NOTE, { ...NOTE, _id: 'note-2', content: 'Second note' }, { ...NOTE, _id: 'note-3', content: 'Unselected note' }];
    fetchMock.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.startsWith('/api/things?')) return json({ things: notes });
      const target = notes.find(note => path === `/api/things/${note._id}`);
      if (target && init?.method === 'PUT') {
        const { expectedRevision, ...changes } = JSON.parse(String(init.body));
        return json({ thing: { ...target, ...changes, revision: expectedRevision + 1 } });
      }
      if (target && init?.method === 'DELETE') return json({});
      return respond(input, init);
    });
    wrapper = (await renderApp(fetchMock)).wrapper;
    expect(wrapper.find('.batch-action-bar').exists()).toBe(false);
    const selectors = wrapper.findAll('[aria-label="Select note"]');
    await selectors[0].trigger('click');
    await selectors[1].trigger('click');
    expect(wrapper.get('.batch-count').text()).toBe('2 selected');
    fetchMock.mockClear();
    await wrapper.get(`.batch-action-bar [aria-label="${label}"]`).trigger('click');
    if (action === 'color') await wrapper.get('.color-palette-popover [aria-label="Coral"]').trigger('click');
    await settle();
    const mutations = fetchMock.mock.calls.filter(([, init]) => init?.method === (action === 'delete' ? 'DELETE' : 'PUT'));
    expect(mutations.map(([path]) => path).sort()).toEqual(['/api/things/note-1', '/api/things/note-2']);
    for (const [, init] of mutations) {
      expect(JSON.parse(String(init?.body))).toEqual(expect.objectContaining({ ...updates, expectedRevision: 1 }));
    }
    expect(wrapper.find('.batch-action-bar').exists()).toBe(false);
    expect(wrapper.text()).toContain(message);
    expect(wrapper.text()).toContain('Unselected note');
    if (action === 'archive' || action === 'delete') expect(wrapper.findAll('.note-card')).toHaveLength(1);
    else {
      const changed = useNotes().things.value.filter(note => note._id !== 'note-3');
      expect(changed).toHaveLength(2);
      for (const note of changed) expect(note).toMatchObject(updates);
      expect(useNotes().things.value.find(note => note._id === 'note-3')).toMatchObject({ sticky: false, archived: false });
    }
  });

  it('closes the batch color palette on Escape without clearing note selection', async () => {
    const { fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    const notes = [NOTE, { ...NOTE, _id: 'note-2', content: 'Second note' }];
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).startsWith('/api/things?')) return json({ things: notes });
      return respond(input, init);
    });
    wrapper = (await renderApp(fetchMock)).wrapper;
    const selectors = wrapper.findAll('[aria-label="Select note"]');
    await selectors[0].trigger('click');
    await selectors[1].trigger('click');
    await wrapper.get('.batch-action-bar [aria-label="Change color for selected notes"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('.color-palette-popover').exists()).toBe(true);
    await wrapper.get('.color-swatch-btn').trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('.color-palette-popover').exists()).toBe(false);
    expect(wrapper.get('.batch-count').text()).toBe('2 selected');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(wrapper.find('.batch-action-bar').exists()).toBe(false);
  });

  it('keeps a dialog draft on its original revision after a list refresh', async () => {
    const { state, fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/things/note-1') {
        if (init?.method === 'PUT' && JSON.parse(String(init.body)).expectedRevision !== state.revision) {
          return json({ code: 'revision_conflict', message: 'Changed elsewhere' }, 409);
        }
        if (!init?.method) return json({ thing: { ...NOTE, ...state } });
      }
      return respond(input, init);
    });
    wrapper = (await renderApp(fetchMock)).wrapper;
    await wrapper.get('.note-card').trigger('click');
    await settle();
    const body = document.querySelector('.modal-textarea') as HTMLTextAreaElement;
    body.value = 'local draft';
    body.dispatchEvent(new Event('input'));
    await settle();
    state.content = 'remote edit';
    state.revision = 2;
    await useNotes().fetchNotes();
    await settle();
    body.dispatchEvent(new Event('blur'));
    await settle();

    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0][1]?.body))).toMatchObject({ content: 'local draft', expectedRevision: 1 });
    expect(state.content).toBe('remote edit');
    expect(body.value).toBe('local draft');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('changed elsewhere');
  });

  it.each([true, false])('copies a dialog draft once, retains the original and recovers from failure (success=%s)', async (success) => {
    const { state, fetchMock } = backend();
    const base = fetchMock.getMockImplementation()!;
    let finish!: (response: Response) => void;
    const posts: Record<string, unknown>[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/things' && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return new Promise<Response>(resolve => { finish = resolve; });
      }
      return base(input, init);
    });
    wrapper = (await renderApp(fetchMock)).wrapper;
    await wrapper.get('.note-card').trigger('click'); await settle();
    const body = document.querySelector('.modal-textarea') as HTMLTextAreaElement;
    body.value = 'Copy this unsaved draft #work'; body.dispatchEvent(new Event('input'));
    (document.querySelector('.note-modal-card [aria-label="More note actions"]') as HTMLButtonElement).click(); await settle();
    const copyButton = document.querySelector('[role="menuitem"][aria-label="Make a copy"]') as HTMLButtonElement;
    copyButton.click(); await settle();
    expect(posts).toHaveLength(1); expect(posts[0]).toEqual({ content: 'Copy this unsaved draft #work', attachments: [] });
    expect(body.disabled).toBe(true);
    expect(document.querySelector('.save-status')?.textContent).toBe('Creating copy…');
    copyButton.click(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await settle();
    expect(posts).toHaveLength(1); expect(document.querySelector('.note-modal-card')).not.toBeNull();
    finish(success ? json({ thing: { ...NOTE, _id: 'note-copy', content: posts[0].content } }) : json({ message: 'Copy failed' }, 500));
    await settle();
    expect(state.content).toBe(NOTE.content); expect(state.revision).toBe(1);
    expect(body.value).toBe('Copy this unsaved draft #work'); expect(body.disabled).toBe(false);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);
    expect(wrapper.findAll('.note-card')).toHaveLength(success ? 2 : 1);
    if (!success) expect(document.querySelector('.modal-error-banner')?.textContent).toContain('Copy failed');
  });

  it.each(['grid', 'list'])('keeps focus, selection and dialog drafts through saves in %s mode', async (mode) => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: (entries: unknown[]) => void) {}
      observe() { this.callback([{ contentRect: { width: 600 } }]); }
      disconnect() {}
    });
    localStorage.setItem('meemo_view_mode', mode);
    const notes = [
      { ...NOTE, _id: 'tall', content: 'short fallback', richContent: '长'.repeat(1000), modifiedAt: 3 },
      { ...NOTE, _id: 'editable', content: 'Editable', modifiedAt: 2 },
      { ...NOTE, _id: 'selected', content: 'Selected', modifiedAt: 1 },
      { ...NOTE, _id: 'tail', content: 'Tail', modifiedAt: 0 },
    ];
    const { fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/things?')) return json({ things: notes });
      if (url.startsWith('/api/things/') && init?.method === 'PUT') {
        const note = notes.find(note => url.endsWith('/' + note._id))!;
        const body = JSON.parse(String(init.body));
        Object.assign(note, body, {
          richContent: body.content === 'Saved body' ? '长'.repeat(1000) : note.richContent,
          revision: body.expectedRevision + 1,
          modifiedAt: 10,
        });
        return json({ thing: { ...note } });
      }
      return respond(input, init);
    });
    wrapper = (await renderApp(fetchMock)).wrapper;
    const card = (id: string) => wrapper!.get(`[data-note-id="${id}"]`);
    const columns = () => {
      const colCount = mode === 'grid' ? 2 : 1;
      const cols: string[][] = Array.from({ length: colCount }, () => []);
      for (const el of wrapper!.findAll('.note-card')) {
        const col = mode === 'grid' ? Number(el.attributes('data-column') || 0) : 0;
        cols[col]?.push(el.attributes('data-note-id')!);
      }
      return cols;
    };
    expect(columns()).toEqual(mode === 'grid' ? [['tall'], ['editable', 'selected', 'tail']] : [['tall', 'editable', 'selected', 'tail']]);
    const original = card('editable').element;
    await card('selected').get('.card-select-btn').trigger('click');
    await card('editable').get('.color-btn').trigger('click');
    await card('editable').get('[aria-label="Coral"]').trigger('click');
    await settle();
    expect(card('selected').classes()).toContain('is-selected');
    expect(document.activeElement).toBe(card('editable').get('.color-btn').element);
    expect(card('editable').find('.color-palette-popover').exists()).toBe(false);
    expect(card('editable').element).toBe(original);
    expect(columns()).toEqual(mode === 'grid' ? [['editable', 'selected', 'tail'], ['tall']] : [['editable', 'tall', 'selected', 'tail']]);

    await wrapper.get('[aria-label="Clear selection"]').trigger('click');
    await card('editable').get('.card-body').trigger('click');
    await settle();
    const body = document.querySelector('.modal-textarea') as HTMLTextAreaElement;
    body.focus();
    body.value = 'Saved body';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await settle();
    expect(document.querySelector('.modal-textarea')).toBe(body);
    expect(document.activeElement).toBe(body);
    expect(body.value).toBe('Saved body');
    expect(columns()).toEqual(mode === 'grid' ? [['editable', 'selected'], ['tall', 'tail']] : [['editable', 'tall', 'selected', 'tail']]);
    body.value = 'Next unsaved draft';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(body.value).toBe('Next unsaved draft');
    expect(notes.find(note => note._id === 'editable')?.content).toBe('Saved body');
    expect(wrapper.findAll('.note-card')).toHaveLength(4);
  });

  it('moves a note to Trash without confirmation and restores it from the snackbar Undo', async () => {
    const { fetchMock } = backend();
    wrapper = (await renderApp(fetchMock)).wrapper;

    await wrapper.get('.note-card [aria-label="More note actions"]').trigger('click');
    await settle();
    (document.querySelector('[role="menu"] [aria-label="Delete note"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.find('.note-card').exists()).toBe(false);
    expect(wrapper.get('.snackbar').text()).toContain('Note moved to Trash');

    await wrapper.get('.snackbar-action').trigger('click');
    await settle();

    const restore = fetchMock.mock.calls.find(([url]) => url === '/api/things/note-1/restore');
    expect(JSON.parse(String(restore?.[1]?.body))).toEqual({ expectedRevision: 2 });
    expect(wrapper.find('.note-card').exists()).toBe(true);
    expect(wrapper.find('.snackbar').exists()).toBe(false);
  });

  it('undoes an archive from the snackbar', async () => {
    const { fetchMock, state } = backend();
    wrapper = (await renderApp(fetchMock)).wrapper;

    await wrapper.get('.note-card [aria-label="More note actions"]').trigger('click');
    await settle();
    (document.querySelector('[role="menu"] [aria-label="Archive note"]') as HTMLButtonElement).click();
    await settle();
    expect(state.archived).toBe(true);
    expect(wrapper.find('.note-card').exists()).toBe(false);

    await wrapper.get('.snackbar-action').trigger('click');
    await settle();
    expect(state.archived).toBe(false);
    expect(wrapper.find('.note-card').exists()).toBe(true);
  });

  it.each(['Archive note', 'Move note to trash'])('saves a dialog draft before %s and Undo restores that draft', async (action) => {
    const { fetchMock, state } = backend();
    wrapper = (await renderApp(fetchMock)).wrapper;
    await wrapper.get('.note-card .card-body').trigger('click');
    await settle();
    const body = document.querySelector('.modal-textarea') as HTMLTextAreaElement;
    body.value = 'Draft preserved through Undo';
    body.dispatchEvent(new Event('input'));
    (await dialogAction(action)).click();
    await settle();

    expect(state.content).toBe('Draft preserved through Undo');
    expect(document.querySelector('.note-modal-overlay')).toBeNull();
    expect(wrapper.find('.note-card').exists()).toBe(false);
    await wrapper.get('.snackbar-action').trigger('click');
    await settle();
    expect(wrapper.get('.note-card').text()).toContain('Draft preserved through Undo');
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method);
    expect(writes).toHaveLength(3);
    expect(JSON.parse(String(writes[0][1]?.body))).toMatchObject({ content: state.content, expectedRevision: 1 });
    expect(JSON.parse(String(writes[1][1]?.body))).toMatchObject({ expectedRevision: 2 });
    expect(JSON.parse(String(writes[2][1]?.body))).toMatchObject({ expectedRevision: 3 });
  });

  it.each(['Archive note', 'Move note to trash'])('locks the dialog during a delayed %s instead of losing subsequent edits', async (action) => {
    const { fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === 'DELETE' || (init?.method === 'PUT' && JSON.parse(String(init.body)).archived)) await pending;
      return respond(input, init);
    });
    wrapper = (await renderApp(fetchMock)).wrapper;
    await wrapper.get('.note-card .card-body').trigger('click');
    await settle();
    const body = document.querySelector('.modal-textarea') as HTMLTextAreaElement;
    body.value = 'Draft before delayed action';
    body.dispatchEvent(new Event('input'));
    const button = await dialogAction(action);
    button.click();
    await settle();

    expect(body.disabled).toBe(true);
    const lockedControl = document.querySelector('.note-modal-card [aria-label="More note actions"]') as HTMLButtonElement;
    expect(lockedControl.disabled).toBe(true);
    lockedControl.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(document.querySelector('.note-modal-overlay')).not.toBeNull();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method)).toHaveLength(2);

    release();
    await settle();
    expect(document.querySelector('.note-modal-overlay')).toBeNull();
    await wrapper.get('.snackbar-action').trigger('click');
    await settle();
    expect(wrapper.get('.note-card').text()).toContain('Draft before delayed action');
  });

  it('keeps the note dialog and its draft open when deleting fails', async () => {
    const { fetchMock, state } = backend();
    state.failDelete = true;
    wrapper = (await renderApp(fetchMock)).wrapper;

    await wrapper.get('.note-card .card-body').trigger('click');
    await settle();
    const body = document.querySelector('.modal-textarea') as HTMLTextAreaElement;
    body.value = 'Unsaved edit';
    body.dispatchEvent(new Event('input'));
    (await dialogAction('Move note to trash')).click();
    await settle();

    expect(document.querySelector('.note-modal-overlay')).not.toBeNull();
    expect((document.querySelector('.modal-textarea') as HTMLTextAreaElement).value).toBe('Unsaved edit');
    expect(wrapper.get('.snackbar').text()).toContain('This note changed elsewhere');
    const modalAlert = document.querySelector('.note-modal-overlay .modal-error-banner[role="alert"]');
    expect(modalAlert?.textContent).toContain('This note changed elsewhere');
    expect(modalAlert?.closest('[inert]')).toBeNull();
  });

  it('moves focus into the mobile drawer, traps Tab, and returns focus on Escape', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const { fetchMock } = backend();
    wrapper = (await renderApp(fetchMock)).wrapper;

    const menu = wrapper.get('.menu-btn');
    await menu.trigger('click');
    await settle();
    const items = wrapper.findAll('.sidebar-item');
    expect(document.activeElement).toBe(items[0].element);

    (items[items.length - 1].element as HTMLElement).focus();
    await items[items.length - 1].trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(items[0].element);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(wrapper.find('.app-sidebar-slot.mobile-open').exists()).toBe(false);
    expect(document.activeElement).toBe(menu.element);
  });

  it('shows a copy toast when idle without dismissing an active Undo snackbar', async () => {
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    const { fetchMock, state } = backend();
    const respond = fetchMock.getMockImplementation()!;
    const second = { ...NOTE, _id: 'note-2', content: 'Second note to copy' };
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).startsWith('/api/things?')) {
        return json({ things: state.deleted ? [second] : [{ ...NOTE, ...state }, second] });
      }
      return respond(input, init);
    });

    try {
      wrapper = (await renderApp(fetchMock)).wrapper;

      await wrapper.get('[data-note-id="note-2"] [aria-label="Copy note"]').trigger('click');
      await settle();
      expect(writeText).toHaveBeenCalledWith('Second note to copy');
      expect(wrapper.get('.snackbar').text()).toContain('Copied to clipboard');

      await wrapper.get('[data-note-id="note-1"] [aria-label="More note actions"]').trigger('click');
      await settle();
      (document.querySelector('[role="menu"] [aria-label="Delete note"]') as HTMLButtonElement).click();
      await settle();
      expect(wrapper.get('.snackbar').text()).toContain('Note moved to Trash');
      expect(wrapper.get('.snackbar-action').text()).toBe('Undo');

      await wrapper.get('[data-note-id="note-2"] [aria-label="Copy note"]').trigger('click');
      await settle();
      expect(writeText).toHaveBeenLastCalledWith('Second note to copy');
      expect(wrapper.get('.snackbar').text()).toContain('Note moved to Trash');
      expect(wrapper.get('.snackbar-action').text()).toBe('Undo');

      await wrapper.get('.snackbar-action').trigger('click');
      await settle();
      expect(state.deleted).toBe(false);
      expect(wrapper.find('[data-note-id="note-1"]').exists()).toBe(true);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
    }
  });

  it('opens NoteDetailModal with full text from clicking a truncated card or its read-more button', async () => {
    const longContent = Array.from({ length: 50 }, (_, i) => `Line ${i + 1}`).join('\n') + '\ntail-marker';
    const { fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    const longNote = { ...NOTE, _id: 'note-long', content: longContent };
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).startsWith('/api/things?')) return json({ things: [longNote] });
      return respond(input, init);
    });

    wrapper = (await renderApp(fetchMock)).wrapper;

    const previewBody = wrapper.get('[data-note-id="note-long"] .card-body');
    expect(previewBody.text()).not.toContain('tail-marker');

    const hintButton = wrapper.get('[data-note-id="note-long"] button.card-preview-hint');
    await hintButton.trigger('click');
    await settle();

    const modalTextarea = document.querySelector('.note-modal-overlay textarea') as HTMLTextAreaElement | null;
    expect(modalTextarea).not.toBeNull();
    expect(modalTextarea!.value).toContain('tail-marker');

    (document.querySelector('.note-modal-overlay .done-btn') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('.note-modal-overlay')).toBeNull();

    await previewBody.trigger('click');
    await settle();
    expect((document.querySelector('.note-modal-overlay textarea') as HTMLTextAreaElement).value).toContain('tail-marker');
  });

  it('opens NoteDetailModal from read-more button during batch selection without changing selection', async () => {
    const longContent = Array.from({ length: 50 }, (_, i) => `Line ${i + 1}`).join('\n') + '\ntail-marker';
    const longNote = { ...NOTE, _id: 'note-long', content: longContent };
    const { fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).startsWith('/api/things?')) return json({ things: [NOTE, longNote] });
      return respond(input, init);
    });

    wrapper = (await renderApp(fetchMock)).wrapper;

    await wrapper.get('[data-note-id="note-1"] .card-select-btn').trigger('click');
    expect(wrapper.get('.batch-count').text()).toBe('1 selected');

    // Clicking card body in selection mode toggles selection instead of opening detail.
    await wrapper.get('[data-note-id="note-long"] .card-body').trigger('click');
    expect(wrapper.get('.batch-count').text()).toBe('2 selected');
    expect(document.querySelector('.note-modal-overlay')).toBeNull();

    // Clicking explicit read-more button opens NoteDetailModal and leaves selection untouched.
    await wrapper.get('[data-note-id="note-long"] button.card-preview-hint').trigger('click');
    await settle();
    const modalOverlay = document.querySelector('.note-modal-overlay') as HTMLElement | null;
    const modalTextarea = document.querySelector('.note-modal-overlay textarea') as HTMLTextAreaElement | null;
    expect(modalOverlay).not.toBeNull();
    expect(modalTextarea).not.toBeNull();
    expect(modalTextarea!.value).toContain('tail-marker');
    expect(wrapper.get('.batch-count').text()).toBe('2 selected');

    // Background app subtree and batch toolbar are isolated/suspended while NoteDetailModal is open.
    expect(wrapper.get('.stream-column').element.closest('[inert]')).not.toBeNull();
    expect(wrapper.get('.batch-action-bar').attributes('inert')).toBeDefined();
    expect(wrapper.get('.batch-action-bar').attributes('aria-hidden')).toBe('true');
    const batchDeleteBtn = wrapper.get('[aria-label="Delete selected notes"]').element as HTMLButtonElement;
    expect(batchDeleteBtn.disabled).toBe(true);
    await wrapper.get('[aria-label="Delete selected notes"]').trigger('click');
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);

    // Tab / Shift+Tab stays trapped inside NoteDetailModal and cannot escape to background controls.
    const modalCloseBtn = document.querySelector('.note-modal-overlay .done-btn') as HTMLButtonElement;
    modalCloseBtn.focus();
    expect(document.activeElement).toBe(modalCloseBtn);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(modalOverlay!.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(batchDeleteBtn);
    expect(document.activeElement).not.toBe(modalCloseBtn);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(modalCloseBtn);

    // Escape closes NoteDetailModal without clearing batch selection and removes inert isolation.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(document.querySelector('.note-modal-overlay')).toBeNull();
    expect(wrapper.get('.batch-count').text()).toBe('2 selected');
    expect(wrapper.get('.stream-column').element.closest('[inert]')).toBeNull();
    expect(wrapper.get('.batch-action-bar').attributes('inert')).toBeUndefined();
    expect(batchDeleteBtn.disabled).toBe(false);
  });

  it('preserves NoteDetailModal scroll lock, z-index stacking, and focus isolation when opening and closing ImageLightbox', async () => {
    const noteWithImage = {
      ...NOTE,
      attachments: [{ identifier: 'img-1', fileName: 'photo.png', size: 1024 }],
    };
    const { fetchMock } = backend();
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).startsWith('/api/things?')) return json({ things: [noteWithImage] });
      return respond(input, init);
    });

    wrapper = (await renderApp(fetchMock)).wrapper;

    // 1. Open and close ImageLightbox from a card first so its Teleport anchor exists before NoteDetailModal.
    await wrapper.get('[data-note-id="note-1"] .card-image-link').trigger('click');
    await settle();
    expect(document.querySelector('.lightbox-overlay')).not.toBeNull();
    (document.querySelector('.lightbox-overlay .close-btn') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('.lightbox-overlay')).toBeNull();
    expect(document.body.style.overflow).toBe('');

    // 2. Open NoteDetailModal from the card body -> locks body scroll immediately.
    await wrapper.get('[data-note-id="note-1"] .card-body').trigger('click');
    await settle();
    const detailOverlay = document.querySelector('.note-modal-overlay') as HTMLElement | null;
    expect(detailOverlay).not.toBeNull();
    expect(document.body.style.overflow).toBe('hidden');

    // 3. Open ImageLightbox from inside NoteDetailModal -> stacks above NoteDetailModal, marks detail inert, and keeps scroll locked.
    (document.querySelector('.note-modal-overlay .modal-image-link') as HTMLAnchorElement).click();
    await settle();
    const lightboxOverlay = document.querySelector('.lightbox-overlay') as HTMLElement | null;
    expect(lightboxOverlay).not.toBeNull();
    expect(Number(lightboxOverlay!.style.zIndex)).toBeGreaterThan(Number(detailOverlay!.style.zIndex));
    expect(detailOverlay!.closest('[inert]')).not.toBeNull();
    expect(document.body.style.overflow).toBe('hidden');

    // 4. First Escape closes only ImageLightbox -> NoteDetailModal stays open, un-inert, and body scroll stays locked.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(document.querySelector('.lightbox-overlay')).toBeNull();
    expect(document.querySelector('.note-modal-overlay')).not.toBeNull();
    expect(detailOverlay!.closest('[inert]')).toBeNull();
    expect(document.body.style.overflow).toBe('hidden');

    // 5. Second Escape closes NoteDetailModal -> body scroll lock is cleanly restored.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(document.querySelector('.note-modal-overlay')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });

  it('keeps background subtrees inert while More actions or Note color popovers pause the detail trap', async () => {
    const { fetchMock } = backend();
    wrapper = (await renderApp(fetchMock)).wrapper;

    await wrapper.get('.note-card .card-body').trigger('click');
    await settle();

    const detailOverlay = document.querySelector('.note-modal-overlay') as HTMLElement | null;
    expect(detailOverlay).not.toBeNull();
    expect(wrapper.element.closest('[inert]')).not.toBeNull();

    // Open More note actions menu -> background stays inert while modal & menu remain interactive.
    (document.querySelector('.note-modal-card [aria-label="More note actions"]') as HTMLButtonElement).click();
    await settle();
    const menu = document.querySelector('[role="menu"]') as HTMLElement | null;
    expect(menu).not.toBeNull();
    expect(wrapper.element.closest('[inert]')).not.toBeNull();
    expect(detailOverlay!.closest('[inert]')).toBeNull();
    expect(menu!.closest('[inert]')).toBeNull();

    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(document.querySelector('[role="menu"]')).toBeNull();

    // Open Note color popover -> background stays inert while modal & popover remain interactive.
    (document.querySelector('.note-modal-card [aria-label="Note color"]') as HTMLButtonElement).click();
    await settle();
    const popover = document.querySelector('.color-palette-popover') as HTMLElement | null;
    expect(popover).not.toBeNull();
    expect(wrapper.element.closest('[inert]')).not.toBeNull();
    expect(detailOverlay!.closest('[inert]')).toBeNull();
    expect(popover!.closest('[inert]')).toBeNull();

    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(document.querySelector('.color-palette-popover')).toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(document.querySelector('.note-modal-overlay')).toBeNull();
    expect(wrapper.element.closest('[inert]')).toBeNull();
  });
});
