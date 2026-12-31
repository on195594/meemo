import type { NoteColor } from '../../shared/note-colors.ts';
import type { AssistantMarker, Thing, Things } from '../database/things.ts';
import { deriveContentFields, facelift } from '../note-content.ts';
import type { NoteContent } from '../note-content.ts';
import type { ListQuery } from './search-service.ts';

type CreateNote = NoteContent & { color?: NoteColor };
type ReplaceNote = CreateNote & Pick<Thing, 'public' | 'shared' | 'archived' | 'sticky'> & { expectedRevision: number };

export function withRichContent(thing: Thing) {
    return { ...thing, richContent: facelift(thing.ownerId, thing) };
}

export async function getAll(things: Things, ownerId: string, query: ListQuery, skip: number, limit: number, cursor?: string) {
    const rows = await things.getAll(ownerId, query, skip, limit, cursor);
    return rows.map(withRichContent);
}

export async function get(things: Things, ownerId: string, id: string) {
    return withRichContent(await things.get(ownerId, id));
}

export function add(things: Things, ownerId: string, note: CreateNote, assistant?: AssistantMarker) {
    const { content, attachments, color } = note;
    return things.add(ownerId, { content, attachments, color, ...deriveContentFields(note) }, assistant);
}

export function put(things: Things, ownerId: string, id: string, note: ReplaceNote, assistant?: { marker: AssistantMarker; existing: Thing }) {
    const { content, attachments, color, shared, archived, sticky, expectedRevision } = note;
    const existing = assistant?.existing;
    // MCP never replaces attachments; unchanged text keeps the stored link types and tags.
    const { tags, externalContent } = existing && existing.content === content && existing.attachments === attachments
        ? existing : deriveContentFields(note);
    return things.put(ownerId, id, {
        content, attachments, tags, externalContent, color, public: note.public,
        shared, archived, sticky, expectedRevision, assistant: assistant?.marker
    });
}

export function reindexTags(things: Things) {
    return things.reindexTags(note => deriveContentFields(note).tags);
}
