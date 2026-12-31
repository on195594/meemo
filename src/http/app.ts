import express from 'express';
import cors from 'cors';
import path from 'node:path';
import type { Db } from 'mongodb';
import { attachmentDir } from '../config.ts';
import { createRepos } from '../database/index.ts';
import type { Repos } from '../database/index.ts';
import { createStorage } from '../storage/local-storage.ts';
import type { Storage } from '../storage/local-storage.ts';
import { createMcp } from './mcp.ts';
import type { McpOptions } from './mcp.ts';
import { defaultLogger } from './middleware/logger.ts';
import type { Logger } from './middleware/logger.ts';
import { HttpError, errorHandler } from './responses.ts';
import createRouter from './router.ts';
import createSession from './session.ts';
import type { SessionOptions } from './session.ts';

const publicDir = path.resolve(import.meta.dirname, '../../public');

export interface AppOptions extends SessionOptions {
    db: Db;
    repos?: Repos;
    storage?: Storage;
    attachmentDir?: string;
    shutdownManager?: { readonly isShuttingDown: boolean };
    logger?: Logger;
    mcp?: McpOptions;
}

export function createApp(options: AppOptions) {
    const app = express();
    const repos = options.repos ?? createRepos(options.db);
    const storage = options.storage ?? createStorage(options.attachmentDir ?? attachmentDir);
    const structuredLogger = options.logger ?? defaultLogger;

    const trustProxyEnv = process.env.TRUST_PROXY;
    if (trustProxyEnv === 'true' || trustProxyEnv === '1') {
        app.set('trust proxy', true);
    } else if (trustProxyEnv === 'false' || trustProxyEnv === '0') {
        app.set('trust proxy', false);
    } else if (trustProxyEnv) {
        app.set('trust proxy', trustProxyEnv);
    } else {
        app.set('trust proxy', ['loopback', 'uniquelocal']);
    }

    // Log MCP/OAuth routes before protocol handling without logging static assets.
    app.use(['/mcp', '/oauth', '/.well-known', '/api/mcp'], structuredLogger.middleware);
    const mcp = createMcp(options, structuredLogger, repos);
    app.use(mcp.protocol);

    app.use('/assistant', function (req, res, next) {
        res.set('Referrer-Policy', 'no-referrer').set('Cache-Control', 'no-store');
        next();
    });

    app.use(express.static(publicDir, {
        etag: true,
        lastModified: true,
        setHeaders: function (res, filePath) {
            const rel = path.relative(publicDir, filePath);
            if (filePath.endsWith('.html') || rel === 'sw.js') {
                res.setHeader('Cache-Control', 'no-cache');
            } else if (rel.startsWith('assets' + path.sep)) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else {
                res.setHeader('Cache-Control', 'public, max-age=86400');
            }
        }
    }));

    // Static assets are served before general request logging so only dynamic routes are logged.
    app.use(structuredLogger.middleware);

    if (process.env.CORS_ORIGIN) {
        const allowedOrigins = process.env.CORS_ORIGIN.split(',').map(function (origin) { return origin.trim(); });
        app.use(cors({ origin: allowedOrigins, credentials: true }));
    }

    app.use('/api/mcp', express.json({ strict: true, limit: '2kb' }));
    app.use('/api/settings', express.json({ strict: true, limit: '5mb' }));
    app.use(express.json({ strict: true, limit: '1mb' }));

    app.use('/api/health/ready', function (req, res, next) {
        if (options.shutdownManager && options.shutdownManager.isShuttingDown) {
            return next(new HttpError(503, 'Service is shutting down'));
        }
        next();
    });

    app.use(createSession(options));
    app.use(mcp.browser);
    app.use(createRouter(repos, storage, publicDir));
    app.use(errorHandler(structuredLogger));

    return app;
}

export default createApp;
