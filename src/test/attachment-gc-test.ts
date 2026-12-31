import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import type { MongoClient } from 'mongodb';
import { parseArgs } from '../../scripts/gc-attachments.ts';
import { createThings } from '../database/things.ts';
import type { Things } from '../database/things.ts';
import { garbageCollect } from '../services/attachment-service.ts';
import { createStorage } from '../storage/local-storage.ts';
import type { Storage } from '../storage/local-storage.ts';
import { clearDatabase, connectTestDb, insertThing } from './helpers.ts';

function writeFile(root: string, userRoot: string, identifier: string, modifiedAt: number) {
    const directory = path.join(root, userRoot);
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, identifier);
    fs.writeFileSync(file, identifier);
    fs.utimesSync(file, modifiedAt / 1000, modifiedAt / 1000);
    return file;
}

function observeReferences(things: Things) {
    const stats = { scans: 0, closed: 0, probes: [] as string[] };
    const cursor = things.attachmentReferences();
    const toArray = mock.method(cursor, 'toArray');
    cursor.on('close', () => stats.closed++);
    const observed: Things = {
        ...things,
        attachmentReferences() {
            stats.scans++;
            return cursor;
        },
        hasReference(identifier) {
            stats.probes.push(identifier);
            return things.hasReference(identifier);
        }
    };
    return { observed, stats, toArray };
}

describe('Attachment orphan GC (RF-711)', function () {
    let client: MongoClient;
    let things: Things;
    let storage: Storage;
    let tempDir: string;
    const now = Date.UTC(2026, 0, 2);
    const old = now - (25 * 60 * 60 * 1000);
    const recent = now - (23 * 60 * 60 * 1000);

    before(async () => {
        await clearDatabase();
        client = await connectTestDb();
        things = createThings(client.db());
    });

    after(async () => {
        await client?.close();
    });

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-attachment-gc-'));
        storage = createStorage(tempDir);
    });

    afterEach(async () => {
        fs.rmSync(tempDir, { recursive: true, force: true });
        await client.db().collection('things').deleteMany({});
    });

    function reference(identifier: string) {
        return insertThing(things, 'alice-id', 'attachment', [], [{ identifier }], [], old, old);
    }

    it('detects per-user orphans, honors grace, and deletes only eligible orphans', async () => {
        await reference('current-reference.bin');
        await reference('second-reference.bin');
        const currentReference = writeFile(tempDir, 'alice-id', 'current-reference.bin', old);
        const currentOrphan = writeFile(tempDir, 'alice-id', 'current-orphan.bin', old);
        const recentOrphan = writeFile(tempDir, 'alice-id', 'recent-orphan.bin', recent);
        const secondReference = writeFile(tempDir, 'alice', 'second-reference.bin', old);
        const otherOrphan = writeFile(tempDir, 'alice', 'other-orphan.bin', old);
        const otherUserSameName = writeFile(tempDir, 'bob', 'current-reference.bin', old);

        const dryRun = await garbageCollect(things, storage, { now });
        assert.equal(dryRun.mode, 'dry-run');
        assert.equal(dryRun.filesScanned, 6);
        assert.equal(dryRun.orphansFound, 3);
        assert.equal(dryRun.eligibleForDeletion, 2);
        assert.equal(dryRun.deleted, 0);
        assert(fs.existsSync(currentOrphan));

        const applied = await garbageCollect(things, storage, { apply: true, now });
        assert.equal(applied.mode, 'apply');
        assert.equal(applied.deleted, 2);
        assert(fs.existsSync(currentReference));
        assert(fs.existsSync(secondReference));
        assert(fs.existsSync(recentOrphan));
        assert(!fs.existsSync(currentOrphan));
        assert(!fs.existsSync(otherOrphan));
        assert(fs.existsSync(otherUserSameName));
    });

    it('streams the initial reference scan and only probes candidate keys before removal', async () => {
        await reference('live.bin');
        const { observed, stats, toArray } = observeReferences(things);
        const live = writeFile(tempDir, 'alice-id', 'live.bin', old);
        writeFile(tempDir, 'alice-id', 'orphan-1.bin', old);
        writeFile(tempDir, 'alice-id', 'orphan-2.bin', old);

        const result = await garbageCollect(observed, storage, { apply: true, now });

        assert.equal(result.deleted, 2);
        assert.equal(toArray.mock.callCount(), 0);
        assert.equal(stats.scans, 1);
        assert.equal(stats.closed, 1);
        assert.deepEqual(stats.probes, ['orphan-1.bin', 'orphan-2.bin']);
        assert(fs.existsSync(live));
    });

    it('fails closed when a deletion-time reference lookup fails', async () => {
        const orphan = writeFile(tempDir, 'alice-id', 'orphan.bin', old);
        const failing = { ...things, async hasReference() { throw new Error('reference lookup failed'); } };
        await assert.rejects(garbageCollect(failing, storage, { apply: true, now }), { message: 'reference lookup failed' });
        assert(fs.existsSync(orphan));
    });

    it('closes the reference cursor and deletes nothing if streamed data is unsafe', async () => {
        await reference('safe.bin');
        await reference('bad\0key');
        const { observed, stats } = observeReferences(things);
        const orphan = writeFile(tempDir, 'alice-id', 'orphan.bin', old);
        await assert.rejects(garbageCollect(observed, storage, { apply: true, now }), /Unsafe attachment identifier/);
        assert.equal(stats.closed, 1);
        assert.equal(stats.probes.length, 0);
        assert(fs.existsSync(orphan));
    });

    it('revalidates references immediately before deleting an eligible orphan', async () => {
        const referenced = writeFile(tempDir, 'alice-id', 'concurrent-reference.bin', old);
        const concurrent = {
            ...storage,
            async listAttachments() {
                const files = await storage.listAttachments();
                await reference('concurrent-reference.bin');
                return files;
            }
        };
        const result = await garbageCollect(things, concurrent, { apply: true, now });
        assert.equal(result.eligibleForDeletion, 1);
        assert.equal(result.deleted, 0);
        assert(fs.existsSync(referenced));
    });

    it('fails closed on database scan errors without deleting files', async () => {
        await reference('live.bin');
        const orphan = writeFile(tempDir, 'alice', 'orphan.bin', old);
        const cursor = things.attachmentReferences();
        cursor.map(() => { throw new Error('database scan failed'); });
        const failing = { ...things, attachmentReferences: () => cursor };
        await assert.rejects(garbageCollect(failing, storage, { apply: true, now }), /database scan failed/);
        assert(fs.existsSync(orphan));
    });

    it('isolates identical storage keys across database and directory pairs when applying GC', async () => {
        const db = client.db(client.db().databaseName + '_gc');
        const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-attachment-gc-'));
        try {
            const otherThings = createThings(db);
            const otherStorage = createStorage(otherDir);
            await reference('same.bin');
            const live = writeFile(tempDir, 'alice-id', 'same.bin', old);
            const orphan = writeFile(otherDir, 'alice-id', 'same.bin', old);
            assert.equal((await garbageCollect(things, storage, { apply: true, now })).deleted, 0);
            assert(fs.existsSync(orphan));
            assert.equal((await garbageCollect(otherThings, otherStorage, { apply: true, now })).deleted, 1);
            assert(!fs.existsSync(orphan));
            assert(fs.existsSync(live));
        } finally {
            fs.rmSync(otherDir, { recursive: true, force: true });
            await db.dropDatabase();
        }
    });

    it('defaults the CLI to dry-run and rejects conflicting modes', () => {
        assert.equal(parseArgs([]).mode, 'dry-run');
        assert.throws(() => parseArgs(['--dry-run', '--apply']));
    });
});
