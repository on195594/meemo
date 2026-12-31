import { describe, it, expect } from 'vitest';
import { columnCountFor, estimateItemHeight, layoutMasonry } from './masonry';

describe('masonry', () => {
  it('places uniform-height items in left-to-right row order across columns', () => {
    const layout = layoutMasonry([1, 2, 3, 4, 5], 3, 16, () => 100);
    expect(layout.placements.map((p) => [p.item, p.column])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
      [4, 0],
      [5, 1],
    ]);
  });

  it('balances columns by placing items in the shortest column to avoid blank gaps', () => {
    const items = [
      { id: '1', h: 400 },
      { id: '2', h: 100 },
      { id: '3', h: 400 },
      { id: '4', h: 400 },
      { id: '5', h: 200 },
      { id: '6', h: 200 },
    ];
    const layout = layoutMasonry(items, 4, 16, (item) => item.h);
    const columns: string[][] = [[], [], [], []];
    layout.placements.forEach((p) => columns[p.column].push(p.item.id));
    expect(columns).toEqual([['1'], ['2', '5', '6'], ['3'], ['4']]);
  });

  it.each([
    ['short plain / long rich', '短', '长'.repeat(1000), 480],
    ['long plain / short rich', '长'.repeat(1000), '短', 100],
    ['empty rich', 'plain', '', 100],
    ['missing rich', 'plain', undefined, 100],
    ['rich only', undefined, '长'.repeat(1000), 480],
    ['whitespace rich is not empty', '长'.repeat(1000), ' ', 100],
  ])('estimates the body selected by NoteCard: %s', (_name, content, richContent, expected) => {
    expect(estimateItemHeight({ content, richContent })).toBe(expected);
  });

  it('uses the displayed rich body when choosing the shortest column', () => {
    const rich = { content: '短', richContent: '长'.repeat(1000) };
    const plain = { content: 'short' };
    const next = { content: 'next' };
    const layout = layoutMasonry([rich, plain, next], 2, 16, estimateItemHeight);
    expect(layout.placements).toEqual([
      { item: rich, column: 0, top: 0 },
      { item: plain, column: 1, top: 0 },
      { item: next, column: 1, top: 116 },
    ]);
  });

  it.each([
    'x'.repeat(4000),
    Array.from({ length: 40 }, () => 'line').join('\n'),
  ])('ignores text beyond the bounded card preview', (prefix) => {
    expect(estimateItemHeight({ content: 'short', richContent: prefix + '\nhidden'.repeat(10000) }))
      .toBe(estimateItemHeight({ richContent: prefix }));
  });

  it('retains image and file attachment estimates with a rich body', () => {
    const body = { content: 'short', richContent: '长'.repeat(1000) };
    const attachments = [
      { identifier: 'image', fileName: 'photo.png', type: 'image' as const },
      { identifier: 'file', fileName: 'report.pdf' },
    ];
    expect(estimateItemHeight({ ...body, attachments })).toBe(480 + 220 + 36);
  });

  it('fits as many fixed-width cards as the width allows', () => {
    expect(columnCountFor(1008, 240, 16)).toBe(4);
    expect(columnCountFor(1000, 240, 16)).toBe(3);
    expect(columnCountFor(100, 240, 16)).toBe(1);
    expect(columnCountFor(358, 160, 8)).toBe(2);
  });

  it('computes flat masonry placements and total height without column buckets', () => {
    const items = [
      { id: '1', h: 200 },
      { id: '2', h: 100 },
      { id: '3', h: 120 },
    ];
    const layout = layoutMasonry(items, 2, 16, (item) => item.h);
    expect(layout.placements).toEqual([
      { item: items[0], column: 0, top: 0 },
      { item: items[1], column: 1, top: 0 },
      { item: items[2], column: 1, top: 116 },
    ]);
    expect(layout.height).toBe(236);
    expect(layoutMasonry([], 2, 16, estimateItemHeight)).toEqual({ placements: [], height: 0 });
  });
});
