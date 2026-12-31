import type { Storage } from '../storage/local-storage.ts';

export function processStats() {
    const memory = process.memoryUsage();
    return {
        uptimeSeconds: process.uptime(),
        memory: {
            rssBytes: memory.rss,
            heapUsedBytes: memory.heapUsed,
            heapTotalBytes: memory.heapTotal,
            externalBytes: memory.external
        }
    };
}

export async function ready(ping: () => Promise<unknown>, storage: Pick<Storage, 'checkAccess'>) {
    try {
        await ping();
    } catch (cause) {
        throw new Error('Database ping failed', { cause });
    }
    try {
        await storage.checkAccess();
    } catch (cause) {
        throw new Error('Attachment directory not accessible', { cause });
    }
    return processStats();
}
