import assert from 'node:assert/strict';
import expect from 'expect.js';
import { ObjectId } from 'mongodb';
import type { Db, MongoClient } from 'mongodb';
import { createThings } from '../database/things.ts';
import type { Things } from '../database/things.ts';
import { updateNote } from '../services/mcp-note-service.ts';
import { buildQuery } from '../services/search-service.ts';
import { getThing, listPublic } from '../services/sharing-service.ts';
import { getAll, get } from '../services/thing-service.ts';
import { createUsers } from '../users.ts';
import type { Users } from '../users.ts';
import { clearDatabase, connectTestDb } from './helpers.ts';

describe('Read-only thing presentation (VR-203)', function () {
    let client: MongoClient;
    let db: Db;
    let ownerId: string;
    let things: Things;
    let users: Users;
    const thingId = new ObjectId();

    before(async function () {
        await clearDatabase();
        client = await connectTestDb();
        db = client.db();
        things = createThings(db);
        users = createUsers(db);
        await users.create('vr203-owner', 'owner@example.com', 'Owner', 'password123');
        ownerId = (await users.resolveUser('vr203-owner')).id;
        await db.collection('things').insertOne({
            _id: thingId,
            ownerId: ownerId,
            content: 'Missing preview https://example.com/',
            tags: [],
            attachments: [],
            createdAt: 1,
            modifiedAt: 1,
            public: true,
            shared: true,
            archived: true,
            sticky: true
        });
    });

    after(async function () {
        try {
            await clearDatabase();
        } finally {
            if (client) await client.close();
        }
    });

    it('does not enrich or persist defaults during list, single, or public reads', async function () {
        const id = String(thingId);
        const results = [
            (await getAll(things, ownerId, { scope: 'archived' }, 0, 10))[0],
            await get(things, ownerId, id),
            (await listPublic({ things, users }, ownerId, { mode: 'regex', skip: 0, limit: 10 }))[0],
            await getThing({ things, users }, ownerId, id),
            await getThing({ things, users }, 'shared', id)
        ];

        results.forEach(function (result) {
            expect(result.externalContent).to.eql([]);
            expect(result.public).to.be(true);
            expect(result.shared).to.be(true);
            expect(result.archived).to.be(true);
            expect(result.sticky).to.be(true);
            expect(result.color).to.equal('default');
        });

        const stored = await db.collection('things').findOne({ _id: thingId });
        assert.ok(stored);
        expect(Object.prototype.hasOwnProperty.call(stored, 'externalContent')).to.be(false);
        expect(stored.public).to.be(true);
        expect(stored.shared).to.be(true);
        expect(stored.archived).to.be(true);
        expect(stored.sticky).to.be(true);
        expect(Object.prototype.hasOwnProperty.call(stored, 'color')).to.be(false);
    });

    it('fails loudly without rewriting an unsupported stored color', async function () {
        const invalidId = new ObjectId();
        await db.collection('things').insertOne({
            _id: invalidId,
            ownerId: ownerId,
            content: 'Invalid stored color',
            tags: [],
            attachments: [],
            createdAt: 2,
            modifiedAt: 2,
            color: 'red'
        });

        await assert.rejects(get(things, ownerId, String(invalidId)), { code: 'ERR_INVALID_NOTE_COLOR' });
        const invalid = await db.collection('things').findOne({ _id: invalidId });
        assert.ok(invalid);
        expect(invalid.color).to.equal('red');
        await db.collection('things').deleteOne({ _id: invalidId });
    });

    it('preserves list visibility and array fields when MCP updates a legacy note missing optional fields', async function () {
        const legacyId = new ObjectId();
        await db.collection('things').insertOne({
            _id: legacyId,
            ownerId: ownerId,
            content: 'Legacy note without defaults',
            revision: 1,
            createdAt: 3,
            modifiedAt: 3
        });

        const updated = await updateNote(things, ownerId, {
            id: String(legacyId),
            expectedRevision: 1,
            color: 'mint'
        }, 'test-client');
        expect(updated.revision).to.equal(2);

        const stored = await db.collection('things').findOne({ _id: legacyId });
        assert.ok(stored);
        expect(stored.archived).to.be(false);
        expect(stored.sticky).to.be(false);
        expect(stored.attachments).to.eql([]);
        expect(stored.tags).to.eql([]);
        expect(stored.externalContent).to.eql([]);

        const active = await getAll(things, ownerId, buildQuery({ archived: false }), 0, 10);
        expect(active.some(function (n) { return n._id === String(legacyId); })).to.be(true);
    });

    it('excludes public/shared notes with deletedAt 0 or null from getPublicShared', async function () {
        const falsyDeletedValues = [0, null];
        for (let i = 0; i < falsyDeletedValues.length; i++) {
            const id = new ObjectId();
            await db.collection('things').insertOne({
                _id: id,
                ownerId: ownerId,
                content: 'Falsy deleted note',
                tags: [],
                attachments: [],
                createdAt: 5 + i,
                modifiedAt: 5 + i,
                public: true,
                shared: true,
                archived: false,
                sticky: false,
                deletedAt: falsyDeletedValues[i]
            });

            await assert.rejects(getThing({ things, users }, 'shared', String(id)), { message: 'not found' });
        }
    });
});
