import type { RequestHandler } from 'express';
import { z } from 'zod';
import isSafePathSegment from '../../path-segment.ts';
import { HttpError } from '../responses.ts';

export { z };

export function validate(schemas: Partial<Record<'body' | 'query' | 'params', z.ZodType>>): RequestHandler {
    return (req, res, next) => {
        for (const [location, schema] of Object.entries(schemas)) {
            const value = req[location as keyof typeof schemas];
            const result = schema.safeParse(value || {});
            if (!result.success) {
                return next(new HttpError(400, result.error.issues[0].message, 'invalid_request'));
            }
            Object.assign(req, { [location]: result.data });
        }
        next();
    };
}

export const objectId = z.string().regex(/^[0-9a-f]{24}$/i, 'invalid id');
export const safePathSegment = z.string().min(1).refine(isSafePathSegment, 'invalid path segment');

export const queryBoolean = z.preprocess(value => {
    if (value === true || value === 'true' || value === '1') return true;
    if (value === false || value === 'false' || value === '0') return false;
    return value;
}, z.boolean());

export const pagination = {
    skip: z.coerce.number().int().min(0).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(10)
};
