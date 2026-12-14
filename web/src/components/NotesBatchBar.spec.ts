import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import NotesBatchBar from './NotesBatchBar.vue';

describe('NotesBatchBar', () => {
  it('opens color popover, emits color, closes on empty selection, and disables during mutations', async () => {
    const wrapper = mount(NotesBatchBar, {
      props: { count: 2, total: 3, isBatchMutating: false, isArchived: false },
      attachTo: document.body,
    });
    try {
      const trigger = wrapper.get('[aria-label="Change color for selected notes"]');
      await trigger.trigger('click');
      await flushPromises();
      await wrapper.get('.color-palette-popover [aria-label="Coral"]').trigger('click');
      expect(wrapper.emitted('color')).toEqual([['coral']]);
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await flushPromises();
      expect(wrapper.find('.color-palette-popover').exists()).toBe(false);
      await trigger.trigger('click');
      await wrapper.setProps({ count: 0 });
      await flushPromises();
      await wrapper.setProps({ count: 2 });
      expect(wrapper.find('.color-palette-popover').exists()).toBe(false);
      await wrapper.get('.batch-text-btn').trigger('click');
      expect(wrapper.emitted('selectAll')).toHaveLength(1);
      await wrapper.setProps({ count: 3, isArchived: true });
      await wrapper.get('.batch-text-btn').trigger('click');
      expect(wrapper.emitted('clear')).toHaveLength(1);
      expect(wrapper.get('[aria-label="Restore selected notes"]').attributes('title')).toBe('Restore selected notes');
      await trigger.trigger('click');
      await wrapper.setProps({ isBatchMutating: true });
      for (const button of wrapper.findAll('.batch-btn, .batch-text-btn')) {
        expect((button.element as HTMLButtonElement).disabled).toBe(true);
      }
      expect(wrapper.get('.color-swatch-btn').attributes('aria-disabled')).toBe('true');
    } finally {
      wrapper.unmount();
    }
  });
});
