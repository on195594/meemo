import expect from 'expect.js';
import request from 'supertest';
import type { MongoClient } from 'mongodb';
import { connectTestDb } from './helpers.ts';
import { createApp } from '../../app.ts';

describe('HTTP static serving', function () {
    let app: ReturnType<typeof createApp>;
    let client: MongoClient;
    before(async () => {
        client = await connectTestDb();
        app = createApp({ db: client.db(), sessionMemory: true, sessionSecret: 'static-serving-test-secret' });
    });
    after(async () => { await client?.close(); });

    describe('Express Static Serving and SPA History Routing', function () {
        it('serves SPA index.html on root path /', function (done) {
            request(app)
                .get('/')
                .expect(200)
                .expect('Content-Type', /text\/html/)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.text).to.contain('<div id="app"></div>');
                    done();
                });
        });

        it('falls back to SPA index.html for non-asset deep client paths', function (done) {
            request(app)
                .get('/deep/client/route')
                .expect(200)
                .expect('Content-Type', /text\/html/)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.text).to.contain('<div id="app"></div>');
                    done();
                });
        });

        it('returns 404 JSON for non-existent API routes without serving index.html', function (done) {
            request(app)
                .get('/api/does-not-exist')
                .expect(404)
                .expect('Content-Type', /json/)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.body.code).to.equal('not_found');
                    done();
                });
        });

        it('returns 404 for missing static files with extensions', function (done) {
            request(app)
                .get('/assets/missing-bundle-file.js')
                .expect(404)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.text).not.to.contain('<div id="app"></div>');
                    done();
                });
        });

        it('applies no-cache and etag to index.html', function (done) {
            request(app)
                .get('/')
                .expect(200)
                .expect('Cache-Control', 'no-cache')
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.headers.etag).to.be.ok();
                    done();
                });
        });

        it('applies bounded cache-control without immutable to root static assets like favicon.png', function (done) {
            request(app)
                .get('/favicon.png')
                .expect(200)
                .expect('Cache-Control', 'public, max-age=86400', done);
        });

        it('applies no-cache to /sw.js so browser updates are not delayed', function (done) {
            request(app)
                .get('/sw.js')
                .expect(200)
                .expect('Cache-Control', 'no-cache', done);
        });
    });
});
