#!/usr/bin/env node

import { createServer } from 'node:http';
import { once } from 'node:events';
import { MongoStore } from 'connect-mongo';
import { createRepos } from './src/database/index.ts';
import { createApp } from './src/http/app.ts';
import type { AppOptions } from './src/http/app.ts';
import { resolveSessionSecret, sessionStore } from './src/http/session.ts';
import { DatabaseManager, ShutdownManager } from './src/lifecycle.ts';
import type { DatabaseOptions } from './src/lifecycle.ts';

export { createApp };

type ServerOptions = DatabaseOptions & Omit<AppOptions, 'db' | 'repos' | 'shutdownManager'> & {
    port?: number;
    bindAddress?: string;
    shutdownTimeoutMs?: number;
    autoAttachSignals?: boolean;
};

export async function startServer(options: ServerOptions = {}) {
    const session = resolveSessionSecret(options);
    const databaseManager = new DatabaseManager();
    const server = createServer();
    const shutdownManager = new ShutdownManager({ server, databaseManager, timeoutMs: options.shutdownTimeoutMs });
    try {
        const { client, db } = await databaseManager.connect(options);
        const repos = createRepos(db);
        const store = sessionStore({ ...options, db });
        await Promise.all([
            repos.things.ensureIndexes(),
            repos.settings.ensureIndexes(),
            repos.users.ensureIndexes(),
            store instanceof MongoStore ? store.collectionP : undefined
        ]);

        const app = createApp({ ...options, ...session, sessionStore: store, db, repos, shutdownManager });
        const port = options.port ?? Number(process.env.VITE_DEV_PORT || process.env.PORT || 3000);
        const host = options.bindAddress || process.env.BIND_ADDRESS || '0.0.0.0';
        server.on('request', app);
        server.listen(port, host);
        await once(server, 'listening');
        const address = server.address();
        if (address && typeof address !== 'string') console.log('App listening at http://%s:%s', address.address, address.port);
        if (options.autoAttachSignals !== false) shutdownManager.attachSignals();

        return {
            app, server, client, db, databaseManager, shutdownManager,
            close: () => shutdownManager.shutdown()
        };
    } catch (error) {
        try {
            await shutdownManager.shutdown();
        } catch (cleanupError) {
            console.error('Cleanup after failed startup also failed:', cleanupError);
        }
        throw error;
    }
}

if (import.meta.main) {
    startServer().catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
