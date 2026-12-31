import { Router } from 'express';
import path from 'node:path';
import type { Repos } from '../database/index.ts';
import type { Storage } from '../storage/local-storage.ts';
import auth from './middleware/auth.ts';
import { HttpError } from './responses.ts';
import { registerRoutes as registerAuth } from './routes/auth.ts';
import { registerRoutes as registerFiles } from './routes/files.ts';
import { registerRoutes as registerHealth } from './routes/health.ts';
import { registerRoutes as registerPublic } from './routes/public.ts';
import { registerRoutes as registerSettings } from './routes/settings.ts';
import { registerRoutes as registerThings } from './routes/things.ts';
import { registerRoutes as registerTransfer } from './routes/transfer.ts';
import { createUploads } from './uploads.ts';

export default function createRouter(repos: Repos, storage: Storage, publicDir: string) {
    const router = Router();
    const uploads = createUploads();

    registerAuth(router, auth, repos.users);
    registerThings(router, auth, repos.things);
    registerFiles(router, auth, uploads.attachmentUpload, repos.things, repos.users, storage);
    registerSettings(router, auth, repos.settings);
    registerTransfer(router, auth, uploads.importUpload, repos.things, storage);
    registerPublic(router, repos);
    registerHealth(router, repos.ping, storage);

    router.all('/api/*', (req, res, next) => next(new HttpError(404, 'not found')));
    router.get('*', (req, res) => {
        if (path.extname(req.path)) return res.status(404).send('Not Found');
        res.sendFile(path.join(publicDir, 'index.html'), err => {
            if (err) res.status(404).send('Not Found');
        });
    });
    return router;
}
