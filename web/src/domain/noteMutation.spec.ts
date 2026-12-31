// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Thing } from '../api/types';
import { buildNoteUpdate, mergeNoteUpdate } from './noteMutation';

const base: Thing = {
  _id: 'one', ownerId: 'owner', revision: 7, createdAt: 1, modifiedAt: 2,
  content: '    #work\n', richContent: '', tags: [],
  attachments: [{ identifier: 'file', fileName: 'plan#123.txt' }],
  public: true, shared: false, archived: false, sticky: false, color: 'mint',
};

describe('checklist edits', () => {
  function check(content: string, taskIndex: number, checked = true) {
    return buildNoteUpdate({ ...base, content }, { taskIndex, checked }).content;
  }

  it('toggles subsequent items correctly', () => {
    const input = '- [ ] First\n- [x] Second\n- [ ] Third';
    const output = check(input, 1, false);
    expect(output).toBe('- [ ] First\n- [ ] Second\n- [ ] Third');

    const output2 = check(output, 2);
    expect(output2).toBe('- [ ] First\n- [ ] Second\n- [x] Third');
  });

  it('ignores checkboxes inside fenced code blocks', () => {
    const input = '```markdown\n- [ ] In code block\n```\n- [ ] Real item';
    const output = check(input, 0);
    expect(output).toBe('```markdown\n- [ ] In code block\n```\n- [x] Real item');
  });

  it('handles empty or non-task markdown gracefully', () => {
    expect(check('', 0)).toBe('');
    expect(check('Just plain text', 0)).toBe('Just plain text');
  });

  it('toggles task items inside blockquotes', () => {
    const input = '> - [ ] Blockquote task\n> - [x] Done in quote';
    const output = check(input, 0);
    expect(output).toBe('> - [x] Blockquote task\n> - [x] Done in quote');

    const output2 = check(output, 1, false);
    expect(output2).toBe('> - [x] Blockquote task\n> - [ ] Done in quote');
  });

  it('ignores tasks inside indented 4-space code blocks', () => {
    const input = 'Normal paragraph\n\n    - [ ] Indented code\n\n- [ ] Actual task';
    const output = check(input, 0);
    expect(output).toBe('Normal paragraph\n\n    - [ ] Indented code\n\n- [x] Actual task');
  });
});

describe('buildNoteUpdate', () => {
  it('replaces only writable fields and leaves color out unless changed', () => {
    expect(buildNoteUpdate(base, { sticky: true })).toEqual({
      content: '    #work\n', attachments: [{ identifier: 'file', fileName: 'plan#123.txt' }],
      public: true, shared: false, archived: false, sticky: true, expectedRevision: 7,
    });
    expect(buildNoteUpdate(base, { color: 'default' })).toMatchObject({ content: '    #work\n', color: 'default' });
    expect(buildNoteUpdate(base, { archived: true })).toMatchObject({ content: '    #work\n', archived: true });
  });

  it('uses the acknowledged revision and verbatim text when undoing changes', () => {
    const archived = { ...base, archived: true, revision: 8 };
    expect(buildNoteUpdate(archived, { archived: false })).toMatchObject({
      content: '    #work\n', archived: false, expectedRevision: 8,
    });
    expect(buildNoteUpdate({ ...base, content: 'assistant edit' }, { content: base.content }).content).toBe('    #work\n');
  });

  it('does not substitute the original for an explicitly empty value', () => {
    expect(buildNoteUpdate(base, { content: '', public: false, attachments: [] })).toMatchObject({
      content: '', public: false, attachments: [],
    });
  });
});

describe('mergeNoteUpdate', () => {
  it('retries metadata against the latest revision and preserves remote indentation and attachments', () => {
    const mine = buildNoteUpdate(base, { color: 'coral' });
    const latest = { ...base, content: '        #work\n', attachments: [], revision: 8 };
    expect(mergeNoteUpdate(base, mine, latest)).toMatchObject({
      content: '        #work\n', color: 'coral', attachments: [], expectedRevision: 8,
    });
    expect(mine.content).toBe('    #work\n');
  });

  it('keeps an indentation-only local edit when the other writer pins the note', () => {
    const mine = buildNoteUpdate(base, { content: '#work\n' });
    const latest = { ...base, sticky: true, revision: 8 };
    expect(mergeNoteUpdate(base, mine, latest)).toMatchObject({ content: '#work\n', sticky: true, expectedRevision: 8 });
  });

  it('accepts identical edits, but refuses different changes to the same body or attachments', () => {
    const mine = buildNoteUpdate(base, { content: '#work\n' });
    const latest = { ...base, content: '#work\n', revision: 8 };
    expect(mergeNoteUpdate(base, mine, latest)).toMatchObject({ content: '#work\n', expectedRevision: 8 });
    expect(mergeNoteUpdate(base, mine, { ...latest, content: 'other edit' })).toBeNull();
    expect(mergeNoteUpdate(base, buildNoteUpdate(base, { attachments: [] }), {
      ...latest, attachments: [{ identifier: 'other' }],
    })).toBeNull();
  });

  it('never retries over an assistant write, even when fields do not overlap', () => {
    const mine = buildNoteUpdate(base, { content: 'my draft' });
    expect(mergeNoteUpdate(base, mine, {
      ...base, sticky: true, revision: 8, assistant: { action: 'update', client: 'assistant', at: 3 },
    })).toBeNull();
  });
});
