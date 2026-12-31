import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import type { MongoClient } from 'mongodb';
import { createApp } from '../http/app.ts';
import { createLogger } from '../http/middleware/logger.ts';
import type { LogEntry } from '../http/middleware/logger.ts';
import { connectTestDb } from './helpers.ts';

describe('Structured Logging & Request Context', () => {
    let client: MongoClient;
    before(async () => { client = await connectTestDb(); });
    after(async () => { await client?.close(); });

    function capture() {
        const logs: LogEntry[] = [];
        const logger = createLogger({ enabled: true, stream: entry => logs.push(entry) });
        const app = createApp({ db: client.db(), sessionMemory: true, sessionSecret: 'logging-test-secret', logger });
        return { app, logs, logger };
    }

    it('generates a unique requestId and sets X-Request-Id header', async () => {
        const { app, logs } = capture();
        const res = await request(app).get('/api/health/live').expect(200);
        const requestId = res.headers['x-request-id'];
        assert.equal(typeof requestId, 'string');
        assert(requestId.length > 8);
        const [entry] = logs;
        assert.equal(entry.requestId, requestId);
        assert.equal(entry.method, 'GET');
        assert.equal(entry.path, '/api/health/live');
        assert.equal(entry.status, 200);
        assert.equal(typeof entry.durationMs, 'number');
        assert.equal(entry.level, 'info');
        assert.equal(typeof entry.timestamp, 'string');
        const next = await request(app).get('/api/health/live').expect(200);
        assert.notEqual(next.headers['x-request-id'], requestId);
    });

    it('omits query strings and sensitive values from request logs', async () => {
        const { app, logs } = capture();
        const previousDebug = process.env.DEBUG;
        const previousLog = console.log;
        const consoleLogs: string[] = [];
        try {
            process.env.DEBUG = '1';
            console.log = (...args) => consoleLogs.push(args.join(' '));
            await request(app).get('/api/health/live?token=secret&password=secret&filter=private-note&email=user@example.com')
                .set('X-Request-Id', 'test-request-id').expect(200);
            assert.equal(logs[0].path, '/api/health/live');
            assert.equal(logs[0].requestId, 'test-request-id');
            assert.doesNotMatch(JSON.stringify([logs, consoleLogs]), /secret|private-note|user@example\.com/);
        } finally {
            if (previousDebug === undefined) delete process.env.DEBUG;
            else process.env.DEBUG = previousDebug;
            console.log = previousLog;
        }
    });

    it('preserves existing client-provided X-Request-Id header', async () => {
        const { app, logs } = capture();
        const id = 'client-req-uuid-12345';
        await request(app).get('/api/health/live').set('X-Request-Id', id).expect(200).expect('X-Request-Id', id);
        assert.equal(logs[0].requestId, id);
    });

    it('records warning level and errorCode for client errors (e.g. 400)', async () => {
        const { app, logs } = capture();
        await request(app).post('/api/login').send({}).expect(400);
        assert.equal(logs[0].status, 400);
        assert.equal(logs[0].level, 'warn');
        assert.equal(logs[0].errorCode, 'invalid_request');
    });

    it('logs structured error for internal 500 server errors', () => {
        const { logger, logs } = capture();
        const err = Object.assign(new Error('Database connection failed'), { code: 'db_error' });
        logger.logError(err, { id: 'test-500-req-id' });
        assert.equal(logs.length, 1);
        assert.equal(logs[0].level, 'error');
        assert.equal(logs[0].requestId, 'test-500-req-id');
        assert.deepEqual(logs[0].error, { name: 'Error', message: err.message, code: err.code, stack: err.stack });
    });

    it('records error level and durationMs on 5xx middleware responses', async () => {
        const { logs, logger } = capture();
        const app = express().use(logger.middleware);
        app.get('/failed', (req, res) => res.sendStatus(503));
        await request(app).get('/failed').expect(503);
        assert.equal(logs[0].event, 'http_request');
        assert.equal(logs[0].status, 503);
        assert.equal(logs[0].level, 'error');
        assert.equal(typeof logs[0].durationMs, 'number');
    });
});
