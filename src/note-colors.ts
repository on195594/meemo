import { NOTE_COLORS } from '../shared/note-colors.ts';
import type { NoteColor } from '../shared/note-colors.ts';

export function normalizeNoteColor(color: unknown): NoteColor {
    if (color === undefined) return 'default';
    const key = NOTE_COLORS.find(value => value === color);
    if (!key) throw Object.assign(new TypeError('Invalid note color'), { code: 'ERR_INVALID_NOTE_COLOR' });
    return key;
}
