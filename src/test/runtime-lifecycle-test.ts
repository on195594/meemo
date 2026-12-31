import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import expect from 'expect.js';
import type { Db, MongoClient } from 'mongodb';
import { ConnectionString } from 'mongodb-connection-string-url';
import request from 'supertest';
import { startServer } from '../../app.ts';
import { createApp } from '../http/app.ts';
import { DatabaseManager, ShutdownManager } from '../lifecycle.ts';
import { createUsers } from '../users.ts';
import { clearDatabase, connectTestDb } from './helpers.ts';
import { testDatabaseUrl } from './target.ts';

const run = promisify(execFile);
const defaults = { port: 0, bindAddress: '127.0.0.1', autoAttachSignals: false, sessionSecret: 'test-secret' };

function serverPort(server: http.Server) {
    const addr = server.address();
    assert(addr && typeof addr !== 'string');
    return addr.port;
}

describe('Runtime Dependency Injection and Graceful Shutdown', function () {
    this.timeout(20000);
    let dbClient: MongoClient;
    let db: Db;

    before(async () => {
        await clearDatabase();
        dbClient = await connectTestDb();
        db = dbClient.db();
    });

    after(async () => {
        if (dbClient) {
            await dbClient.close();
            await clearDatabase();
        }
    });

    describe('DatabaseManager', () => {
        it('connects with pool options and disconnects cleanly', async () => {
            const manager = new DatabaseManager();
            const { client, db } = await manager.connect({ databaseUrl: testDatabaseUrl(), maxPoolSize: 20, minPoolSize: 1 });
            assert.equal(db.client, client);
            assert.equal(client.options.maxPoolSize, 20);
            assert(manager.isManaged);
            await manager.disconnect();
            assert.equal(manager.client, null);
        });

        it('respects injected client/db without closing external connections', async () => {
            const manager = new DatabaseManager();
            const result = await manager.connect({ client: dbClient, db });
            assert.equal(result.db, db);
            assert.equal(result.client, dbClient);
            assert(!manager.isManaged);
            await manager.disconnect();
            await db.command({ ping: 1 });
        });
    });

    describe('ShutdownManager', function () {
        it('lets an in-flight request finish after SIGTERM', function (done) {
            this.timeout(1000);

            const events: string[] = [];
            let newConnectionRefused = false;
            let port: number;
            let server = http.createServer(function (req, res) {
                res.on('finish', function () { events.push('response'); });
                setTimeout(function () {
                    process.emit('SIGTERM', 'SIGTERM');
                    setTimeout(function () {
                        let newRequest = http.get({ hostname: '127.0.0.1', port: port });
                        newRequest.on('error', function (error) {
                            if ('code' in error && error.code === 'ECONNREFUSED') newConnectionRefused = true;
                        });
                    }, 50);
                }, 30);
                setTimeout(function () { res.end('finished'); }, 150);
            });

            server.listen(0, '127.0.0.1', function () {
                port = serverPort(server);
                let shutdownManager = new ShutdownManager({
                    server: server,
                    databaseManager: {
                        disconnect: function () {
                            events.push('mongo');
                            return Promise.resolve();
                        }
                    },
                    timeoutMs: 1000
                });
                shutdownManager.attachSignals(function (err) {
                    if (err) return done(err);
                    expect(events).to.eql(['response', 'mongo']);
                    expect(newConnectionRefused).to.be(true);
                    done();
                });

                let responseBody = '';
                let req = http.get({
                    hostname: '127.0.0.1',
                    port: port,
                    headers: { Connection: 'close' }
                }, function (res) {
                    res.on('data', function (chunk) { responseBody += chunk; });
                    res.on('end', function () { expect(responseBody).to.equal('finished'); });
                });
                req.on('error', done);
            });
        });

        it('force-closes a 30-second hanging request after the shutdown timeout', async function () {
            const events: string[] = [];
            const server = http.createServer((req, res) => {
                res.write('hanging');
                const timer = setTimeout(() => res.end(), 30000);
                timer.unref();
                res.on('close', () => clearTimeout(timer));
            });
            server.on('connection', socket => {
                const destroy = socket.destroy;
                socket.destroy = function (error) {
                    events.push('socket');
                    return destroy.call(socket, error);
                };
            });
            const manager = new ShutdownManager({
                server,
                databaseManager: { async disconnect() { events.push('mongo'); } },
                timeoutMs: 100
            });
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
                http.get({ hostname: '127.0.0.1', port: serverPort(server) }, resolve).on('error', reject);
            });
            const startedAt = Date.now();
            await Promise.all([once(response, 'aborted'), manager.shutdown()]);
            assert(!response.complete);
            expect(Date.now() - startedAt).to.be.greaterThan(80);
            expect(Date.now() - startedAt).to.be.lessThan(1000);
            expect(events).to.eql(['socket', 'mongo']);
        });

        it('returns readiness 503 during shutdown, closes Mongo, and removes signal handlers', async function () {
            let sigtermListeners = process.listenerCount('SIGTERM');
            let sigintListeners = process.listenerCount('SIGINT');
            const releaseMongo = Promise.withResolvers<void>();
            let mongoClosed = false;
            let shutdownManager = new ShutdownManager({
                databaseManager: {
                    disconnect: function () {
                        mongoClosed = true;
                        return releaseMongo.promise;
                    }
                },
                timeoutMs: 500
            });
            let app = createApp({
                db,
                sessionMemory: true,
                sessionSecret: 'runtime-lifecycle-test-secret',
                shutdownManager: shutdownManager
            });
            const shutdownComplete = new Promise<void>(function (resolve, reject) {
                shutdownManager.attachSignals(function (error) {
                    if (error) reject(error); else resolve();
                });
            });

            process.emit('SIGTERM', 'SIGTERM');
            expect(shutdownManager.isShuttingDown).to.be(true);

            let response;
            try {
                response = await request(app).get('/api/health/ready');
            } finally {
                releaseMongo.resolve();
                await shutdownComplete;
            }
            expect(response.status).to.equal(503);
            expect(response.body.message).to.contain('shutting down');
            expect(mongoClosed).to.be(true);
            expect(process.listenerCount('SIGTERM')).to.equal(sigtermListeners);
            expect(process.listenerCount('SIGINT')).to.equal(sigintListeners);
        });

        it('isolates shutdown readiness between app instances', async function () {
            let options = {
                db,
                sessionMemory: true,
                sessionSecret: 'runtime-lifecycle-test-secret'
            };
            let shuttingDownApp = createApp(Object.assign({}, options, {
                shutdownManager: { isShuttingDown: true }
            }));
            let readyApp = createApp(Object.assign({}, options, {
                shutdownManager: { isShuttingDown: false }
            }));

            let responses = await Promise.all([
                request(shuttingDownApp).get('/api/health/ready'),
                request(readyApp).get('/api/health/ready')
            ]);
            expect(responses[0].status).to.equal(503);
            expect(responses[1].status).to.equal(200);
        });

        it('shuts down HTTP server and database sequentially and idempotently', async () => {
            const instance = await startServer({ ...defaults, databaseUrl: testDatabaseUrl() });
            let closes = 0;
            const close = instance.client.close.bind(instance.client);
            instance.client.close = async force => {
                assert(!instance.server.listening);
                closes++;
                return close(force);
            };
            await Promise.all([instance.close(), instance.close()]);
            assert.equal(instance.databaseManager.client, null);
            assert.equal(closes, 1);
        });
    });

    describe('startServer integration & lifecycle', () => {
        it('starts server on free port and handles HTTP requests cleanly', async () => {
            const instance = await startServer({ ...defaults, databaseUrl: testDatabaseUrl() });
            try {
                assert(serverPort(instance.server) > 0);
                await request(instance.server).get('/api/health/live').expect(200);
            } finally {
                await instance.close();
            }
        });

        it('supports dependency injection of pre-existing client and db', async () => {
            const instance = await startServer({ ...defaults, client: dbClient, db });
            try {
                assert.equal(instance.client, dbClient);
                assert.equal(instance.db, db);
                await request(instance.server).get('/api/health/live').expect(200);
            } finally {
                await instance.close();
            }
            await db.command({ ping: 1 });
        });

        it('fails gracefully and reports error when database connection fails', async () => {
            await assert.rejects(startServer({
                ...defaults, databaseUrl: 'mongodb://127.0.0.1:1/meemo_test', serverSelectionTimeoutMS: 200
            }), { name: 'MongoServerSelectionError' });
        });

        it('leaves borrowed clients and signal handlers alone on startup failure', async () => {
            const occupied = http.createServer().listen(0, '127.0.0.1');
            await once(occupied, 'listening');
            const listeners = process.listenerCount('SIGTERM');
            try {
                await assert.rejects(startServer({
                    ...defaults, db, port: serverPort(occupied), autoAttachSignals: true
                }), { code: 'EADDRINUSE' });
                await db.command({ ping: 1 });
                assert.equal(process.listenerCount('SIGTERM'), listeners);
            } finally {
                occupied.close();
            }
        });

        it('keeps sessions, notes, indexes, grants, health and GC local to each database and root', async () => {
            const root = await fs.mkdtemp(path.join(os.tmpdir(), 'meemo-instances-'));
            const instances: Awaited<ReturnType<typeof startServer>>[] = [];
            const first = dbClient.db(db.databaseName + '_a');
            const second = dbClient.db(db.databaseName + '_b');
            const credentials = { username: 'sameuser', password: 'password123' };
            const mcp = { enabled: true, publicUrl: 'https://meemo.example', redirectUris: ['https://client.example/cb'] };
            async function launch(database: Db, name: string) {
                const instance = await startServer({ ...defaults, mcp, db: database, attachmentDir: path.join(root, name) });
                instances.push(instance);
                return instance;
            }
            try {
                const a = await launch(first, 'a');
                const b = await launch(second, 'b');
                await createUsers(first).create(credentials.username, 'test@example.org', 'Test', credentials.password);
                const user = await first.collection('users').findOne({});
                assert(user);
                // Identical identities and signing secrets: only the session database can separate them.
                await second.collection('users').insertOne(user);
                const userId = user._id.toHexString();
                const clientA = request.agent(a.server);
                const clientB = request.agent(b.server);
                const login = await clientA.post('/api/login').send(credentials).expect(200);
                const cookies = login.headers['set-cookie'];
                assert(Array.isArray(cookies));
                await request(b.server).get('/api/profile').set('Cookie', cookies[0].split(';')[0]).expect(401);
                await clientB.post('/api/login').send(credentials).expect(200);

                for (const [name, agent, database] of [['a', clientA, first], ['b', clientB, second]] as const) {
                    await agent.get('/api/health/ready').expect(200);
                    for (const collection of ['users', 'things', 'settings', 'sessions']) {
                        assert((await database.collection(collection).indexes()).length > 1, collection);
                    }
                    const file = await agent.post('/api/files').attach('file', Buffer.from(name), name + '.txt').expect(201);
                    const stored = path.join(root, name, userId, file.body.identifier);
                    assert.equal(await fs.readFile(stored, 'utf8'), name);
                    await agent.post('/api/things').send({ content: name, attachments: [file.body] }).expect(201);
                    await database.collection<{ _id: string; userId: string; clientName: string; expiresAt: Date }>('mcp_grants')
                        .insertOne({ _id: name.repeat(43), userId, clientName: name, expiresAt: new Date(Date.now() + 60000) });
                }
                for (const [name, agent] of [['a', clientA], ['b', clientB]] as const) {
                    const { body } = await agent.get('/api/things').expect(200);
                    assert.equal(body.things.length, 1);
                    assert.equal(body.things[0].content, name);
                    const connections = await agent.get('/api/mcp/connections').expect(200);
                    assert.equal(connections.body.connections.length, 1);
                    assert.equal(connections.body.connections[0].clientName, name);
                }

                const orphan = path.join(root, 'a', userId, 'orphan');
                await fs.writeFile(orphan, 'keep');
                const url = new ConnectionString(testDatabaseUrl());
                url.pathname = '/' + first.databaseName;
                const { stdout } = await run(process.execPath, ['scripts/gc-attachments.ts', '--dry-run'], {
                    env: { ...process.env, NODE_ENV: 'development', MONGODB_URL: url.toString(), ATTACHMENT_DIR: path.join(root, 'a') }
                });
                const gc = JSON.parse(stdout);
                assert.equal(gc.mode, 'dry-run');
                assert.equal(gc.filesScanned, 2);
                assert.equal(gc.orphansFound, 1);
                assert.equal(gc.orphans[0].identifier, 'orphan');
                assert.equal(await fs.readFile(orphan, 'utf8'), 'keep');

                await fs.rename(path.join(root, 'a'), path.join(root, 'old'));
                await fs.writeFile(path.join(root, 'a'), 'unavailable');
                await clientA.get('/api/health/ready').expect(503);
                await clientB.get('/api/health/ready').expect(200);
                await a.close();
                await clientB.get('/api/profile').expect(200);
                assert.equal((await clientB.get('/api/things').expect(200)).body.things[0].content, 'b');
                await b.close();
                await db.command({ ping: 1 });
            } finally {
                await Promise.all(instances.map(instance => instance.close()));
                await Promise.all([first.dropDatabase(), second.dropDatabase(), fs.rm(root, { recursive: true, force: true })]);
            }
        });
    });
});
