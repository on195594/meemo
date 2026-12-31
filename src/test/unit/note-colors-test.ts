import assert from 'node:assert/strict';
import { NOTE_COLORS } from '../../../shared/note-colors.ts';
import { normalizeNoteColor } from '../../note-colors.ts';

describe('Note color contract', () => {
    it('preserves palette order, defaults only on omission and rejects invalid keys', () => {
        assert.equal(NOTE_COLORS.join(' '), 'default coral peach sand mint sage fog storm dusk blossom clay chalk');
        for (const key of NOTE_COLORS) assert.equal(normalizeNoteColor(key), key);
        assert.equal(normalizeNoteColor(undefined), 'default');
        for (const value of [null, '', 'blue', 0]) {
            assert.throws(() => normalizeNoteColor(value), { code: 'ERR_INVALID_NOTE_COLOR' });
        }
    });
});
