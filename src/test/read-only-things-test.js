'use strict';

var helpers = require('./helpers.js');

/* global it:false */
/* global describe:false */
/* global before:false */
/* global after:false */

var expect = require('expect.js');
var MongoClient = require('mongodb').MongoClient;
var ObjectId = require('mongodb').ObjectId;
var config = require('../config.js');
var service = require('../services/thing-service.js');

describe('Read-only thing presentation (VR-203)', function () {
    var client;
    var db;
    var ownerId = 'vr203-owner';
    var thingId;

    before(async function () {
        await helpers.clearDatabase();
        client = await MongoClient.connect(config.databaseUrl);
        db = client.db();
        config.db = db;

        thingId = new ObjectId();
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
        await helpers.clearDatabase();
        await client.close();
    });

    it('does not enrich or persist defaults during list, single, or public reads', async function () {
        var id = String(thingId);
        var results = [
            (await service.getAll(ownerId, {}, 0, 10))[0],
            await service.get(ownerId, id),
            (await service.getAllPublic(ownerId, {}, 0, 10))[0],
            await service.getPublic(ownerId, id),
            await service.getPublicShared(id)
        ];

        results.forEach(function (result) {
            expect(result.externalContent).to.eql([]);
            expect(result.public).to.be(true);
            expect(result.shared).to.be(true);
            expect(result.archived).to.be(true);
            expect(result.sticky).to.be(true);
            expect(result.color).to.equal('default');
        });

        var stored = await db.collection('things').findOne({ _id: thingId });
        expect(Object.prototype.hasOwnProperty.call(stored, 'externalContent')).to.be(false);
        expect(stored.public).to.be(true);
        expect(stored.shared).to.be(true);
        expect(stored.archived).to.be(true);
        expect(stored.sticky).to.be(true);
        expect(Object.prototype.hasOwnProperty.call(stored, 'color')).to.be(false);
    });

    it('fails loudly without rewriting an unsupported stored color', async function () {
        var invalidId = new ObjectId();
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

        var error;
        try {
            await service.get(ownerId, String(invalidId));
        } catch (readError) {
            error = readError;
        }
        expect(error).to.be.ok();
        expect(error.code).to.equal('ERR_INVALID_NOTE_COLOR');
        expect((await db.collection('things').findOne({ _id: invalidId })).color).to.equal('red');
        await db.collection('things').deleteOne({ _id: invalidId });
    });

    it('preserves list visibility and array fields when MCP updates a legacy note missing optional fields', async function () {
        var mcpNotes = require('../services/mcp-note-service.js');
        var search = require('../services/search-service.js');
        var legacyId = new ObjectId();
        await db.collection('things').insertOne({
            _id: legacyId,
            ownerId: ownerId,
            content: 'Legacy note without defaults',
            revision: 1,
            createdAt: 3,
            modifiedAt: 3
        });

        var updated = await mcpNotes.updateNote(ownerId, {
            id: String(legacyId),
            expectedRevision: 1,
            color: 'mint'
        }, 'test-client');
        expect(updated.revision).to.equal(2);

        var stored = await db.collection('things').findOne({ _id: legacyId });
        expect(stored.archived).to.be(false);
        expect(stored.sticky).to.be(false);
        expect(stored.attachments).to.eql([]);
        expect(stored.tags).to.eql([]);
        expect(stored.externalContent).to.eql([]);

        var active = await service.getAll(ownerId, search.buildQuery({ archived: false }), 0, 10);
        expect(active.some(function (n) { return n._id === String(legacyId); })).to.be(true);
    });

    it('backfills missing archived fields in ensureIndexes so legacy notes remain listable', async function () {
        var thingsDb = require('../database/things.js');
        var search = require('../services/search-service.js');
        var legacyId = new ObjectId();
        await db.collection('things').insertOne({
            _id: legacyId,
            ownerId: ownerId,
            content: 'Legacy note without archived field',
            revision: 1,
            createdAt: 4,
            modifiedAt: 4
        });
        await db.collection('system_config').deleteOne({ _id: 'things-archived-backfilled' });

        await thingsDb.ensureIndexes();

        var stored = await db.collection('things').findOne({ _id: legacyId });
        expect(stored.archived).to.be(false);
        var active = await service.getAll(ownerId, search.buildQuery({ archived: false }), 0, 10);
        expect(active.some(function (n) { return n._id === String(legacyId); })).to.be(true);
        await db.collection('things').deleteOne({ _id: legacyId });
        await db.collection('system_config').deleteOne({ _id: 'things-archived-backfilled' });
    });

    it('excludes public/shared notes with deletedAt 0 or null from getPublicShared', async function () {
        var falsyDeletedValues = [0, null];
        for (var i = 0; i < falsyDeletedValues.length; i++) {
            var id = new ObjectId();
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

            var error;
            try {
                await service.getPublicShared(String(id));
            } catch (err) {
                error = err;
            }
            expect(error).to.be.ok();
            expect(error.message).to.equal('not found');
        }
    });
});