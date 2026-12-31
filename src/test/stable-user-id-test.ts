import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Db, MongoClient } from 'mongodb';
import request from 'supertest';
import { createApp } from '../http/app.ts';
import { createUsers } from '../users.ts';
import { clearDatabase, connectTestDb } from './helpers.ts';

describe('Stable user identity across HTTP, MongoDB and storage', () => {
    let client: MongoClient;
    let db: Db;
    let app: ReturnType<typeof createApp>;
    let attachmentDir: string;
    let alice: ReturnType<typeof request.agent>;
    let bob: ReturnType<typeof request.agent>;
    let id: string;
    const username = 'alice';
    const displayName = 'Alice Example';
    const password = 'Password123!';
    const origin = (process.env.APP_ORIGIN || 'http://localhost').replace(/\/+$/, '');

    before(async () => {
        await clearDatabase();
        client = await connectTestDb();
        db = client.db();
        attachmentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-identity-'));
        app = createApp({ db, attachmentDir, sessionMemory: true, sessionSecret: 'test' });
        const users = createUsers(db);
        await users.create(username, 'alice@example.com', displayName, password);
        await users.create('bob', 'bob@example.com', 'Bob', password);
        id = (await users.resolveUser(username)).id;
        alice = request.agent(app);
        bob = request.agent(app);
        await alice.post('/api/login').send({ username, password }).expect(200);
        await bob.post('/api/login').send({ username: 'bob', password }).expect(200);
    });

    after(async () => {
        try {
            if (attachmentDir) fs.rmSync(attachmentDir, { recursive: true, force: true });
            if (client) await clearDatabase();
        } finally {
            await client?.close();
        }
    });

    it('uses the same stable ID for the profile, upload directory and private file URL', async () => {
        const profile = await alice.get('/api/profile').expect(200);
        assert.match(id, /^[a-f0-9]{24}$/);
        assert.deepEqual(profile.body.user, { id, username, displayName, email: 'alice@example.com' });
        const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d4b0000000049454e44ae426082', 'hex');
        const upload = await alice.post('/api/files').attach('file', png, 'photo.png').expect(201);
        const { identifier } = upload.body;
        assert.deepEqual(fs.readFileSync(path.join(attachmentDir, id, identifier)), png);
        assert.equal(fs.existsSync(path.join(attachmentDir, username, identifier)), false);

        const { body: { thing } } = await alice.post('/api/things')
            .send({ content: 'Photo [photo.png]', attachments: [upload.body] }).expect(201);
        assert.equal(thing.ownerId, id);
        const url = `/api/files/${id}/${thing._id}/${identifier}`;
        await alice.get(url).expect(200).expect('X-Content-Type-Options', 'nosniff');
        await bob.get(url).expect(403);
    });

    it('scopes notes, derived tags and settings to the stable ID', async () => {
        const created = await alice.post('/api/things').send({ content: 'Private #testtag' }).expect(201);
        assert.equal(created.body.thing.ownerId, id);
        const tags = await alice.get('/api/tags').expect(200);
        assert.deepEqual(tags.body.tags, [{ name: 'testtag', usage: 1, ownerId: id }]);
        await bob.get('/api/tags').expect(200, { tags: [] });

        const settings = { title: 'Alice Space', publicBackground: false };
        await alice.post('/api/settings').send({ settings }).expect(202);
        await alice.get('/api/settings').expect(200, { settings });
        assert.deepEqual((await db.collection('settings').findOne({ ownerId: id }))?.value, settings);
        assert.notEqual((await bob.get('/api/settings').expect(200)).body.settings.title, settings.title);
    });

    it('resolves public profiles, notes and RSS by username or ID without exposing private notes', async () => {
        const content = 'Public note for world';
        const { body: { thing } } = await alice.post('/api/things').send({ content }).expect(201);
        await alice.put('/api/things/' + thing._id).send({ content, expectedRevision: thing.revision, public: true }).expect(201);
        await alice.post('/api/things').send({ content: 'Do not publish' }).expect(201);

        for (const key of [username, id]) {
            await request(app).get('/api/users/' + key).expect(200, { user: { id, username, displayName } });
            const url = `/api/public/${key}/things`;
            const list = await request(app).get(url).expect(200);
            assert.deepEqual(list.body.things.map((row: { _id: string }) => row._id), [thing._id]);
            const single = await request(app).get(url + '/' + thing._id).expect(200);
            assert.equal(single.body.thing.content, content);
            const feed = await request(app).get('/api/rss/' + key).expect(200).expect('Content-Type', /application\/rss\+xml/);
            assert.ok(feed.text.includes(`${origin}/shared/${thing._id}</guid>`));
            assert.ok(feed.text.includes(`${displayName} (${username})`));
            assert.doesNotMatch(feed.text, /Do not publish|\/blog\/TODO/);
        }
        await request(app).get('/api/users/nonexistentuser').expect(404);
    });

    it('renders empty notes and relative media links safely in RSS', async () => {
        const notes = ['', 'Attachment note\n![img](/api/files/alice/test.png)'].map(content => ({
            ownerId: id, content, attachments: [], tags: [], public: true, shared: false,
            archived: false, sticky: false, createdAt: Date.now(), modifiedAt: Date.now()
        }));
        const collection = db.collection('things');
        const ids = Object.values((await collection.insertMany(notes)).insertedIds);
        try {
            const { text } = await request(app).get('/api/rss/' + username).expect(200);
            assert.match(text, /Untitled note/);
            assert.ok(text.includes(`src="${origin}/api/files/alice/test.png"`));
            for (const noteId of ids) assert.ok(text.includes('/shared/' + noteId));
        } finally {
            await collection.deleteMany({ _id: { $in: ids } });
        }
    });
});
