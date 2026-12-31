import assert from 'node:assert/strict';
import expect from 'expect.js';
import { ObjectId } from 'mongodb';
import type { Db, MongoClient } from 'mongodb';
import { createRepos } from '../database/index.ts';
import type { Repos } from '../database/index.ts';
import { parseSearch } from '../services/search-service.ts';
import { getAll } from '../services/thing-service.ts';
import { clearDatabase, connectTestDb, insertThing } from './helpers.ts';

describe('Unified Collections Model (RF-204)', function () {
    this.timeout(20000);

    let dbClient: MongoClient;
    let db: Db;
    let things: Repos['things'];
    let settings: Repos['settings'];

    before(async function () {
        this.timeout(20000);

        // Clear database first before establishing test client
        await clearDatabase();
        dbClient = await connectTestDb();
        db = dbClient.db();
        ({ things, settings } = createRepos(db));

        // Ensure indexes on unified collections
        await things.ensureIndexes();
        await settings.ensureIndexes();
    });

    after(async function () {
        try {
            await clearDatabase();
        } finally {
            if (dbClient) await dbClient.close();
        }
    });

    describe('Index creation on unified collections', function () {
        it('creates required indexes on unified things collection', async function () {
            const idxs = await db.collection('things').indexes();
            expect(idxs).to.be.an(Array);

            const keyPatterns = idxs.map(function (idx) { return JSON.stringify(idx.key); });

            // ownerId + modifiedAt (lean reads)
            expect(keyPatterns).to.contain(JSON.stringify({ ownerId: 1, modifiedAt: -1 }));
            // ownerId + deletedAt + archived + sticky + modifiedAt + _id (active & trash feeds)
            expect(keyPatterns).to.contain(JSON.stringify({ ownerId: 1, deletedAt: 1, archived: 1, sticky: -1, modifiedAt: -1, _id: -1 }));
            // ownerId + deletedAt + tags + archived + sticky + modifiedAt + _id (tag-filtered feeds)
            expect(keyPatterns).to.contain(JSON.stringify({ ownerId: 1, deletedAt: 1, tags: 1, archived: 1, sticky: -1, modifiedAt: -1, _id: -1 }));
            // sparse attachment identifier lookup for orphan GC
            expect(keyPatterns).to.contain(JSON.stringify({ 'attachments.identifier': 1 }));
        });

        it('creates unique ownerId index on unified settings collection', async function () {
            const idxs = await db.collection('settings').indexes();
            const settingUnique = idxs.find(function (idx) {
                return idx.key && idx.key.ownerId === 1;
            });
            assert.ok(settingUnique);
            expect(settingUnique.unique).to.be(true);
        });
    });

    describe('CRUD operations directly against unified collections', function () {
        const testUserId = 'test-owner-id-123';
        let createdThingId: string;

        it('inserts new thing into unified things collection with ownerId', async function () {
            const doc = await things.add(testUserId, {
                content: 'Unified note test content #unified', tags: ['unified'], attachments: [], externalContent: [], color: 'mint'
            });
            assert.ok(doc);
            expect(doc.ownerId).to.equal(testUserId);
            expect(doc.color).to.equal('mint');
            createdThingId = doc._id;

            // Directly verify in MongoDB 'things' collection
            const mongoDoc = await db.collection('things').findOne({ _id: new ObjectId(createdThingId) });
            assert.ok(mongoDoc);
            expect(mongoDoc.ownerId).to.equal(testUserId);
            expect(mongoDoc.content).to.equal('Unified note test content #unified');
            expect(mongoDoc.color).to.equal('mint');
        });

        it('rejects unsupported colors in direct database writes', async function () {
            await assert.rejects(insertThing(things, testUserId, 'Invalid color', [], [], [], 1, 1, 'red'), {
                code: 'ERR_INVALID_NOTE_COLOR'
            });
            await assert.rejects(things.put(testUserId, createdThingId, {
                content: 'Invalid color update', tags: [], attachments: [], externalContent: [], color: 'red',
                public: false, shared: false, archived: false, sticky: false, expectedRevision: 1
            }), { code: 'ERR_INVALID_NOTE_COLOR' });
        });

        it('queries things filtered by ownerId using the runtime search filter', async function () {
            const list = await things.getAll(testUserId, { scope: 'active', search: parseSearch('Unified') }, 0, 10);
            expect(list).to.be.an(Array);
            expect(list.length).to.equal(1);
            expect(list[0]._id).to.equal(createdThingId);
            const otherList = await things.getAll('other-owner', { scope: 'active' }, 0, 10);
            expect(otherList.length).to.equal(0);
        });

        it('updates and deletes note in unified collection', async function () {
            const updated = await things.put(testUserId, createdThingId, {
                content: 'Updated unified content', tags: ['unified'], attachments: [], externalContent: [], color: 'sage',
                public: false, shared: false, archived: false, sticky: false, expectedRevision: 1
            });
            expect(updated.content).to.equal('Updated unified content');
            expect(updated.color).to.equal('sage');
            await things.del(testUserId, createdThingId, updated.revision);
            await assert.rejects(things.get(testUserId, createdThingId), { message: 'not found' });
        });

        it('persists settings in unified settings collection', async function () {
            await settings.put(testUserId, { title: 'My Unified Meemo' });
            const res = await settings.get(testUserId);
            expect(res.title).to.equal('My Unified Meemo');

            // Check direct Mongo document
            const doc = await db.collection('settings').findOne({ ownerId: testUserId });
            assert.ok(doc);
            expect(doc.value.title).to.equal('My Unified Meemo');
        });
    });

    describe('Unified pagination and tie-breaking (VR-207)', function () {
        const paginationOwner = 'vr207_pagination_owner';

        before(async function () {
            const paginationThings = [1, 6, 3, 5, 2, 4].map(function (suffix) {
                return {
                    _id: new ObjectId('00000000000000000000000' + suffix),
                    ownerId: paginationOwner,
                    content: 'vr207-' + suffix,
                    tags: [],
                    attachments: [],
                    externalContent: [],
                    createdAt: 207,
                    modifiedAt: 207,
                    public: true,
                    shared: false,
                    archived: false,
                    sticky: suffix === 2 || suffix === 5
                };
            });

            await db.collection('things').insertMany(paginationThings);
        });

        after(async function () {
            await db.collection('things').deleteMany({ ownerId: paginationOwner });
        });

        it('orders equal timestamps deterministically across pages and export rows', async function () {
            const firstPage = await things.getAll(paginationOwner, { scope: 'active' }, 0, 3);
            const secondPage = await things.getAll(paginationOwner, { scope: 'active' }, 3, 3);
            const ids = firstPage.concat(secondPage).map(function (thing) { return thing._id; });

            expect(ids).to.eql([
                '000000000000000000000005',
                '000000000000000000000002',
                '000000000000000000000006',
                '000000000000000000000004',
                '000000000000000000000003',
                '000000000000000000000001'
            ]);
            expect(new Set(ids).size).to.equal(6);

            const exportRows = await things.getExportRows(paginationOwner);
            expect(exportRows.map(function (thing) { return thing.content; })).to.eql([
                'vr207-6', 'vr207-5', 'vr207-4', 'vr207-3', 'vr207-2', 'vr207-1'
            ]);
            exportRows.forEach(function (row) {
                expect(row).not.to.have.property('_id');
                expect(row).not.to.have.property('ownerId');
                expect(row).not.to.have.property('tags');
                expect(row).to.have.property('createdAt');
                expect(row).to.have.property('modifiedAt');
                expect(row).to.have.property('content');
                expect(row).to.have.property('externalContent');
                expect(row).to.have.property('attachments');
            });
        });

        it('keeps authenticated and public pagination in parity', async function () {
            const authenticated = await getAll(things, paginationOwner, { scope: 'active' }, 0, 3);
            const published = await getAll(things, paginationOwner, { scope: 'public' }, 0, 3);

            expect(published.map(function (thing) { return thing._id; })).to.eql(
                authenticated.map(function (thing) { return thing._id; }));
        });
    });

});
