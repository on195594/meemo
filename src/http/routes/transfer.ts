import { EXPORT_FILENAME } from '../../../shared/brand.ts';
import type { RequestHandler, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Things } from '../../database/things.ts';
import { ArchiveError, createExport, importUploadedArchive } from '../../services/import-export-service.ts';
import type { Storage } from '../../storage/local-storage.ts';
import asyncHandler from '../middleware/async-handler.ts';
import { HttpError } from '../responses.ts';
import { uploadedFile } from '../uploads.ts';

export function registerRoutes(router: Router, auth: RequestHandler, upload: RequestHandler, things: Things, storage: Storage) {
    const transferRateLimit = rateLimit({
        windowMs: 60000,
        limit: () => parseInt(process.env.TRANSFER_RATE_LIMIT_MAX || '', 10) || 60,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (req, res, next) => next(new HttpError(429, 'Too many requests. Please try again later.'))
    });

    router.get('/api/export', auth, transferRateLimit, asyncHandler(async (req, res) => {
        const stream = await createExport(things, storage, req.user.id);
        res.attachment(EXPORT_FILENAME);
        stream.pipe(res);
    }));
    router.post('/api/import', auth, transferRateLimit, upload, asyncHandler(async (req, res) => {
        const file = uploadedFile(req);
        try {
            res.status(200).json(await importUploadedArchive(things, storage, req.user.id, file.path));
        } catch (error) {
            if (error instanceof ArchiveError) throw new HttpError(400, error);
            throw error;
        }
    }));
}
