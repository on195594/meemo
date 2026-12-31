export const NOTE_COLORS = [
    'default',
    'coral',
    'peach',
    'sand',
    'mint',
    'sage',
    'fog',
    'storm',
    'dusk',
    'blossom',
    'clay',
    'chalk'
] as const;

export type NoteColor = typeof NOTE_COLORS[number];
