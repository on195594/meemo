import expect from 'expect.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import request from 'supertest';
import type { MongoClient } from 'mongodb';
import { createUsers } from '../users.ts';
import { createApp } from '../../app.ts';
import { connectTestDb, clearDatabase } from './helpers.ts';
import { createThings } from '../database/things.ts';
import type { Things } from '../database/things.ts';
import * as logic from '../services/thing-service.ts';

describe('Attachment Authorization (RF-104)', function () {
    let app: ReturnType<typeof createApp>;
    let dbClient: MongoClient;
    let things: Things;
    let testAttachmentDir: string;
    let aliceAgent: ReturnType<typeof request.agent>;
    let bobAgent: ReturnType<typeof request.agent>;
    let alicePrivateThingId: string;
    let alicePublicThingId: string;
    let aliceUserId: string;

    const alicePrivateFile = 'alice_secret_doc.txt';
    const alicePublicFile = 'alice_public_banner.txt';
    const aliceOrphanFile = 'alice_orphan_data.txt';

    before(async function () {
        await clearDatabase();
        dbClient = await connectTestDb();
        const db = dbClient.db();
        const users = createUsers(db);
        testAttachmentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-attachment-'));
        app = createApp({ db, attachmentDir: testAttachmentDir, sessionMemory: true, sessionSecret: 'test' });
        things = createThings(db);

        // Create accounts for alice and bob
        await users.create('alice', 'alice@example.com', 'Alice', 'Password123!');
        await users.create('bob', 'bob@example.com', 'Bob', 'Password123!');
        aliceUserId = (await users.resolveUser('alice')).id;

        // Create storage folder and files
        const aliceDir = path.join(testAttachmentDir, aliceUserId);
        fs.mkdirSync(aliceDir, { recursive: true });

        fs.writeFileSync(path.join(aliceDir, alicePrivateFile), 'Alice Private Secret');
        fs.writeFileSync(path.join(aliceDir, alicePublicFile), 'Alice Public Content');
        fs.writeFileSync(path.join(aliceDir, aliceOrphanFile), 'Alice Orphan Unlinked');

        // Create notes for Alice: one private, one public
        const privAttach = [{ identifier: alicePrivateFile, fileName: 'secret.txt', type: 'unknown' }];
        const thing1 = await logic.add(things, aliceUserId, { content: 'Alice private note', attachments: privAttach });
        alicePrivateThingId = thing1._id.toString();

        const pubAttach = [{ identifier: alicePublicFile, fileName: 'banner.txt', type: 'unknown' }];
        const thing2 = await logic.add(things, aliceUserId, { content: 'Alice public note', attachments: pubAttach });
        const t2Id = thing2._id.toString();
        // Make it public
        await logic.put(things, aliceUserId, t2Id, { ...thing2, public: true, expectedRevision: thing2.revision });
        alicePublicThingId = t2Id;

        // Set up authenticated agents
        aliceAgent = request.agent(app);
        bobAgent = request.agent(app);
        await aliceAgent.post('/api/login').send({ username: 'alice', password: 'Password123!' }).expect(200);
        await bobAgent.post('/api/login').send({ username: 'bob', password: 'Password123!' }).expect(200);
    });

    after(async function () {
        try {
            if (testAttachmentDir) fs.rmSync(testAttachmentDir, { recursive: true, force: true });
            if (dbClient) await clearDatabase();
        } finally {
            if (dbClient) await dbClient.close();
        }
    });

    describe('Private attachment access control', function () {
        it('allows owner to access own private attachment', function (done) {
            aliceAgent
                .get('/api/files/alice/' + alicePrivateThingId + '/' + alicePrivateFile)
                .expect(200)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.text).to.equal('Alice Private Secret');
                    // Owner-only files are never stored by shared proxies and always revalidate with the session.
                    expect(res.headers['cache-control']).to.equal('private, no-cache');
                    done();
                });
        });

        it('answers the owner\'s revalidation with 304 instead of the file body', async function () {
            const first = await aliceAgent.get('/api/files/alice/' + alicePrivateThingId + '/' + alicePrivateFile).expect(200);
            expect(first.headers.etag).to.be.ok();
            await aliceAgent.get('/api/files/alice/' + alicePrivateThingId + '/' + alicePrivateFile)
                .set('If-None-Match', first.headers.etag).expect(304);
        });

        it('blocks other authenticated user from accessing private attachment with 403', function (done) {
            bobAgent
                .get('/api/files/alice/' + alicePrivateThingId + '/' + alicePrivateFile)
                .expect(403)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    done();
                });
        });

        it('blocks unauthenticated user from accessing private attachment with 403', function (done) {
            request(app)
                .get('/api/files/alice/' + alicePrivateThingId + '/' + alicePrivateFile)
                .expect(403)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    done();
                });
        });
    });

    describe('Attachment download responses', function () {
        it('encodes spaces and special characters in download filenames', async function () {
            const fileName = 'report 100% #1.txt';
            const note = await logic.add(things, aliceUserId, { content: 'Encoded download', attachments: [{
                identifier: alicePrivateFile, fileName: fileName, type: 'unknown'
            }] });
            const response = await aliceAgent
                .get('/api/files/alice/' + note._id + '/' + alicePrivateFile).expect(200);
            expect(response.headers['content-disposition'])
                .to.equal('attachment; filename="report%20100%25%20%231.txt"');
        });

        it('returns a clean 404 when an attached file disappears from disk', async function () {
            const identifier = 'missing-on-disk.txt';
            const filePath = path.join(testAttachmentDir, aliceUserId, identifier);
            fs.writeFileSync(filePath, 'Temporary attachment');
            const attachment = { identifier: identifier, fileName: 'missing.txt', type: 'unknown' };
            const note = await logic.add(things, aliceUserId, { content: 'Missing file', attachments: [attachment] });
            const url = '/api/files/alice/' + note._id + '/' + identifier;
            await aliceAgent.get(url).expect(200);
            fs.unlinkSync(filePath);

            const response = await aliceAgent.get(url).expect(404);
            expect(response.body).to.eql({
                status: 'Not Found', code: 'not_found', message: 'file not found'
            });
            expect(response.text).not.to.contain(testAttachmentDir);
            expect((await logic.get(things, aliceUserId, note._id)).attachments).to.eql([attachment]);
        });
    });

    describe('Public note attachment access control', function () {
        it('allows unauthenticated user to access public note attachment', function (done) {
            request(app)
                .get('/api/files/alice/' + alicePublicThingId + '/' + alicePublicFile)
                .expect(200)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.text).to.equal('Alice Public Content');
                    expect(res.headers['cache-control']).to.equal('public, max-age=0');
                    done();
                });
        });

        it('allows other authenticated user to access public note attachment', function (done) {
            bobAgent
                .get('/api/files/alice/' + alicePublicThingId + '/' + alicePublicFile)
                .expect(200)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.text).to.equal('Alice Public Content');
                    done();
                });
        });
    });

    describe('Defense in depth: Association and path traversal', function () {
        it('blocks access to private attachment via public note URL with 404', function (done) {
            // Bob tries to access Alice's private file by guessing filename under Alice's public note
            bobAgent
                .get('/api/files/alice/' + alicePublicThingId + '/' + alicePrivateFile)
                .expect(404)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    done();
                });
        });

        it('blocks access to orphan files not linked to any note with 404', function (done) {
            aliceAgent
                .get('/api/files/alice/' + alicePublicThingId + '/' + aliceOrphanFile)
                .expect(404)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    done();
                });
        });

        it('returns 404 for nonexistent or invalid thingId', function (done) {
            request(app)
                .get('/api/files/alice/not-a-valid-id/' + alicePublicFile)
                .expect(404)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    request(app)
                        .get('/api/files/alice/507f1f77bcf86cd799439011/' + alicePublicFile)
                        .expect(404)
                        .end(function (err2, res2) {
                            expect(err2).to.be(null);
                            done();
                        });
                });
        });

        it('rejects path traversal attempts on identifier with 400', function (done) {
            aliceAgent
                .get('/api/files/alice/' + alicePublicThingId + '/..%2f..%2f.users.json')
                .expect(400)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    done();
                });
        });

        it('rejects path traversal attempts on userId with 400', function (done) {
            aliceAgent
                .get('/api/files/..%2falice/' + alicePublicThingId + '/' + alicePublicFile)
                .expect(400)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    done();
                });
        });

        it('returns 404 instead of 500 for an unknown attachment owner', function (done) {
            request(app)
                .get('/api/files/unknown-user/' + alicePublicThingId + '/' + alicePublicFile)
                .expect(404)
                .end(function (err) {
                    expect(err).to.be(null);
                    done();
                });
        });
    });
});
