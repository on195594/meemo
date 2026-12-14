import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { router as applicationRouter } from '../router';
import NoteCard from '../components/NoteCard.vue';

const mocks = vi.hoisted(() => ({ get: vi.fn(), listThings: vi.fn(), getThing: vi.fn(), userProfile: vi.fn() }));
vi.mock('../api/client', () => ({ api: { things: { get: mocks.get }, public: mocks }, onUnauthorized: () => () => {} }));

const note = { _id: 'synthetic-note', ownerId: 'synthetic-user', content: 'Read-only note', revision: 1,
  tags: [], attachments: [], color: 'default', createdAt: 1, modifiedAt: 1, public: false, shared: false, archived: false, sticky: false };
const Detail = defineComponent({ name: 'NoteDetailModal', props: ['open', 'canEdit', 'thing'], template: '<div />' });

async function render(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: applicationRouter.options.routes });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(RouterView, { global: { plugins: [router], stubs: { NoteDetailModal: Detail, ImageLightbox: true } } });
  await flushPromises();
  return { wrapper, router };
}

describe('Read-only note routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.get.mockResolvedValue({ thing: note });
    mocks.listThings.mockResolvedValue({ things: [note] });
    mocks.getThing.mockResolvedValue({ thing: note });
    mocks.userProfile.mockResolvedValue({ user: { username: 'Synthetic user', displayName: 'Synthetic user' } });
  });

  it.each([
    ['/note/synthetic-note', 'private-note'],
    ['/public/synthetic-user', 'public-stream'],
    ['/shared/synthetic-note', 'shared-note'],
  ])('renders %s without editing controls', async (path, name) => {
    const { wrapper, router } = await render(path);
    expect(router.currentRoute.value.name).toBe(name);
    expect(wrapper.text()).toContain('Read-only note');
    const card = wrapper.findComponent(NoteCard);
    expect(card.props('canEdit')).toBe(false);
    expect(wrapper.find('.card-pin-btn').exists()).toBe(false);
    expect(wrapper.find('.card-select-btn').exists()).toBe(false);
    expect(wrapper.find('.color-btn').exists()).toBe(false);
    expect(wrapper.find('[aria-label="More note actions"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Copy note"]').exists()).toBe(true);
    expect(wrapper.find('textarea').exists()).toBe(false);
    if (name === 'public-stream') {
      await card.trigger('click');
      await flushPromises();
      const detail = wrapper.findComponent(Detail);
      expect(detail.props('open')).toBe(true);
      expect(detail.props('canEdit')).toBe(false);
    }
    wrapper.unmount();
  });

  it('does not render a private note when the read fails', async () => {
    mocks.get.mockRejectedValueOnce(new Error('Not authorized'));
    const { wrapper } = await render('/note/synthetic-note');
    expect(mocks.get).toHaveBeenCalledWith('synthetic-note');
    expect(wrapper.find('[role="alert"]').text()).toContain('Not authorized');
    expect(wrapper.findComponent(NoteCard).exists()).toBe(false);
    wrapper.unmount();
  });

  it('ignores stale single-note responses across private and shared route changes', async () => {
    let rejectSlow!: (reason?: unknown) => void;
    mocks.get.mockReturnValueOnce(new Promise((_, reject) => { rejectSlow = reject; }));
    mocks.getThing.mockResolvedValueOnce({ thing: { ...note, _id: 'fast-shared', content: 'Fast shared note' } });

    const { wrapper, router } = await render('/note/slow-private');
    await router.push('/shared/fast-shared');
    await flushPromises();
    expect(wrapper.text()).toContain('Fast shared note');

    rejectSlow(new Error('Stale private failure'));
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Fast shared note');
    wrapper.unmount();
  });

  it('copies note content and announces status on read-only views', async () => {
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    const { wrapper } = await render('/shared/synthetic-note');
    try {
      await wrapper.get('[aria-label="Copy note"]').trigger('click');
      await flushPromises();

      expect(writeText).toHaveBeenCalledWith('Read-only note');
      expect(wrapper.get('[role="status"]').text()).toBe('Copied to clipboard');
    } finally {
      wrapper.unmount();
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
    }
  });
});
