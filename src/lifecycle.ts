import type { Server } from 'node:http';
import { MongoClient } from 'mongodb';
import type { Db } from 'mongodb';
import { databaseUrl } from './config.ts';

export interface DatabaseOptions {
    db?: Db;
    client?: MongoClient;
    databaseUrl?: string;
    maxPoolSize?: number;
    minPoolSize?: number;
    serverSelectionTimeoutMS?: number;
}

export class DatabaseManager {
    client: MongoClient | null = null;
    isManaged = false;

    async connect(options: DatabaseOptions = {}) {
        const borrowed = options.db?.client ?? options.client;
        if (options.client && borrowed !== options.client) throw new Error('Database belongs to a different client');
        const client = borrowed ?? await MongoClient.connect(options.databaseUrl || databaseUrl, {
            maxPoolSize: options.maxPoolSize ?? 50,
            minPoolSize: options.minPoolSize ?? 1,
            serverSelectionTimeoutMS: options.serverSelectionTimeoutMS ?? 3000
        });
        this.client = client;
        this.isManaged = !borrowed;
        return { client, db: options.db ?? client.db() };
    }

    async disconnect(force = false) {
        const owned = this.isManaged && this.client;
        this.client = null;
        this.isManaged = false;
        if (owned) await owned.close(force);
    }
}

interface ShutdownOptions {
    server?: Server;
    databaseManager?: Pick<DatabaseManager, 'disconnect'>;
    timeoutMs?: number;
}

async function closeHttp(server: Server, timeoutMs: number) {
    const timer = setTimeout(() => {
        console.warn('Graceful shutdown timed out after ' + timeoutMs + 'ms, forcing socket termination');
        server.closeAllConnections();
    }, timeoutMs);
    timer.unref();
    try {
        await new Promise<void>((resolve, reject) => {
            server.close(err => err ? reject(err) : resolve());
        });
    } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ERR_SERVER_NOT_RUNNING')) throw error;
    } finally {
        clearTimeout(timer);
    }
}

export class ShutdownManager {
    private readonly options: ShutdownOptions;
    private shutdownPromise?: Promise<void>;
    private handlers = new Map<NodeJS.Signals, () => void>();

    constructor(options: ShutdownOptions) {
        this.options = options;
    }

    get isShuttingDown() {
        return Boolean(this.shutdownPromise);
    }

    attachSignals(onComplete?: (error?: unknown) => void) {
        for (const signal of ['SIGTERM', 'SIGINT'] as const) {
            const handler = () => {
                this.shutdown().then(
                    () => onComplete ? onComplete() : process.exit(0),
                    error => {
                        if (onComplete) return onComplete(error);
                        console.error(error);
                        process.exit(1);
                    }
                );
            };
            this.handlers.set(signal, handler);
            process.on(signal, handler);
        }
    }

    shutdown() {
        return this.shutdownPromise ??= this.close();
    }

    private async close() {
        const { server, databaseManager } = this.options;
        const timeout = this.options.timeoutMs ?? (Number.parseInt(process.env.SHUTDOWN_TIMEOUT_MS || '', 10) || 15000);
        try {
            if (server) await closeHttp(server, timeout);
        } finally {
            try {
                await databaseManager?.disconnect();
            } finally {
                for (const [signal, handler] of this.handlers) process.off(signal, handler);
                this.handlers.clear();
            }
        }
    }
}
