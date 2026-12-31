import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { createMcp } from '../http/mcp.ts';
import { createLogger } from '../http/middleware/logger.ts';

const logger = createLogger({ enabled: false });
const noRepositories = {
    get mcp(): never { throw new Error('Bootstrap must not initialize the authorization repository'); },
    get users(): never { throw new Error('Bootstrap must not access users'); },
    get things(): never { throw new Error('Bootstrap must not access notes'); }
};

const origin = 'https://bootstrap.example',
    callback = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-synthetic-meemo';

function directories() {
    return fs.readdirSync(os.tmpdir()).filter(function (name) { return name.startsWith('meemo-mcp-bootstrap-'); });
}

function call(app: express.Express, method: 'get' | 'post', url: string) {
    return request(app)[method](url).set('Host', 'bootstrap.example');
}

describe('MCP callback bootstrap (no authorization or note access)', function () {
    let captured: string | undefined;
    function appFor(until?: string) {
        const existing = directories();
        const app = express();
        const mcp = createMcp({ mcp: {
            enabled: false, bootstrapUntil: until || new Date(Date.now() + 60000).toISOString(),
            publicUrl: origin, allowedOrigins: ['https://gemini.google.com']
        } }, logger, noRepositories);
        const created = directories().filter(name => !existing.includes(name));
        assert(created.length <= 1);
        if (created.length) captured = path.join(os.tmpdir(), created[0]);
        app.use(mcp.protocol);
        app.use(mcp.browser);
        return app;
    }
    afterEach(function () {
        if (captured) fs.rmSync(captured, { recursive: true, force: true });
        captured = undefined;
    });

    it('publishes bounded discovery/CORS and rejects every credential-bearing path', async function () {
        const app = appFor();
        const metadata = await call(app, 'get', '/.well-known/oauth-authorization-server').set('Origin', 'https://gemini.google.com').expect(200);
        assert.equal(metadata.body.registration_endpoint, origin + '/oauth/register');
        assert.equal(metadata.headers['access-control-allow-origin'], 'https://gemini.google.com');
        await call(app, 'get', '/.well-known/oauth-protected-resource/mcp').expect(200);
        const denied = await call(app, 'post', '/mcp').set('Authorization', 'Bearer synthetic-existing-token').send({ method: 'tools/list' }).expect(401);
        assert(denied.headers['www-authenticate'].includes('resource_metadata='));
        await call(app, 'get', '/mcp').expect(401);
        for (const endpoint of ['authorize', 'token', 'revoke']) await call(app, 'post', '/oauth/' + endpoint).expect(403);
        for (const endpoint2 of ['connections', 'request', 'consent']) await call(app, 'get', '/api/mcp/' + endpoint2).expect(404);
        await call(app, 'get', '/.well-known/oauth-authorization-server').set('Host', 'attacker.example').expect(403);
        await call(app, 'get', '/.well-known/oauth-authorization-server').set('Origin', 'https://attacker.example').expect(403);
    });

    it('captures only callbacks privately, rejects registration, and bounds retained entries', async function () {
        const app = appFor();
        for (let i = 0; i < 12; i++) {
            const response = await call(app, 'post', '/oauth/register').send({ redirect_uris: [callback + i], client_secret: 'synthetic-secret', client_name: 'synthetic-private-name' }).expect(400);
            assert(!response.body.client_id && !response.body.client_secret);
        }
        const directory = captured;
        assert(directory);
        const file = path.join(directory, 'callbacks.json');
        const text = fs.readFileSync(file, 'utf8');
        const snapshot = JSON.parse(text);
        assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
        assert.equal(snapshot.entries.length, 10);
        assert.equal(snapshot.entries[0].redirectUris[0], callback + '2');
        assert(!text.includes('synthetic-secret') && !text.includes('synthetic-private-name'));
    });

    it('does not persist arbitrary hosts, malformed bodies or callback secrets', async function () {
        const app = appFor();
        const invalid = [[], Array(11).fill(callback), ['https://attacker.example/r/user_bound_custom-mcp-meemo'], [callback + '?token=synthetic-secret'], [callback + '#secret'], ['http://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-meemo'], [callback + '/..'], ['x'.repeat(513)]];
        for (const uris of invalid) await call(app, 'post', '/oauth/register').send({ redirect_uris: uris }).expect(400);
        await call(app, 'post', '/oauth/register').set('Content-Type', 'application/json').send('{"client_secret":"synthetic-secret"').expect(400, { error: 'invalid_request' });
        await call(app, 'post', '/oauth/register').send({ oversized: 'x'.repeat(17000) }).expect(413);
        const directory = captured;
        assert(directory);
        assert(!fs.existsSync(path.join(directory, 'callbacks.json')));
    });

    it('expires discovery and removes the private capture without affecting ordinary routes', async function () {
        this.timeout(5000);
        const app = appFor(new Date(Date.now() + 600).toISOString());
        app.get('/ordinary', function (req, res) { res.sendStatus(200); });
        await call(app, 'post', '/oauth/register').send({ redirect_uris: [callback] }).expect(400);
        const directory = captured;
        assert(directory);
        await new Promise(function (resolve) { setTimeout(resolve, 850); });
        await call(app, 'get', '/.well-known/oauth-authorization-server').expect(404);
        await call(app, 'post', '/oauth/register').send({ redirect_uris: [callback] }).expect(404);
        await call(app, 'get', '/ordinary').expect(200);
        assert(!fs.existsSync(directory));
        await call(appFor(new Date(Date.now() - 1000).toISOString()), 'post', '/mcp').expect(404);
    });

    it('fails closed on incompatible or unbounded bootstrap configuration', function () {
        assert.throws(function () { appFor('invalid'); });
        assert.throws(function () { appFor(new Date(Date.now() + 31 * 60000).toISOString()); });
        assert.throws(function () { createMcp({ mcp: { enabled: true, bootstrapUntil: new Date(Date.now() + 60000).toISOString(), publicUrl: origin } }, logger, noRepositories); });
    });
});
