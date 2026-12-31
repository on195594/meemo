import assert from 'node:assert/strict';
import expect from 'expect.js';
import type { Db, MongoClient } from 'mongodb';
import supertest from 'supertest';
import { createThings } from '../database/things.ts';
import type { Thing, Things } from '../database/things.ts';
import { createApp } from '../http/app.ts';
import { buildQuery } from '../services/search-service.ts';
import { add, put, getAll } from '../services/thing-service.ts';
import { searchNotes } from '../services/mcp-note-service.ts';
import { clearDatabase, connectTestDb } from './helpers.ts';

describe('MongoDB $text Full-Text Index and Search (Task 3)', function () {
    let dbClient: MongoClient;
    let db: Db;
    let databaseThings: Things;
    let app: ReturnType<typeof createApp>;
    const testUserA = 'search-text-user-a-' + Date.now();
    const testUserB = 'search-text-user-b-' + Date.now();

    before(async function () {
        await clearDatabase();
        dbClient = await connectTestDb();
        db = dbClient.db();
        databaseThings = createThings(db);

        await databaseThings.ensureIndexes();
        app = createApp({ db, sessionMemory: true, sessionSecret: 'text-search-test' });
    });

    after(async function () {
        try {
            await clearDatabase();
        } finally {
            if (dbClient) await dbClient.close();
        }
    });

    describe('MongoDB $text stemming, scoring, and sorting', function () {
        let noteDocA: Thing;
        let noteDocB: Thing;
        let noteDocSticky: Thing;

        before(async function () {
            // noteDocA: contains word writing (English stemming matches query "writes")
            noteDocA = await add(databaseThings, testUserA, { content: 'We are writing extensive documentation for search features #docs', attachments: [] });

            // noteDocB: contains multiple occurrences of benchmark to test higher textScore
            noteDocB = await add(databaseThings, testUserA, { content: 'The benchmark suite runs benchmark performance benchmark tests', attachments: [] });

            // noteDocSticky: sticky note with lower keyword density
            const stickyCreated = await add(databaseThings, testUserA, { content: 'Sticky note mentioning benchmark once', attachments: [] });
            noteDocSticky = await put(databaseThings, testUserA, stickyCreated._id, { ...stickyCreated, sticky: true, expectedRevision: stickyCreated.revision });

            // Note belonging to another user to verify owner isolation
            await add(databaseThings, testUserB, { content: 'benchmark writes note by user b', attachments: [] });
        });

        it('demonstrates English Porter stemming with $text vs regex failure', async function () {
            // Text mode search for "writes" matches "writing"
            const textQuery = buildQuery({ filter: 'writes', mode: 'text' });
            const textResults = await getAll(databaseThings, testUserA, textQuery, 0, 10);

            expect(textResults.length).to.be.greaterThan(0);
            expect(textResults.some(function (n) { return n._id === noteDocA._id; })).to.be(true);
            expect(textResults[0]).to.have.property('score');
            expect(textResults[0].score).to.be.greaterThan(0);

            // Regex mode search for "writes" does not match "writing"
            const regexQuery = buildQuery({ filter: 'writes', mode: 'regex' });
            const regexResults = await getAll(databaseThings, testUserA, regexQuery, 0, 10);
            expect(regexResults.length).to.be(0);
        });

        it('ranks results by sticky first, then textScore descending', async function () {
            const textQuery = buildQuery({ filter: 'benchmark', mode: 'text' });
            const results = await getAll(databaseThings, testUserA, textQuery, 0, 10);

            expect(results.length).to.be(2);
            // Sticky note appears first despite lower density
            expect(results[0]._id).to.be(noteDocSticky._id);
            expect(results[0].sticky).to.be(true);
            expect(results[0]).to.have.property('score');

            // Non-sticky note appears second with its score
            expect(results[1]._id).to.be(noteDocB._id);
            expect(results[1].sticky).to.be(false);
            expect(results[1]).to.have.property('score');
        });

        it('enforces owner isolation during full-text search', async function () {
            const textQuery = buildQuery({ filter: 'benchmark', mode: 'text' });
            const userBResults = await getAll(databaseThings, testUserB, textQuery, 0, 10);

            expect(userBResults.length).to.be(1);
            expect(userBResults[0].ownerId).to.be(testUserB);
        });

        it('supports mixed tag filter with text search in database layer', async function () {
            const query = buildQuery({ filter: '#docs writing', mode: 'text' });
            const results = await getAll(databaseThings, testUserA, query, 0, 10);

            expect(results.length).to.be(1);
            expect(results[0]._id).to.be(noteDocA._id);
        });

        it('clarifies multi-term search contract: regex requires all terms (AND), text ranks by relevance', async function () {
            // Note containing both words
            const noteBoth = await add(databaseThings, testUserA, { content: 'multi-term test: alpha bravo together', attachments: [] });
            // Note containing only alpha
            const noteAlpha = await add(databaseThings, testUserA, { content: 'multi-term test: only alpha here', attachments: [] });

            // In regex mode: "alpha bravo" requires both terms
            const regexQuery = buildQuery({ filter: 'alpha bravo', mode: 'regex' });
            const regexResults = await getAll(databaseThings, testUserA, regexQuery, 0, 10);
            expect(regexResults.length).to.be(1);
            expect(regexResults[0]._id).to.be(noteBoth._id);

            // In text mode: "alpha bravo" matches both, but note with both terms has higher relevance score
            const textQuery = buildQuery({ filter: 'alpha bravo', mode: 'text' });
            const textResults = await getAll(databaseThings, testUserA, textQuery, 0, 10);
            expect(textResults.length).to.be(2);
            expect(textResults[0]._id).to.be(noteBoth._id);
            expect(textResults[1]._id).to.be(noteAlpha._id);
            assert.ok(textResults[0].score && textResults[1].score);
            expect(textResults[0].score).to.be.greaterThan(textResults[1].score);

            // In both modes: quoted phrase '"alpha bravo"' requires the continuous phrase
            const quotedRegex = buildQuery({ filter: '"alpha bravo"', mode: 'regex' });
            const quotedRegexResults = await getAll(databaseThings, testUserA, quotedRegex, 0, 10);
            expect(quotedRegexResults.length).to.be(1);
            expect(quotedRegexResults[0]._id).to.be(noteBoth._id);

            const quotedText = buildQuery({ filter: '"alpha bravo"', mode: 'text' });
            const quotedTextResults = await getAll(databaseThings, testUserA, quotedText, 0, 10);
            expect(quotedTextResults.length).to.be(1);
            expect(quotedTextResults[0]._id).to.be(noteBoth._id);
        });

        it('uses literal regex terms, Chinese substrings and AND without widening invalid tag searches', async function () {
            const literal = await add(databaseThings, testUserA, { content: '实施文档 c++ (v2.0) [test]? 新架构', attachments: [] });
            await add(databaseThings, testUserA, { content: '文档 cc v2a0 t', attachments: [] });
            for (const filter of ['文档 架构', 'c++ (v2.0) [test]?']) {
                const rows = await databaseThings.getAll(testUserA, buildQuery({ filter }), 0, 10);
                assert.deepEqual(rows.map(row => row._id), [literal._id]);
            }
            for (const mode of ['text', 'regex'] as const) {
                const rows = await databaseThings.getAll(testUserA, buildQuery({ filter: '#-foo', mode }), 0, 10);
                assert.deepEqual(rows, []);
            }
        });

        it('uses the same pinned order and text offset for lists and MCP, without scoring tag-only searches', async function () {
            const options = { mode: 'text', query: 'benchmark', skip: 1, limit: 1, include_content: false } as const;
            const page = await databaseThings.getAll(testUserA, buildQuery({ filter: options.query, mode: options.mode }), 1, 1);
            assert.deepEqual(page.map(row => row._id), [noteDocB._id]);
            const summaries = await searchNotes(databaseThings, testUserA, options);
            assert.deepEqual(summaries.notes.map(row => row.id), [noteDocB._id]);
            assert.equal(summaries.hasMore, false);
            const tags = buildQuery({ filter: '#docs', mode: 'text' });
            const rows = await databaseThings.getAll(testUserA, tags, 0, 10);
            assert.deepEqual(rows.map(row => row._id), [noteDocA._id]);
            assert.equal('score' in rows[0], false);
            const tagged = await searchNotes(databaseThings, testUserA, { ...options, query: '#docs', skip: 0 });
            assert.deepEqual(tagged.notes.map(row => row.id), [noteDocA._id]);
        });

        it('auto-upgrades legacy text index to compound owner_text_content_tags index', async function () {
            const collection = db.collection('things');
            await collection.dropIndex('owner_text_content_tags');
            await collection.createIndex({ content: 'text' }, { name: 'content_text', default_language: 'none' });

            const beforeIdxs = await collection.indexes();
            expect(beforeIdxs.some(function (i) { return i.name === 'content_text'; })).to.be(true);
            expect(beforeIdxs.some(function (i) { return i.name === 'owner_text_content_tags'; })).to.be(false);

            await databaseThings.ensureIndexes();

            const afterIdxs = await collection.indexes();
            expect(afterIdxs.some(function (i) { return i.name === 'content_text'; })).to.be(false);
            const targetIdx = afterIdxs.find(function (i) { return i.name === 'owner_text_content_tags'; });
            assert.ok(targetIdx);
            expect(targetIdx.name).to.be('owner_text_content_tags');
            expect(targetIdx.key.ownerId).to.be(1);
            expect(targetIdx.weights).to.eql({ tags: 10, content: 5 });
        });

        it('auto-upgrades text index when existing index has wrong weights', async function () {
            const collection = db.collection('things');
            await collection.dropIndex('owner_text_content_tags');
            await collection.createIndex({ ownerId: 1, content: 'text', tags: 'text' }, {
                name: 'owner_text_content_tags',
                weights: { tags: 1, content: 1 }
            });

            const beforeIdx = (await collection.indexes()).find(function (i) { return i.name === 'owner_text_content_tags'; });
            assert.ok(beforeIdx);
            expect(beforeIdx.weights).to.eql({ tags: 1, content: 1 });

            await databaseThings.ensureIndexes();

            const afterIdx = (await collection.indexes()).find(function (i) { return i.name === 'owner_text_content_tags'; });
            assert.ok(afterIdx);
            expect(afterIdx.weights).to.eql({ tags: 10, content: 5 });
        });

        it('handles concurrent ensureIndexes invocations idempotently without IndexNotFound error', async function () {
            const collection = db.collection('things');
            await collection.dropIndex('owner_text_content_tags');
            await collection.createIndex({ content: 'text' }, { name: 'content_text' });

            await Promise.all([
                databaseThings.ensureIndexes(),
                databaseThings.ensureIndexes()
            ]);

            const afterIdxs = await collection.indexes();
            expect(afterIdxs.some(function (i) { return i.name === 'content_text'; })).to.be(false);
            const targetIdx = afterIdxs.find(function (i) { return i.name === 'owner_text_content_tags'; });
            assert.ok(targetIdx);
            expect(targetIdx.weights).to.eql({ tags: 10, content: 5 });
        });
    });

    describe('HTTP GET /api/things?mode=text integration', function () {
        let agent: ReturnType<typeof supertest.agent>;
        let ownerId: string;

        before(async function () {
            agent = supertest.agent(app);
            await agent.post('/api/register')
                .send({
                    username: 'textsearchuser',
                    password: 'Password123!',
                    email: 'textsearch@example.com',
                    displayName: 'Text Search'
                })
                .expect(201);

            const login = await agent.post('/api/login')
                .send({
                    username: 'textsearchuser',
                    password: 'Password123!'
                })
                .expect(200);
            ownerId = login.body.user.id;

            await agent.post('/api/things')
                .send({ content: 'Writing clean code and documentation #dev' })
                .expect(201);

            await agent.post('/api/things')
                .send({ content: 'Performance benchmark and speed tests #perf' })
                .expect(201);
        });

        it('returns 200 with score and stem-matched note when mode=text', async function () {
            const res = await agent.get('/api/things?filter=writes&mode=text')
                .expect(200);

            expect(res.body).to.have.property('things');
            expect(res.body.things.length).to.be(1);
            expect(res.body.things[0].content).to.contain('Writing clean code');
            expect(res.body.things[0]).to.have.property('score');
            expect(typeof res.body.things[0].score).to.be('number');
        });

        it('returns 200 with 0 notes for stemmed word when mode=regex', async function () {
            const res = await agent.get('/api/things?filter=writes&mode=regex')
                .expect(200);

            expect(res.body.things.length).to.be(0);
        });

        it('defaults to mode=regex when mode query param is omitted', async function () {
            const res = await agent.get('/api/things?filter=writes')
                .expect(200);

            expect(res.body.things.length).to.be(0);
        });

        it('handles punctuation-only query safely without throwing 500', async function () {
            const res = await agent.get('/api/things?filter=%23&mode=text')
                .expect(200);
            expect(res.body).to.have.property('things');
            expect(res.body.things.length).to.be.greaterThan(0);
        });

        it('separates active owner and MCP results from public lists including archived public notes', async function () {
            const visible = await add(databaseThings, ownerId, { content: 'published #scope', attachments: [] });
            const shared = await add(databaseThings, ownerId, { content: 'shared only #scope', attachments: [] });
            const deleted = await add(databaseThings, ownerId, { content: 'deleted #scope', attachments: [] });
            await put(databaseThings, ownerId, visible._id, { ...visible, archived: true, public: true, expectedRevision: 1 });
            await put(databaseThings, ownerId, shared._id, { ...shared, shared: true, expectedRevision: 1 });
            await databaseThings.del(ownerId, deleted._id, 1);

            const query = { filter: '#scope', mode: 'text' } as const;
            const published = await supertest(app).get('/api/public/textsearchuser/things').query(query).expect(200);
            assert.deepEqual(published.body.things.map((row: Thing) => row._id), [visible._id]);
            assert.equal('score' in published.body.things[0], false);
            const active = await agent.get('/api/things').query(query).expect(200);
            assert.deepEqual(active.body.things.map((row: Thing) => row._id), [shared._id]);
            const mcp = await searchNotes(databaseThings, ownerId, {
                query: query.filter, mode: query.mode, skip: 0, limit: 10, include_content: false
            });
            assert.deepEqual(mcp.notes.map(row => row.id), [shared._id]);
        });

        it('returns 0 notes for invalid double-encoded tag filter instead of all notes', async function () {
            const res = await agent.get('/api/things?filter=%23%25E7%2586%25B5%25E5%25A2%259E')
                .expect(200);
            expect(res.body).to.have.property('things');
            expect(res.body.things.length).to.be(0);
        });
    });
});
