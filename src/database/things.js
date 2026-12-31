/* jslint node:true */

'use strict';

var ObjectId = require('mongodb').ObjectId,
    config = require('../config.js'),
    noteColors = require('../note-colors.js');

var MAX_REVISION = Number.MAX_SAFE_INTEGER;
var IMPORT_BATCH_SIZE = 500;

function revisionError(code, message) {
    var error = new Error(message);
    error.code = code;
    return error;
}

function requireRevision(expectedRevision, incrementsRevision) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw revisionError('precondition_required', 'expectedRevision is required');
    }
    if (incrementsRevision && expectedRevision >= MAX_REVISION) {
        throw revisionError('revision_overflow', 'Thing revision limit reached');
    }
}

function notFoundError() {
    return new Error('not found');
}

function conflictError() {
    return revisionError('revision_conflict', 'Thing revision conflict');
}

function getUnifiedCollection() {
    if (!config.db) throw new Error('MongoDB database is not connected');
    return config.db.collection('things');
}

function createIndex(collection, spec, options) {
    return collection.createIndex(spec, options).catch(function (error) {
        if (error.codeName !== 'IndexOptionsConflict') throw error;
    });
}

async function ensureTextIndex(collection) {
    var TARGET_NAME = 'owner_text_content_tags';
    var TARGET_SPEC = { ownerId: 1, content: 'text', tags: 'text' };
    var TARGET_OPTIONS = { name: TARGET_NAME, weights: { tags: 10, content: 5 } };

    function isTargetTextIndex(idx) {
        return idx.name === TARGET_NAME &&
            idx.key && idx.key.ownerId === 1 &&
            idx.weights && idx.weights.tags === 10 && idx.weights.content === 5;
    }

    var indexes = await collection.indexes().catch(function () { return []; });
    var existingTextIndex = indexes.find(function (idx) {
        return idx.key && Object.values(idx.key).some(function (val) { return val === 'text'; });
    });

    if (existingTextIndex) {
        if (isTargetTextIndex(existingTextIndex)) return;
        await collection.dropIndex(existingTextIndex.name).catch(function (err) {
            if (err && (err.codeName === 'IndexNotFound' || err.code === 27 || /index not found/i.test(err.message))) {
                return;
            }
            throw err;
        });
    }

    try {
        await collection.createIndex(TARGET_SPEC, TARGET_OPTIONS);
    } catch (err) {
        if (err && (err.codeName === 'IndexOptionsConflict' || err.code === 85 || err.codeName === 'IndexKeySpecsConflict')) {
            var refreshed = await collection.indexes().catch(function () { return []; });
            if (refreshed.some(isTargetTextIndex)) return;
        }
        throw err;
    }
}

async function ensureIndexes() {
    var collection = getUnifiedCollection();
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

function queryHasText(query) {
    if (!query || typeof query !== 'object') return false;
    if (query.$text) return true;
    if (Array.isArray(query.$and)) return query.$and.some(queryHasText);
    if (Array.isArray(query.$or)) return query.$or.some(queryHasText);
    return false;
}

function queryHasDeleted(query) {
    if (!query || typeof query !== 'object') return false;
    if (Object.prototype.hasOwnProperty.call(query, 'deletedAt')) return true;
    if (Array.isArray(query.$and)) return query.$and.some(queryHasDeleted);
    if (Array.isArray(query.$or)) return query.$or.some(queryHasDeleted);
    return false;
}

function postProcess(thing) {
    if (!thing) return;
    thing._id = String(thing._id);
    thing.public = !!thing.public;
    thing.shared = !!thing.shared;
    thing.archived = !!thing.archived;
    thing.sticky = !!thing.sticky;
    thing.attachments = Array.isArray(thing.attachments) ? thing.attachments : [];
    thing.tags = Array.isArray(thing.tags) ? thing.tags : [];
    thing.externalContent = Array.isArray(thing.externalContent) ? thing.externalContent : [];
    thing.color = noteColors.normalizeNoteColor(thing.color);
}

var CURSOR_PATTERN = /^([01]):(-?\d+):([0-9a-f]{24})$/i;

function encodeCursor(thing) {
    if (!thing || !thing._id || !Number.isSafeInteger(thing.modifiedAt)) return null;
    return (thing.sticky ? '1' : '0') + ':' + thing.modifiedAt + ':' + String(thing._id);
}

function decodeCursor(raw) {
    if (typeof raw !== 'string') return null;
    var match = CURSOR_PATTERN.exec(raw);
    if (!match) return null;
    var modifiedAt = Number(match[2]);
    if (!Number.isSafeInteger(modifiedAt)) return null;
    return {
        sticky: match[1] === '1',
        modifiedAt: modifiedAt,
        id: new ObjectId(match[3])
    };
}

function isValidCursor(raw) {
    return decodeCursor(raw) !== null;
}

function buildCursorCondition(decoded) {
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

function createListCursor(userId, query, skip, limit, cursor) {
    var ownerCondition = { ownerId: userId };
    var activeCondition = queryHasDeleted(query) ? {} : { deletedAt: { $exists: false } };
    var conditions = [ownerCondition];
    if (Object.keys(activeCondition).length) conditions.push(activeCondition);
    if (query && Object.keys(query).length) conditions.push(query);
    var hasText = queryHasText(conditions.length === 1 ? conditions[0] : { $and: conditions });

    if (cursor) {
        if (hasText) {
            var textErr = new Error('cursor cannot be used with text search');
            textErr.code = 'invalid_cursor';
            throw textErr;
        }
        var decoded = typeof cursor === 'string' ? decodeCursor(cursor) : cursor;
        if (!decoded) {
            var invalidErr = new Error('invalid cursor');
            invalidErr.code = 'invalid_cursor';
            throw invalidErr;
        }
        conditions.push(buildCursorCondition(decoded));
    }

    var unifiedQuery = conditions.length === 1 ? conditions[0] : { $and: conditions };
    var dbCursor = getUnifiedCollection().find(unifiedQuery);

    if (hasText) {
        dbCursor = dbCursor.project({ score: { $meta: 'textScore' } })
            .sort({ sticky: -1, score: { $meta: 'textScore' }, modifiedAt: -1, _id: -1 });
    } else {
        dbCursor = dbCursor.sort({ sticky: -1, modifiedAt: -1, _id: -1 });
    }

    if (skip) dbCursor = dbCursor.skip(skip);
    if (limit) dbCursor = dbCursor.limit(limit);
    return dbCursor;
}

async function getAll(userId, query, skip, limit, cursor) {
    var result = await createListCursor(userId, query, skip, limit, cursor).toArray();
    result.forEach(postProcess);
    return result;
}

function getExportRows(userId) {
    return getUnifiedCollection().find({ ownerId: userId, deletedAt: { $exists: false } }, {
        projection: { _id: 0, createdAt: 1, modifiedAt: 1, revision: 1, content: 1, externalContent: 1, attachments: 1, color: 1 }
    }).sort({ modifiedAt: -1, _id: -1 }).toArray();
}

function getSummaries(userId, query, skip, limit, includeContent) {
    var projection = { _id: 1, revision: 1, modifiedAt: 1, summary: { $substrCP: [{ $ifNull: ['$content', ''] }, 0, 300] } };
    if (includeContent) projection.content = 1;
    if (queryHasText(query)) projection.score = { $meta: 'textScore' };
    return createListCursor(userId, query, skip, limit).project(projection).maxTimeMS(3000).toArray();
}

async function getSnapshot(userId, thingId) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();
    var result = await getUnifiedCollection().findOne({ _id: new ObjectId(thingId), ownerId: userId, deletedAt: { $exists: false } }, {
        projection: { content: 1, revision: 1 }, maxTimeMS: 3000
    });
    if (!result) throw notFoundError();
    return result;
}

function getSnapshots(userId, thingIds) {
    var ids = thingIds.map(function (id) { return new ObjectId(id); });
    return getUnifiedCollection().find({ _id: { $in: ids }, ownerId: userId, deletedAt: { $exists: false } })
        .project({ content: 1, revision: 1 }).maxTimeMS(3000).toArray();
}

async function getTagUsage(userId, options) {
    var pipeline = [
        { $match: { ownerId: userId, deletedAt: { $exists: false } } },
        { $project: { tags: 1, _id: 0 } },
        { $unwind: '$tags' },
        { $group: { _id: '$tags', usage: { $sum: 1 } } },
        { $sort: { usage: -1, _id: 1 } }
    ];
    if (options) {
        if (options.skip) pipeline.push({ $skip: options.skip });
        if (options.limit) pipeline.push({ $limit: options.limit });
    }
    var result = await getUnifiedCollection().aggregate(pipeline, options ? { maxTimeMS: 3000 } : {}).toArray();
    return (result || []).map(function (tag) {
        return { ownerId: userId, name: tag._id, usage: tag.usage };
    });
}

async function get(userId, thingId) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();
    var id = new ObjectId(thingId);
    var result = await getUnifiedCollection().findOne({ _id: id, ownerId: userId, deletedAt: { $exists: false } });
    if (!result) throw notFoundError();
    postProcess(result);
    return result;
}

async function getAttachmentTarget(userId, thingId) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();
    var result = await getUnifiedCollection().findOne(
        { _id: new ObjectId(thingId), ownerId: userId, deletedAt: { $exists: false } },
        { projection: { attachments: 1, public: 1, shared: 1 } }
    );
    if (!result) throw notFoundError();
    return result;
}

async function getDeleteTarget(userId, thingId) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();
    var result = await getUnifiedCollection().findOne(
        { _id: new ObjectId(thingId), ownerId: userId, deletedAt: { $exists: false } },
        { projection: { revision: 1, public: 1, shared: 1 } }
    );
    if (!result) throw notFoundError();
    return result;
}

async function getById(thingId) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();
    var id = new ObjectId(thingId);
    var result = await getUnifiedCollection().findOne({ _id: id, deletedAt: { $exists: false } });
    if (!result) throw notFoundError();
    postProcess(result);
    return result;
}

async function add(userId, content, tags, attachments, externalContent, color = 'default', assistant) {
    var doc = buildThingDoc(userId, content, tags, attachments, externalContent, Date.now(), Date.now(), color, assistant);
    var result = await getUnifiedCollection().insertOne(doc);
    doc._id = result.insertedId.toString();
    return doc;
}

function buildThingDoc(userId, content, tags, attachments, externalContent, createdAt, modifiedAt, color = 'default', assistant) {
    if (!noteColors.isValidNoteColor(color)) {
        throw noteColors.invalidNoteColorError();
    }

    var doc = {
        ownerId: userId,
        content: content,
        createdAt: createdAt,
        modifiedAt: modifiedAt,
        revision: 1,
        tags: tags,
        externalContent: externalContent,
        attachments: attachments,
        public: false,
        shared: false,
        archived: false,
        sticky: false,
        color: color
    };
    if (assistant) doc.assistant = assistant;
    return doc;
}

async function insertManyFull(userId, items, onPreparedDocs) {
    if (!items.length) return [];
    var docs = items.map(function (item) {
        var doc = buildThingDoc(
            userId,
            item.content,
            item.tags,
            item.attachments,
            item.externalContent,
            item.createdAt,
            item.modifiedAt,
            item.color
        );
        doc._id = item._id instanceof ObjectId ? item._id : new ObjectId();
        return doc;
    });
    if (typeof onPreparedDocs === 'function') onPreparedDocs(docs);
    var result = await getUnifiedCollection().insertMany(docs, { ordered: true });
    docs.forEach(function (doc, index) {
        doc._id = String((result && result.insertedIds && result.insertedIds[index]) || doc._id);
    });
    return docs;
}

async function put(userId, thingId, content, tags, attachments, externalContent, isPublic, isShared, isArchived, isSticky, color, expectedRevision, assistant) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();
    if (color !== undefined && !noteColors.isValidNoteColor(color)) {
        throw noteColors.invalidNoteColorError();
    }

    var data = {
        content: content,
        tags: tags,
        modifiedAt: Date.now(),
        externalContent: externalContent,
        attachments: attachments,
        public: isPublic,
        shared: isShared,
        archived: isArchived,
        sticky: isSticky
    };
    if (typeof color === 'string') {
        data.color = color;
    }
    // Assistant writes record what they changed; any other write means the owner took over.
    var update = { $set: data, $inc: { revision: 1 } };
    if (assistant) data.assistant = assistant;
    else update.$unset = { assistant: '' };

    requireRevision(expectedRevision, true);
    var id = new ObjectId(thingId);
    var collection = getUnifiedCollection();
    var result = await collection.findOneAndUpdate(
        { _id: id, ownerId: userId, revision: expectedRevision, deletedAt: { $exists: false } },
        update,
        { returnDocument: 'after', includeResultMetadata: false }
    );
    if (!result) {
        var existing = await collection.findOne({ _id: id, ownerId: userId }, { projection: { _id: 1 } });
        throw existing ? conflictError() : notFoundError();
    }
    postProcess(result);
    return result;
}

async function del(userId, thingId, expectedRevision, assistant) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();

    requireRevision(expectedRevision, false);
    var id = new ObjectId(thingId);
    var collection = getUnifiedCollection();
    var result = await collection.updateOne(
        { _id: id, ownerId: userId, revision: expectedRevision, deletedAt: { $exists: false } },
        {
            $set: Object.assign({
                deletedAt: Date.now(),
                modifiedAt: Date.now(),
                public: false,
                shared: false,
                sticky: false
            }, assistant ? { assistant: assistant } : {}),
            $inc: { revision: 1 }
        }
    );
    if (result.modifiedCount === 0) {
        var existing = await collection.findOne({ _id: id, ownerId: userId, deletedAt: { $exists: false } }, { projection: { _id: 1 } });
        throw existing ? conflictError() : notFoundError();
    }
}

async function restore(userId, thingId, expectedRevision) {
    if (!ObjectId.isValid(thingId)) throw notFoundError();

    requireRevision(expectedRevision, true);
    var id = new ObjectId(thingId);
    var collection = getUnifiedCollection();
    var result = await collection.findOneAndUpdate(
        { _id: id, ownerId: userId, revision: expectedRevision, deletedAt: { $exists: true } },
        {
            $unset: { deletedAt: '', assistant: '' },
            $set: { modifiedAt: Date.now(), public: false, shared: false },
            $inc: { revision: 1 }
        },
        { returnDocument: 'after', includeResultMetadata: false }
    );
    if (!result) {
        var existing = await collection.findOne({ _id: id, ownerId: userId }, { projection: { _id: 1, deletedAt: 1 } });
        throw existing ? conflictError() : notFoundError();
    }
    postProcess(result);
    return result;
}

async function purgeImported(userId, thingIds) {
    if (!Array.isArray(thingIds) || !thingIds.length) return;
    var collection = getUnifiedCollection();
    for (var start = 0; start < thingIds.length; start += IMPORT_BATCH_SIZE) {
        var chunk = thingIds.slice(start, start + IMPORT_BATCH_SIZE);
        await collection.deleteMany({
            _id: { $in: chunk.map(function (id) { return new ObjectId(id); }) },
            ownerId: userId,
            revision: 1
        });
    }
}

function sameTagList(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

async function reindexTags(deriveTags) {
    var collection = getUnifiedCollection();
    var cursor = collection.find(
        { content: { $regex: '[#\uff03]' } },
        { projection: { _id: 1, content: 1, tags: 1, attachments: 1 } }
    );
    var ops = [];
    var updated = 0;

    for await (var doc of cursor) {
        var currentTags = Array.isArray(doc.tags) ? doc.tags : [];
        var nextTags = deriveTags(doc.content, doc.attachments);
        if (sameTagList(currentTags, nextTags)) continue;
        ops.push({
            updateOne: {
                filter: { _id: doc._id, content: doc.content },
                update: { $set: { tags: nextTags } }
            }
        });
        if (ops.length >= IMPORT_BATCH_SIZE) {
            var batchResult = await collection.bulkWrite(ops, { ordered: false });
            updated += (batchResult && batchResult.modifiedCount) || 0;
            ops = [];
        }
    }

    if (ops.length > 0) {
        var finalResult = await collection.bulkWrite(ops, { ordered: false });
        updated += (finalResult && finalResult.modifiedCount) || 0;
    }
    return updated;
}

module.exports = {
    getAll: getAll,
    encodeCursor: encodeCursor,
    isValidCursor: isValidCursor,
    getExportRows: getExportRows,
    getTagUsage: getTagUsage,
    reindexTags: reindexTags,
    getSummaries: getSummaries,
    getSnapshot: getSnapshot,
    getSnapshots: getSnapshots,
    get: get,
    getAttachmentTarget: getAttachmentTarget,
    getDeleteTarget: getDeleteTarget,
    getById: getById,
    add: add,
    insertManyFull: insertManyFull,
    put: put,
    del: del,
    restore: restore,
    purgeImported: purgeImported,
    ensureIndexes: ensureIndexes,
    getUnifiedCollection: getUnifiedCollection
};
