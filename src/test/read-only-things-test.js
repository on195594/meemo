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
    });
});