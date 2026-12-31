import expect from 'expect.js';
import request from 'supertest';
import type { MongoClient } from 'mongodb';
import { connectTestDb } from './helpers.ts';
import { createApp } from '../../app.ts';
import express from 'express';
import { schemas } from '../http/routes/things.ts';
import { errorHandler } from '../http/responses.ts';
import { createLogger } from '../http/middleware/logger.ts';

describe('HTTP modules and validation (RF-302)', function () {
    let app: ReturnType<typeof createApp>;
    let client: MongoClient;
    before(async () => {
        client = await connectTestDb();
        app = createApp({ db: client.db(), sessionMemory: true, sessionSecret: 'rf-302-test-secret' });
    });
    after(async () => { await client?.close(); });

    it('accepts supported note colors and rejects unknown colors', function () {
        const schema = schemas.create;

        expect(schema.parse({ content: 'colored note', color: 'coral' }).color).to.equal('coral');
        expect(function () {
            schema.parse({ content: 'bad color', color: 'red' });
        }).to.throwError();
    });

    it('maps authentication and not-found failures to stable error codes', function (done) {
        request(app)
            .get('/api/things')
            .expect(401)
            .end(function (error, res) {
                expect(error).to.be(null);
                expect(res.body.code).to.equal('authentication_required');

                request(app)
                    .get('/api/does-not-exist')
                    .expect(404)
                    .end(function (notFoundError, notFoundRes) {
                        expect(notFoundError).to.be(null);
                        expect(notFoundRes.body.code).to.equal('not_found');
                        done();
                    });
            });
    });

    it('maps malformed JSON to invalid_request', function (done) {
        request(app)
            .post('/api/login')
            .set('Content-Type', 'application/json')
            .send('{')
            .expect(400)
            .end(function (error, res) {
                expect(error).to.be(null);
                expect(res.body.code).to.equal('invalid_request');
                expect(res.body.message).to.equal('Failed to parse body');
                done();
            });
    });

    it('does not expose internal error details', async () => {
        const failing = express();
        failing.get('/', () => { throw new Error('Mongo failed at /private/data/users'); });
        failing.use(errorHandler(createLogger({ enabled: false })));
        const { body } = await request(failing).get('/').expect(500);
        expect(body.code).to.equal('internal_error');
        expect(body.message).to.equal('Internal server error');
        expect(JSON.stringify(body)).not.to.contain('/private/data/users');
    });
});
