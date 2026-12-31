import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { ObjectId } from 'mongodb';
import type { MongoClient } from 'mongodb';
import request from 'supertest';
import tarStream from 'tar-stream';
import { createThings, encodeCursor } from '../database/things.ts';
import type { Things } from '../database/things.ts';
import { createApp } from '../http/app.ts';
import { createExport, importArchive, importUploadedArchive } from '../services/import-export-service.ts';
import { put } from '../services/thing-service.ts';
import { createStorage } from '../storage/local-storage.ts';
import type { Storage } from '../storage/local-storage.ts';
import { createUsers } from '../users.ts';
import { clearDatabase, connectTestDb, insertThing, invalidAttachments } from './helpers.ts';

type Entry = { header: tarStream.Headers; content: string };

function makeTarBuffer(entries: Entry[]) {
    const pack = tarStream.pack();
    for (const entry of entries) pack.entry(entry.header, entry.content);
    pack.finalize();
    return buffer(pack);
}

function thingsJson(things: unknown[]): Entry {
    return { header: { name: 'things.json' }, content: JSON.stringify({ things }) };
}

function attachmentEntry(identifier: string, content: string): Entry {
    return { header: { name: 'attachments/' + identifier }, content };
}

describe('Import Safety and Consistency', function () {
    let client: MongoClient;
    let things: Things;
    let storage: Storage;
    let testAttachmentDir: string;
    let authAgent: ReturnType<typeof request.agent>;
    let testUserId: string;

    before(async function () {
        this.timeout(10000);
        await clearDatabase();
        client = await connectTestDb();
        const db = client.db();
        things = createThings(db);
        testAttachmentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-import-storage-'));
        storage = createStorage(testAttachmentDir);
        const app = createApp({ db, storage, sessionMemory: true, sessionSecret: 'test' });
        const users = createUsers(db);
        await users.create('importer', 'importer@example.com', 'Importer', 'Password123!');
        testUserId = (await users.resolveUser('importer')).id;
        authAgent = request.agent(app);
        await authAgent.post('/api/login').send({ username: 'importer', password: 'Password123!' }).expect(200);
    });

    after(async () => {
        try {
            if (testAttachmentDir) fs.rmSync(testAttachmentDir, { recursive: true, force: true });
            await clearDatabase();
        } finally {
            await client?.close();
        }
    });

    function count(ownerId = testUserId) {
        return client.db().collection('things').countDocuments({ ownerId });
    }

    async function importEntries(userId: string, entries: Entry[], repository = things, target = storage) {
        const archivePath = path.join(testAttachmentDir, randomUUID() + '.tar');
        fs.writeFileSync(archivePath, await makeTarBuffer(entries));
        try {
            return await importArchive(repository, target, userId, archivePath);
        } finally {
            fs.rmSync(archivePath, { force: true });
        }
    }

    describe('Archive security and entry enforcement', function () {
        async function rejectUpload(entries: Entry[], reason: RegExp) {
            const archive = await makeTarBuffer(entries);
            const res = await authAgent.post('/api/import').attach('file', archive, 'import.tar').expect(400);
            assert.match(res.body.message, reason);
        }

        it('rejects archive with path traversal entry', async () => {
            await rejectUpload([{ header: { name: '../evil.txt' }, content: 'evil content' }, thingsJson([])], /Path traversal/);
        });

        it('rejects archive with nested path traversal in attachments', async () => {
            await rejectUpload([attachmentEntry('../../evil.txt', 'evil content'), thingsJson([])], /Path traversal/);
        });

        it('rejects archive with symlink entry', async () => {
            await rejectUpload([
                { header: { name: 'attachments/link', type: 'symlink', linkname: '/etc/passwd' }, content: '' },
                thingsJson([])
            ], /Dangerous or unsupported entry type/);
        });

        it('rejects archive missing things.json', async () => {
            await rejectUpload([attachmentEntry('hello.txt', 'hello')], /missing things.json/);
        });

        it('rejects archive with corrupted things.json', async () => {
            await rejectUpload([{ header: { name: 'things.json' }, content: '{ invalid json' }], /not valid JSON/);
        });

        it('rejects malformed archives before writing even the valid rows', async () => {
            for (const data of [null, 'string', [], {}, { things: 'not-array' }]) {
                await rejectUpload([{ header: { name: 'things.json' }, content: JSON.stringify(data) }], /Schema validation failed/);
            }
            const valid = { content: 'valid', color: 'mint' };
            for (const invalid of [
                'string-thing', {}, { content: 123 }, { content: 'note', color: 'red' },
                ...invalidAttachments.map(attachments => ({ content: 'note', attachments }))
            ]) {
                await rejectUpload([thingsJson([valid, invalid])], /Schema validation failed/);
            }
            assert.equal(await count(), 0);
        });

        it('rejects attachment manifest mismatches before database writes', async () => {
            const cases = [
                {
                    message: /missing referenced attachment/,
                    entries: [thingsJson([{ content: 'missing', attachments: [{ identifier: 'missing.txt' }] }])]
                },
                {
                    message: /unreferenced attachment/,
                    entries: [attachmentEntry('orphan.txt', 'orphan'), thingsJson([])]
                },
                {
                    message: /nested or unsupported attachment entry/,
                    entries: [attachmentEntry('nested/file.txt', 'nested'), thingsJson([])]
                },
                {
                    message: /duplicate mapped attachment identifier/,
                    entries: [
                        attachmentEntry('duplicate.txt', 'first'), attachmentEntry('duplicate.txt', 'second'),
                        thingsJson([{ content: 'duplicate', attachments: [{ identifier: 'duplicate.txt' }] }])
                    ]
                }
            ];
            for (const testCase of cases) await assert.rejects(importEntries(testUserId, testCase.entries), testCase.message);
            assert.equal(await count(), 0);
        });
    });

    describe('Atomic rollback and successful import', function () {
        afterEach(async () => {
            await client.db().collection('things').deleteMany({});
        });

        it('accepts empty archives, minimal notes and nullable attachment metadata', async () => {
            assert.equal((await importEntries(testUserId, [thingsJson([])])).imported, 0);
            const identifier = '报告.pdf';
            const result = await importEntries(testUserId, [
                thingsJson([{ content: 'minimal' }, { content: 'with file', attachments: [{ identifier, fileName: null, type: null }] }]),
                attachmentEntry(identifier, 'document')
            ]);
            assert.equal(result.imported, 2);
            assert.equal(fs.readFileSync(path.join(storage.userDirectory(testUserId), identifier), 'utf8'), 'document');
        });

        it('round-trips one shared attachment without exporting orphan storage files', async () => {
            const targetUserId = 'roundtrip-target';
            const sharedFile = 'shared-roundtrip.txt';
            const orphanFile = 'orphan-roundtrip.txt';
            const sourceFolder = await storage.ensureUserDirectory(testUserId);
            const targetFolder = path.join(testAttachmentDir, targetUserId);
            const archivePath = path.join(testAttachmentDir, 'roundtrip.tar');
            const attachment = [{ identifier: sharedFile, fileName: sharedFile, type: 'text/plain' }];
            fs.writeFileSync(path.join(sourceFolder, sharedFile), 'shared content');
            fs.writeFileSync(path.join(sourceFolder, orphanFile), 'must not be exported');
            await insertThing(things, testUserId, 'shared one', [], attachment, [], 1, 1);
            await insertThing(things, testUserId, 'shared two', [], attachment, [], 2, 2);

            const stream = await createExport(things, storage, testUserId);
            fs.writeFileSync(archivePath, await buffer(stream));
            const result = await importArchive(things, storage, targetUserId, archivePath);
            assert.equal(result.imported, 2);
            assert.equal(fs.readFileSync(path.join(targetFolder, sharedFile), 'utf8'), 'shared content');
            assert(!fs.existsSync(path.join(targetFolder, orphanFile)));
            const imported = await things.getAll(targetUserId, { scope: 'active' }, 0, 10);
            assert.equal(imported.length, 2);
            assert(imported.every(row => row.attachments[0].identifier === sharedFile));
        });

        it('fails before returning an export stream when referenced attachment is missing', async () => {
            const missingFile = 'missing-export.txt';
            await insertThing(things, testUserId, 'stale attachment metadata', [], [{ identifier: missingFile }], [], 1, 1);
            await assert.rejects(createExport(things, storage, testUserId), { message: 'Cannot export missing attachment: ' + missingFile });
        });

        it('returns success with a warning when temporary extraction cleanup fails after commit', async () => {
            const cleanupError = new Error('forced temporary cleanup failure after commit');
            let tempTarget: string | undefined;
            const failing: Storage = {
                ...storage,
                async removeDirectory(target) {
                    tempTarget = target;
                    throw cleanupError;
                }
            };
            try {
                const result = await importEntries(testUserId, [thingsJson([{ content: 'committed temp cleanup' }])], things, failing);
                assert.equal(result.imported, 1);
                assert.equal(result.cleanupWarnings?.length, 1);
                assert.equal(result.cleanupWarnings[0].operation, 'remove temporary extraction directory');
                assert.equal(result.cleanupWarnings[0].message, cleanupError.message);
                assert.equal(await count(), 1);
            } finally {
                if (tempTarget) await storage.removeDirectory(tempTarget);
            }
        });

        it('returns success with a warning when uploaded archive deletion fails after commit', async () => {
            const archivePath = path.join(testAttachmentDir, 'upload-cleanup.tar');
            const cleanupError = new Error('forced uploaded archive cleanup failure after commit');
            fs.writeFileSync(archivePath, await makeTarBuffer([thingsJson([{ content: 'committed upload cleanup' }])]));
            const failing = { ...storage, async removeFile() { throw cleanupError; } };
            const result = await importUploadedArchive(things, failing, testUserId, archivePath);
            assert.equal(result.imported, 1);
            assert.equal(result.cleanupWarnings?.length, 1);
            assert.equal(result.cleanupWarnings[0].operation, 'remove uploaded archive');
            assert.equal(result.cleanupWarnings[0].message, cleanupError.message);
            assert.equal(await count(), 1);
        });

        it('removes the incomplete target and rolls back notes if a staged attachment disappears', async () => {
            const identifier = 'missing-after-validation.txt';
            const interrupted: Storage = {
                ...storage,
                async copyAttachment(userId, source, key) {
                    await fs.promises.unlink(source);
                    return storage.copyAttachment(userId, source, key);
                }
            };
            await assert.rejects(importEntries(testUserId, [
                attachmentEntry(identifier, 'staged'),
                thingsJson([{ content: 'Interrupted copy', attachments: [{ identifier }] }])
            ], things, interrupted), { code: 'ENOENT' });
            assert(!fs.existsSync(path.join(storage.userDirectory(testUserId), identifier)));
            assert.equal(await count(), 0);
        });

        it('rejects attachment collisions without changing existing files or leaving residue', async () => {
            const userFolder = await storage.ensureUserDirectory(testUserId);
            const existingFile = 'z-existing-attachment.txt';
            const newFile = 'a-new-attachment.txt';
            const targetFile = path.join(userFolder, existingFile);
            const newTargetFile = path.join(userFolder, newFile);
            const copiedIdentifiers: string[] = [];
            const hash = () => createHash('sha256').update(fs.readFileSync(targetFile)).digest('hex');
            fs.writeFileSync(targetFile, 'original attachment content');
            const originalHash = hash();
            const observed: Storage = {
                ...storage,
                copyAttachment(userId, sourcePath, identifier) {
                    copiedIdentifiers.push(identifier);
                    return storage.copyAttachment(userId, sourcePath, identifier);
                }
            };
            await assert.rejects(importEntries(testUserId, [
                attachmentEntry(newFile, 'must be rolled back'), attachmentEntry(existingFile, 'must not overwrite'),
                thingsJson([{
                    content: 'Imported collision note',
                    attachments: [
                        { identifier: existingFile, fileName: existingFile, type: 'text/plain' },
                        { identifier: newFile, fileName: newFile, type: 'text/plain' }
                    ]
                }])
            ], things, observed), { code: 'EEXIST' });
            assert.deepEqual(copiedIdentifiers, [newFile, existingFile]);
            assert.equal(hash(), originalHash);
            assert(!fs.existsSync(newTargetFile));
            assert.equal((await things.getAll(testUserId, { scope: 'active' }, 0, 10)).length, 0);
        });

        it('tracks and removes committed prefix when an ordered insertMany batch fails midway', async () => {
            const collection = client.db().collection('things');
            const preId = new ObjectId();
            await collection.insertOne({ _id: preId, ownerId: 'other-owner', content: 'collision' });
            let committedPrefix = 0;
            const failing: Things = {
                ...things,
                insertManyFull(userId, items, onPreparedDocs) {
                    items[1]._id = preId;
                    return things.insertManyFull(userId, items, onPreparedDocs);
                },
                async purgeImported(userId, ids) {
                    committedPrefix = await count(userId);
                    return things.purgeImported(userId, ids);
                }
            };
            await assert.rejects(importEntries(testUserId, [thingsJson([
                { content: 'prefix committed' }, { content: 'mid-batch duplicate id failure' }, { content: 'tail never inserted' }
            ])], failing), { code: 11000 });
            assert.equal(committedPrefix, 1);
            assert.equal(await count(), 0);
            assert.equal(await count('other-owner'), 1);
        });

        it('keeps a copied file referenced by an edited import but removes the unreferenced copy', async () => {
            const folder = await storage.ensureUserDirectory(testUserId);
            const kept = 'a-edited.txt';
            const orphan = 'b-orphan.txt';
            const collision = 'z-collision.txt';
            fs.writeFileSync(path.join(folder, collision), 'original');
            const concurrent: Storage = {
                ...storage,
                async copyAttachment(ownerId, source, key) {
                    if (key === collision) {
                        const rows = await things.getAll(ownerId, { scope: 'active' }, 0, 10);
                        const row = rows.find(row => row.content === 'edit me')!;
                        await put(things, ownerId, row._id, { ...row, content: 'edited', expectedRevision: row.revision });
                    }
                    return storage.copyAttachment(ownerId, source, key);
                }
            };
            await assert.rejects(importEntries(testUserId, [
                attachmentEntry(kept, 'still live'), attachmentEntry(orphan, 'remove me'), attachmentEntry(collision, 'new'),
                thingsJson([
                    { content: 'edit me', attachments: [{ identifier: kept }] },
                    { content: 'roll back', attachments: [{ identifier: orphan }, { identifier: collision }] }
                ])
            ], things, concurrent), { code: 'EEXIST' });
            const remaining = await things.getAll(testUserId, { scope: 'active' }, 0, 10);
            assert.deepEqual(remaining.map(row => row.content), ['edited']);
            assert.equal(fs.readFileSync(path.join(folder, kept), 'utf8'), 'still live');
            assert(!fs.existsSync(path.join(folder, orphan)));
        });

        it('stops file cleanup when live references cannot be checked', async () => {
            const folder = await storage.ensureUserDirectory(testUserId);
            const files = ['a-unverified.txt', 'b-unverified.txt', 'z-occupied.txt'];
            fs.writeFileSync(path.join(folder, files[2]), 'original');
            const lookupError = new Error('reference lookup unavailable');
            const unavailable = { ...things, async hasReference() { throw lookupError; } };
            await assert.rejects(importEntries(testUserId, [
                ...files.map(key => attachmentEntry(key, key)),
                thingsJson([{ content: 'note', attachments: files.map(identifier => ({ identifier })) }])
            ], unavailable), (error: unknown) => {
                assert(error instanceof Error && 'code' in error && error.code === 'EEXIST');
                for (const key of files.slice(0, 2)) assert.equal(fs.readFileSync(path.join(folder, key), 'utf8'), key);
                assert('cleanupErrors' in error && Array.isArray(error.cleanupErrors));
                assert.deepEqual(error.cleanupErrors.map(item => item.error), [lookupError]);
                return true;
            });
            assert.equal(await count(), 0);
        });

        it('attempts every safe rollback and reports failures without replacing the primary error', async () => {
            const userFolder = await storage.ensureUserDirectory(testUserId);
            const firstFile = 'a-rollback-fails.txt';
            const secondFile = 'b-rollback-succeeds.txt';
            const referenced = 'c-live-after-failed-purge.txt';
            const existingFile = 'z-primary-collision.txt';
            const firstTarget = path.join(userFolder, firstFile);
            const secondTarget = path.join(userFolder, secondFile);
            const existingTarget = path.join(userFolder, existingFile);
            fs.writeFileSync(existingTarget, 'preserve primary file');

            const primaryCause = new Error('collision cause');
            const primaryError = Object.assign(new Error('forced attachment collision', { cause: primaryCause }), { code: 'EEXIST' });
            const rollbackError = new Error('forced thing rollback failure');
            const fileRollbackError = new Error('forced file rollback failure');
            const tempCleanupError = new Error('forced temporary cleanup failure');
            const copiedIdentifiers: string[] = [];
            let deletedIds: string[] = [];
            let tempTarget: string | undefined;
            const failingStorage: Storage = {
                ...storage,
                async copyAttachment(userId, sourcePath, identifier) {
                    copiedIdentifiers.push(identifier);
                    if (identifier === existingFile) throw primaryError;
                    return storage.copyAttachment(userId, sourcePath, identifier);
                },
                async removeFile(target) {
                    if (target === firstTarget) throw fileRollbackError;
                    await storage.removeFile(target);
                },
                async removeDirectory(target) {
                    tempTarget = target;
                    throw tempCleanupError;
                }
            };
            const failingThings: Things = {
                ...things,
                async purgeImported(userId, ids) {
                    assert.equal(userId, testUserId);
                    deletedIds = ids.slice();
                    await things.purgeImported(userId, ids.slice(0, 1));
                    throw rollbackError;
                }
            };
            try {
                await assert.rejects(importEntries(testUserId, [
                    attachmentEntry(firstFile, 'first'), attachmentEntry(secondFile, 'second'),
                    attachmentEntry(referenced, 'live'), attachmentEntry(existingFile, 'collision'),
                    thingsJson([
                        {
                            content: 'rollback one',
                            attachments: [{ identifier: firstFile }, { identifier: secondFile }, { identifier: existingFile }]
                        },
                        { content: 'rollback two', attachments: [{ identifier: referenced }] }
                    ])
                ], failingThings, failingStorage), (error: unknown) => {
                    assert.equal(error, primaryError);
                    assert.equal(error.code, 'EEXIST');
                    assert.equal(error.cause, primaryCause);
                    assert.match(error.message, /rollback\/cleanup incomplete/);
                    assert('cleanupErrors' in error && Array.isArray(error.cleanupErrors));
                    assert.equal(error.cleanupErrors.length, 4);
                    assert.equal(error.cleanupErrors[0].error, rollbackError);
                    assert.equal(error.cleanupErrors[1].error, fileRollbackError);
                    assert.equal(error.cleanupErrors[2].target, referenced);
                    assert.equal(error.cleanupErrors[3].error, tempCleanupError);
                    return true;
                });
            } finally {
                if (tempTarget) await storage.removeDirectory(tempTarget);
            }
            assert.equal(deletedIds.length, 2);
            assert.deepEqual(copiedIdentifiers, [firstFile, secondFile, referenced, existingFile]);
            assert(fs.existsSync(firstTarget));
            assert(!fs.existsSync(secondTarget));
            assert.equal(fs.readFileSync(path.join(userFolder, referenced), 'utf8'), 'live');
            assert.equal(fs.readFileSync(existingTarget, 'utf8'), 'preserve primary file');
            assert.equal(await count(), 1);
        });

        it('successfully imports notes and attachments and returns statistics', async () => {
            const attachFile = 'test-doc.txt';
            const archive = await makeTarBuffer([
                attachmentEntry(attachFile, 'attachment content here'),
                thingsJson([
                    {
                        content: 'Imported Note 1 #imported', createdAt: 1600000000000, modifiedAt: 1600000001000,
                        attachments: [{ identifier: attachFile, fileName: attachFile, type: 'text/plain' }]
                    },
                    { content: 'Imported Note 2 #second', createdAt: 1600000002000, modifiedAt: 1600000003000 }
                ])
            ]);
            const res = await authAgent.post('/api/import').attach('file', archive, 'import.tar').expect(200);
            assert.equal(res.body.total, 2);
            assert.equal(res.body.imported, 2);
            assert.equal(res.body.failed, 0);
            const targetFile = path.join(testAttachmentDir, testUserId, attachFile);
            assert(fs.existsSync(targetFile));
            assert.equal(fs.readFileSync(targetFile, 'utf8'), 'attachment content here');
            assert.equal((await things.getAll(testUserId, { scope: 'active' }, 0, 10)).length, 2);
        });

        it('derives imported tags with final attachments and restores types only for exact links in the body', async () => {
            const attachment = { identifier: 'plan.bin', fileName: 'plan#123.txt', type: 'unknown' };
            const content = 'see [plan#123.txt] #real';
            const archive = await makeTarBuffer([
                attachmentEntry(attachment.identifier, 'plan'),
                thingsJson([
                    { content, attachments: [attachment], tags: ['forged'] },
                    {
                        content: 'https://example.com/image.png https://example.com/new https://example.com/other',
                        externalContent: [
                            { url: 'https://example.com/image.png', type: 'image' },
                            { url: 'https://example.com/NEW', type: 'image' },
                            { url: 'https://example.com/other', type: 'invalid' },
                            { url: 'https://example.com/removed', type: 'image' }
                        ]
                    }
                ])
            ]);
            await authAgent.post('/api/import').attach('file', archive, 'import.tar').expect(200);
            const rows = await things.getAll(testUserId, { scope: 'active' }, 0, 10);
            assert.equal(rows.length, 2);
            const plan = rows.find(row => row.content === content);
            assert(plan);
            assert.deepEqual(plan.attachments, [attachment]);
            assert.deepEqual(plan.tags, ['real']);
            assert.deepEqual(rows.find(row => row.content !== content)?.externalContent, [
                { url: 'https://example.com/image.png', type: 'image' },
                { url: 'https://example.com/new', type: 'unknown' },
                { url: 'https://example.com/other', type: 'unknown' }
            ]);
        });

        it('normalizes fractional numeric timestamps on import so cursor encoding stays integer-safe', async () => {
            const ownerId = 'fractional-ts-owner';
            const result = await importEntries(ownerId, [thingsJson([{
                content: 'fractional timestamps note', createdAt: 1730000000000.75, modifiedAt: 1730000000123.9
            }])]);
            assert.equal(result.imported, 1);
            const stored = await things.getAll(ownerId, { scope: 'active' }, 0, 10);
            assert.equal(stored.length, 1);
            assert.equal(stored[0].createdAt, 1730000000000);
            assert.equal(stored[0].modifiedAt, 1730000000123);
            assert.equal(typeof encodeCursor(stored[0]), 'string');
        });

        it('rolls back >500 imported notes in bounded batches and continues cleaning subsequent chunks on failure', async () => {
            const ownerId = 'batched-rollback-owner';
            const batchCalls: number[] = [];
            const firstBatchError = new Error('forced first chunk purge failure');
            const primaryCopyError = new Error('forced attachment copy failure');
            const failingStorage = { ...storage, async copyAttachment() { throw primaryCopyError; } };
            const failingThings: Things = {
                ...things,
                async purgeImported(userId, ids) {
                    batchCalls.push(ids.length);
                    if (batchCalls.length === 1) throw firstBatchError;
                    await things.purgeImported(userId, ids);
                }
            };
            const largeThings = Array.from({ length: 502 }, (_, i) => i === 0
                ? { content: 'note 0', attachments: [{ identifier: 'trigger.txt' }] }
                : { content: 'note ' + i });
            await assert.rejects(importEntries(ownerId, [
                attachmentEntry('trigger.txt', 'trigger'), thingsJson(largeThings)
            ], failingThings, failingStorage), (error: unknown) => {
                assert.equal(error, primaryCopyError);
                assert('cleanupErrors' in error && Array.isArray(error.cleanupErrors));
                assert.equal(error.cleanupErrors.length, 1);
                assert.equal(error.cleanupErrors[0].error, firstBatchError);
                return true;
            });
            assert.deepEqual(batchCalls, [500, 2]);
            assert.equal(await count(ownerId), 500);
        });
    });
});
