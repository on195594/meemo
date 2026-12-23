import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.vue';
import type { Thing, UserProfile } from './api/client';
import { useAuth } from './composables/useAuth';
import { useNotes } from './composables/useNotes';
import NotesView from './views/NotesView.vue';

const accounts: Record<'a' | 'b', UserProfile> = {
  a: { id: 'user-a', username: 'alice', displayName: 'Alice', email: 'alice@example.com' },
  b: { id: 'user-b', username: 'bob', displayName: 'Bob', email: 'bob@example.com' },
};

function note(owner: 'a' | 'b'): Thing {
  return {
    _id: `note-${owner}`,
    ownerId: `user-${owner}`,
    content: `${owner.toUpperCase()} private note`,
    richContent: '',
    attachments: owner === 'a' ? [{ identifier: 'image-a', type: 'image', fileName: 'private-a.jpg' }] : [],
    tags: [],
    public: false,
    shared: false,
    archived: false,
    sticky: false,
    createdAt: 1,
    modifiedAt: 1,
    revision: 1,
  };
}

function json(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 401 ? 'Unauthorized' : 'OK',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as Response;
}

const WALLPAPER = 'data:image/png;base64,iVBORw0KGgo=';

function backend(settings: Record<string, unknown> = {}) {
  const state: { current: 'a' | 'b' | null; rejectNextThings: boolean; emptyThings: boolean } = {
    current: 'a',
    rejectNextThings: false,
    emptyThings: false,
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method || 'GET';

    if (url === '/api/login' && method === 'POST') {
      state.current = JSON.parse(String(init?.body)).username === 'alice' ? 'a' : 'b';
      return json({ user: accounts[state.current] });
    }
    if (url === '/api/logout' && method === 'POST') {
      state.current = null;
      return json({});
    }
    if (url === '/api/profile') {
      return state.current
        ? json({ user: accounts[state.current] })
        : json({ code: 'authentication_required', message: 'Log in' }, 401);
    }
    if (url.startsWith('/api/things?')) {
      if (state.rejectNextThings) {
        state.rejectNextThings = false;
        return json({ code: 'authentication_required', message: 'Expired' }, 401);
      }
      return json({ things: state.current && !state.emptyThings ? [note(state.current)] : [] });
    }
    if (url === '/api/settings') return json({ settings });
    if (url === '/api/users') {
      return json({ users: Object.values(accounts).map(({ username, displayName }) => ({ username, displayName })) });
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

async function renderApp(fetchMock: ReturnType<typeof backend>['fetchMock']) {
  vi.stubGlobal('fetch', fetchMock);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: NotesView },
      { path: '/public/:userId', component: { template: '<div />' } },
    ],
  });
  await router.push('/');
  await router.isReady();
  const wrapper = mount(App, { global: { plugins: [router] } });
  await settle();
  return { wrapper, router };
}

describe('App authenticated note flows', () => {
  let wrapper: VueWrapper | undefined;

  beforeEach(() => {
    useAuth()._resetState();
    localStorage.clear();
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
    vi.unstubAllGlobals();
    document.body.className = '';
    document.body.removeAttribute('style');
    document.documentElement.removeAttribute('data-theme');
  });

  it('reloads NotesView when header search changes the route query', async () => {
    const { fetchMock } = backend();
    const rendered = await renderApp(fetchMock);
    wrapper = rendered.wrapper;
    fetchMock.mockClear();

    const input = wrapper.get('.header-search-input');
    await input.setValue('needle');
    await input.trigger('keydown', { key: 'Enter' });
    await settle();

    expect(rendered.router.currentRoute.value.query.q).toBe('needle');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/things?filter=needle&archived=false&limit=15',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  });

  it('does not reopen the expired account’s note or image after another account logs in', async () => {
    const { state, fetchMock } = backend();
    const rendered = await renderApp(fetchMock);
    wrapper = rendered.wrapper;
    expect(wrapper.text()).toContain('A private note');
    expect(localStorage.getItem('meemo_has_session')).toBe('1');

    await wrapper.get('.note-card').trigger('click');
    await vi.dynamicImportSettled();
    const dialog = document.querySelector('[role="dialog"][aria-label="Edit note"]')!;
    expect(dialog.querySelector('textarea.modal-textarea')).toHaveProperty('value', 'A private note');
    dialog.querySelector<HTMLAnchorElement>('.modal-image-link')!.click();
    await vi.dynamicImportSettled();
    expect(document.querySelector('.lightbox-img')?.getAttribute('src')).toContain('image-a');

    state.rejectNextThings = true;
    const archiveBtn = wrapper.findAll('.sidebar-item').find((w) => w.text().includes('Archive'))!;
    await archiveBtn.trigger('click');
    await settle();

    expect(useAuth().user.value).toBeNull();
    expect(useAuth().sessionExpired.value).toBe(true);
    expect(useNotes().things.value).toEqual([]);
    expect(localStorage.getItem('meemo_has_session')).toBeNull();
    expect(wrapper.get('.session-expired-banner').text()).toContain('Your session has expired');
    expect(wrapper.text()).not.toContain('A private note');

    await useAuth().login('bob', 'password');
    await settle();
    expect(wrapper.text()).toContain('B private note');
    expect(document.querySelector('[role="dialog"][aria-label="Edit note"], .lightbox-overlay')).toBeNull();
  });

  it('keeps loaded notes when the current account logs in again', async () => {
    const { fetchMock } = backend();
    wrapper = (await renderApp(fetchMock)).wrapper;
    fetchMock.mockClear();
    expect(await useAuth().login('alice', 'password')).toEqual({ success: true });
    await settle();
    expect(wrapper.text()).toContain('A private note');
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/things?'))).toBe(false);
  });

  it('does not retain user A notes after logout and user B login', async () => {
    const { state, fetchMock } = backend();
    const rendered = await renderApp(fetchMock);
    wrapper = rendered.wrapper;
    expect(wrapper.text()).toContain('A private note');

    await wrapper.get('.user-profile-btn').trigger('click');
    await settle();
    (document.querySelector('.action-menu-panel .logout-btn') as HTMLButtonElement).click();
    await settle();

    expect(state.current).toBeNull();
    expect(useNotes().things.value).toEqual([]);
    expect(wrapper.text()).not.toContain('A private note');

    await wrapper.get('.login-btn').trigger('click');
    await wrapper.get('#login-username').setValue('bob');
    await wrapper.get('#login-password').setValue('password');
    await wrapper.get('.auth-form').trigger('submit');
    await settle();

    expect(useAuth().user.value?.id).toBe('user-b');
    expect(wrapper.get('.user-profile-btn').attributes('aria-label')).toContain('Bob');
    expect(wrapper.text()).toContain('B private note');
    expect(wrapper.text()).not.toContain('A private note');
  });

  it('cycles theme between auto, dark, and light and updates document theme attribute', async () => {
    const { fetchMock } = backend();
    const rendered = await renderApp(fetchMock);
    wrapper = rendered.wrapper;

    const themeBtn = wrapper.get('.theme-toggle-btn');
    expect(themeBtn.attributes('aria-label')).toContain('Auto');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    await themeBtn.trigger('click');
    await settle();
    expect(themeBtn.attributes('aria-label')).toContain('Dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('meemo_theme')).toBe('dark');

    await themeBtn.trigger('click');
    await settle();
    expect(themeBtn.attributes('aria-label')).toContain('Light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('meemo_theme')).toBe('light');

    await themeBtn.trigger('click');
    await settle();
    expect(themeBtn.attributes('aria-label')).toContain('Auto');
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(localStorage.getItem('meemo_theme')).toBe('auto');
  });

  it('cycles theme from the navigation drawer and keeps the header control in sync', async () => {
    const { fetchMock } = backend();
    wrapper = (await renderApp(fetchMock)).wrapper;

    const drawerBtn = wrapper.get('.sidebar-theme-btn');
    expect(drawerBtn.text()).toBe('Theme: Auto');

    await drawerBtn.trigger('click');
    await settle();
    expect(drawerBtn.text()).toBe('Theme: Dark');
    expect(wrapper.get('.theme-toggle-btn').attributes('aria-label')).toContain('Dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('keeps the stored theme when logout resets user-scoped settings', async () => {
    const { fetchMock } = backend();
    const rendered = await renderApp(fetchMock);
    wrapper = rendered.wrapper;

    await wrapper.get('.theme-toggle-btn').trigger('click');
    await settle();
    expect(localStorage.getItem('meemo_theme')).toBe('dark');

    await wrapper.get('.user-profile-btn').trigger('click');
    await settle();
    (document.querySelector('.action-menu-panel .logout-btn') as HTMLButtonElement).click();
    await settle();

    expect(localStorage.getItem('meemo_theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(wrapper.get('.theme-toggle-btn').attributes('aria-label')).toContain('Dark');
  });

  it.each([
    { query: { archived: 'true' }, title: 'Archive', empty: 'Your archived notes appear here' },
    { query: { deleted: 'true' }, title: 'Trash', empty: 'No notes in Trash' },
  ])('labels the empty $title view without calling it a failed search', async ({ query, title, empty }) => {
    const { state, fetchMock } = backend();
    state.emptyThings = true;
    const rendered = await renderApp(fetchMock);
    wrapper = rendered.wrapper;

    await rendered.router.replace({ query });
    await settle();
    expect(wrapper.get('.workspace-title').text()).toBe(title);
    expect(wrapper.get('.empty-state h2').text()).toBe(empty);
    expect(wrapper.get('.sidebar-item.active').text()).toBe(title);

    await rendered.router.replace({ query: { ...query, q: 'needle' } });
    await settle();
    expect(wrapper.get('.empty-state h2').text()).toBe('No matching results');
    expect(wrapper.get('.clear-all-link').text()).toBe('Clear search');
  });

  it('applies loaded theme and wallpaper on boot and clears wallpaper on logout', async () => {
    const { fetchMock } = backend({ theme: 'dark', backgroundImageDataUrl: WALLPAPER });
    wrapper = (await renderApp(fetchMock)).wrapper;
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(wrapper.get('.theme-toggle-btn').attributes('aria-label')).toContain('Dark');
    expect(wrapper.get('#meemo-app').classes()).toContain('has-custom-bg');
    expect(document.body.style.backgroundImage).toContain(WALLPAPER);

    await wrapper.get('.user-profile-btn').trigger('click');
    await settle();
    (document.querySelector('.action-menu-panel .logout-btn') as HTMLButtonElement).click();
    await settle();

    expect(wrapper.get('#meemo-app').classes()).not.toContain('has-custom-bg');
    expect(document.body.style.backgroundImage).toBe('');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('fetches profile, settings, and notes in parallel without duplicates when session hint is present', async () => {
    localStorage.setItem('meemo_has_session', '1');
    let resolveProfile!: (res: Response) => void;
    const { fetchMock } = backend({ theme: 'dark', backgroundImageDataUrl: WALLPAPER });
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      if (String(input) === '/api/profile') {
        return new Promise<Response>((resolve) => { resolveProfile = resolve; });
      }
      return base(input, init);
    });

    vi.stubGlobal('fetch', fetchMock);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: NotesView }],
    });
    await router.push('/');
    await router.isReady();
    wrapper = mount(App, { global: { plugins: [router] } });
    await settle();

    // Settings and notes must start before /api/profile resolves.
    const calledUrls = () => fetchMock.mock.calls.map(([input]) => String(input));
    expect(calledUrls()).toContain('/api/profile');
    expect(calledUrls()).toContain('/api/settings');
    expect(calledUrls()).toContain('/api/things?archived=false&limit=15');

    // Resolving /api/profile must preserve boot-prefetched settings and notes without refetching.
    resolveProfile(json({ user: accounts.a }));
    await settle();

    expect(calledUrls().filter((u) => u === '/api/settings')).toHaveLength(1);
    expect(calledUrls().filter((u) => u.startsWith('/api/things?'))).toHaveLength(1);
    expect(wrapper.text()).toContain('A private note');
    expect(wrapper.get('#meemo-app').classes()).toContain('has-custom-bg');
  });

  it('recovers cleanly when parallel boot hits an expired session and user logs in again', async () => {
    localStorage.setItem('meemo_has_session', '1');
    const { state, fetchMock } = backend();
    const base = fetchMock.getMockImplementation()!;
    state.current = null;
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (!state.current && (url === '/api/settings' || url.startsWith('/api/things?'))) {
        return Promise.resolve(json({ code: 'authentication_required', message: 'Expired' }, 401));
      }
      return base(input, init);
    });
    wrapper = (await renderApp(fetchMock)).wrapper;

    expect(localStorage.getItem('meemo_has_session')).toBeNull();
    expect(useAuth().sessionExpired.value).toBe(true);
    expect(useNotes().things.value).toEqual([]);

    await wrapper.get('.login-btn').trigger('click');
    await wrapper.get('#login-username').setValue('bob');
    await wrapper.get('#login-password').setValue('password');
    await wrapper.get('.auth-form').trigger('submit');
    await settle();

    expect(useAuth().user.value?.id).toBe('user-b');
    expect(wrapper.text()).toContain('B private note');
  });

  it('prevents auto-restoring the session on remount when remote logout fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { state, fetchMock } = backend();
      const base = fetchMock.getMockImplementation()!;
      let failLogout = true;
      fetchMock.mockImplementation((input, init) => {
        const url = String(input);
        const method = init?.method || 'GET';
        if (url === '/api/logout' && method === 'POST' && failLogout) {
          return Promise.reject(new Error('Network offline'));
        }
        return base(input, init);
      });

      const rendered = await renderApp(fetchMock);
      wrapper = rendered.wrapper;
      expect(wrapper.text()).toContain('A private note');

      await wrapper.get('.user-profile-btn').trigger('click');
      await settle();
      (document.querySelector('.action-menu-panel .logout-btn') as HTMLButtonElement).click();
      await settle();

      // Server still has Alice's session, but local state is cleared and banner prompts retry.
      expect(state.current).toBe('a');
      expect(useNotes().things.value).toEqual([]);
      expect(wrapper.text()).not.toContain('A private note');
      expect(wrapper.get('.session-expired-banner').text()).toContain('Retry Sign Out');
      expect(localStorage.getItem('meemo_logout_pending')).toBe('1');

      // Simulate browser restart: remount App while still offline -> must retry /api/logout and not restore Alice.
      wrapper.unmount();
      wrapper = undefined;
      useAuth()._resetState();
      fetchMock.mockClear();

      wrapper = (await renderApp(fetchMock)).wrapper;
      const calledUrls = fetchMock.mock.calls.map(([input]) => String(input));
      expect(calledUrls).toContain('/api/logout');
      expect(calledUrls).not.toContain('/api/profile');
      expect(useAuth().user.value).toBeNull();
      expect(wrapper.text()).not.toContain('A private note');
      expect(wrapper.get('.session-expired-banner').text()).toContain('Retry Sign Out');

      // Retry sign out once back online -> clears banner and server session.
      failLogout = false;
      await wrapper.get('.session-expired-banner .banner-btn.primary').trigger('click');
      await settle();
      expect(state.current).toBeNull();
      expect(wrapper.find('.session-expired-banner').exists()).toBe(false);
      expect(localStorage.getItem('meemo_logout_pending')).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
