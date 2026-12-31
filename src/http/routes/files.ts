import type { RequestHandler, Router } from 'express';
import type { Things } from '../../database/things.ts';
import { TYPE_IMAGE } from '../../note-content.ts';
import { authorize, save } from '../../services/attachment-service.ts';
import type { Storage } from '../../storage/local-storage.ts';
import type { Users } from '../../users.ts';
import asyncHandler from '../middleware/async-handler.ts';
import { safePathSegment, validate, z } from '../middleware/validate.ts';
import { HttpError } from '../responses.ts';
import { uploadedFile } from '../uploads.ts';

const fileParams = z.object({
    userId: safePathSegment,
    thingId: z.string().min(1),
    identifier: safePathSegment
});

export function registerRoutes(router: Router, auth: RequestHandler, upload: RequestHandler, things: Things, users: Users, storage: Storage) {
    router.post('/api/files', auth, upload, asyncHandler(async (req, res) => {
        res.status(201).json(await save(storage, req.user.id, uploadedFile(req)));
    }));

    router.get('/api/files/:userId/:thingId/:identifier', validate({ params: fileParams }), asyncHandler(async (req, res, next) => {
        const { userId, thingId, identifier } = req.params;
        let result;
        try {
            result = await authorize(things, users, userId, thingId, identifier, req.session);
        } catch (error) {
            if (error instanceof Error && 'code' in error) {
                if (error.code === 'not_found') throw new HttpError(404, error);
                if (error.code === 'forbidden') throw new HttpError(403, error);
            }
            throw error;
        }

        res.setHeader('X-Content-Type-Options', 'nosniff');
        // Revalidate owner-only files against the session, including after logout or revocation.
        if (!result.visible) res.setHeader('Cache-Control', 'private, no-cache');
        if (result.attachment.type !== TYPE_IMAGE) {
            res.setHeader('Content-Disposition', 'attachment; filename="' + encodeURIComponent(result.attachment.fileName || 'attachment') + '"');
        }
        res.sendFile(identifier, { root: storage.userDirectory(result.targetUserId) }, error => {
            if (error && !res.headersSent) next(new HttpError(404, 'file not found'));
        });
    }));
}
