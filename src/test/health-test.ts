import expect from 'expect.js';
import request from 'supertest';
import type { MongoClient } from 'mongodb';
import { connectTestDb } from './helpers.ts';
import { createApp } from '../../app.ts';
import assert from 'node:assert/strict';
import { startServer } from '../../app.ts';
import { processStats } from '../services/health-service.ts';

describe('Health & Runtime Contract', function () {
    let dbClient: MongoClient;
    let app: ReturnType<typeof createApp>;

    before(async () => {
        dbClient = await connectTestDb();
        app = createApp({ db: dbClient.db(), sessionMemory: true, sessionSecret: 'test' });
    });

    after(async () => { await dbClient?.close(); });

    describe('createApp and production hardening', function () {
        it('throws immediately in createApp and startServer when NODE_ENV=production and SESSION_SECRET is missing', async () => {
            const options = { db: dbClient.db(), isProduction: true, sessionSecret: '' };
            assert.throws(() => createApp(options), /FATAL: SESSION_SECRET is required/);
            await assert.rejects(startServer(options), /FATAL: SESSION_SECRET is required/);
        });
    });

    describe('GET /api/health/live', function () {
        it('returns 200 ok', function (done) {
            request(app)
                .get('/api/health/live')
                .expect(200)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.body.status).to.be('ok');
                    done();
                });
        });

        it('reports bounded process memory fields for health responses', function () {
            const stats = processStats();
            expect(stats.uptimeSeconds).to.be.a('number');
            expect(stats.memory.rssBytes).to.be.a('number');
            expect(stats.memory.heapUsedBytes).to.be.a('number');
            expect(stats.memory.heapTotalBytes).to.be.a('number');
            expect(stats.memory.externalBytes).to.be.a('number');
        });
    });

    describe('GET /api/health/ready', function () {
        it('returns 200 ready when db and storage are available', function (done) {
            request(app)
                .get('/api/health/ready')
                .expect(200)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.body.status).to.be('ready');
                    done();
                });
        });

        it('returns 503 when db is not connected', async () => {
            const closed = await connectTestDb();
            const offline = createApp({ db: closed.db(), sessionMemory: true, sessionSecret: 'test' });
            await closed.close();
            const res = await request(offline).get('/api/health/ready').expect(503);
            expect(res.body.code).to.equal('service_unavailable');
            expect(res.body.message).to.contain('Database ping failed');
        });
    });
});
