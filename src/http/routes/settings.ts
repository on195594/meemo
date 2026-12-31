import type { RequestHandler, Router } from 'express';
import type { Repos } from '../../database/index.ts';
import asyncHandler from '../middleware/async-handler.ts';
import { validate, z } from '../middleware/validate.ts';

const settingsBody = z.object({
    settings: z.record(z.string(), z.unknown(), { error: 'settings must be an object' })
});

export function registerRoutes(router: Router, auth: RequestHandler, settings: Repos['settings']) {
    router.post('/api/settings', auth, validate({ body: settingsBody }), asyncHandler(async (req, res) => {
        await settings.put(req.user.id, req.body.settings);
        res.status(202).json({});
    }));
    router.get('/api/settings', auth, asyncHandler(async (req, res) => {
        res.status(200).json({ settings: await settings.get(req.user.id) });
    }));
}
