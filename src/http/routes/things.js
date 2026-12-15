'use strict';

var things = require('../../services/thing-service.js'),
    search = require('../../services/search-service.js'),
    asyncHandler = require('../middleware/async-handler.js'),
    HttpError = require('../responses.js').HttpError,
    noteColors = require('../../note-colors.js'),
    validation = require('../middleware/validate.js'),
    validate = validation.validate,
    z = validation.z;

var attachment = z.object({
    identifier: validation.safePathSegment,
    fileName: z.string().min(1).max(255).optional(),
    type: z.string().min(1).max(64).optional()
}).passthrough();

var createBody = z.object({
    content: z.string({ error: 'content must be a string' })
        .min(1, 'content must be a string')
        .max(500000, 'content exceeds maximum length'),
    attachments: z.array(attachment, { error: 'attachments must be an array' }).default([]),
    color: z.enum(noteColors.NOTE_COLORS).optional().default('default')
});

var revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

var updateBody = createBody.extend({
    public: z.boolean({ error: 'public must be a boolean' }).default(false),
    shared: z.boolean({ error: 'shared must be a boolean' }).default(false),
    archived: z.boolean({ error: 'archived must be a boolean' }).default(false),
    sticky: z.boolean({ error: 'sticky must be a boolean' }).default(false),
    color: z.enum(noteColors.NOTE_COLORS).optional(),
    expectedRevision: revision.optional()
});

var deleteBody = z.object({ expectedRevision: revision.optional() });

var listCursor = z.string().refine(function (value) {
    return things.isValidCursor(value);
}, 'invalid cursor');

var listQuery = z.object({
    filter: z.string().max(1000).optional(),
    mode: z.enum(['regex', 'text']).optional().default('regex'),
    sticky: validation.queryBoolean.optional().default(false),
    archived: validation.queryBoolean.optional().default(false),
    deleted: validation.queryBoolean.optional().default(false),
    skip: validation.pagination.skip,
    limit: validation.pagination.limit,
    cursor: listCursor.optional()
}).superRefine(function (data, ctx) {
    if (data.cursor && data.mode === 'text') {
        ctx.addIssue({
            code: 'custom',
            path: ['cursor'],
            message: 'cursor is not supported with text mode'
        });
    }
    if (data.cursor && data.skip > 0) {
        ctx.addIssue({
            code: 'custom',
            path: ['cursor'],
            message: 'cursor and skip cannot be combined'
        });
    }
});

var idParams = z.object({ id: validation.objectId });

function requireExpectedRevision(value) {
    if (value === undefined) throw new HttpError(428, 'expectedRevision is required', 'precondition_required');
    return value;
}

function handleThingError(error) {
    if (error.code === 'revision_conflict' || error.code === 'revision_overflow') {
        throw new HttpError(409, error.message, error.code);
    }
    if (error.message === 'not found') throw new HttpError(404, 'not found');
    throw error;
}

async function getAll(req, res) {
    var query = search.buildQuery(req.query);
    if (req.query.mode === 'text') {
        var textResult = await things.getAll(req.user.id, query, req.query.skip, req.query.limit);
        res.status(200).json({ things: textResult, nextCursor: null });
        return;
    }
    var rows = await things.getAll(req.user.id, query, req.query.skip, req.query.limit + 1, req.query.cursor);
    var hasMore = rows.length > req.query.limit;
    var page = hasMore ? rows.slice(0, req.query.limit) : rows;
    var nextCursor = hasMore ? things.encodeCursor(page[page.length - 1]) : null;
    res.status(200).json({ things: page, nextCursor: nextCursor });
}

async function get(req, res) {
    try {
        res.status(200).json({ thing: await things.get(req.user.id, req.params.id) });
    } catch (error) {
        handleThingError(error);
    }
}

async function add(req, res) {
    var result = await things.add(req.user.id, req.body.content, req.body.attachments, req.body.color);
    res.status(201).json({ thing: result });
}

async function put(req, res) {
    try {
        var result = await things.put(req.user.id, req.params.id, req.body.content, req.body.attachments,
            req.body.public, req.body.shared, req.body.archived, req.body.sticky, req.body.color,
            requireExpectedRevision(req.body.expectedRevision));
        res.status(201).json({ thing: result });
    } catch (error) {
        handleThingError(error);
    }
}

async function del(req, res) {
    try {
        await things.del(req.user.id, req.params.id, requireExpectedRevision(req.body.expectedRevision));
        res.status(200).json({});
    } catch (error) {
        handleThingError(error);
    }
}

async function restore(req, res) {
    try {
        var result = await things.restore(req.user.id, req.params.id,
            requireExpectedRevision(req.body.expectedRevision));
        res.status(200).json({ thing: result });
    } catch (error) {
        handleThingError(error);
    }
}

async function getTags(req, res) {
    res.status(200).json({ tags: await things.getTags(req.user.id) });
}

function registerRoutes(router, auth) {
    router.post('/api/things', auth, validate({ body: createBody }), asyncHandler(add));
    router.get('/api/things', auth, validate({ query: listQuery }), asyncHandler(getAll));
    router.get('/api/things/:id', auth, validate({ params: idParams }), asyncHandler(get));
    router.put('/api/things/:id', auth, validate({ params: idParams, body: updateBody }), asyncHandler(put));
    router.delete('/api/things/:id', auth, validate({ params: idParams, body: deleteBody }), asyncHandler(del));
    router.post('/api/things/:id/restore', auth, validate({ params: idParams, body: deleteBody }), asyncHandler(restore));
    router.get('/api/tags', auth, asyncHandler(getTags));
}

module.exports = {
    registerRoutes: registerRoutes,
    schemas: {
        create: createBody,
        update: updateBody,
        list: listQuery,
        id: idParams
    }
};
