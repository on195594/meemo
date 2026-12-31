import { NOTE_COLORS } from '../../../shared/note-colors.ts';

export const NOTE_COLOR_OPTIONS = NOTE_COLORS.map(key => ({
  key,
  name: key[0].toUpperCase() + key.slice(1),
}));
