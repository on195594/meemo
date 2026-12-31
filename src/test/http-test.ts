import assert from 'node:assert/strict';
import express from 'express';
import type { MongoClient } from 'mongodb';
import request from 'supertest';
import { startServer } from '../../app.ts';
import { createApp } from '../http/app.ts';
import { createLogger } from '../http/middleware/logger.ts';
import { errorHandler } from '../http/responses.ts';
import { connectTestDb } from './helpers.ts';

describe('HTTP routing, errors and health', () => {
    let client: MongoClient;
    let app: express.Express;

    before(async () => {
        client = await connectTestDb();
        app = createApp({ db: client.db(), sessionMemory: true, sessionSecret: 'test' });
    });
    after(async () => { await client?.close(); });

    it('requires a production secret before opening a listener', async () => {
        const options = { db: client.db(), isProduction: true, sessionSecret: '' };
        assert.throws(() => createApp(options), /SESSION_SECRET is required/);
        await assert.rejects(startServer(options), /SESSION_SECRET is required/);
    });

    it('serves the SPA on root and deep links, never for a missing asset or API route', async () => {
        const index = await request(app).get('/').expect(200).expect('Content-Type', /text\/html/)
            .expect('Cache-Control', 'no-cache').expect('ETag', /.+/);
        assert.match(index.text, /<div id="app"><\/div>/);
        await request(app).get('/deep/client/route').expect(200, index.text);
        const missing = await request(app).get('/assets/missing-bundle-file.js').expect(404);
        assert.doesNotMatch(missing.text, /<div id="app">/);
        const api = await request(app).get('/api/does-not-exist').expect(404).expect('Content-Type', /json/);
        assert.equal(api.body.code, 'not_found');
    });

    it('bounds root asset caching and revalidates the service worker', async () => {
        await request(app).get('/favicon.png').expect(200).expect('Cache-Control', 'public, max-age=86400');
        await request(app).get('/sw.js').expect(200).expect('Cache-Control', 'no-cache');
    });

    it('maps missing authentication and malformed JSON to stable errors', async () => {
        const anon = await request(app).get('/api/things').expect(401);
        assert.equal(anon.body.code, 'authentication_required');
        const invalid = await request(app).post('/api/login').type('json').send('{').expect(400);
        assert.equal(invalid.body.code, 'invalid_request');
        assert.equal(invalid.body.message, 'Failed to parse body');
    });

    it('does not expose internal error details', async () => {
        const failing = express();
        failing.get('/', () => { throw new Error('Mongo failed at /private/data/users'); });
        failing.use(errorHandler(createLogger({ enabled: false })));
        const { body } = await request(failing).get('/').expect(500);
        assert.equal(body.code, 'internal_error');
        assert.equal(body.message, 'Internal server error');
        assert.doesNotMatch(JSON.stringify(body), /\/private\/data\/users/);
    });

    it('reports process stats and returns 503 for a disconnected database', async () => {
        const { body } = await request(app).get('/api/health/live').expect(200);
        assert.equal(body.status, 'ok');
        assert.equal(typeof body.uptimeSeconds, 'number');
        for (const field of ['rssBytes', 'heapUsedBytes', 'heapTotalBytes', 'externalBytes']) {
            assert.equal(typeof body.memory[field], 'number', field);
        }
        const ready = await request(app).get('/api/health/ready').expect(200);
        assert.equal(ready.body.status, 'ready');

        const closed = await connectTestDb();
        const offline = createApp({ db: closed.db(), sessionMemory: true, sessionSecret: 'test' });
        await closed.close();
        const res = await request(offline).get('/api/health/ready').expect(503);
        assert.equal(res.body.code, 'service_unavailable');
        assert.match(res.body.message, /Database ping failed/);
    });
});
