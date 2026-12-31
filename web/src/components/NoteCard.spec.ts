import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import type { Thing } from '../api/client';
import NoteCard from './NoteCard.vue';
import * as markdown from '../utils/markdown';

function note(overrides: Partial<Thing> = {}): Thing {
  return {
    _id: 'note-1',
    ownerId: 'user-1',
    content: 'Hello **world**',
    richContent: '',
    createdAt: Date.now(),
    modifiedAt: Date.now(),
    revision: 1,
    tags: ['work'],
    attachments: [],
    public: false,
    shared: false,
    archived: false,
    sticky: false,
    ...overrides,
  };
}

describe('NoteCard behavior', () => {
  it('copies through More, reports failures and disables repeat actions while copying', async () => {
    const thing = note();
    const onDuplicate = vi.fn().mockResolvedValue({ success: false, error: 'Copy failed' });
    const wrapper = mount(NoteCard, { props: { thing, onDuplicate }, attachTo: document.body });
    await wrapper.get('[aria-label="More note actions"]').trigger('click'); await flushPromises();
    (document.querySelector('[role="menuitem"][aria-label="Make a copy"]') as HTMLButtonElement).click(); await flushPromises();
    expect(onDuplicate).toHaveBeenCalledOnce(); expect(onDuplicate).toHaveBeenCalledWith(thing);
    expect(wrapper.emitted('openDetail')).toBeUndefined();
    expect(wrapper.get('[role="alert"]').text()).toBe('Copy failed');
    await wrapper.setProps({ duplicating: true });
    expect((wrapper.get('[aria-label="More note actions"]').element as HTMLButtonElement).disabled).toBe(true);
    expect(thing.content).toBe('Hello **world**');
    wrapper.unmount();
  });
  it('opens the detail dialog from a card click or Enter, but not from toolbar buttons', async () => {
    const thing = note();
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });

    expect(wrapper.attributes('tabindex')).toBe('0');
    await wrapper.get('.card-body').trigger('click');
    await wrapper.trigger('keydown', { key: 'Enter' });
    expect(onOpenDetail).toHaveBeenCalledTimes(2);
    expect(onOpenDetail).toHaveBeenCalledWith(thing);

    await wrapper.get('[aria-label="More note actions"]').trigger('click');
    await wrapper.get('.card-pin-btn').trigger('click');
    expect(onOpenDetail).toHaveBeenCalledTimes(2);
  });

  it('updates highlighting without reparsing unchanged large notes', async () => {
    const render = vi.spyOn(markdown, 'renderMarkdown');
    const wrapper = mount(NoteCard, {
      props: { thing: note({ content: 'Hello world '.repeat(1500) }), highlightQuery: 'Hello' },
    });
    try {
      expect(render).toHaveBeenCalledTimes(1);
      await wrapper.setProps({ highlightQuery: 'world' });
      expect(wrapper.get('mark').text()).toBe('world');
      expect(render).toHaveBeenCalledTimes(1);
      await wrapper.setProps({ thing: note({ content: '**Changed** world' }) });
      expect(render).toHaveBeenCalledTimes(2);
      expect(wrapper.get('strong').text()).toBe('Changed');
    } finally {
      wrapper.unmount();
      render.mockRestore();
    }
  });

  it.each([
    'Visible **preview** ' + 'x'.repeat(5000) + ' hidden-tail',
    Array.from({ length: 100 }, (_, i) => `Line ${i}`).join('\n') + '\nhidden-tail',
    'x'.repeat(3999) + '😀 hidden-tail',
  ])('bounds list preview parsing while opening the complete note', async (content) => {
    const thing = note({ content });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail, highlightQuery: 'Visible' } });
    try {
      const preview = wrapper.get('.card-body').text();
      expect(preview.length).toBeGreaterThan(0);
      expect(preview.length).toBeLessThanOrEqual(4000);
      expect(preview).not.toContain('\uFFFD');
      expect(wrapper.get('.card-body').text()).not.toContain('hidden-tail');
      if (content.startsWith('Visible')) expect(wrapper.get('mark').text()).toBe('Visible');
      await wrapper.get('.card-preview-hint').trigger('click');
      expect(onOpenDetail).toHaveBeenCalledWith(thing);
      expect(thing.content).toBe(content);
    } finally {
      wrapper.unmount();
    }
  });

  it.each([
    ['40 lines', Array.from({ length: 40 }, (_, i) => `Line ${i}`).join('\n'), false],
    ['40 lines with final LF', Array.from({ length: 40 }, (_, i) => `Line ${i}`).join('\n') + '\n', false],
    ['40 lines with final CRLF', Array.from({ length: 40 }, (_, i) => `Line ${i}`).join('\r\n') + '\r\n', false],
    ['40 lines with trailing blank lines', Array.from({ length: 40 }, (_, i) => `Line ${i}`).join('\n') + '\n\n  ', false],
    ['41 nonempty lines', Array.from({ length: 41 }, (_, i) => `Line ${i}`).join('\n'), true],
    ['4000 characters', 'x'.repeat(4000), false],
    ['4000 characters with trailing whitespace', 'x'.repeat(4000) + '\n  ', false],
    ['4001 non-whitespace characters', 'x'.repeat(4001), true],
  ] as const)('only shows the read-more hint for omitted content: %s', (_name, content, truncated) => {
    const wrapper = mount(NoteCard, { props: { thing: note({ content }), onOpenDetail: vi.fn() } });
    try {
      expect(wrapper.find('.card-preview-hint').exists()).toBe(truncated);
    } finally {
      wrapper.unmount();
    }
  });

  it('keeps complete standalone notes and short list notes without a truncation hint', () => {
    const content = 'x'.repeat(5000) + '\nhidden-tail';
    const standalone = mount(NoteCard, { props: { thing: note({ content }), canEdit: false } });
    const short = mount(NoteCard, { props: { thing: note(), onOpenDetail: vi.fn() } });
    expect(standalone.get('.card-body').text()).toContain('hidden-tail');
    expect(standalone.find('.card-preview-hint').exists()).toBe(false);
    expect(short.get('strong').text()).toBe('world');
    expect(short.find('.card-preview-hint').exists()).toBe(false);
    standalone.unmount();
    short.unmount();
  });

  it.each([
    ['short plain / long rich', 'short fallback', '**Visible rich** ' + 'x'.repeat(5000), 'Visible rich'],
    ['long plain / short rich', 'hidden fallback '.repeat(1000), '**Short rich**', 'Short rich'],
    ['empty rich', '**Plain fallback**', '', 'Plain fallback'],
  ])('previews the same body used for masonry: %s', (_name, content, richContent, visible) => {
    const wrapper = mount(NoteCard, { props: { thing: note({ content, richContent }), onOpenDetail: vi.fn() } });
    try {
      expect(wrapper.get('.card-body strong').text()).toBe(visible);
      const raw = richContent || content;
      expect(wrapper.find('.card-preview-hint').exists()).toBe(raw.length > 4000);
    } finally {
      wrapper.unmount();
    }
  });

  it('updates a preview task against the entire original note', async () => {
    const content = Array.from({ length: 100 }, (_, i) => `- [ ] Task ${i}`).join('\n');
    const onSaveEdit = vi.fn().mockResolvedValue({ success: true });
    const wrapper = mount(NoteCard, { props: { thing: note({ content }), onOpenDetail: vi.fn(), onSaveEdit } });
    try {
      expect(wrapper.findAll('.task-list-item-checkbox')).toHaveLength(40);
      await wrapper.findAll('.task-list-item-checkbox')[1].trigger('click');
      await flushPromises();
      expect(onSaveEdit).toHaveBeenCalledWith('note-1', {
        content: content.replace('- [ ] Task 1\n', '- [x] Task 1\n'),
      });
    } finally {
      wrapper.unmount();
    }
  });

  it('renders note state, markdown, and attachments', () => {
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({
          sticky: true,
          public: true,
          shared: true,
          archived: true,
          attachments: [{ identifier: 'file-1', fileName: 'report.pdf', size: 2048 }],
        }),
      },
    });

    expect(wrapper.classes()).toContain('is-sticky');
    expect(wrapper.get('.card-pin-btn').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('.markdown-body strong').text()).toBe('world');
    expect(wrapper.findAll('.status-chip').map((chip) => chip.text())).toEqual(['Public', 'Shared']);
    expect(wrapper.find('.attachment-link').attributes('href')).toBe('/api/files/user-1/note-1/file-1');
    expect(wrapper.find('.attachment-size').text()).toBe('2.0 KB');
  });

  it('uses the note color token for the card background', () => {
    const wrapper = mount(NoteCard, { props: { thing: note({ color: 'mint' }) } });

    expect(wrapper.attributes('style')).toContain('var(--note-color-mint)');
  });

  it('saves a selected color', async () => {
    const onSaveEdit = vi.fn().mockResolvedValue({ success: true });
    const wrapper = mount(NoteCard, { props: { thing: note(), onSaveEdit } });

    await wrapper.get('[title="Note color"]').trigger('click');
    await wrapper.get('[aria-label="Coral"]').trigger('click');
    await flushPromises();

    expect(onSaveEdit).toHaveBeenCalledWith('note-1', { color: 'coral' });
    expect(wrapper.find('.color-palette-popover').exists()).toBe(false);
  });

  it('keeps the color picker open and reports a failed color save', async () => {
    const onSaveEdit = vi.fn().mockResolvedValue({ success: false, error: 'Color failed' });
    const wrapper = mount(NoteCard, { props: { thing: note(), onSaveEdit } });

    await wrapper.get('[title="Note color"]').trigger('click');
    await wrapper.get('[aria-label="Coral"]').trigger('click');
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toBe('Color failed');
    expect(wrapper.find('.color-palette-popover').exists()).toBe(true);
    wrapper.unmount();
  });

  it('emits the selected tag from its inline label chip', async () => {
    const wrapper = mount(NoteCard, {
      props: { thing: note({ content: 'Hello #work', richContent: 'Hello [#work](#search?#work)' }) },
    });

    await wrapper.get('a[href="#search?#work"]').trigger('click');

    expect(wrapper.emitted('tagClick')).toEqual([['work']]);
  });

  it('decodes percent-encoded Chinese, hyphenated, slash, and umlaut tag chips on click', async () => {
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({
          content: '#工作 #工作-计划 #工作/周报 #küche',
          richContent: '[#工作](#search?#工作) [#工作-计划](#search?#工作-计划) [#工作/周报](#search?#工作/周报) [#küche](#search?#küche)',
        }),
      },
    });

    const links = wrapper.findAll('a[href^="#search?#"]');
    expect(links).toHaveLength(4);
    for (const link of links) {
      await link.trigger('click');
    }

    expect(wrapper.emitted('tagClick')).toEqual([
      ['工作'],
      ['工作-计划'],
      ['工作/周报'],
      ['küche'],
    ]);
  });

  it('ignores click when a tag chip href contains invalid percent-encoding', async () => {
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({
          content: 'Malformed',
          richContent: '[#bad](#search?#%FF)',
        }),
      },
    });

    await wrapper.get('a[href^="#search?#"]').trigger('click');

    expect(wrapper.emitted('tagClick')).toBeUndefined();
  });

  it('emits wikilinkClick when a wikilink anchor inside markdown is clicked', async () => {
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({ content: 'See [[Target Note]] for details' }),
      },
    });

    const link = wrapper.find('.markdown-body a.wikilink');
    expect(link.exists()).toBe(true);
    expect(link.text()).toBe('Target Note');

    await link.trigger('click');
    expect(wrapper.emitted('wikilinkClick')).toEqual([['Target Note']]);
  });

  it('preserves native open in new tab when clicked with modifier keys', () => {
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({ content: 'See [[Target Note]] for details' }),
      },
    });

    const link = wrapper.find('.markdown-body a.wikilink');
    let preventedBeforeBubble = true;
    wrapper.element.addEventListener('click', (event: Event) => {
      preventedBeforeBubble = event.defaultPrevented;
      event.preventDefault();
    });
    const ctrlClick = new MouseEvent('click', { ctrlKey: true, bubbles: true, cancelable: true });
    link.element.dispatchEvent(ctrlClick);
    expect(wrapper.emitted('wikilinkClick')).toBeUndefined();
    expect(preventedBeforeBubble).toBe(false);

    preventedBeforeBubble = true;
    const middleClick = new MouseEvent('click', { button: 1, bubbles: true, cancelable: true });
    link.element.dispatchEvent(middleClick);
    expect(wrapper.emitted('wikilinkClick')).toBeUndefined();
    expect(preventedBeforeBubble).toBe(false);
  });

  it.each([
    ['Pin note', 'toggleSticky'],
    ['Make public', 'togglePublic'],
    ['Archive note', 'toggleArchive'],
  ] as const)('emits %s action with the note', async (title, event) => {
    const thing = note();
    const wrapper = mount(NoteCard, { props: { thing } });

    if (event === 'togglePublic' || event === 'toggleArchive') {
      await wrapper.get('[aria-label="More note actions"]').trigger('click');
      await flushPromises();
      (document.querySelector(`[role="menu"] [aria-label="${title}"]`) as HTMLButtonElement).click();
      await flushPromises();
    } else await wrapper.get(`[title="${title}"]`).trigger('click');

    expect(wrapper.emitted(event)).toEqual([[thing]]);
  });

  it('emits delete immediately so the stream can offer Undo', async () => {
    const thing = note();
    const wrapper = mount(NoteCard, { props: { thing } });

    expect(document.querySelector('[role="menu"]')).toBeNull();
    await wrapper.get('[aria-label="More note actions"]').trigger('click');
    await flushPromises();
    (document.querySelector('[role="menu"] [aria-label="Delete note"]') as HTMLButtonElement).click();
    await flushPromises();

    expect(wrapper.emitted('delete')).toEqual([[thing]]);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  it('hides mutating actions when editing is disabled', () => {
    const wrapper = mount(NoteCard, { props: { thing: note(), canEdit: false } });

    expect(wrapper.find('.card-pin-btn').exists()).toBe(false);
    expect(wrapper.find('.card-select-btn').exists()).toBe(false);
    expect(wrapper.find('.color-btn').exists()).toBe(false);
    expect(wrapper.find('[aria-label="More note actions"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Copy note"]').exists()).toBe(true);
    wrapper.unmount();

    const emptyCard = mount(NoteCard, { props: { thing: note({ content: '   \n  ' }), canEdit: false } });
    expect(emptyCard.find('.card-actions').exists()).toBe(false);
    emptyCard.unmount();
  });

  it('toggles interactive checklist checkbox on click without opening the note', async () => {
    const onSaveEdit = vi.fn().mockResolvedValue({ success: true });
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({ content: '- [ ] Buy groceries\n- [x] Read book' }),
        onSaveEdit,
      },
    });

    const checkboxes = wrapper.findAll('.task-list-item-checkbox');
    expect(checkboxes).toHaveLength(2);

    await checkboxes[0].trigger('click');
    await flushPromises();

    expect(onSaveEdit).toHaveBeenCalledWith('note-1', {
      content: '- [x] Buy groceries\n- [x] Read book',
    });
    expect(wrapper.emitted('openDetail')).toBeUndefined();
  });

  it('supports rapid consecutive checklist clicks without dropping toggles', async () => {
    let resolveFirst: (v: any) => void;
    const firstPromise = new Promise((resolve) => { resolveFirst = resolve; });
    const onSaveEdit = vi.fn()
      .mockImplementationOnce(() => firstPromise)
      .mockResolvedValueOnce({ success: true });

    const wrapper = mount(NoteCard, {
      props: {
        thing: note({ content: '- [ ] Item 1\n- [ ] Item 2' }),
        canEdit: true,
        onSaveEdit,
      },
    });

    const checkboxes = wrapper.findAll('.task-list-item-checkbox');
    expect(checkboxes).toHaveLength(2);

    // Click first, then click second while first save is still in flight
    await checkboxes[0].trigger('click');
    await checkboxes[1].trigger('click');

    expect(onSaveEdit).toHaveBeenNthCalledWith(1, 'note-1', {
      content: '- [x] Item 1\n- [ ] Item 2',
    });
    expect(onSaveEdit).toHaveBeenNthCalledWith(2, 'note-1', {
      content: '- [x] Item 1\n- [x] Item 2',
    });

    resolveFirst!({ success: true });
    await flushPromises();
  });

  it('keeps a click consistent with the rerendered checkbox while a later save is pending', async () => {
    let resolveFirst!: (v: any) => void;
    const onSaveEdit = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockImplementation(() => new Promise(() => {}));
    const w = mount(NoteCard, { props: { thing: note({ content: '- [ ] A\n- [ ] B' }), canEdit: true, onSaveEdit } });
    await w.findAll('input.task-list-item-checkbox')[0].trigger('click');
    await w.findAll('input.task-list-item-checkbox')[1].trigger('click');
    // First queued update publishes its server snapshot before the second update finishes.
    await w.setProps({ thing: note({ content: '- [x] A\n- [ ] B' }) });
    resolveFirst({ success: true });
    await flushPromises();
    const second = w.findAll('input.task-list-item-checkbox')[1];
    expect((second.element as HTMLInputElement).checked).toBe(false);
    await second.trigger('click');
    expect(onSaveEdit).toHaveBeenLastCalledWith('note-1', { content: '- [x] A\n- [x] B' });
  });

  it('emits imageClick when clicking an image in markdown or image attachment if listener provided', async () => {
    const onImageClick = vi.fn();
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({
          content: '![Diagram](/api/files/user-1/note-1/diagram.png)',
          attachments: [{ identifier: 'photo-1', fileName: 'sunset.jpg', size: 1024, type: 'image' }],
        }),
        onImageClick,
      },
    });

    const img = wrapper.find('.markdown-body img');
    expect(img.exists()).toBe(true);
    await img.trigger('click');

    expect(wrapper.emitted('imageClick')).toHaveLength(1);
    const eventPayload = wrapper.emitted('imageClick')![0] as [any[], number];
    expect(eventPayload[0]).toHaveLength(2);
    expect(eventPayload[1]).toBe(0);

    const attachmentLink = wrapper.find('.attachment-link');
    await attachmentLink.trigger('click');
    expect(wrapper.emitted('imageClick')).toHaveLength(2);
  });

  it('does not prevent default on attachment link if no onImageClick listener is bound', () => {
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({
          attachments: [{ identifier: 'photo-1', fileName: 'sunset.jpg', size: 1024, type: 'image' }],
        }),
      },
    });

    const attachmentLink = wrapper.find('.attachment-link');
    let preventedBeforeBubble = true;
    wrapper.element.addEventListener('click', (event: Event) => {
      preventedBeforeBubble = event.defaultPrevented;
      event.preventDefault();
    });
    const clickEvent = new MouseEvent('click', { cancelable: true, bubbles: true });
    attachmentLink.element.dispatchEvent(clickEvent);
    expect(preventedBeforeBubble).toBe(false);
    expect(wrapper.emitted('imageClick')).toBeUndefined();
  });

  it('does not duplicate image attachments in markdown body when rendered as card images', () => {
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({
          content: '# Summer\n [sunset.jpg] \nSunny day!',
          richContent: '# Summer\n\n![/api/files/user-1/note-1/photo-1](/api/files/user-1/note-1/photo-1)\n\nSunny day!',
          attachments: [{ identifier: 'photo-1', fileName: 'sunset.jpg', size: 1024, type: 'image' }],
        }),
      },
    });

    // Renders the banner image at the top
    expect(wrapper.findAll('.card-images img')).toHaveLength(1);
    expect(wrapper.get('.card-images img').attributes('src')).toBe('/api/files/user-1/note-1/photo-1');

    // Does NOT render the duplicate image in the markdown body
    expect(wrapper.findAll('.card-body img')).toHaveLength(0);
    expect(wrapper.get('.card-body').text()).toContain('Summer');
    expect(wrapper.get('.card-body').text()).toContain('Sunny day!');

    // Overall exactly 1 image in the entire card
    expect(wrapper.findAll('img')).toHaveLength(1);
  });

  it('reverts checkbox state and shows error when task toggle save fails', async () => {
    const onSaveEdit = vi.fn().mockResolvedValue({ success: false, error: 'Task save failed' });
    const wrapper = mount(NoteCard, {
      props: {
        thing: note({ content: '- [ ] Todo' }),
        onSaveEdit,
      },
    });

    const checkbox = wrapper.find<HTMLInputElement>('.task-list-item-checkbox');
    expect(checkbox.element.checked).toBe(false);

    await checkbox.trigger('click');
    await flushPromises();

    expect(onSaveEdit).toHaveBeenCalledTimes(1);
    expect(checkbox.element.checked).toBe(false);
    expect(wrapper.get('.action-error').text()).toBe('Task save failed');
  });

  it('emits toggleSelect when selection button is clicked', async () => {
    const thing = note();
    const wrapper = mount(NoteCard, {
      props: {
        thing,
        selectable: true,
        selected: false,
      },
    });

    const selectBtn = wrapper.find('.card-select-btn');
    expect(selectBtn.exists()).toBe(true);
    expect(selectBtn.classes()).toContain('is-visible');
    expect(selectBtn.attributes('aria-label')).toBe('Select note');
    expect(selectBtn.attributes('aria-pressed')).toBe('false');

    await selectBtn.trigger('click');
    expect(wrapper.emitted('toggleSelect')).toEqual([[thing]]);
  });

  it('does not open detail when user was selecting text within the card', async () => {
    const thing = note({ content: 'Selectable text snippet' });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });
    const cardBody = wrapper.get('.card-body');

    vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      toString: () => 'Selectable',
      anchorNode: cardBody.element,
      focusNode: cardBody.element,
    } as unknown as Selection);

    await cardBody.trigger('click');
    expect(onOpenDetail).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    wrapper.unmount();
  });

  it('opens detail when selection is collapsed or has null anchorNode (e.g. input selection)', async () => {
    const thing = note({ content: 'Clickable text snippet' });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });

    const selectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      toString: () => 'search query',
      anchorNode: null,
      focusNode: null,
    } as unknown as Selection);

    await wrapper.get('.card-body').trigger('click');
    expect(onOpenDetail).toHaveBeenCalledTimes(1);

    selectionSpy.mockReturnValue({
      isCollapsed: true,
      toString: () => 'Selectable',
      anchorNode: wrapper.get('.card-body').element,
      focusNode: wrapper.get('.card-body').element,
    } as unknown as Selection);

    await wrapper.get('.card-body').trigger('click');
    expect(onOpenDetail).toHaveBeenCalledTimes(2);

    vi.restoreAllMocks();
    wrapper.unmount();
  });

  it('shows a clickable read-more button when CSS height clips a note under 40 lines or full of links', async () => {
    const thing = note({
      content: '[First link](https://example.com/1)\n\n[Second link](https://example.com/2)',
    });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });
    try {
      const bodyEl = wrapper.get('.card-body').element as HTMLElement;
      Object.defineProperty(bodyEl, 'clientHeight', { configurable: true, value: 400 });
      Object.defineProperty(bodyEl, 'scrollHeight', { configurable: true, value: 520 });

      bodyEl.dispatchEvent(new Event('load'));
      await flushPromises();

      const hintBtn = wrapper.get('button.card-preview-hint');
      expect(hintBtn.text()).toBe('Open note to read more');

      await hintBtn.trigger('click');
      expect(onOpenDetail).toHaveBeenCalledTimes(1);
      expect(onOpenDetail).toHaveBeenCalledWith(thing);
    } finally {
      wrapper.unmount();
    }
  });

  it('toggles selection on card click in selection mode while read-more button still opens detail', async () => {
    const content = Array.from({ length: 45 }, (_, i) => `Line ${i + 1}`).join('\n');
    const thing = note({ content });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, {
      props: { thing, selectable: true, selected: false, onOpenDetail },
    });
    try {
      await wrapper.get('.card-body').trigger('click');
      await wrapper.trigger('keydown', { key: 'Enter' });
      expect(wrapper.emitted('toggleSelect')).toEqual([[thing], [thing]]);
      expect(onOpenDetail).not.toHaveBeenCalled();

      await wrapper.get('button.card-preview-hint').trigger('click');
      expect(wrapper.emitted('toggleSelect')).toHaveLength(2);
      expect(onOpenDetail).toHaveBeenCalledTimes(1);
      expect(onOpenDetail).toHaveBeenCalledWith(thing);
    } finally {
      wrapper.unmount();
    }
  });

  it('emits toggleSelect on long press and suppresses detail opening', async () => {
    vi.useFakeTimers();
    const thing = note();
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });

    await wrapper.trigger('touchstart', {
      touches: [{ clientX: 100, clientY: 100 }],
    });
    vi.advanceTimersByTime(500);

    expect(wrapper.emitted('toggleSelect')).toEqual([[thing]]);

    // Releasing finger and immediate click should not open detail
    await wrapper.trigger('touchend');
    await wrapper.trigger('click');
    expect(onOpenDetail).not.toHaveBeenCalled();

    // After reset window, normal clicks should work again
    vi.advanceTimersByTime(400);
    await wrapper.trigger('click');
    expect(onOpenDetail).toHaveBeenCalledWith(thing);

    vi.useRealTimers();
  });

  it.each([
    ['pin button', '[aria-label="Pin note"]'],
    ['selection button', '[aria-label="Select note"]'],
    ['More menu icon', '[aria-label="More note actions"] svg path'],
    ['copy button icon', '.copy-btn svg path'],
    ['color picker icon', '.color-btn svg path'],
    ['image attachment', '.card-image-link img'],
    ['file attachment name', '.attachment-name'],
    ['Markdown link', '.markdown-body a strong'],
    ['Markdown image', '.markdown-body img'],
    ['task checkbox', '.task-list-item-checkbox'],
    ['toolbar background', '.card-actions'],
  ])('ignores a bubbling long press from %s without suppressing the next body click', async (_, selector) => {
    vi.useFakeTimers();
    const thing = note({
      content: '- [ ] Todo\n\n[**Link**](https://example.test)\n\n![Diagram](/synthetic-diagram.png)',
      attachments: [
        { identifier: 'image-1', fileName: 'photo.png', type: 'image' },
        { identifier: 'file-1', fileName: 'report.pdf' },
      ],
    });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail, onImageClick: vi.fn() } });
    try {
      const target = wrapper.get(selector);
      await target.trigger('touchstart', { touches: [{ clientX: 100, clientY: 100 }] });
      vi.advanceTimersByTime(600);
      expect(wrapper.emitted('toggleSelect')).toBeUndefined();
      expect(onOpenDetail).not.toHaveBeenCalled();
      await target.trigger('touchend');
      await wrapper.get('.card-body').trigger('click');
      expect(onOpenDetail).toHaveBeenCalledWith(thing);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it.each([
    ['horizontal movement', 'touchmove', [{ clientX: 111, clientY: 100 }]],
    ['vertical movement', 'touchmove', [{ clientX: 100, clientY: 111 }]],
    ['touch cancellation', 'touchcancel', []],
    ['early release', 'touchend', []],
  ])('cancels a body long press on %s and leaves normal clicks working', async (_, event, touches) => {
    vi.useFakeTimers();
    const thing = note();
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });
    try {
      const body = wrapper.get('.card-body strong');
      await body.trigger('touchstart', { touches: [{ clientX: 100, clientY: 100 }] });
      vi.advanceTimersByTime(250);
      await body.trigger(event, { touches });
      vi.advanceTimersByTime(500);
      expect(wrapper.emitted('toggleSelect')).toBeUndefined();
      await body.trigger('touchend');
      await body.trigger('click');
      expect(onOpenDetail).toHaveBeenCalledWith(thing);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it('restores body clicks after the release window even without a synthetic click', async () => {
    vi.useFakeTimers();
    const thing = note();
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });
    try {
      const body = wrapper.get('.card-body strong');
      await body.trigger('touchstart', { touches: [{ clientX: 100, clientY: 100 }] });
      vi.advanceTimersByTime(499);
      expect(wrapper.emitted('toggleSelect')).toBeUndefined();
      vi.advanceTimersByTime(1);
      expect(wrapper.emitted('toggleSelect')).toEqual([[thing]]);
      await body.trigger('touchend');
      vi.advanceTimersByTime(400);
      await body.trigger('click');
      expect(onOpenDetail).toHaveBeenCalledWith(thing);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it('keeps held controls, menu actions and subsequent body clicks independent', async () => {
    vi.useFakeTimers();
    const thing = note({ content: '- [ ] Todo' });
    const onOpenDetail = vi.fn();
    const onSaveEdit = vi.fn().mockResolvedValue({ success: true });
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail, onSaveEdit }, attachTo: document.body });
    const holdAndClick = async (element: Element) => {
      const start = new Event('touchstart', { bubbles: true });
      Object.defineProperty(start, 'touches', { value: [{ clientX: 100, clientY: 100 }] });
      element.dispatchEvent(start);
      vi.advanceTimersByTime(600);
      element.dispatchEvent(new Event('touchend', { bubbles: true }));
      element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await flushPromises();
    };
    try {
      await holdAndClick(wrapper.get('[aria-label="Pin note"]').element);
      expect(wrapper.emitted('toggleSticky')).toEqual([[thing]]);
      expect(wrapper.emitted('toggleSelect')).toBeUndefined();
      await holdAndClick(wrapper.get('[aria-label="Select note"]').element);
      expect(wrapper.emitted('toggleSelect')).toEqual([[thing]]);

      await holdAndClick(wrapper.get('.color-btn').element);
      await holdAndClick(wrapper.get('[aria-label="Coral"]').element);
      expect(onSaveEdit).toHaveBeenNthCalledWith(1, 'note-1', { color: 'coral' });
      expect(wrapper.find('.color-palette-popover').exists()).toBe(false);

      await holdAndClick(wrapper.get('[aria-label="More note actions"]').element);
      const archive = document.querySelector('[role="menuitem"][aria-label="Archive note"]');
      expect(archive).not.toBeNull();
      await holdAndClick(archive!);
      expect(wrapper.emitted('toggleArchive')).toEqual([[thing]]);
      expect(document.querySelector('[role="menu"]')).toBeNull();

      await holdAndClick(wrapper.get('.task-list-item-checkbox').element);
      expect(onSaveEdit).toHaveBeenNthCalledWith(2, 'note-1', { content: '- [x] Todo' });
      expect(wrapper.emitted('toggleSelect')).toHaveLength(1);
      expect(onOpenDetail).not.toHaveBeenCalled();
      await wrapper.get('.card-body').trigger('click');
      expect(onOpenDetail).toHaveBeenCalledWith(thing);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it('allows opening detail if selection is outside this card', async () => {
    const thing = note({ content: 'Card content' });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });

    const outsideNode = document.createElement('div');
    outsideNode.textContent = 'Other text';
    document.body.appendChild(outsideNode);

    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'Other',
      anchorNode: outsideNode,
    } as unknown as Selection);

    await wrapper.trigger('click');
    expect(onOpenDetail).toHaveBeenCalledWith(thing);

    outsideNode.remove();
    vi.restoreAllMocks();
  });

  it('copies the full raw note content to clipboard and shows temporary confirmation', async () => {
    vi.useFakeTimers();
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    const longRawContent = 'Raw markdown **source**\n' + 'x'.repeat(4200) + '\ntail-end';
    const thing = note({
      content: longRawContent,
      richContent: 'Formatted rich preview only',
    });
    const onOpenDetail = vi.fn();
    const wrapper = mount(NoteCard, { props: { thing, onOpenDetail } });

    try {
      const copyBtn = wrapper.get('.copy-btn');
      expect(copyBtn.attributes('aria-label')).toBe('Copy note');
      expect(copyBtn.attributes('title')).toBe('Copy note');
      expect(wrapper.get('[role="status"]').text()).toBe('');

      await copyBtn.trigger('click');
      await flushPromises();

      expect(writeText).toHaveBeenCalledOnce();
      expect(writeText).toHaveBeenCalledWith(longRawContent);
      expect(onOpenDetail).not.toHaveBeenCalled();
      expect(wrapper.emitted('copied')).toEqual([[thing]]);
      expect(wrapper.classes()).toContain('is-copied');
      expect(copyBtn.classes()).toContain('active');
      expect(copyBtn.attributes('aria-label')).toBe('Copy note');
      expect(copyBtn.attributes('title')).toBe('Copied');
      expect(wrapper.get('[role="status"]').text()).toBe('Copied to clipboard');

      vi.advanceTimersByTime(2000);
      await flushPromises();

      expect(wrapper.classes()).not.toContain('is-copied');
      expect(copyBtn.classes()).not.toContain('active');
      expect(copyBtn.attributes('aria-label')).toBe('Copy note');
      expect(copyBtn.attributes('title')).toBe('Copy note');
      expect(wrapper.get('[role="status"]').text()).toBe('');
    } finally {
      wrapper.unmount();
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
      vi.useRealTimers();
    }
  });

  it.each([
    ['missing clipboard API', undefined],
    ['rejected clipboard writeText', { writeText: () => Promise.reject(new Error('Permission denied')) }],
  ])('falls back to document.execCommand when %s', async (_label, clipboardMock) => {
    const originalClipboard = navigator.clipboard;
    const originalExecCommand = (document as { execCommand?: unknown }).execCommand;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboardMock });

    let copiedText = '';
    const execCommand = vi.fn((command: string) => {
      if (command === 'copy') {
        const textarea = document.body.querySelector('textarea');
        copiedText = textarea ? textarea.value : '';
        return true;
      }
      return false;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });

    const thing = note({ content: 'Fallback clipboard text' });
    const wrapper = mount(NoteCard, { props: { thing }, attachTo: document.body });

    try {
      await wrapper.get('.copy-btn').trigger('click');
      await flushPromises();

      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(copiedText).toBe('Fallback clipboard text');
      expect(wrapper.emitted('copied')).toEqual([[thing]]);
      expect(document.body.querySelector('textarea')).toBeNull();
    } finally {
      wrapper.unmount();
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
      Object.defineProperty(document, 'execCommand', { configurable: true, value: originalExecCommand });
    }
  });

  it('shows an error alert when copying fails', async () => {
    const originalClipboard = navigator.clipboard;
    const originalExecCommand = (document as { execCommand?: unknown }).execCommand;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn().mockReturnValue(false) });

    const wrapper = mount(NoteCard, { props: { thing: note({ content: 'Cannot copy' }) } });

    try {
      await wrapper.get('.copy-btn').trigger('click');
      await flushPromises();

      expect(wrapper.get('[role="alert"]').text()).toBe('Could not copy note. Try again.');
      expect(wrapper.emitted('copied')).toBeUndefined();
      expect(wrapper.get('.copy-btn').attributes('aria-label')).toBe('Copy note');
      expect(wrapper.get('[role="status"]').text()).toBe('');
    } finally {
      wrapper.unmount();
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard });
      Object.defineProperty(document, 'execCommand', { configurable: true, value: originalExecCommand });
    }
  });

  it.each(['', '   \n\t  '])('hides copy button when note content is empty or whitespace (%j)', (content) => {
    const wrapper = mount(NoteCard, { props: { thing: note({ content }) } });
    expect(wrapper.find('.copy-btn').exists()).toBe(false);
    wrapper.unmount();
  });
});
