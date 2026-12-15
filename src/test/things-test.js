'use strict';

var helpers = require('./helpers.js');

/* global it:false */
/* global describe:false */

var expect = require('expect.js'),
    logic = require('../services/thing-service.js');

function extractURLs(content) {
    return logic.deriveContentFields(content).externalContent.map(function (item) { return item.url; });
}

function extractTags(content) {
    return logic.deriveContentFields(content).tags;
}

describe('Things', function () {
    describe('link extraction',  function () {
        it('succeeds with one url', function () {
            var test = 'Some content with a url https://example.com/';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(1);
            expect(urls[0]).to.equal('https://example.com/');
        });

        it('succeeds with multiple urls on one line', function () {
            var test = 'Some content with a url https://example.com/ and https://example.com/timestwo with even more https://example.com/cheerio.html bar';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(3);
            expect(urls[0]).to.equal('https://example.com/');
            expect(urls[1]).to.equal('https://example.com/timestwo');
            expect(urls[2]).to.equal('https://example.com/cheerio.html');
        });

        it('succeeds with multiple urls on multiple lines', function () {
            var test = 'Some content with a url https://example.com/ and https://example.com/timestwo with \n even more https://example.com/cheerio.html bar';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(3);
            expect(urls[0]).to.equal('https://example.com/');
            expect(urls[1]).to.equal('https://example.com/timestwo');
            expect(urls[2]).to.equal('https://example.com/cheerio.html');
        });

        it('filters out duplicate links', function () {
            var test = 'Some content with a url https://example.com/cheerio.html and https://example.com/timestwo with \n even more https://example.com/cheerio.html bar';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(2);
            expect(urls[0]).to.equal('https://example.com/cheerio.html');
            expect(urls[1]).to.equal('https://example.com/timestwo');
        });

        it('succeeds with multiple urls and #', function () {
            var test = 'Some content with a url https://example.com/#/ and https://example.com/time#stwo with even more https://example.com/cheerio.html#11 https://example.com/cheerio.html#11/give_me_more bar';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(4);
            expect(urls[0]).to.equal('https://example.com/#/');
            expect(urls[1]).to.equal('https://example.com/time#stwo');
            expect(urls[2]).to.equal('https://example.com/cheerio.html#11');
            expect(urls[3]).to.equal('https://example.com/cheerio.html#11/give_me_more');
        });

        it('does not extract urls from inline code blocks', function () {
            var test = 'Some code `content with a url https://example.com/` end';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(0);
        });

        it('does not extract urls from code blocks', function () {
            var test = 'Some code \n ```content with a url https://example.com/``` \n end';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(0);
        });

        it('does not extract markdown links', function () {
            var test = 'Test https://example.com/#/ spacer [Emphasis](#Emphasis) foobar [some link](https://example.com/#/)';

            var urls = extractURLs(test);
            expect(urls.length).to.equal(1);
        });
    });

    describe('tag extraction',  function () {
        it('succeeds with one tag', function () {
            var test = 'Hello #tag there!';

            var tags = extractTags(test);
            expect(tags.length).to.equal(1);
            expect(tags[0]).to.equal('tag');
        });

        it('succeeds with an umlaut tag', function () {
            var test = 'Kochen in der #küche!';

            var tags = extractTags(test);
            expect(tags.length).to.equal(1);
            expect(tags[0]).to.equal('küche');
        });

        it('succeeds with Chinese tags', function () {
            var test = '这是工作笔记 #工作 #学习_重点 #深度学习 结束';

            var tags = extractTags(test);
            expect(tags.length).to.equal(3);
            expect(tags[0]).to.equal('工作');
            expect(tags[1]).to.equal('学习_重点');
            expect(tags[2]).to.equal('深度学习');
        });

        it('succeeds with a tag starting with numbers', function () {
            var test = 'Hello #1337tag there!';

            var tags = extractTags(test);
            expect(tags.length).to.equal(1);
            expect(tags[0]).to.equal('1337tag');
        });

        it('succeeds with multiple tags', function () {
            var test = 'Hello #tag there! more #foobar #house tags';

            var tags = extractTags(test);
            expect(tags.length).to.equal(3);
            expect(tags[0]).to.equal('tag');
            expect(tags[1]).to.equal('foobar');
            expect(tags[2]).to.equal('house');
        });

        it('succeeds with multiple tags on multiple lines', function () {
            var test = 'Hello #tag there! more #foobar #house tags \n #other tags in #second line';

            var tags = extractTags(test);
            expect(tags.length).to.equal(5);
            expect(tags[0]).to.equal('tag');
            expect(tags[1]).to.equal('foobar');
            expect(tags[2]).to.equal('house');
            expect(tags[3]).to.equal('other');
            expect(tags[4]).to.equal('second');
        });

        it('succeeds with multiple tags together', function () {
            var test = 'Hello #tag there! more #foobar#house tags';

            var tags = extractTags(test);
            expect(tags.length).to.equal(3);
            expect(tags[0]).to.equal('tag');
            expect(tags[1]).to.equal('foobar');
            expect(tags[2]).to.equal('house');
        });

        it('ignores # in urls', function () {
            var test = 'Hello #tag there! more https://example.com/#11/52.5194/13.3456 tags';

            var tags = extractTags(test);
            expect(tags.length).to.equal(1);
            expect(tags[0]).to.equal('tag');
        });

        it('extract tags from urls ending with a tag in multiple urls', function () {
            var test = 'Hello #tag there! more https://example.com/#11/52.5194/13.3456 tags foo  https://example.com/#11/52.5194/13.3456#bar';

            var tags = extractTags(test);
            expect(tags.length).to.equal(2);
            expect(tags[0]).to.equal('tag');
            expect(tags[1]).to.equal('bar');
        });

        it('succeeds for tags at the beginning', function () {
            var test = '#nad #and #we #do #this #more #often #so #we #can #produce #a #hell #of #a #lot #schlagworte';

            var tags = extractTags(test);
            expect(tags.length).to.equal(17);
            expect(tags).to.eql(['nad', 'and', 'we', 'do', 'this', 'more', 'often', 'so', 'we', 'can', 'produce', 'a', 'hell', 'of', 'a', 'lot', 'schlagworte' ]);
        });

        it('succeeds for tags starting with other tags', function () {
            var test = '#nad #and #we #do #this#more #often #so #we #can #produce#a#hell #of #a #lot #schlagworte';

            var tags = extractTags(test);
            expect(tags.length).to.equal(17);
            expect(tags).to.eql(['nad', 'and', 'we', 'do', 'this', 'more', 'often', 'so', 'we', 'can', 'produce', 'a', 'hell', 'of', 'a', 'lot', 'schlagworte' ]);
        });

        it('does not extract tags from inline code blocks', function () {
            var test = 'Some code `content with a #toggly tag` end';

            var tags = extractTags(test);
            expect(tags.length).to.equal(0);
        });

        it('does not extract tags from code blocks', function () {
            var test = 'Some code \n ```content with a #taggly tag``` \n end';

            var tags = extractTags(test);
            expect(tags.length).to.equal(0);
        });

        it('persists extracted links as unknown external content without enrichment', function () {
            expect(logic.deriveContentFields('See https://example.com/a.png and #Work')).to.eql({
                tags: ['work'],
                externalContent: [{ url: 'https://example.com/a.png', type: logic.TYPE_UNKNOWN }]
            });
        });
    });

    describe('richContent',  function () {
        var USER_ID = 'testUserId';

        it('shortens long URLs', async function () {
            var longUrl = 'https://example.com/nebulade/status/761263459120115716/761263459120115716/761263459120115716/?bar=bazhashsometihg=foo#more=so';
            var content = 'Hello this is a too long url ' + longUrl + ' yeah';
            var thing = {
                tags: extractTags(content),
                externalContent: [{ type: logic.TYPE_UNKNOWN, url: longUrl }],
                attachments: [],
                content: content,
            };
            var result = await logic.facelift(USER_ID, thing);
            expect(result).to.equal('Hello this is a too long url [example.com/nebulade/status/761263459120...](' + longUrl + ') yeah');
        });

        it('renders persisted image external content inline', function () {
            var url = 'https://example.com/a.png';
            var result = logic.facelift(USER_ID, {
                tags: [],
                externalContent: [{ type: logic.TYPE_IMAGE, url: url }],
                attachments: [],
                content: 'pic ' + url
            });
            expect(result).to.equal('pic ![' + url + '](' + url + ')');
        });

        it('succeeds for tags starting at the beginning', async function () {
            var content = '#nad #and #we #do #this #more #often #So #we #can #produce #a #hell #of #a #lot #schlagworte';
            var thing = {
                tags: extractTags(content),
                externalContent: [],
                attachments: [],
                content: content,
            };
            var result = await logic.facelift(USER_ID, thing);
            expect(result).to.equal('[#nad](#search?#nad) [#and](#search?#and) [#we](#search?#we) [#do](#search?#do) [#this](#search?#this) [#more](#search?#more) [#often](#search?#often) [#so](#search?#so) [#we](#search?#we) [#can](#search?#can) [#produce](#search?#produce) [#a](#search?#a) [#hell](#search?#hell) [#of](#search?#of) [#a](#search?#a) [#lot](#search?#lot) [#schlagworte](#search?#schlagworte)');
        });

        it('succeeds for tags starting with other tags', async function () {
            var content = '#nad #more#often#so #we';
            var thing = {
                tags: extractTags(content),
                externalContent: [],
                attachments: [],
                content: content,
            };
            var result = await logic.facelift(USER_ID, thing);
            expect(result).to.equal('[#nad](#search?#nad) [#more](#search?#more)[#often](#search?#often)[#so](#search?#so) [#we](#search?#we)');
        });

        it('deduplicates repeated and adjacent identical tags cleanly', async function () {
            var content = '#a#a #work #Work';
            var thing = {
                tags: extractTags(content),
                externalContent: [],
                attachments: [],
                content: content,
            };
            var result = await logic.facelift(USER_ID, thing);
            expect(result).to.equal('[#a](#search?#a)[#a](#search?#a) [#work](#search?#work) [#work](#search?#work)');
        });

        it('succeeds for attachments with special regex characters in fileName', async function () {
            var fileName = 'file [1] (test) + foo*.png';
            var thing = {
                _id: '507f1f77bcf86cd799439011',
                tags: [],
                externalContent: [],
                attachments: [{
                    fileName: fileName,
                    identifier: 'ident-123.png',
                    type: logic.TYPE_IMAGE
                }],
                content: 'Here is an image: [' + fileName + ']'
            };
            var result = await logic.facelift(USER_ID, thing);
            expect(result).to.contain('![/api/files/' + USER_ID + '/' + thing._id + '/ident-123.png](/api/files/' + USER_ID + '/' + thing._id + '/ident-123.png)');
        });

        it('preserves WikiLink spans without rewriting attachment names or tags inside brackets', async function () {
            var fileName = 'diagram.png';
            var thing = {
                _id: '507f1f77bcf86cd799439011',
                tags: ['work'],
                externalContent: [],
                attachments: [{
                    fileName: fileName,
                    identifier: 'ident-diagram.png',
                    type: logic.TYPE_IMAGE
                }],
                content: 'See [[diagram.png]] and [[Note #work]] alongside [' + fileName + '] and #work'
            };
            var result = await logic.facelift(USER_ID, thing);
            expect(result).to.contain('[[diagram.png]]');
            expect(result).to.contain('[[Note #work]]');
            expect(result).to.contain('![/api/files/' + USER_ID + '/' + thing._id + '/ident-diagram.png]');
            expect(result).to.contain('[#work](#search?#work)');
        });
    });

    describe('HTTP /api/things and shared note routes', function () {
        var MongoClient = require('mongodb').MongoClient;
        var request = require('supertest');
        var config = require('../config.js');
        var users = require('../users.js');
        var createApp = require('../http/app.js');
        var dbClient;
        var previousDb;
        var app;
        var aliceAgent;
        var bobAgent;

        before(async function () {
            previousDb = config.db;
            await helpers.clearDatabase();
            dbClient = await MongoClient.connect(config.databaseUrl);
            config.db = dbClient.db();
            await users.create('httpalice', 'httpalice@example.com', 'HTTP Alice', 'password123');
            await users.create('httpbob', 'httpbob@example.com', 'HTTP Bob', 'password123');
            app = createApp({ sessionMemory: true, sessionSecret: 'things-http-test-secret' });
            aliceAgent = request.agent(app);
            bobAgent = request.agent(app);
            await aliceAgent.post('/api/login').send({ username: 'httpalice', password: 'password123' }).expect(200);
            await bobAgent.post('/api/login').send({ username: 'httpbob', password: 'password123' }).expect(200);
        });

        after(async function () {
            try {
                await helpers.clearDatabase();
            } finally {
                if (dbClient) await dbClient.close();
                config.db = previousDb;
            }
        });

        it('isolates GET /api/things/:id across users and rejects malformed ObjectIds', async function () {
            var created = await aliceAgent.post('/api/things').send({ content: 'Alice secret note' }).expect(201);
            var id = created.body.thing._id;

            await aliceAgent.get('/api/things/' + id).expect(200);
            var crossUser = await bobAgent.get('/api/things/' + id).expect(404);
            expect(crossUser.body.code).to.equal('not_found');

            var invalidId = await aliceAgent.get('/api/things/not-an-object-id').expect(400);
            expect(invalidId.body.code).to.equal('invalid_request');
        });

        it('filters GET /api/things by sticky and query string end-to-end', async function () {
            var sticky = await aliceAgent.post('/api/things').send({ content: '置顶计划 #roadmap' }).expect(201);
            await aliceAgent.put('/api/things/' + sticky.body.thing._id).send({
                content: '置顶计划 #roadmap',
                sticky: true,
                expectedRevision: sticky.body.thing.revision
            }).expect(201);
            await aliceAgent.post('/api/things').send({ content: '普通记录 #notes' }).expect(201);

            var stickyList = await aliceAgent.get('/api/things?sticky=true').expect(200);
            expect(stickyList.body.things.map(function (t) { return t._id; })).to.eql([sticky.body.thing._id]);

            var filtered = await aliceAgent.get('/api/things').query({ filter: '置顶 #roadmap' }).expect(200);
            expect(filtered.body.things.map(function (t) { return t._id; })).to.eql([sticky.body.thing._id]);
        });

        it('serves shared notes on GET /api/public/shared/things/:thingId while blocking non-shared notes', async function () {
            var created = await aliceAgent.post('/api/things').send({ content: 'Shared note body' }).expect(201);
            var id = created.body.thing._id;

            await request(app).get('/api/public/shared/things/' + id).expect(403);

            await aliceAgent.put('/api/things/' + id).send({
                content: 'Shared note body',
                shared: true,
                expectedRevision: created.body.thing.revision
            }).expect(201);

            var sharedRes = await request(app).get('/api/public/shared/things/' + id).expect(200);
            expect(sharedRes.body.thing._id).to.equal(id);
            expect(sharedRes.body.thing.content).to.equal('Shared note body');
        });

        it('derives exact owner-isolated tag usage through add, edit/archive, and delete', async function () {
            var first = await logic.add('tag-owner-a', '#same #same', []);
            await logic.add('tag-owner-b', '#same', []);
            expect(await logic.getTags('tag-owner-a')).to.eql([
                { ownerId: 'tag-owner-a', name: 'same', usage: 2 }
            ]);

            var updatedFirst = await logic.put(
                'tag-owner-a', first._id, '#other', [], false, false, true, false, undefined, first.revision
            );
            expect(await logic.getTags('tag-owner-a')).to.eql([
                { ownerId: 'tag-owner-a', name: 'other', usage: 1 }
            ]);
            expect(await logic.getTags('tag-owner-b')).to.eql([
                { ownerId: 'tag-owner-b', name: 'same', usage: 1 }
            ]);

            await logic.del('tag-owner-a', first._id, updatedFirst.revision);
            expect(await logic.getTags('tag-owner-a')).to.eql([]);
        });

        it('paginates with keyset cursor across pinned boundary and equal-modifiedAt ties cleanly', async function () {
            var thingsDb = require('../database/things.js');
            var ObjectId = require('mongodb').ObjectId;
            var owner = 'cursor-boundary-owner';
            var docs = [1, 2, 3, 4, 5, 6].map(function (suffix) {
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
            await thingsDb.getUnifiedCollection().insertMany(docs);
            await users.create(owner, owner + '@example.com', 'Cursor Owner', 'password123');
            var resolvedOwner = await users.resolveUser(owner);
            await thingsDb.getUnifiedCollection().updateMany(
                { ownerId: owner },
                { $set: { ownerId: resolvedOwner.id } }
            );
            var cursorAgent = request.agent(app);
            await cursorAgent.post('/api/login').send({ username: owner, password: 'password123' }).expect(200);

            try {
                var p1 = await cursorAgent.get('/api/things?limit=2').expect(200);
                expect(p1.body.things.map(function (t) { return t._id; })).to.eql([
                    '000000000000000000000105',
                    '000000000000000000000102'
                ]);
                expect(p1.body.nextCursor).to.be.a('string');

                var p2 = await cursorAgent.get('/api/things').query({ limit: 2, cursor: p1.body.nextCursor }).expect(200);
                expect(p2.body.things.map(function (t) { return t._id; })).to.eql([
                    '000000000000000000000106',
                    '000000000000000000000104'
                ]);
                expect(p2.body.nextCursor).to.be.a('string');

                // Exact multiple of limit on the final page yields nextCursor: null.
                var p3 = await cursorAgent.get('/api/things').query({ limit: 2, cursor: p2.body.nextCursor }).expect(200);
                expect(p3.body.things.map(function (t) { return t._id; })).to.eql([
                    '000000000000000000000103',
                    '000000000000000000000101'
                ]);
                expect(p3.body.nextCursor).to.be(null);
            } finally {
                await thingsDb.getUnifiedCollection().deleteMany({ ownerId: resolvedOwner.id });
                await config.db.collection('users').deleteOne({ _id: new ObjectId(resolvedOwner.id) });
            }
        });

        it('keeps keyset cursor pagination drift-free across create and delete mutations (including boundary deletion)', async function () {
            var thingsDb = require('../database/things.js');
            var ObjectId = require('mongodb').ObjectId;
            var owner = 'cursor-drift-owner';
            await users.create(owner, owner + '@example.com', 'Drift Owner', 'password123');
            var resolved = await users.resolveUser(owner);
            var driftAgent = request.agent(app);
            await driftAgent.post('/api/login').send({ username: owner, password: 'password123' }).expect(200);

            try {
                var docs = Array.from({ length: 6 }, function (_, i) {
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
                await thingsDb.getUnifiedCollection().insertMany(docs);

                var page1 = await driftAgent.get('/api/things?limit=3').expect(200);
                expect(page1.body.things.map(function (t) { return t.content; })).to.eql(['item-6', 'item-5', 'item-4']);

                // Create a new note, delete a page-1 note, and delete the cursor boundary item itself.
                var created = await driftAgent.post('/api/things').send({ content: 'item-new' }).expect(201);
                await driftAgent.delete('/api/things/' + page1.body.things[0]._id).send({ expectedRevision: 1 }).expect(200);
                await driftAgent.delete('/api/things/' + page1.body.things[2]._id).send({ expectedRevision: 1 }).expect(200);

                var page2 = await driftAgent.get('/api/things').query({ limit: 3, cursor: page1.body.nextCursor }).expect(200);
                expect(page2.body.things.map(function (t) { return t.content; })).to.eql(['item-3', 'item-2', 'item-1']);
                expect(page2.body.nextCursor).to.be(null);
                expect(page2.body.things.some(function (t) { return t._id === created.body.thing._id; })).to.be(false);
            } finally {
                await thingsDb.getUnifiedCollection().deleteMany({ ownerId: resolved.id });
                await config.db.collection('users').deleteOne({ _id: new ObjectId(resolved.id) });
            }
        });

        it('rejects malformed cursors and unsupported cursor combinations while preserving legacy skip', async function () {
            var thingsDb = require('../database/things.js');
            var ObjectId = require('mongodb').ObjectId;
            var createdIds = [];
            try {
                var n1 = await aliceAgent.post('/api/things').send({ content: 'cursor validation note 1' }).expect(201);
                var n2 = await aliceAgent.post('/api/things').send({ content: 'cursor validation note 2' }).expect(201);
                createdIds.push(new ObjectId(n1.body.thing._id), new ObjectId(n2.body.thing._id));

                await aliceAgent.get('/api/things?cursor=not-a-cursor').expect(400)
                    .then(function (res) { expect(res.body.code).to.equal('invalid_request'); });

                var firstPage = await aliceAgent.get('/api/things?limit=1').expect(200);
                var validCursor = firstPage.body.nextCursor;
                expect(validCursor).to.be.a('string');

                await aliceAgent.get('/api/things').query({ cursor: validCursor, mode: 'text', filter: 'cursor' }).expect(400)
                    .then(function (res) { expect(res.body.code).to.equal('invalid_request'); });

                await aliceAgent.get('/api/things').query({ cursor: validCursor, skip: 1 }).expect(400)
                    .then(function (res) { expect(res.body.code).to.equal('invalid_request'); });

                // Backwards-compatible offset skip without cursor still works.
                var legacySkipped = await aliceAgent.get('/api/things?skip=1&limit=10').expect(200);
                expect(legacySkipped.body.things.length).to.be.greaterThan(0);
            } finally {
                if (createdIds.length) {
                    await thingsDb.getUnifiedCollection().deleteMany({ _id: { $in: createdIds } });
                }
            }
        });
    });

    describe('facelift', function () {
        it('ignores null or URL-less externalContent entries', function () {
            var rendered = logic.facelift('user-1', {
                _id: 'note-1',
                content: 'hello https://example.com/',
                externalContent: [null, {}, { type: 'link' }, { type: 'link', url: '' }]
            });
            expect(rendered).to.equal('hello https://example.com/');
        });
    });

    describe('deriveContentFields', function () {
        it('extracts tags and links across large multi-paragraph notes linearly', function () {
            var paragraphs = Array.from({ length: 2000 }, function (_, i) {
                return 'Paragraph ' + i + ' content';
            });
            paragraphs.push('Tail with #alpha https://example.com/a and #beta https://example.com/b');
            var derived = logic.deriveContentFields(paragraphs.join('\n\n'));
            expect(derived.tags).to.eql(['alpha', 'beta']);
            expect(derived.externalContent).to.eql([
                { url: 'https://example.com/a', type: 'unknown' },
                { url: 'https://example.com/b', type: 'unknown' }
            ]);
        });
    });
});
