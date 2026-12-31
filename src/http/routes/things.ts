import type { Request, RequestHandler, Router } from 'express';
import { NOTE_COLORS } from '../../../shared/note-colors.ts';
import { encodeCursor, isValidCursor } from '../../database/things.ts';
import type { Things } from '../../database/things.ts';
import { buildQuery } from '../../services/search-service.ts';
import { add, get, getAll, put, withRichContent } from '../../services/thing-service.ts';
import asyncHandler from '../middleware/async-handler.ts';
import { objectId, pagination, queryBoolean, safePathSegment, validate, z } from '../middleware/validate.ts';
import { HttpError } from '../responses.ts';

const attachment = z.object({
    identifier: safePathSegment,
    fileName: z.string().min(1).max(255).optional(),
    type: z.string().min(1).max(64).optional()
}).passthrough();

const createBody = z.object({
    content: z.string({ error: 'content must be a string' })
        .min(1, 'content must be a string')
        .max(500000, 'content exceeds maximum length'),
    attachments: z.array(attachment, { error: 'attachments must be an array' }).default([]),
    color: z.enum(NOTE_COLORS).optional().default('default')
});

const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const updateBody = createBody.extend({
    public: z.boolean({ error: 'public must be a boolean' }).default(false),
    shared: z.boolean({ error: 'shared must be a boolean' }).default(false),
    archived: z.boolean({ error: 'archived must be a boolean' }).default(false),
    sticky: z.boolean({ error: 'sticky must be a boolean' }).default(false),
    color: z.enum(NOTE_COLORS).optional(),
    expectedRevision: revision.optional()
});

const deleteBody = z.object({ expectedRevision: revision.optional() });

const listCursor = z.string().refine(isValidCursor, 'invalid cursor');

const listQuery = z.object({
    filter: z.string().max(1000).optional(),
    mode: z.enum(['regex', 'text']).optional().default('regex'),
    sticky: queryBoolean.optional().default(false),
    archived: queryBoolean.optional().default(false),
    deleted: queryBoolean.optional().default(false),
    skip: pagination.skip,
    limit: pagination.limit,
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

const idParams = z.object({ id: objectId });

function requireExpectedRevision(value: number | undefined) {
    if (value === undefined) throw new HttpError(428, 'expectedRevision is required', 'precondition_required');
    return value;
}

function handleThingError(error: unknown): never {
    if (error instanceof Error) {
        if ('code' in error && (error.code === 'revision_conflict' || error.code === 'revision_overflow')) {
            throw new HttpError(409, error, error.code);
        }
        if (error.message === 'not found') throw new HttpError(404, error);
    }
    throw error;
}

export const schemas = { create: createBody, update: updateBody, list: listQuery, id: idParams };

export function registerRoutes(router: Router, auth: RequestHandler, things: Things) {
    router.post('/api/things', auth, validate({ body: createBody }), asyncHandler(async (req, res) => {
        const body: z.infer<typeof createBody> = req.body;
        const result = await add(things, req.user.id, body);
        res.status(201).json({ thing: withRichContent(result) });
    }));

    router.get('/api/things', auth, validate({ query: listQuery }), asyncHandler(async (req: Request & { query: z.infer<typeof listQuery> }, res) => {
        const { mode, skip, limit, cursor } = req.query;
        const rows = await getAll(things, req.user.id, buildQuery(req.query), skip, mode === 'text' ? limit : limit + 1, cursor);
        const hasMore = rows.length > limit;
        res.status(200).json({ things: hasMore ? rows.slice(0, limit) : rows, nextCursor: hasMore ? encodeCursor(rows[limit - 1]) : null });
    }));

    router.get('/api/things/:id', auth, validate({ params: idParams }), asyncHandler(async (req, res) => {
        const thing = await get(things, req.user.id, req.params.id).catch(handleThingError);
        res.status(200).json({ thing });
    }));

    router.put('/api/things/:id', auth, validate({ params: idParams, body: updateBody }), asyncHandler(async (req, res) => {
        const body: z.infer<typeof updateBody> = req.body;
        const result = await put(things, req.user.id, req.params.id, {
            ...body, expectedRevision: requireExpectedRevision(body.expectedRevision)
        }).catch(handleThingError);
        res.status(201).json({ thing: withRichContent(result) });
    }));

    router.delete('/api/things/:id', auth, validate({ params: idParams, body: deleteBody }), asyncHandler(async (req, res) => {
        await things.del(req.user.id, req.params.id, requireExpectedRevision(req.body.expectedRevision)).catch(handleThingError);
        res.status(200).json({});
    }));

    router.post('/api/things/:id/restore', auth, validate({ params: idParams, body: deleteBody }), asyncHandler(async (req, res) => {
        const result = await things.restore(req.user.id, req.params.id, requireExpectedRevision(req.body.expectedRevision)).catch(handleThingError);
        res.status(200).json({ thing: withRichContent(result) });
    }));

    router.get('/api/tags', auth, asyncHandler(async (req, res) => {
        res.status(200).json({ tags: await things.getTagUsage(req.user.id) });
    }));
}
