import assert from 'node:assert/strict';
import expect from 'expect.js';
import { ObjectId } from 'mongodb';
import type { Db, MongoClient } from 'mongodb';
import request from 'supertest';
import { createThings } from '../database/things.ts';
import type { Things } from '../database/things.ts';
import createApp from '../http/app.ts';
import { put } from '../services/thing-service.ts';
import { createUsers } from '../users.ts';
import { clearDatabase, connectTestDb, insertThing } from './helpers.ts';

describe('Thing revision CAS (M1)', function () {
    let client: MongoClient;
    let db: Db;
    let things: Things;
    const owner = 'revision-test-owner';

    before(async function () {
        await clearDatabase();
        client = await connectTestDb();
        db = client.db();
        things = createThings(db);
    });

    after(async function () {
        try {
            await clearDatabase();
        } finally {
            if (client) await client.close();
        }
    });

    it('allows exactly one concurrent update for the same expected revision', async function () {
        const created = await insertThing(things, owner, 'initial', [], [], [], 1, 1);
        const results = await Promise.allSettled(['first', 'second'].map(label => put(things, owner, created._id, {
            ...created, content: `#${label} https://example.com/${label}`, expectedRevision: created.revision,
            attachments: [{ identifier: label }]
        })));
        expect(results.filter(function (result) { return result.status === 'fulfilled'; }).length).to.equal(1);
        expect(results.filter(function (result) {
            return result.status === 'rejected' && result.reason.code === 'revision_conflict';
        }).length).to.equal(1);
        const current = await things.get(owner, created._id);
        expect(current.revision).to.equal(2);
        const label = current.tags[0];
        assert.ok(label === 'first' || label === 'second');
        assert.equal(current.content, `#${label} https://example.com/${label}`);
        assert.deepEqual(current.attachments, [{ identifier: label }]);
        assert.deepEqual(current.externalContent, [{ type: 'unknown', url: `https://example.com/${label}` }]);
        await things.del(owner, created._id, current.revision);
        await db.collection('things').deleteOne({ _id: new ObjectId(created._id) });
    });

    it('does not change any persisted fields on wrong owner, stale revision or deleted note', async function () {
        const created = await insertThing(things, owner, '#safe', ['safe'], [], [], 1, 1);
        const key = { _id: new ObjectId(created._id) };
        const before = await db.collection('things').findOne(key);
        const change = { ...created, content: '#other https://example.com/', attachments: [{ identifier: 'other' }], expectedRevision: 1 };
        await assert.rejects(put(things, 'different-owner', created._id, change), { message: 'not found' });
        await assert.rejects(put(things, owner, created._id, { ...change, expectedRevision: 2 }), { code: 'revision_conflict' });
        assert.deepEqual(await db.collection('things').findOne(key), before);
        await things.del(owner, created._id, 1);
        const deleted = await db.collection('things').findOne(key);
        await assert.rejects(put(things, owner, created._id, { ...change, expectedRevision: 2 }), { code: 'revision_conflict' });
        assert.deepEqual(await db.collection('things').findOne(key), deleted);
        await db.collection('things').deleteOne(key);
    });

    it('moves deleted notes out of active reads and restores them with a new revision', async function () {
        const created = await insertThing(things, owner, '#trash-me', ['trash-me'], [], [], 1, 1);
        const deleted = await things.put(owner, created._id, { ...created, public: true, shared: true, expectedRevision: created.revision });
        await things.del(owner, created._id, deleted.revision);

        expect(await things.getAll(owner, { scope: 'active' }, 0, 10)).to.have.length(0);
        const trash = await things.getAll(owner, { scope: 'trash' }, 0, 10);
        expect(trash).to.have.length(1);
        expect(trash[0].public).to.be(false);
        expect(await things.getTagUsage(owner)).to.eql([]);

        const restored = await things.restore(owner, created._id, trash[0].revision);
        expect(restored.revision).to.equal(trash[0].revision + 1);
        expect(restored.deletedAt).to.be(undefined);
        expect(restored.public).to.be(false);
        expect((await things.getAll(owner, { scope: 'active' }, 0, 10)).length).to.equal(1);
    });
});

describe('HTTP revision CAS on PUT, DELETE, and restore', function () {
    let client: MongoClient;
    let db: Db;
    let things: Things;
    let agent: ReturnType<typeof request.agent>;
    let owner: string;

    before(async function () {
        await clearDatabase();
        client = await connectTestDb();
        db = client.db();
        things = createThings(db);
        await createUsers(db).create('restoreuser', 'restore@example.com', 'Restore User', 'password123');
        const app = createApp({ db, sessionMemory: true, sessionSecret: 'restore-http-test-secret' });
        agent = request.agent(app);
        const login = await agent.post('/api/login')
            .send({ username: 'restoreuser', password: 'password123' }).expect(200);
        owner = login.body.user.id;
    });

    after(async function () {
        try {
            await clearDatabase();
        } finally {
            if (client) await client.close();
        }
    });

    async function deletedNote(userId = owner) {
        const note = await insertThing(things, userId, 'Restore this note', [], [], [], 1, 1);
        await things.del(userId, note._id, note.revision);
        const deleted = await db.collection('things').findOne({ _id: new ObjectId(note._id) });
        assert.ok(deleted);
        return deleted;
    }

    it('requires expectedRevision with 428 and leaves the deleted note unchanged', async function () {
        const note = await deletedNote();
        const response = await agent.post('/api/things/' + note._id + '/restore').send({}).expect(428);
        expect(response.body.code).to.equal('precondition_required');
        expect(await db.collection('things').findOne({ _id: note._id })).to.eql(note);
    });

    it('rejects invalid expectedRevision values at HTTP validation with 400', async function () {
        const note = await deletedNote();
        // Invalid values are rejected by the schema before the missing-revision 428 guard.
        for (const value of [null, '2', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
            const response = await agent.post('/api/things/' + note._id + '/restore')
                .send({ expectedRevision: value }).expect(400);
            expect(response.body.code).to.equal('invalid_request');
        }
        expect(await db.collection('things').findOne({ _id: note._id })).to.eql(note);
    });

    it('returns revision_conflict for a stale revision without restoring the note', async function () {
        const note = await deletedNote();
        const response = await agent.post('/api/things/' + note._id + '/restore')
            .send({ expectedRevision: note.revision - 1 }).expect(409);
        expect(response.body.code).to.equal('revision_conflict');
        expect(await db.collection('things').findOne({ _id: note._id })).to.eql(note);
    });

    it('rejects DELETE at MAX_SAFE_INTEGER without moving the note to trash', async () => {
        const note = await insertThing(things, owner, '#keep', ['keep'], [], [], 1, 1);
        const key = { _id: new ObjectId(note._id) };
        const before = await db.collection('things').findOneAndUpdate(key,
            { $set: { revision: Number.MAX_SAFE_INTEGER } }, { returnDocument: 'after' });
        assert(before);
        const response = await agent.delete('/api/things/' + note._id)
            .send({ expectedRevision: Number.MAX_SAFE_INTEGER }).expect(409);
        assert.equal(response.body.code, 'revision_overflow');
        assert.deepEqual(await db.collection('things').findOne(key), before);
    });

    it('returns revision_overflow at MAX_SAFE_INTEGER without restoring the note', async function () {
        const note = await deletedNote();
        note.revision = Number.MAX_SAFE_INTEGER;
        await db.collection('things').updateOne({ _id: note._id }, { $set: { revision: note.revision } });
        const response = await agent.post('/api/things/' + note._id + '/restore')
            .send({ expectedRevision: note.revision }).expect(409);
        expect(response.body.code).to.equal('revision_overflow');
        expect(await db.collection('things').findOne({ _id: note._id })).to.eql(note);
    });

    it('returns 404 for a nonexistent note', async function () {
        const response = await agent.post('/api/things/' + new ObjectId() + '/restore')
            .send({ expectedRevision: 1 }).expect(404);
        expect(response.body.code).to.equal('not_found');
    });

    it('returns 404 for another user\'s deleted note without changing it', async function () {
        const note = await deletedNote('another-restore-owner');
        const response = await agent.post('/api/things/' + note._id + '/restore')
            .send({ expectedRevision: note.revision }).expect(404);
        expect(response.body.code).to.equal('not_found');
        expect(await db.collection('things').findOne({ _id: note._id })).to.eql(note);
    });

    it('restores a deleted note with 200 and increments its revision', async function () {
        const note = await deletedNote();
        await agent.get('/api/things/' + note._id).expect(404);
        const response = await agent.post('/api/things/' + note._id + '/restore')
            .send({ expectedRevision: note.revision }).expect(200);
        expect(response.body.thing._id).to.equal(note._id.toString());
        expect(response.body.thing.content).to.equal(note.content);
        expect(response.body.thing.revision).to.equal(note.revision + 1);
        expect(response.body.thing.deletedAt).to.be(undefined);
        expect(response.body.thing.public).to.be(false);
        expect(response.body.thing.shared).to.be(false);

        const stored = await db.collection('things').findOne({ _id: note._id });
        assert.ok(stored);
        expect(stored.deletedAt).to.be(undefined);
        expect(stored.revision).to.equal(note.revision + 1);
        const active = await agent.get('/api/things/' + note._id).expect(200);
        expect(active.body.thing.content).to.equal(note.content);
        expect(active.body.thing.revision).to.equal(note.revision + 1);
    });

    it('requires expectedRevision with 428 on PUT and DELETE and returns 409 on stale DELETE', async function () {
        const created = await agent.post('/api/things').send({ content: 'HTTP CAS target' }).expect(201);
        const id = created.body.thing._id;

        const putMissing = await agent.put('/api/things/' + id).send({ content: 'edited' }).expect(428);
        expect(putMissing.body.code).to.equal('precondition_required');

        const deleteMissing = await agent.delete('/api/things/' + id).send({}).expect(428);
        expect(deleteMissing.body.code).to.equal('precondition_required');

        const deleteStale = await agent.delete('/api/things/' + id).send({ expectedRevision: 999 }).expect(409);
        expect(deleteStale.body.code).to.equal('revision_conflict');

        const stillThere = await agent.get('/api/things/' + id).expect(200);
        expect(stillThere.body.thing.content).to.equal('HTTP CAS target');
        expect(stillThere.body.thing.revision).to.equal(1);
    });
});
