import { MongoServerError, ObjectId } from 'mongodb';
import type {
    AnyBulkWriteOperation, Collection, CreateIndexesOptions, Db, Document, Filter,
    IndexSpecification, SortDirection, WithId
} from 'mongodb';
import type { NoteColor } from '../../shared/note-colors.ts';
import { normalizeNoteColor } from '../note-colors.ts';
import type { ExternalContent, NoteContent } from '../note-content.ts';
import type { ListQuery } from '../services/search-service.ts';

export type { Attachment, ExternalContent } from '../note-content.ts';

export type AssistantFields = { content: string; color: NoteColor; archived: boolean; sticky: boolean };
export type AssistantMarker = {
    action: 'create' | 'update' | 'delete';
    client: string;
    at: number;
    previous?: Partial<AssistantFields>;
};

type Fields = NoteContent & { tags: string[]; externalContent: ExternalContent[]; color?: string };
export type ImportedThing = Fields & { _id?: ObjectId; createdAt: number; modifiedAt: number };
type Visibility = { public: boolean; shared: boolean; archived: boolean; sticky: boolean };
type StoredThing = Fields & Visibility & {
    ownerId: string;
    createdAt: number;
    modifiedAt: number;
    deletedAt?: number;
    revision: number;
    assistant?: AssistantMarker;
};
type Change = Fields & Visibility & { expectedRevision: number; assistant?: AssistantMarker };
type Snapshot = WithId<Pick<StoredThing, 'content' | 'revision'>>;
type Summary = WithId<Pick<StoredThing, 'revision' | 'modifiedAt'> & { summary: string; content?: string }>;

const REINDEX_BATCH_SIZE = 500;

function codedError(code: string, message: string) {
    return Object.assign(new Error(message), { code });
}

function requireRevision(expectedRevision: number, incrementsRevision: boolean) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw codedError('precondition_required', 'expectedRevision is required');
    }
    if (incrementsRevision && expectedRevision >= Number.MAX_SAFE_INTEGER) {
        throw codedError('revision_overflow', 'Thing revision limit reached');
    }
}

function objectId(id: string) {
    if (!ObjectId.isValid(id)) throw new Error('not found');
    return new ObjectId(id);
}

async function createIndex(collection: Collection<StoredThing>, spec: IndexSpecification, options?: CreateIndexesOptions) {
    try {
        await collection.createIndex(spec, options);
    } catch (error) {
        if (!(error instanceof MongoServerError) || error.codeName !== 'IndexOptionsConflict') throw error;
    }
}

async function ensureTextIndex(collection: Collection<StoredThing>) {
    const name = 'owner_text_content_tags';
    const weights = { tags: 10, content: 5 };
    function isTargetTextIndex(idx: Document) {
        return idx.name === name && idx.key?.ownerId === 1 &&
            idx.weights?.tags === weights.tags && idx.weights.content === weights.content;
    }
    const indexes = await collection.indexes();
    const existing = indexes.find(idx => idx.key && Object.values(idx.key).includes('text'));
    if (existing) {
        if (isTargetTextIndex(existing)) return;
        if (!existing.name) throw new Error('Missing text index name');
        try {
            await collection.dropIndex(existing.name);
        } catch (error) {
            if (!(error instanceof MongoServerError) ||
                (error.codeName !== 'IndexNotFound' && error.code !== 27 && !/index not found/i.test(error.message))) throw error;
        }
    }
    try {
        await collection.createIndex({ ownerId: 1, content: 'text', tags: 'text' }, { name, weights });
    } catch (error) {
        if (error instanceof MongoServerError &&
            (error.codeName === 'IndexOptionsConflict' || error.code === 85 || error.codeName === 'IndexKeySpecsConflict')) {
            if ((await collection.indexes()).some(isTargetTextIndex)) return;
        }
        throw error;
    }
}

function toThing(row: WithId<StoredThing> & { score?: number }) {
    return {
        ...row,
        _id: row._id.toHexString(),
        public: !!row.public,
        shared: !!row.shared,
        archived: !!row.archived,
        sticky: !!row.sticky,
        attachments: Array.isArray(row.attachments) ? row.attachments : [],
        tags: Array.isArray(row.tags) ? row.tags : [],
        externalContent: Array.isArray(row.externalContent) ? row.externalContent : [],
        color: normalizeNoteColor(row.color)
    };
}

export type Thing = ReturnType<typeof toThing>;

function buildThingDoc(ownerId: string, fields: ImportedThing, assistant?: AssistantMarker): WithId<StoredThing> {
    return {
        _id: fields._id instanceof ObjectId ? fields._id : new ObjectId(),
        ownerId,
        content: fields.content,
        tags: fields.tags,
        externalContent: fields.externalContent,
        attachments: fields.attachments,
        color: normalizeNoteColor(fields.color),
        createdAt: fields.createdAt,
        modifiedAt: fields.modifiedAt,
        revision: 1,
        public: false,
        shared: false,
        archived: false,
        sticky: false,
        ...(assistant && { assistant })
    };
}

const CURSOR_PATTERN = /^([01]):(-?\d+):([0-9a-f]{24})$/i;

export function encodeCursor(thing: { _id: string | ObjectId; sticky?: boolean; modifiedAt: number }) {
    if (!thing || !thing._id || !Number.isSafeInteger(thing.modifiedAt)) return null;
    return (thing.sticky ? '1' : '0') + ':' + thing.modifiedAt + ':' + String(thing._id);
}

function decodeCursor(raw: string) {
    if (typeof raw !== 'string') return null;
    const match = CURSOR_PATTERN.exec(raw);
    if (!match) return null;
    const modifiedAt = Number(match[2]);
    if (!Number.isSafeInteger(modifiedAt)) return null;
    return {
        sticky: match[1] === '1',
        modifiedAt: modifiedAt,
        id: new ObjectId(match[3])
    };
}

export function isValidCursor(raw: string) {
    return decodeCursor(raw) !== null;
}

function buildCursorCondition(decoded: NonNullable<ReturnType<typeof decodeCursor>>): Filter<StoredThing> {
    if (decoded.sticky) {
        return {
            $or: [
                { sticky: false },
                { sticky: true, modifiedAt: { $lt: decoded.modifiedAt } },
                { sticky: true, modifiedAt: decoded.modifiedAt, _id: { $lt: decoded.id } }
            ]
        };
    }
    return {
        sticky: false,
        $or: [
            { modifiedAt: { $lt: decoded.modifiedAt } },
            { modifiedAt: decoded.modifiedAt, _id: { $lt: decoded.id } }
        ]
    };
}

export function createThings(db: Db) {
    const collection = db.collection<StoredThing>('things');

    async function ensureIndexes() {
        await Promise.all([
            createIndex(collection, { ownerId: 1, modifiedAt: -1 }),
            createIndex(collection, { ownerId: 1, deletedAt: 1, archived: 1, sticky: -1, modifiedAt: -1, _id: -1 }),
            createIndex(collection, { ownerId: 1, deletedAt: 1, tags: 1, archived: 1, sticky: -1, modifiedAt: -1, _id: -1 }),
            createIndex(collection, { ownerId: 1, deletedAt: 1, sticky: -1, modifiedAt: -1, _id: -1 }, { partialFilterExpression: { public: true } }),
            createIndex(collection, { ownerId: 1, sticky: -1, modifiedAt: -1, _id: -1 }, { partialFilterExpression: { deletedAt: { $exists: true } } }),
            createIndex(collection, { 'attachments.identifier': 1 }, { sparse: true })
        ]);
        await ensureTextIndex(collection);
    }

    function listCursor<Row extends Document = WithId<StoredThing>>(ownerId: string, query: ListQuery, skip: number, limit: number, cursor?: string, projection: Document = {}) {
        const { scope, search } = query;
        const filter: Filter<StoredThing> = { ownerId, deletedAt: { $exists: scope === 'trash' } };
        if (scope === 'public') filter.public = true;
        if (scope === 'active' || scope === 'archived') filter.archived = scope === 'archived';
        if (query.sticky) filter.sticky = true;
        if (search?.tags.length) filter.tags = { $all: search.tags };
        const conditions: Filter<StoredThing>[] = [];
        const sort: Record<string, SortDirection> = { sticky: -1 };
        if (search?.mode === 'text' && search.text) {
            if (cursor) throw codedError('invalid_cursor', 'cursor cannot be used with text search');
            filter.$text = { $search: search.text };
            const score = { $meta: 'textScore' } as const;
            projection.score = score;
            sort.score = score;
        }
        if (search?.mode === 'regex') {
            for (const word of search.words) {
                const pattern = word.replace(/[\-\[\]\/\{\}\(\)\*\+\?\.\\\^\$\|]/g, '\\$&');
                conditions.push({ $or: [{ content: { $regex: pattern, $options: 'i' } }, { tags: word.toLowerCase() }] });
            }
        }
        if (cursor) {
            const decoded = decodeCursor(cursor);
            if (!decoded) throw codedError('invalid_cursor', 'invalid cursor');
            conditions.push(buildCursorCondition(decoded));
        }
        if (conditions.length) filter.$and = conditions;
        return collection.find<Row>(filter, { projection, skip, limit, sort: { ...sort, modifiedAt: -1, _id: -1 } });
    }

    async function getAll(ownerId: string, query: ListQuery, skip: number, limit: number, cursor?: string) {
        const rows = await listCursor(ownerId, query, skip, limit, cursor).toArray();
        return rows.map(toThing);
    }

    function getSummaries(ownerId: string, query: ListQuery, skip: number, limit: number, includeContent: boolean) {
        const cursor = listCursor<Summary>(ownerId, query, skip, limit, undefined, {
            _id: 1, revision: 1, modifiedAt: 1,
            summary: { $substrCP: [{ $ifNull: ['$content', ''] }, 0, 300] },
            ...(includeContent && { content: 1 })
        });
        return cursor.maxTimeMS(3000).toArray();
    }

    function getExportRows(ownerId: string) {
        return collection.find<Pick<StoredThing, 'createdAt' | 'modifiedAt' | 'revision' | 'content' | 'externalContent' | 'attachments' | 'color'>>(
            { ownerId, deletedAt: { $exists: false } }, {
                projection: { _id: 0, createdAt: 1, modifiedAt: 1, revision: 1, content: 1, externalContent: 1, attachments: 1, color: 1 }
            }).sort({ modifiedAt: -1, _id: -1 }).toArray();
    }

    async function getSnapshot(ownerId: string, id: string) {
        const result = await collection.findOne<Snapshot>({ _id: objectId(id), ownerId, deletedAt: { $exists: false } }, {
            projection: { content: 1, revision: 1 }, maxTimeMS: 3000
        });
        if (!result) throw new Error('not found');
        return result;
    }

    function getSnapshots(ownerId: string, ids: string[]) {
        return collection.find<Snapshot>({ _id: { $in: ids.map(objectId) }, ownerId, deletedAt: { $exists: false } }, {
            projection: { content: 1, revision: 1 }, maxTimeMS: 3000
        }).toArray();
    }

    async function getTagUsage(ownerId: string, options?: { skip: number; limit: number }) {
        const pipeline: Document[] = [
            { $match: { ownerId, deletedAt: { $exists: false } } },
            { $project: { tags: 1, _id: 0 } },
            { $unwind: '$tags' },
            { $group: { _id: '$tags', usage: { $sum: 1 } } },
            { $sort: { usage: -1, _id: 1 } }
        ];
        if (options?.skip) pipeline.push({ $skip: options.skip });
        if (options?.limit) pipeline.push({ $limit: options.limit });
        const rows = await collection.aggregate<{ _id: string; usage: number }>(pipeline, options ? { maxTimeMS: 3000 } : {}).toArray();
        return rows.map(tag => ({ ownerId, name: tag._id, usage: tag.usage }));
    }

    async function get(ownerId: string, id: string) {
        const row = await collection.findOne({ _id: objectId(id), ownerId, deletedAt: { $exists: false } });
        if (!row) throw new Error('not found');
        return toThing(row);
    }

    async function getById(id: string) {
        const row = await collection.findOne({ _id: objectId(id), deletedAt: { $exists: false } });
        if (!row) throw new Error('not found');
        return toThing(row);
    }

    async function getAttachmentTarget(ownerId: string, id: string) {
        const row = await collection.findOne<Pick<StoredThing, 'attachments' | 'public' | 'shared'>>(
            { _id: objectId(id), ownerId, deletedAt: { $exists: false } },
            { projection: { attachments: 1, public: 1, shared: 1 } }
        );
        if (!row) throw new Error('not found');
        return row;
    }

    function attachmentReferences() {
        return collection.find<Pick<StoredThing, 'ownerId' | 'attachments'>>({}, { projection: { ownerId: 1, attachments: 1 } });
    }

    async function hasReference(identifier: string) {
        return !!(await collection.findOne({ 'attachments.identifier': identifier }, { projection: { _id: 1 } }));
    }

    async function getDeleteTarget(ownerId: string, id: string) {
        const row = await collection.findOne<Pick<StoredThing, 'revision' | 'public' | 'shared'>>(
            { _id: objectId(id), ownerId, deletedAt: { $exists: false } },
            { projection: { revision: 1, public: 1, shared: 1 } }
        );
        if (!row) throw new Error('not found');
        return row;
    }

    async function add(ownerId: string, fields: Fields, assistant?: AssistantMarker) {
        const now = Date.now();
        const doc = buildThingDoc(ownerId, { ...fields, _id: new ObjectId(), createdAt: now, modifiedAt: now }, assistant);
        await collection.insertOne(doc);
        return toThing(doc);
    }

    async function insertManyFull(ownerId: string, items: ImportedThing[], onPreparedDocs?: (docs: WithId<StoredThing>[]) => void) {
        if (!items.length) return [];
        const docs = items.map(item => buildThingDoc(ownerId, item));
        onPreparedDocs?.(docs);
        await collection.insertMany(docs, { ordered: true });
        return docs.map(toThing);
    }

    async function writeFailure(filter: Filter<StoredThing>): Promise<never> {
        const existing = await collection.findOne(filter, { projection: { _id: 1 } });
        if (!existing) throw new Error('not found');
        throw codedError('revision_conflict', 'Thing revision conflict');
    }

    async function put(ownerId: string, id: string, change: Change) {
        const _id = objectId(id);
        const { content, tags, attachments, externalContent, archived, sticky, shared, color, assistant, expectedRevision } = change;
        const data = {
            content, tags, attachments, externalContent, archived, sticky, shared, public: change.public,
            modifiedAt: Date.now(),
            ...(color !== undefined && { color: normalizeNoteColor(color) }),
            ...(assistant && { assistant })
        };
        requireRevision(expectedRevision, true);
        const result = await collection.findOneAndUpdate(
            { _id, ownerId, revision: expectedRevision, deletedAt: { $exists: false } },
            { $set: data, $inc: { revision: 1 }, ...(!assistant && { $unset: { assistant: '' as const } }) },
            { returnDocument: 'after' }
        );
        if (!result) return writeFailure({ _id, ownerId });
        return toThing(result);
    }

    async function del(ownerId: string, id: string, expectedRevision: number, assistant?: AssistantMarker) {
        const _id = objectId(id);
        requireRevision(expectedRevision, false);
        const target = { _id, ownerId, deletedAt: { $exists: false } };
        const now = Date.now();
        const result = await collection.updateOne(
            { ...target, revision: expectedRevision },
            {
                $set: { deletedAt: now, modifiedAt: now, public: false, shared: false, sticky: false, ...(assistant && { assistant }) },
                $inc: { revision: 1 }
            }
        );
        if (!result.modifiedCount) return writeFailure(target);
    }

    async function restore(ownerId: string, id: string, expectedRevision: number) {
        const _id = objectId(id);
        requireRevision(expectedRevision, true);
        const result = await collection.findOneAndUpdate(
            { _id, ownerId, revision: expectedRevision, deletedAt: { $exists: true } },
            {
                $unset: { deletedAt: '', assistant: '' },
                $set: { modifiedAt: Date.now(), public: false, shared: false },
                $inc: { revision: 1 }
            },
            { returnDocument: 'after' }
        );
        if (!result) return writeFailure({ _id, ownerId });
        return toThing(result);
    }

    async function purgeImported(ownerId: string, ids: string[]) {
        await collection.deleteMany({ _id: { $in: ids.map(objectId) }, ownerId, revision: 1 });
    }

    async function reindexTags(deriveTags: (note: NoteContent) => string[]) {
        const cursor = collection.find(
            { content: { $regex: '[#\uff03]' } },
            { projection: { _id: 1, content: 1, tags: 1, attachments: 1, revision: 1 } }
        );
        let ops: AnyBulkWriteOperation<StoredThing>[] = [];
        let updated = 0;
        for await (const doc of cursor) {
            const current = Array.isArray(doc.tags) ? doc.tags : [];
            const tags = deriveTags({ content: doc.content, attachments: doc.attachments ?? [] });
            if (current.length === tags.length && current.every((tag, i) => tag === tags[i])) continue;
            ops.push({
                updateOne: {
                    filter: { _id: doc._id, content: doc.content, revision: doc.revision },
                    update: { $set: { tags } }
                }
            });
            if (ops.length >= REINDEX_BATCH_SIZE) {
                updated += (await collection.bulkWrite(ops, { ordered: false })).modifiedCount;
                ops = [];
            }
        }
        if (ops.length) updated += (await collection.bulkWrite(ops, { ordered: false })).modifiedCount;
        return updated;
    }

    return {
        ensureIndexes, getAll, getExportRows, getTagUsage, reindexTags, getSummaries, getSnapshot, getSnapshots,
        get, getById, getAttachmentTarget, attachmentReferences, hasReference, getDeleteTarget,
        add, insertManyFull, put, del, restore, purgeImported
    };
}

export type Things = ReturnType<typeof createThings>;
