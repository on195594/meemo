import type { AttachmentDescriptor } from '../api/client';
import { isImageAttachment } from './markdown';

export interface MasonryNote {
  content?: string;
  richContent?: string;
  attachments?: Partial<AttachmentDescriptor>[];
}

const itemHeightCache = new WeakMap<object, number>();

/**
 * Estimates card height in pixels based on content and attachments, bounded by CSS rules.
 * Bounds text sampling independently of note length; never measures DOM or triggers reflow.
 */
export function estimateItemHeight(item: MasonryNote): number {
  const cached = itemHeightCache.get(item);
  if (cached !== undefined) {
    return cached;
  }
  // Match NoteCard.bodyPreview: a nonempty rich body wins, including whitespace.
  const text = item.richContent || item.content || '';
  const attachments = item.attachments || [];

  // Base card chrome: padding + header/actions reserve
  const BASE_HEIGHT = 80;
  // NoteCard .card-body has CSS max-height: 400px
  const MAX_BODY_HEIGHT = 400;

  let textHeight = 0;
  if (text) {
    // Sampling is stricter than NoteCard's 4000-character / 40-line preview; CSS caps at 20 visual lines.
    const sample = text.length > 1000 ? text.slice(0, 1000) : text;
    const lines = sample.split('\n', 20);
    let totalVisualLines = 0;
    for (let i = 0; i < lines.length && totalVisualLines < 20; i++) {
      const len = lines[i].length;
      // ~25 characters per line on a standard 240px card
      totalVisualLines += Math.max(1, Math.ceil(len / 25));
    }
    textHeight = Math.min(MAX_BODY_HEIGHT, totalVisualLines * 20);
  }

  let attachHeight = 0;
  let imageCount = 0;
  let fileCount = 0;

  for (const att of attachments) {
    if (isImageAttachment(att)) {
      imageCount++;
    } else if (att) {
      fileCount++;
    }
  }

  if (imageCount > 0) {
    attachHeight += imageCount === 1 ? 220 : Math.min(320, 110 * Math.ceil(imageCount / 2));
  }
  if (fileCount > 0) {
    attachHeight += Math.min(120, fileCount * 36);
  }

  const height = BASE_HEIGHT + textHeight + attachHeight;
  itemHeightCache.set(item, height);
  return height;
}

export function columnCountFor(width: number, cardWidth: number, gap: number): number {
  return Math.max(1, Math.floor((width + gap) / (cardWidth + gap)));
}

export interface MasonryPlacement<T> {
  item: T;
  column: number;
  top: number;
}

export function layoutMasonry<T extends MasonryNote>(
  items: readonly T[],
  columnCount: number,
  gap: number,
  getHeight?: (item: T) => number
): { placements: MasonryPlacement<T>[]; height: number };
export function layoutMasonry<T>(
  items: readonly T[],
  columnCount: number,
  gap: number,
  getHeight: (item: T) => number
): { placements: MasonryPlacement<T>[]; height: number };
export function layoutMasonry<T>(
  items: readonly T[],
  columnCount: number,
  gap: number,
  getHeight?: (item: T) => number
): { placements: MasonryPlacement<T>[]; height: number } {
  const n = Math.max(1, Math.floor(columnCount) || 1);
  if (items.length === 0) return { placements: [], height: 0 };

  const colHeights = new Array<number>(n).fill(0);
  const placements: MasonryPlacement<T>[] = new Array(items.length);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const rawH = getHeight ? getHeight(item) : estimateItemHeight(item as MasonryNote);
    const height = Number.isFinite(rawH) && rawH > 0 ? rawH : 100;

    let shortest = 0;
    let minH = colHeights[0];
    for (let c = 1; c < n; c++) {
      if (colHeights[c] < minH) {
        minH = colHeights[c];
        shortest = c;
      }
    }

    const top = colHeights[shortest] > 0 ? colHeights[shortest] + gap : 0;
    placements[i] = { item, column: shortest, top };
    colHeights[shortest] = top + height;
  }

  let height = 0;
  for (let c = 0; c < n; c++) {
    if (colHeights[c] > height) height = colHeights[c];
  }
  return { placements, height };
}
