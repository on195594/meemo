#!/usr/bin/env node

import { attachmentDir } from '../src/config.ts';
import { createThings } from '../src/database/things.ts';
import { defaultLogger as logger } from '../src/http/middleware/logger.ts';
import { DatabaseManager } from '../src/lifecycle.ts';
import { garbageCollect } from '../src/services/attachment-service.ts';
import { createStorage } from '../src/storage/local-storage.ts';

export function parseArgs(argv: string[]) {
    const unknown = argv.find(argument => argument !== '--dry-run' && argument !== '--apply');
    if (unknown !== undefined) throw new Error('Unknown argument: ' + unknown);
    if (argv.includes('--dry-run') && argv.includes('--apply')) throw new Error('Choose either --dry-run or --apply');
    return { mode: argv.includes('--apply') ? 'apply' : 'dry-run' };
}

export async function run(argv: string[] = []) {
    const options = parseArgs(argv);
    const manager = new DatabaseManager();
    const { db } = await manager.connect();
    try {
        return await garbageCollect(createThings(db), createStorage(attachmentDir), { apply: options.mode === 'apply' });
    } finally {
        await manager.disconnect();
    }
}

if (import.meta.main) {
    try {
        const result = await run(process.argv.slice(2));
        logger.write({ ...result, level: 'info', event: 'attachment_gc_completed', storageBackend: 'local' });
    } catch (error) {
        logger.write({
            level: 'error', event: 'attachment_gc_failed', storageBackend: 'local',
            mode: process.argv.includes('--apply') ? 'apply' : 'dry-run',
            error: { code: error instanceof Error && 'code' in error && error.code || 'attachment_gc_error' }
        });
        process.exitCode = 1;
    }
}
