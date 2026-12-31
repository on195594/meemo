import type { Router } from 'express';
import type { Storage } from '../../storage/local-storage.ts';
import * as health from '../../services/health-service.ts';
import asyncHandler from '../middleware/async-handler.ts';
import { HttpError } from '../responses.ts';

export function registerRoutes(router: Router, ping: () => Promise<unknown>, storage: Storage) {
    router.get('/api/health/live', (req, res) => {
        res.status(200).json({ status: 'ok', ...health.processStats() });
    });
    router.get('/api/health/ready', asyncHandler(async (req, res) => {
        try {
            const stats = await health.ready(ping, storage);
            res.status(200).json({ status: 'ready', ...stats });
        } catch (error) {
            if (error instanceof Error) throw new HttpError(503, error);
            throw error;
        }
    }));
}
