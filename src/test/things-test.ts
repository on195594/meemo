import assert from 'node:assert/strict';
import { mock } from 'node:test';
import expect from 'expect.js';
import { ObjectId } from 'mongodb';
import type { Db, MongoClient } from 'mongodb';
import request from 'supertest';
import { createThings } from '../database/things.ts';
import type { Thing, Things } from '../database/things.ts';
import createApp from '../http/app.ts';
import { updateNote } from '../services/mcp-note-service.ts';
import { add, put, reindexTags } from '../services/thing-service.ts';
import { createUsers } from '../users.ts';
import type { Users } from '../users.ts';
import { clearDatabase, connectTestDb } from './helpers.ts';

describe('HTTP /api/things and shared note routes', function () {
    let dbClient: MongoClient;
    let db: Db;
    let users: Users;
    let things: Things;
    let app: ReturnType<typeof createApp>;
    let aliceAgent: ReturnType<typeof request.agent>;
    let bobAgent: ReturnType<typeof request.agent>;
    let aliceId: string;

    before(async function () {
        await clearDatabase();
        dbClient = await connectTestDb();
        db = dbClient.db();
        users = createUsers(db);
        things = createThings(db);
        await users.create('httpalice', 'httpalice@example.com', 'HTTP Alice', 'password123');
        await users.create('httpbob', 'httpbob@example.com', 'HTTP Bob', 'password123');
        app = createApp({ db, sessionMemory: true, sessionSecret: 'things-http-test-secret' });
        aliceAgent = request.agent(app);
        bobAgent = request.agent(app);
        const login = await aliceAgent.post('/api/login').send({ username: 'httpalice', password: 'password123' }).expect(200);
        aliceId = login.body.user.id;
        await bobAgent.post('/api/login').send({ username: 'httpbob', password: 'password123' }).expect(200);
    });

    after(async function () {
        try {
            await clearDatabase();
        } finally {
            if (dbClient) await dbClient.close();
        }
    });

    it('isolates GET /api/things/:id across users and rejects malformed ObjectIds', async function () {
        const created = await aliceAgent.post('/api/things').send({ content: 'Alice secret note' }).expect(201);
        const id = created.body.thing._id;

        await aliceAgent.get('/api/things/' + id).expect(200);
        const crossUser = await bobAgent.get('/api/things/' + id).expect(404);
        expect(crossUser.body.code).to.equal('not_found');

        const invalidId = await aliceAgent.get('/api/things/not-an-object-id').expect(400);
        expect(invalidId.body.code).to.equal('invalid_request');
    });

    it('derives tags using the final attachments on REST and MCP edits and clears provenance on owner takeover', async function () {
        const content = 'see [plan#123.txt] #real';
        const attachments = [{ fileName: 'plan#123.txt', identifier: 'plan-attachment', type: 'unknown' }];
        const created = await aliceAgent.post('/api/things').send({ content, attachments }).expect(201);
        const id = created.body.thing._id;
        assert.deepEqual(created.body.thing.tags, ['real']);
        const edited = await aliceAgent.put('/api/things/' + id).send({
            content: 'first edit', attachments, expectedRevision: 1, tags: ['forged'], assistant: { action: 'create' }
        }).expect(201);
        assert.deepEqual(edited.body.thing.tags, []);
        assert.equal(edited.body.thing.assistant, undefined);
        await updateNote(things, aliceId, { id, content, expectedRevision: 2 }, 'test-client');
        const updated = await things.get(aliceId, id);
        assert.deepEqual(updated.tags, ['real']);
        assert.deepEqual(updated.attachments, attachments);
        assert.deepEqual(updated.assistant?.previous, { content: 'first edit' });
        const removed = await aliceAgent.put('/api/things/' + id).send({ content, attachments: [], expectedRevision: 3 }).expect(201);
        assert.deepEqual(removed.body.thing.tags, ['123', 'real']);
        assert.equal(removed.body.thing.assistant, undefined);
    });

    it('keeps indented code out of the tag index through metadata updates and undo', async () => {
        const content = '    #work\n';
        const { body } = await aliceAgent.post('/api/things').send({ content }).expect(201);
        const id = body.thing._id;
        let expectedRevision = 1;
        for (const changes of [{ sticky: true }, { color: 'mint' }, { archived: true }, { archived: false }]) {
            const response = await aliceAgent.put('/api/things/' + id)
                .send({ content, expectedRevision, ...changes }).expect(201);
            assert.equal(response.body.thing.content, content);
            assert.deepEqual(response.body.thing.tags, []);
            expectedRevision++;
        }
        assert.deepEqual((await things.get(aliceId, id)).tags, []);
    });

    it('preserves stored tags and link types when MCP edits only metadata', async function () {
        const content = 'see https://example.com/image.png #Real';
        const externalContent = [{ type: 'image', url: 'https://example.com/image.png' }];
        const created = await things.add(aliceId, { content, tags: ['stored'], attachments: [], externalContent });
        try {
            await updateNote(things, aliceId, { id: created._id, sticky: true, expectedRevision: 1 }, 'test-client');
            const updated = await things.get(aliceId, created._id);
            assert.deepEqual(updated.externalContent, externalContent);
            assert.deepEqual(updated.tags, ['stored']);
            assert.deepEqual(updated.assistant?.previous, { sticky: false });
        } finally {
            await db.collection('things').deleteOne({ _id: new ObjectId(created._id) });
        }
    });

    it('filters GET /api/things by sticky and query string end-to-end', async function () {
        const sticky = await aliceAgent.post('/api/things').send({ content: '置顶计划 #roadmap' }).expect(201);
        await aliceAgent.put('/api/things/' + sticky.body.thing._id).send({
            content: '置顶计划 #roadmap',
            sticky: true,
            expectedRevision: sticky.body.thing.revision
        }).expect(201);
        await aliceAgent.post('/api/things').send({ content: '普通记录 #notes' }).expect(201);

        const stickyList = await aliceAgent.get('/api/things?sticky=true').expect(200);
        expect(stickyList.body.things.map(function (t: Thing) { return t._id; })).to.eql([sticky.body.thing._id]);

        const filtered = await aliceAgent.get('/api/things').query({ filter: '置顶 #roadmap' }).expect(200);
        expect(filtered.body.things.map(function (t: Thing) { return t._id; })).to.eql([sticky.body.thing._id]);
    });

    it('creates and searches distinct Chinese, full-width, compound, and extended-Latin tag notes accurately', async function () {
        const nWork = (await aliceAgent.post('/api/things').send({ content: '需求整理 #工作，测试' }).expect(201)).body.thing._id;
        const nHyphen = (await aliceAgent.post('/api/things').send({ content: '排期 #工作-计划' }).expect(201)).body.thing._id;
        const nSlash = (await aliceAgent.post('/api/things').send({ content: '总结 #工作/周报' }).expect(201)).body.thing._id;
        const nFull = (await aliceAgent.post('/api/things').send({ content: '输入法 ＃全角标签' }).expect(201)).body.thing._id;
        const nLatin = (await aliceAgent.post('/api/things').send({ content: '拉丁 ＃é ＃Ü-Ö' }).expect(201)).body.thing._id;
        await aliceAgent.post('/api/things').send({ content: '这是工作计划和周报' }).expect(201);

        const expectations: [string, string[]][] = [
            ['#工作', [nWork]],
            ['＃工作。', [nWork]],
            ['#工作-计划', [nHyphen]],
            ['#工作/周报', [nSlash]],
            ['＃全角标签', [nFull]],
            ['＃é', [nLatin]],
            ['＃Ü-Ö', [nLatin]]
        ];
        for (let i = 0; i < expectations.length; i++) {
            const filter = expectations[i][0];
            const expectedIds = expectations[i][1];
            const res = await aliceAgent.get('/api/things').query({ filter: filter }).expect(200);
            expect(res.body.things.map(function (t: Thing) { return t._id; })).to.eql(expectedIds);
        }
    });

    it('backfills realistic legacy tags idempotently without clobbering concurrent edits or metadata', async function () {
        const legacyId = new ObjectId('000000000000000000000301');
        const concurrentId = new ObjectId('000000000000000000000302');
        const legacyModifiedAt = 1700000000000;
        try {
            await db.collection('things').insertOne({
                _id: legacyId,
                ownerId: 'legacy-tag-owner',
                content: '历史 #工作-计划 #工作-计划',
                tags: ['工作', '工作'],
                attachments: [],
                externalContent: [],
                createdAt: legacyModifiedAt,
                modifiedAt: legacyModifiedAt,
                public: false,
                shared: false,
                archived: false,
                sticky: false,
                revision: 3
            });

            const updatedFirst = await reindexTags(things);
            expect(updatedFirst).to.equal(1);

            const doc = await db.collection('things').findOne({ _id: legacyId });
            assert.ok(doc);
            expect(doc.tags).to.eql(['工作-计划', '工作-计划']);
            expect(doc.revision).to.equal(3);
            expect(doc.modifiedAt).to.equal(legacyModifiedAt);

            const updatedSecond = await reindexTags(things);
            expect(updatedSecond).to.equal(0);

            // Concurrent content edit between read and bulkWrite must not be overwritten with stale tags.
            await db.collection('things').insertOne({
                _id: concurrentId,
                ownerId: 'legacy-tag-owner',
                content: '#old-plan',
                tags: ['old'],
                attachments: [],
                externalContent: [],
                createdAt: legacyModifiedAt,
                modifiedAt: legacyModifiedAt,
                public: false,
                shared: false,
                archived: false,
                sticky: false,
                revision: 1
            });

            const collection = db.collection('things');
            const originalBulkWrite = collection.bulkWrite.bind(collection);
            const intercepted = mock.method(db, 'collection', () => collection, { times: 1 });
            const concurrentThings = createThings(db);
            intercepted.mock.restore();
            collection.bulkWrite = async (ops, options) => {
                await db.collection('things').updateOne(
                    { _id: concurrentId },
                    { $set: { content: 'edited', tags: [], revision: 2 } }
                );
                return originalBulkWrite(ops, options);
            };
            const concurrentUpdated = await reindexTags(concurrentThings);
            expect(intercepted.mock.callCount()).to.equal(1);
            expect(concurrentUpdated).to.equal(0);

            const concurrentDoc = await collection.findOne({ _id: concurrentId });
            assert.ok(concurrentDoc);
            expect(concurrentDoc.content).to.equal('edited');
            expect(concurrentDoc.tags).to.eql([]);
            expect(concurrentDoc.revision).to.equal(2);
        } finally {
            await db.collection('things').deleteMany({ _id: { $in: [legacyId, concurrentId] } });
        }
    });

    it('serves shared notes on GET /api/public/shared/things/:thingId while blocking non-shared notes', async function () {
        const created = await aliceAgent.post('/api/things').send({ content: 'Shared note body' }).expect(201);
        const id = created.body.thing._id;

        await request(app).get('/api/public/shared/things/' + id).expect(403);

        await aliceAgent.put('/api/things/' + id).send({
            content: 'Shared note body',
            shared: true,
            expectedRevision: created.body.thing.revision
        }).expect(201);

        const sharedRes = await request(app).get('/api/public/shared/things/' + id).expect(200);
        expect(sharedRes.body.thing._id).to.equal(id);
        expect(sharedRes.body.thing.content).to.equal('Shared note body');
    });

    it('derives exact owner-isolated tag usage through add, edit/archive, and delete', async function () {
        const first = await add(things, 'tag-owner-a', { content: '#same #same', attachments: [] });
        await add(things, 'tag-owner-b', { content: '#same', attachments: [] });
        expect(await things.getTagUsage('tag-owner-a')).to.eql([
            { ownerId: 'tag-owner-a', name: 'same', usage: 2 }
        ]);

        const updatedFirst = await put(things, 'tag-owner-a', first._id, {
            ...first, content: '#other', archived: true, expectedRevision: first.revision
        });
        expect(await things.getTagUsage('tag-owner-a')).to.eql([
            { ownerId: 'tag-owner-a', name: 'other', usage: 1 }
        ]);
        expect(await things.getTagUsage('tag-owner-b')).to.eql([
            { ownerId: 'tag-owner-b', name: 'same', usage: 1 }
        ]);

        await things.del('tag-owner-a', first._id, updatedFirst.revision);
        expect(await things.getTagUsage('tag-owner-a')).to.eql([]);
    });

    it('paginates with keyset cursor across pinned boundary and equal-modifiedAt ties cleanly', async function () {
        const owner = 'cursor-boundary-owner';
        const docs = [1, 2, 3, 4, 5, 6].map(function (suffix) {
            return {
                _id: new ObjectId('00000000000000000000010' + suffix),
                ownerId: owner,
                content: 'tie-' + suffix,
                tags: [],
                attachments: [],
                externalContent: [],
                createdAt: 500,
                modifiedAt: 500,
                public: false,
                shared: false,
                archived: false,
                sticky: suffix === 2 || suffix === 5,
                revision: 1
            };
        });
        await db.collection('things').insertMany(docs);
        await users.create(owner, owner + '@example.com', 'Cursor Owner', 'password123');
        const resolvedOwner = await users.resolveUser(owner);
        await db.collection('things').updateMany(
            { ownerId: owner },
            { $set: { ownerId: resolvedOwner.id } }
        );
        const cursorAgent = request.agent(app);
        await cursorAgent.post('/api/login').send({ username: owner, password: 'password123' }).expect(200);

        try {
            const p1 = await cursorAgent.get('/api/things?limit=2').expect(200);
            expect(p1.body.things.map(function (t: Thing) { return t._id; })).to.eql([
                '000000000000000000000105',
                '000000000000000000000102'
            ]);
            expect(p1.body.nextCursor).to.be.a('string');

            const p2 = await cursorAgent.get('/api/things').query({ limit: 2, cursor: p1.body.nextCursor }).expect(200);
            expect(p2.body.things.map(function (t: Thing) { return t._id; })).to.eql([
                '000000000000000000000106',
                '000000000000000000000104'
            ]);
            expect(p2.body.nextCursor).to.be.a('string');

            // Exact multiple of limit on the final page yields nextCursor: null.
            const p3 = await cursorAgent.get('/api/things').query({ limit: 2, cursor: p2.body.nextCursor }).expect(200);
            expect(p3.body.things.map(function (t: Thing) { return t._id; })).to.eql([
                '000000000000000000000103',
                '000000000000000000000101'
            ]);
            expect(p3.body.nextCursor).to.be(null);
        } finally {
            await db.collection('things').deleteMany({ ownerId: resolvedOwner.id });
            await db.collection('users').deleteOne({ _id: new ObjectId(resolvedOwner.id) });
        }
    });

    it('keeps keyset cursor pagination drift-free across create and delete mutations (including boundary deletion)', async function () {
        const owner = 'cursor-drift-owner';
        await users.create(owner, owner + '@example.com', 'Drift Owner', 'password123');
        const resolved = await users.resolveUser(owner);
        const driftAgent = request.agent(app);
        await driftAgent.post('/api/login').send({ username: owner, password: 'password123' }).expect(200);

        try {
            const docs = Array.from({ length: 6 }, function (_, i) {
                return {
                    _id: new ObjectId('00000000000000000000020' + (i + 1)),
                    ownerId: resolved.id,
                    content: 'item-' + (i + 1),
                    tags: [],
                    attachments: [],
                    externalContent: [],
                    createdAt: 1000 + (i + 1) * 10,
                    modifiedAt: 1000 + (i + 1) * 10,
                    public: false,
                    shared: false,
                    archived: false,
                    sticky: false,
                    revision: 1
                };
            });
            await db.collection('things').insertMany(docs);

            const page1 = await driftAgent.get('/api/things?limit=3').expect(200);
            expect(page1.body.things.map(function (t: Thing) { return t.content; })).to.eql(['item-6', 'item-5', 'item-4']);

            // Create a new note, delete a page-1 note, and delete the cursor boundary item itself.
            const created = await driftAgent.post('/api/things').send({ content: 'item-new' }).expect(201);
            await driftAgent.delete('/api/things/' + page1.body.things[0]._id).send({ expectedRevision: 1 }).expect(200);
            await driftAgent.delete('/api/things/' + page1.body.things[2]._id).send({ expectedRevision: 1 }).expect(200);

            const page2 = await driftAgent.get('/api/things').query({ limit: 3, cursor: page1.body.nextCursor }).expect(200);
            expect(page2.body.things.map(function (t: Thing) { return t.content; })).to.eql(['item-3', 'item-2', 'item-1']);
            expect(page2.body.nextCursor).to.be(null);
            expect(page2.body.things.some(function (t: Thing) { return t._id === created.body.thing._id; })).to.be(false);
        } finally {
            await db.collection('things').deleteMany({ ownerId: resolved.id });
            await db.collection('users').deleteOne({ _id: new ObjectId(resolved.id) });
        }
    });

    it('rejects malformed cursors and unsupported cursor combinations while preserving legacy skip', async function () {
        const createdIds: ObjectId[] = [];
        try {
            const n1 = await aliceAgent.post('/api/things').send({ content: 'cursor validation note 1' }).expect(201);
            const n2 = await aliceAgent.post('/api/things').send({ content: 'cursor validation note 2' }).expect(201);
            createdIds.push(new ObjectId(n1.body.thing._id), new ObjectId(n2.body.thing._id));

            await aliceAgent.get('/api/things?cursor=not-a-cursor').expect(400)
                .then(function (res) { expect(res.body.code).to.equal('invalid_request'); });

            const firstPage = await aliceAgent.get('/api/things?limit=1').expect(200);
            const validCursor = firstPage.body.nextCursor;
            expect(validCursor).to.be.a('string');

            await aliceAgent.get('/api/things').query({ cursor: validCursor, mode: 'text', filter: 'cursor' }).expect(400)
                .then(function (res) { expect(res.body.code).to.equal('invalid_request'); });

            await aliceAgent.get('/api/things').query({ cursor: validCursor, skip: 1 }).expect(400)
                .then(function (res) { expect(res.body.code).to.equal('invalid_request'); });

            // Backwards-compatible offset skip without cursor still works.
            const legacySkipped = await aliceAgent.get('/api/things?skip=1&limit=10').expect(200);
            expect(legacySkipped.body.things.length).to.be.greaterThan(0);
        } finally {
            if (createdIds.length) {
                await db.collection('things').deleteMany({ _id: { $in: createdIds } });
            }
        }
    });
});
