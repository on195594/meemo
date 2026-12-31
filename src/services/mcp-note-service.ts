import type { AssistantFields, AssistantMarker, Thing, Things } from '../database/things.ts';
import { add, put } from './thing-service.ts';
import { buildQuery } from './search-service.ts';
import type { SearchMode } from './search-service.ts';

type Page = { skip: number; limit: number };
type Target = { id: string; expectedRevision: number };

function marker(action: AssistantMarker['action'], client: string, previous?: Partial<AssistantFields>): AssistantMarker {
    return { action, client, at: Date.now(), ...(previous && { previous }) };
}

export async function searchNotes(things: Things, ownerId: string, params: Page & {
    query: string; mode: SearchMode; include_content: boolean;
}) {
    const query = buildQuery({ filter: params.query, mode: params.mode });
    const rows = await things.getSummaries(ownerId, query, params.skip, params.limit + 1, params.include_content);
    return {
        notes: rows.slice(0, params.limit).map(note => ({
            id: note._id.toHexString(), revision: note.revision, summary: note.summary, modifiedAt: note.modifiedAt,
            ...(params.include_content && { content: note.content })
        })),
        hasMore: rows.length > params.limit
    };
}

export async function getNote(things: Things, ownerId: string, params: { id: string }) {
    const note = await things.getSnapshot(ownerId, params.id);
    return { id: note._id.toHexString(), content: note.content, revision: note.revision };
}

export async function batchGetNotes(things: Things, ownerId: string, params: { ids: string[] }) {
    const rows = await things.getSnapshots(ownerId, params.ids);
    return rows.map(note => ({ id: note._id.toHexString(), content: note.content, revision: note.revision }));
}

export async function listTags(things: Things, ownerId: string, params: Page) {
    const rows = await things.getTagUsage(ownerId, { skip: params.skip, limit: params.limit + 1 });
    return { tags: rows.slice(0, params.limit).map(({ name, usage }) => ({ name, usage })), hasMore: rows.length > params.limit };
}

export async function createNote(things: Things, ownerId: string, params: { content: string; color?: Thing['color'] }, client: string) {
    const result = await add(things, ownerId, {
        content: params.content, attachments: [], color: params.color
    }, marker('create', client));
    return { id: result._id, revision: result.revision };
}

function requirePrivate(existing: Pick<Thing, 'revision' | 'public' | 'shared'>, expectedRevision: number, action: 'modified' | 'deleted') {
    if (existing.revision !== expectedRevision) {
        throw Object.assign(new Error('Thing revision conflict'), { code: 'revision_conflict' });
    }
    if (existing.public || existing.shared) {
        throw Object.assign(new Error(`Public or shared notes cannot be ${action} via assistant`), { code: 'not_allowed' });
    }
}

export async function updateNote(things: Things, ownerId: string, params: Target & Partial<AssistantFields>, client: string) {
    if (params.content === undefined && params.color === undefined && params.archived === undefined && params.sticky === undefined) {
        throw Object.assign(new Error('At least one of content, color, archived, or sticky must be provided'), { code: 'invalid_arguments' });
    }
    const existing = await things.get(ownerId, params.id);
    requirePrivate(existing, params.expectedRevision, 'modified');
    const content = params.content ?? existing.content;
    const color = params.color ?? existing.color;
    const archived = params.archived ?? existing.archived;
    const sticky = params.sticky ?? existing.sticky;
    const previous: Partial<AssistantFields> = {};
    if (content !== existing.content) previous.content = existing.content;
    if (color !== existing.color) previous.color = existing.color;
    if (archived !== existing.archived) previous.archived = existing.archived;
    if (sticky !== existing.sticky) previous.sticky = existing.sticky;

    const result = await put(things, ownerId, params.id, {
        content, color, archived, sticky, attachments: existing.attachments,
        public: false, shared: false, expectedRevision: params.expectedRevision
    }, { existing, marker: marker('update', client, previous) });
    return { id: result._id, revision: result.revision };
}

export async function deleteNote(things: Things, ownerId: string, params: Target, client: string) {
    const existing = await things.getDeleteTarget(ownerId, params.id);
    requirePrivate(existing, params.expectedRevision, 'deleted');
    await things.del(ownerId, params.id, params.expectedRevision, marker('delete', client));
    return { id: params.id, deleted: true };
}

export async function batchDeleteNotes(things: Things, ownerId: string, { items }: { items: Target[] }, client: string) {
    const outcomes: { id: string; code?: string }[] = [];
    const lastById = new Map<string, Promise<void>>();
    let cursor = 0;

    async function runOne(index: number) {
        const item = items[index];
        const key = item.id.toLowerCase();
        const task = (lastById.get(key) ?? Promise.resolve()).then(async () => {
            try {
                await deleteNote(things, ownerId, item, client);
                outcomes[index] = { id: item.id };
            } catch (error) {
                const code = error instanceof Error && error.message === 'not found' ? 'not_found'
                    : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'tool_failed';
                outcomes[index] = { id: item.id, code };
            }
        });
        lastById.set(key, task);
        await task;
    }

    async function worker() {
        while (cursor < items.length) await runOne(cursor++);
    }

    await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
    const deleted: string[] = [];
    const errors: { id: string; code: string }[] = [];
    for (const { id, code } of outcomes) {
        if (code) errors.push({ id, code });
        else deleted.push(id);
    }
    return { deleted, errors };
}
