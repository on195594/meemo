import assert from 'node:assert';
import crypto from 'node:crypto';
import http from 'node:http';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { ObjectId } from 'mongodb';
import type { CommandStartedEvent, Db, Document, MongoClient } from 'mongodb';
import { NOTE_COLORS } from '../../shared/note-colors.ts';
import { createRepos } from '../database/index.ts';
import type { Repos } from '../database/index.ts';
import type { Client, ClientInfo, Grant, Token } from '../database/mcp.ts';
import { createApp } from '../http/app.ts';
import { createLogger } from '../http/middleware/logger.ts';
import { hash } from '../services/mcp-auth-service.ts';
import { clearDatabase, connectTestDb, insertThing } from './helpers.ts';

const origin = 'https://emo.example';
const mcpHost = new URL(origin).host;
const callback = 'https://client.example/oauth/callback';
const resource = origin + '/mcp';

function protocol(app: express.Express, method: 'get' | 'post' | 'put' | 'delete' | 'options', path: string) {
    return request(app)[method](path).set('Host', mcpHost);
}
function challenge(verifier: string) { return crypto.createHash('sha256').update(verifier).digest('base64url'); }

async function register(app: express.Express, method?: string): Promise<ClientInfo> {
    const response = await protocol(app, 'post', '/oauth/register').send({
        redirect_uris: [callback], token_endpoint_auth_method: method || 'none', client_name: 'Synthetic Gemini', grant_types: ['authorization_code']
    }).expect(201);
    return response.body;
}

async function consent(app: express.Express, agent: request.Agent, client: ClientInfo, verifier: string, allow = true, scope?: string) {
    const response = await protocol(app, 'get', '/oauth/authorize').query({
        client_id: client.client_id, redirect_uri: callback, response_type: 'code', resource: resource,
        scope: scope || 'notes.read notes.write', code_challenge: challenge(verifier), code_challenge_method: 'S256', state: 'synthetic-state'
    }).expect(302);
    const id = new URL(response.headers.location).searchParams.get('request');
    const info = await agent.get('/api/mcp/consent').query({ request: id }).expect(200);
    const decision = await agent.post('/api/mcp/consent').set('X-CSRF-Token', info.body.csrfToken).send({ request: id, allow: allow !== false }).expect(200);
    return { request: id, csrfToken: info.body.csrfToken, redirect: new URL(decision.body.redirectUrl) };
}

async function exchange(app: express.Express, client: ClientInfo, verifier: string, code: string | null, overrides?: object) {
    return protocol(app, 'post', '/oauth/token').type('form').send(Object.assign({
        client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}),
        grant_type: 'authorization_code', code: code, code_verifier: verifier, redirect_uri: callback, resource: resource
    }, overrides));
}

async function connect(app: express.Express, agent: request.Agent, client: ClientInfo): Promise<string> {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const result = await consent(app, agent, client, verifier);
    const token = await exchange(app, client, verifier, result.redirect.searchParams.get('code'));
    assert.equal(token.status, 200, JSON.stringify(token.body));
    return token.body.access_token;
}

function rpc(app: express.Express, token: string, name: string, args?: object) {
    return protocol(app, 'post', '/mcp').set('Authorization', 'Bearer ' + token)
        .set('Accept', 'application/json, text/event-stream').set('MCP-Protocol-Version', '2025-11-25')
        .send({ jsonrpc: '2.0', id: 1, method: name, ...(args ? { params: args } : {}) });
}
function toolBody(response: request.Response) {
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert(response.body.result, JSON.stringify(response.body));
    return JSON.parse(response.body.result.content[0].text);
}

describe('MCP read/write tools and OAuth isolation', function () {
    this.timeout(20000);
    let dbClient: MongoClient, db: Db, repos: Repos, things: Repos['things'];
    let app: express.Express, alice: request.Agent, bob: request.Agent, client: ClientInfo;
    let aliceId: string, bobId: string, aliceToken: string, bobToken: string;
    let noteId: string, archivedId: string, otherId: string;
    const logs: string[] = [];

    async function stateHarness() {
        const events: string[] = [];
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-oauth-state-session',
            logger: createLogger({ enabled: true, stream: function (entry) { events.push(JSON.stringify(entry)); } }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const agent = request.agent(isolated);
        await agent.post('/api/login').send({ username: 'mcp_alice', password: 'SyntheticPassword123!' }).expect(200);
        return { app: isolated, alice: agent, client: await register(isolated), logs: events };
    }

    before(async function () {
        await clearDatabase();
        dbClient = await connectTestDb({ monitorCommands: true });
        db = dbClient.db();
        repos = createRepos(db);
        things = repos.things;
        await things.ensureIndexes();
        app = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-mcp-session',
            logger: createLogger({ enabled: true, stream: function (entry) { logs.push(JSON.stringify(entry)); } }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        alice = request.agent(app);
        bob = request.agent(app);
        await repos.users.create('mcp_alice', 'alice@example.test', 'Synthetic Alice', 'SyntheticPassword123!');
        await repos.users.create('mcp_bob', 'bob@example.test', 'Synthetic Bob', 'SyntheticPassword123!');
        await alice.post('/api/login').send({ username: 'mcp_alice', password: 'SyntheticPassword123!' }).expect(200);
        await bob.post('/api/login').send({ username: 'mcp_bob', password: 'SyntheticPassword123!' }).expect(200);
        aliceId = (await alice.get('/api/profile').expect(200)).body.user.id;
        bobId = (await bob.get('/api/profile').expect(200)).body.user.id;
        const note = await insertThing(things, aliceId, 'private marker #alpha #beta', ['alpha', 'beta'], [{ identifier: 'private-attachment' }], [], 1, 1);
        noteId = note._id;
        const archived = await insertThing(things, aliceId, 'archived marker #gamma', ['gamma'], [], [], 2, 2);
        archivedId = archived._id;
        await things.put(aliceId, archivedId, {
            content: archived.content, tags: archived.tags, attachments: [], externalContent: [],
            public: false, shared: false, archived: true, sticky: false, color: 'default', expectedRevision: archived.revision
        });
        const other = await insertThing(things, bobId, 'other user secret #other', ['other'], [], [], 3, 3);
        otherId = other._id;
        client = await register(app);
        aliceToken = await connect(app, alice, client);
        bobToken = await connect(app, bob, client);
    });
    after(async function () {
        if (dbClient) {
            try { await clearDatabase(); } finally { await dbClient.close(); }
        }
    });

    it('defaults to closed, validates configuration, and advertises resource-bound read/write OAuth', async function () {
        const disabled = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-disabled', mcp: { enabled: false } });
        await request(disabled).post('/mcp').expect(404);
        await request(disabled).get('/oauth/token').expect(404);
        await request(disabled).get('/api/mcp/connections').expect(404);
        await request(disabled).post('/api/mcp/consent').set('Content-Type', 'application/json').send('{invalid').expect(404);
        assert.throws(function () { createApp({ db, sessionMemory: true, mcp: { enabled: true, publicUrl: 'http://emo.example', redirectUris: [callback] } }); });
        assert.throws(function () { createApp({ db, sessionMemory: true, mcp: { enabled: true, publicUrl: origin, redirectUris: ['https://client.example/*'] } }); });
        const metadata = await protocol(app, 'get', '/.well-known/oauth-protected-resource/mcp').expect(200);
        assert.equal(metadata.body.resource, resource);
        assert.equal(metadata.body.resource_name, 'emo private notes');
        const oauth = await protocol(app, 'get', '/.well-known/oauth-authorization-server').expect(200);
        assert.deepEqual(oauth.body.grant_types_supported, ['authorization_code']);
        const unauthenticated = await protocol(app, 'post', '/mcp').expect(401);
        assert(unauthenticated.headers['www-authenticate'].includes('/.well-known/oauth-protected-resource/mcp'));
        await protocol(app, 'options', '/mcp').set('Origin', origin).expect(204);
        await protocol(app, 'post', '/mcp').set('Origin', 'https://attacker.example').expect(403);
        await request(app).post('/mcp').set('Host', 'attacker.example').expect(403);
    });

    it('isolates OAuth clients, bearer tokens and indexes between databases on one connection', async function () {
        const other = dbClient.db(db.databaseName + '_mcp');
        try {
            const isolated = createApp({ db: other, sessionMemory: true, sessionSecret: 'synthetic-mcp-instance',
                mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
            const otherClient = await register(isolated);
            assert.equal(await repos.mcp.getClient(otherClient.client_id), undefined);
            const otherClients = other.collection<Client>('mcp_clients');
            assert(await otherClients.findOne({ _id: otherClient.client_id }));
            assert.equal(await otherClients.findOne({ _id: client.client_id }), null);
            assert.equal((await rpc(isolated, aliceToken, 'tools/list')).status, 401);
            assert.equal((await rpc(app, aliceToken, 'tools/list')).status, 200);
            for (const database of [db, other]) {
                const indexes = await database.collection('mcp_tokens').indexes();
                assert(indexes.some(index => index.key.expiresAt === 1 && index.expireAfterSeconds === 0));
            }
        } finally {
            await other.dropDatabase();
        }
    });

    it('registers six Google callback variants only when all are explicitly approved', async function () {
        const uris = ['oauth-redirect.googleusercontent.com', 'oauth-redirect-test.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].flatMap(function (host) {
            return ['r', 'a'].map(function (prefix) { return 'https://' + host + '/' + prefix + '/user_bound_custom-mcp-synthetic-meemo'; });
        });
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-six-callbacks', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: uris } });
        const response = await protocol(isolated, 'post', '/oauth/register').send({ redirect_uris: uris, token_endpoint_auth_method: 'none' }).expect(201);
        assert.deepEqual(response.body.redirect_uris, uris);
        await protocol(isolated, 'post', '/oauth/register').send({ redirect_uris: uris.concat(['https://attacker.example/callback']) }).expect(400);
    });

    it('accepts standard registration metadata without storing unused fields', async function () {
        const response = await protocol(app, 'post', '/oauth/register').send({
            redirect_uris: [callback], token_endpoint_auth_method: 'none', client_name: 'Synthetic Gemini',
            client_uri: 'https://gemini.google.com', logo_uri: 'https://example.com/logo.png',
            contacts: ['support@example.com'], software_id: 'synthetic-gemini', custom_metadata: 'ignored'
        }).expect(201);
        const stored = await db.collection<Client>('mcp_clients').findOne({ _id: response.body.client_id });
        assert(stored);
        ['client_uri', 'logo_uri', 'contacts', 'software_id', 'custom_metadata'].forEach(function (key) {
            assert(!Object.hasOwn(response.body, key));
            assert(!Object.hasOwn(stored.info, key));
        });
    });

    it('logs registration rejection errorCode without credentials or callback URLs', async function () {
        const secret = 'synthetic-registration-private-value';
        const cases = [
            [{ redirect_uris: [callback, 'https://client.example/' + secret] }],
            [{ grant_types: ['authorization_code', 'refresh_token'] }],
            [{ token_endpoint_auth_method: 'client_secret_basic' }],
            [{ token_endpoint_auth_method: '' }],
            [{ scope: secret }],
            [{ client_name: secret.repeat(4) }]
        ];
        for (const item of cases) {
            const response = await protocol(app, 'post', '/oauth/register').send(Object.assign({
                redirect_uris: [callback], token_endpoint_auth_method: 'none', client_name: secret,
                client_secret: secret, token: secret, [secret]: secret
            }, item[0])).expect(400);
            const entries = logs.map(function (line) { return JSON.parse(line); }).filter(function (entry) {
                return entry.event === 'mcp_registration_rejected' && entry.requestId === response.headers['x-request-id'];
            });
            assert.equal(entries.length, 1);
            assert.equal(entries[0].errorCode, response.body.error);
            const diagnostic = JSON.stringify(entries[0]);
            assert(!diagnostic.includes(secret));
            assert(!diagnostic.includes(callback));
        }
    });

    it('registers bounded clients, stores only credential hashes and supports confidential clients', async function () {
        await protocol(app, 'post', '/oauth/register').send({ redirect_uris: ['https://attacker.example/callback'] }).expect(400);
        await protocol(app, 'post', '/oauth/register').send({ redirect_uris: [callback], scope: 'notes.update' }).expect(400);
        const confidential = await register(app, 'client_secret_post');
        assert(confidential.client_secret);
        const stored = await db.collection<Client>('mcp_clients').findOne({ _id: confidential.client_id });
        assert(stored);
        assert.equal(stored.info.client_secret, hash(confidential.client_secret));
        const initialTtlDays = (stored.expiresAt.getTime() - Date.now()) / (24 * 3600 * 1000);
        assert(initialTtlDays > 25 && initialTtlDays <= 31, 'Unused client registration must be bounded to ~30 days');

        const token = await connect(app, alice, confidential);
        assert(await db.collection<Token>('mcp_tokens').findOne({ _id: hash(token) }));
        assert.equal(await db.collection<Token>('mcp_tokens').findOne({ _id: token }), null);

        const extended = await db.collection<Client>('mcp_clients').findOne({ _id: confidential.client_id });
        assert(extended);
        const extendedYears = (extended.expiresAt.getTime() - Date.now()) / (365 * 24 * 3600 * 1000);
        assert(extendedYears > 90, 'Authorized client must have expiration extended to match grant lifetime');
    });

    it('enforces PKCE, resource, redirect binding and single-use codes', async function () {
        const verifier = crypto.randomBytes(32).toString('base64url');
        const approved = await consent(app, alice, client, verifier);
        assert.equal(approved.redirect.searchParams.get('state'), 'synthetic-state');
        const code = approved.redirect.searchParams.get('code');
        assert.equal((await exchange(app, client, 'a'.repeat(43), code)).status, 400);
        assert.equal((await exchange(app, client, verifier, code, { resource: 'https://attacker.example/mcp' })).status, 400);
        assert.equal((await exchange(app, client, verifier, code, { redirect_uri: 'https://attacker.example/callback' })).status, 400);
        const tokens = await Promise.all([exchange(app, client, verifier, code), exchange(app, client, verifier, code)]);
        assert.deepEqual(tokens.map(function (response) { return response.status; }).sort(), [200, 400]);
        assert.equal((await exchange(app, client, verifier, code)).status, 400);
        const expired = await consent(app, alice, client, verifier);
        const expiredCode = expired.redirect.searchParams.get('code');
        assert(expiredCode);
        await db.collection<{ _id: string; expiresAt: Date }>('mcp_codes').updateOne({ _id: hash(expiredCode) }, { $set: { expiresAt: new Date(0) } });
        assert.equal((await exchange(app, client, verifier, expiredCode)).status, 400);
        const denied = await consent(app, alice, client, verifier, false);
        assert.equal(denied.redirect.searchParams.get('error'), 'access_denied');
        assert.equal(denied.redirect.searchParams.get('code'), null);
        await alice.post('/api/mcp/consent').set('X-CSRF-Token', denied.csrfToken).send({ request: denied.request, allow: true }).expect(400);

        // Exact redirect_uri match (no loopback port relaxation)
        const loopbackClient = await protocol(app, 'post', '/oauth/register').send({
            redirect_uris: [callback], token_endpoint_auth_method: 'none', client_name: 'Loopback Check', grant_types: ['authorization_code']
        }).expect(201);
        const mismatch = await protocol(app, 'get', '/oauth/authorize').query({
            client_id: loopbackClient.body.client_id, redirect_uri: 'https://client.example:8443/oauth/callback',
            response_type: 'code', code_challenge: challenge(verifier), code_challenge_method: 'S256'
        }).expect(400);
        assert.equal(mismatch.headers.location, undefined);

        // Unsupported response_type preserves state (including empty string) in error redirect
        const unsupported = await protocol(app, 'get', '/oauth/authorize').query({
            client_id: client.client_id, redirect_uri: callback,
            response_type: 'token', state: '', code_challenge: challenge(verifier), code_challenge_method: 'S256'
        }).expect(302);
        const unsupportedUrl = new URL(unsupported.headers.location);
        assert.equal(unsupportedUrl.searchParams.get('error'), 'unsupported_response_type');
        assert.equal(unsupportedUrl.searchParams.get('state'), '');

        // PKCE verifier outside RFC 7636 length/syntax is rejected before hashing
        const shortVerifier = 'short';
        const shortChallenge = challenge(shortVerifier);
        const shortConsent = await consent(app, alice, client, shortVerifier);
        assert.equal(shortChallenge.length, 43);
        assert.equal((await exchange(app, client, shortVerifier, shortConsent.redirect.searchParams.get('code'))).status, 400);
    });

    it('preserves opaque OAuth state beyond 4096 characters', async function () {
        const { app, alice, client } = await stateHarness();
        const verifier = crypto.randomBytes(32).toString('base64url');
        const params = {
            client_id: client.client_id, redirect_uri: callback, response_type: 'code', resource: resource,
            scope: 'notes.read', code_challenge: challenge(verifier), code_challenge_method: 'S256'
        };
        const states = ['opaque+/=?&%'.repeat(500), 's'.repeat(8192), '', undefined];
        for (const state of states) {
            const query = Object.assign({}, params, state === undefined ? {} : { state: state });
            const response = await protocol(app, 'get', '/oauth/authorize').query(query).expect(302);
            const location = new URL(response.headers.location);
            assert.equal(location.origin + location.pathname, origin + '/assistant/authorize');
            const id = location.searchParams.get('request');
            const info = await alice.get('/api/mcp/consent').query({ request: id }).expect(200);
            const decision = await alice.post('/api/mcp/consent').set('X-CSRF-Token', info.body.csrfToken).send({ request: id, allow: true }).expect(200);
            const redirect = new URL(decision.body.redirectUrl);
            assert.equal(redirect.searchParams.get('state'), state === undefined ? null : state);
            assert.equal((await exchange(app, client, verifier, redirect.searchParams.get('code'))).status, 200);
        }
        const denied = await protocol(app, 'get', '/oauth/authorize').query(Object.assign({}, params, { state: states[0] })).expect(302);
        const deniedId = new URL(denied.headers.location).searchParams.get('request');
        const deniedInfo = await alice.get('/api/mcp/consent').query({ request: deniedId }).expect(200);
        const denial = await alice.post('/api/mcp/consent').set('X-CSRF-Token', deniedInfo.body.csrfToken).send({ request: deniedId, allow: false }).expect(200);
        const denialUrl = new URL(denial.body.redirectUrl);
        assert.equal(denialUrl.searchParams.get('state'), states[0]);
        assert.equal(denialUrl.searchParams.get('error'), 'access_denied');
        assert(!denialUrl.searchParams.has('code'));
    });

    it('rejects oversized OAuth transport, encoded state > 12 KiB, and invalid state encoding before persistence', async function () {
        const { app, client } = await stateHarness();
        const params = {
            client_id: client.client_id, redirect_uri: callback, response_type: 'code', resource: resource,
            code_challenge: challenge(crypto.randomBytes(32).toString('base64url')), code_challenge_method: 'S256'
        };
        const pending = await db.collection('mcp_requests').countDocuments({});
        const grants = await db.collection<Grant>('mcp_grants').countDocuments({});
        const codes = await db.collection<{ _id: string; expiresAt: Date }>('mcp_codes').countDocuments({});
        const oversized = Object.assign({}, params, { state: 's'.repeat(20000) });
        await protocol(app, 'get', '/oauth/authorize').query(oversized).expect(431);
        const server = http.createServer({ maxHeaderSize: 32768 }, app);
        await request(server).get('/oauth/authorize').set('Host', mcpHost).query(oversized).expect(414);
        await protocol(app, 'post', '/oauth/authorize').type('form').send(oversized).expect(413);
        for (const length of [5300, 6000]) {
            const inflatedState = '~'.repeat(length);
            const inflatedError = await protocol(app, 'get', '/oauth/authorize').query(Object.assign({}, params, {
                state: inflatedState, scope: 'notes.read'
            })).expect(400);
            assert.equal(inflatedError.body.error, 'invalid_request');
            assert(!inflatedError.headers.location);
        }
        const invalid = await protocol(app, 'post', '/oauth/authorize').send(Object.assign({}, params, { state: '\ud800' })).expect(302);
        const redirect = new URL(invalid.headers.location);
        assert.equal(redirect.origin + redirect.pathname, callback);
        assert.equal(redirect.searchParams.get('error'), 'invalid_request');
        assert.equal(await db.collection('mcp_requests').countDocuments({}), pending);
        assert.equal(await db.collection<Grant>('mcp_grants').countDocuments({}), grants);
        assert.equal(await db.collection<{ _id: string; expiresAt: Date }>('mcp_codes').countDocuments({}), codes);

        const longCallback = callback + '?' + 'r'.repeat(6000);
        const longApp = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-long-callback-session',
            logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [longCallback] } });
        const longClient = (await protocol(longApp, 'post', '/oauth/register').send({
            redirect_uris: [longCallback], token_endpoint_auth_method: 'none'
        }).expect(201)).body;
        const combinedTooLong = await protocol(longApp, 'post', '/oauth/authorize').type('form').send(Object.assign({}, params, {
            client_id: longClient.client_id,
            redirect_uri: undefined,
            response_type: 'token',
            state: 's'.repeat(11000)
        })).expect(400);
        assert.equal(combinedTooLong.body.error, 'invalid_request');
        assert(!combinedTooLong.headers.location);
    });

    it('requires login, explicit consent and CSRF; pending requests cannot cross users', async function () {
        const verifier = crypto.randomBytes(32).toString('base64url');
        const response = await protocol(app, 'get', '/oauth/authorize').query({
            client_id: client.client_id, redirect_uri: callback, response_type: 'code', resource: resource,
            code_challenge: challenge(verifier), code_challenge_method: 'S256'
        }).expect(302);
        const id = new URL(response.headers.location).searchParams.get('request');
        await request(app).get('/api/mcp/consent').query({ request: id }).expect(401);
        const info = await alice.get('/api/mcp/consent').query({ request: id }).expect(200);
        await bob.get('/api/mcp/consent').query({ request: id }).expect(400);
        await alice.post('/api/mcp/consent').set('X-CSRF-Token', info.body.csrfToken).send({ request: id, allow: true, padding: 'x'.repeat(2200) }).expect(413);
        await alice.post('/api/mcp/consent').send({ request: id, allow: true }).expect(403);
        await alice.post('/api/mcp/consent').set('X-CSRF-Token', info.body.csrfToken).set('Origin', 'https://attacker.example').send({ request: id, allow: true }).expect(403);
        await alice.post('/api/mcp/consent').set('X-CSRF-Token', info.body.csrfToken).send({ request: id, allow: false }).expect(200);
    });

    it('exposes note tools and isolates notes, tags and archived/deleted states', async function () {
        const initialized = await rpc(app, aliceToken, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'synthetic', version: '1' } });
        assert.equal(initialized.status, 200);
        const listed = await rpc(app, aliceToken, 'tools/list');
        const tools: { name: string; annotations: { readOnlyHint: boolean } }[] = listed.body.result.tools;
        const readTools = tools.filter(function (t) { return t.annotations.readOnlyHint; }).map(function (t) { return t.name; }).sort();
        const writeTools = tools.filter(function (t) { return !t.annotations.readOnlyHint; }).map(function (t) { return t.name; }).sort();
        assert.deepEqual(readTools, ['batch_get_notes', 'get_note', 'list_tags', 'search_notes']);
        assert.deepEqual(writeTools, ['batch_delete_notes', 'create_note', 'delete_note', 'update_note']);
        const search = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'search_notes', arguments: { query: 'marker' } }));
        assert.deepEqual(search.notes.map(function (note: { id: string }) { return note.id; }), [noteId]);
        assert.equal(search.notes[0].content, undefined);
        const full = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: noteId } }));
        assert.deepEqual(Object.keys(full).sort(), ['content', 'id', 'revision']);
        assert.equal(full.content, 'private marker #alpha #beta');
        assert.equal(toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: otherId } })).code, 'not_found');
        assert.equal(toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: archivedId } })).id, archivedId);
        await protocol(app, 'get', '/api/things').set('Authorization', 'Bearer ' + aliceToken).expect(401);
        const tags = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'list_tags', arguments: { limit: 1 } }));
        assert.equal(tags.tags.length, 1);
        assert.equal(tags.hasMore, true);
        assert(!tags.tags.some(function (tag: { name: string }) { return tag.name === 'other'; }));
        assert.equal((await things.getTagUsage(aliceId)).length, 3);
        const deleted = await insertThing(things, aliceId, 'deleted secret', ['deleted'], [], [], 4, 4);
        await things.del(aliceId, deleted._id, deleted.revision);
        assert.equal(toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: deleted._id } })).code, 'not_found');
    });

    it('returns complete Markdown with search summaries in one query when requested', async function () {
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-search-content', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const content = '# bulkmarkdown\n\n' + '正文😀 **bold**\n'.repeat(50);
        const first = await insertThing(things, aliceId, content, [], [], [], 10, 10);
        const second = await insertThing(things, aliceId, content + 'second', [], [], [], 11, 11);
        const finds: Document[] = [];
        function record(event: CommandStartedEvent) { if (event.commandName === 'find' && event.command.find === 'things') finds.push(event.command); }
        dbClient.on('commandStarted', record);
        try {
            for (const mode of ['regex', 'text']) {
                finds.length = 0;
                const full = toolBody(await rpc(isolated, aliceToken, 'tools/call', {
                    name: 'search_notes', arguments: { query: 'bulkmarkdown', mode: mode, include_content: true, limit: 1 }
                }));
                assert.equal(finds.length, 1, 'Search must not fetch each note separately');
                assert.equal(finds[0].projection.content, 1);
                assert([first._id, second._id].includes(full.notes[0].id));
                assert.equal(full.notes[0].content, full.notes[0].id === first._id ? content : content + 'second');
                assert.equal(full.notes[0].summary, Array.from(content).slice(0, 300).join(''));
                assert.equal(full.hasMore, true);
            }
            const defaults = toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'search_notes', arguments: { query: 'bulkmarkdown' } }));
            const disabled = toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'search_notes', arguments: { query: 'bulkmarkdown', include_content: false } }));
            assert.deepEqual(defaults, disabled);
            assert(defaults.notes.every(function (note: { content?: string }) { return note.content === undefined; }));
            const page = toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'search_notes', arguments: { query: 'bulkmarkdown', include_content: true, skip: 1, limit: 1 } }));
            assert.equal(page.notes[0].content, content);
            assert.equal(page.hasMore, false);
            const scoped = toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'search_notes', arguments: { query: 'marker', include_content: true } }));
            assert.deepEqual(scoped.notes.map(function (note: { id: string }) { return note.id; }), [noteId]);
            assert.equal(scoped.notes[0].content, 'private marker #alpha #beta');
            const oversized = await insertThing(things, aliceId, 'oversizebody '.repeat(12000), [], [], [], 12, 12);
            for (const name of ['search_notes', 'batch_get_notes']) {
                const args = name === 'search_notes' ? { query: 'oversizebody', include_content: true } : { ids: [oversized._id] };
                const response = await rpc(isolated, aliceToken, 'tools/call', { name: name, arguments: args });
                assert.equal(response.body.result.isError, true);
                assert.equal(toolBody(response).code, 'result_too_large');
            }
            await things.del(aliceId, oversized._id, oversized.revision);
        } finally {
            dbClient.removeListener('commandStarted', record);
            await things.del(aliceId, first._id, first.revision);
            await things.del(aliceId, second._id, second.revision);
        }
    });

    it('batch reads owner-scoped snapshots including archived notes in one IN query', async function () {
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-batch-read', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const deleted = await insertThing(things, aliceId, 'batch read deleted', [], [], [], 12, 12);
        await things.del(aliceId, deleted._id, deleted.revision);
        const ids = [noteId.toUpperCase(), archivedId, otherId, new ObjectId().toHexString(), deleted._id];
        const finds: Document[] = [];
        function record(event: CommandStartedEvent) { if (event.commandName === 'find' && event.command.find === 'things') finds.push(event.command); }
        dbClient.on('commandStarted', record);
        try {
            const result = toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'batch_get_notes', arguments: { ids: ids } }));
            assert.equal(finds.length, 1);
            assert.equal(finds[0].filter._id.$in.length, ids.length);
            assert.deepEqual(result.sort(function (a: { id: string }, b: { id: string }) { return a.id.localeCompare(b.id); }), [
                { id: noteId, content: 'private marker #alpha #beta', revision: 1 },
                { id: archivedId, content: 'archived marker #gamma', revision: 2 }
            ].sort(function (a, b) { return a.id.localeCompare(b.id); }));
        } finally {
            dbClient.removeListener('commandStarted', record);
        }
        assert.deepEqual(toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'batch_get_notes', arguments: { ids: [otherId] } })), []);
        const maximum = toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'batch_get_notes', arguments: { ids: Array(20).fill(noteId) } }));
        assert.equal(maximum.length, 1);
    });

    it('batch deletes in one tool call and reports per-note failures without rolling back successes', async function () {
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-batch-delete',
            logger: createLogger({ enabled: true, stream: function (entry) { logs.push(JSON.stringify(entry)); } }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const first = await insertThing(things, aliceId, 'batch delete first', [], [], [], 13, 13);
        const second = await insertThing(things, aliceId, 'batch delete second', [], [], [], 14, 14);
        const stale = await insertThing(things, aliceId, 'batch delete stale', [], [], [], 15, 15);
        const publicNote = await insertThing(things, aliceId, 'batch delete public', [], [], [], 16, 16);
        const sharedNote = await insertThing(things, aliceId, 'batch delete shared', [], [], [], 17, 17);
        await db.collection('things').updateOne({ _id: new ObjectId(publicNote._id) }, { $set: { public: true } });
        await db.collection('things').updateOne({ _id: new ObjectId(sharedNote._id) }, { $set: { shared: true } });
        const missingId = new ObjectId().toHexString();
        const items = [
            { id: first._id, expectedRevision: 1 },
            { id: stale._id, expectedRevision: 999 },
            { id: otherId, expectedRevision: 1 },
            { id: publicNote._id, expectedRevision: 1 },
            { id: sharedNote._id, expectedRevision: 1 },
            { id: missingId, expectedRevision: 1 },
            { id: second._id, expectedRevision: 1 },
            { id: first._id, expectedRevision: 1 }
        ];
        const beforeCount = logs.filter(function (line) { return line.includes('"event":"mcp_tool"'); }).length;
        const result = toolBody(await rpc(isolated, aliceToken, 'tools/call', { name: 'batch_delete_notes', arguments: { items: items } }));
        assert.deepEqual(result, { deleted: [first._id, second._id], errors: [
            { id: stale._id, code: 'revision_conflict' }, { id: otherId, code: 'not_found' },
            { id: publicNote._id, code: 'not_allowed' }, { id: sharedNote._id, code: 'not_allowed' },
            { id: missingId, code: 'not_found' }, { id: first._id, code: 'not_found' }
        ] });
        assert.equal(logs.filter(function (line) { return line.includes('"event":"mcp_tool"'); }).length, beforeCount + 1);
        const snapshots = await db.collection('things').find({ _id: { $in: [new ObjectId(first._id), new ObjectId(second._id)] } }).toArray();
        assert.equal(snapshots.length, 2, 'Deletion must retain the notes in trash');
        assert(snapshots.every(function (note) { return note.deletedAt && note.revision === 2; }));
        for (const item of [stale, publicNote, sharedNote]) assert.equal((await things.get(aliceId, item._id)).deletedAt, undefined);
        assert.equal((await things.get(bobId, otherId)).deletedAt, undefined);
        const success = toolBody(await rpc(isolated, aliceToken, 'tools/call', {
            name: 'batch_delete_notes', arguments: { items: [{ id: stale._id, expectedRevision: 1 }] }
        }));
        assert.deepEqual(success, { deleted: [stale._id], errors: [] });
    });

    it('validates batch inputs before writes and enforces read-only and revoked grants', async function () {
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-batch-validation', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const note = await insertThing(things, aliceId, 'batch validation note', [], [], [], 18, 18);
        const item = { id: note._id, expectedRevision: 1 };
        const cases = [
            ['search_notes', { include_content: 'true' }],
            ['batch_get_notes', { ids: [] }], ['batch_get_notes', { ids: Array(21).fill(note._id) }],
            ['batch_get_notes', { ids: ['invalid'] }], ['batch_get_notes', { ids: [note._id], userId: bobId }],
            ['batch_delete_notes', { items: [] }], ['batch_delete_notes', { items: Array(21).fill(item) }],
            ['batch_delete_notes', { items: [item, { id: note._id }] }],
            ['batch_delete_notes', { items: [item, { id: 'invalid', expectedRevision: 1 }] }],
            ['batch_delete_notes', { items: [item, { id: note._id, expectedRevision: 0 }] }],
            ['batch_delete_notes', { items: [item, { id: note._id, expectedRevision: 1.5 }] }],
            ['batch_delete_notes', { items: [Object.assign({}, item, { content: 'extra' })] }]
        ];
        for (const test of cases) {
            const rejected = await rpc(isolated, aliceToken, 'tools/call', { name: test[0], arguments: test[1] });
            assert(rejected.body.result.isError || rejected.body.error, JSON.stringify(test));
        }
        assert.equal((await things.get(aliceId, note._id)).revision, 1);
        const verifier = crypto.randomBytes(32).toString('base64url');
        const readConsent = await consent(isolated, alice, client, verifier, true, 'notes.read');
        const token = (await exchange(isolated, client, verifier, readConsent.redirect.searchParams.get('code'))).body.access_token;
        const read = toolBody(await rpc(isolated, token, 'tools/call', { name: 'batch_get_notes', arguments: { ids: [note._id] } }));
        assert.equal(read[0].id, note._id);
        const denied = toolBody(await rpc(isolated, token, 'tools/call', { name: 'batch_delete_notes', arguments: { items: [item] } }));
        assert.equal(denied.code, 'insufficient_scope');
        await protocol(isolated, 'post', '/oauth/revoke').type('form').send({ client_id: client.client_id, token: token }).expect(200);
        for (const name of ['batch_get_notes', 'batch_delete_notes']) {
            const args = name === 'batch_get_notes' ? { ids: [note._id] } : { items: [item] };
            assert.equal((await rpc(isolated, token, 'tools/call', { name: name, arguments: args })).status, 401);
        }
        assert.equal((await things.get(aliceId, note._id)).revision, 1);
    });

    it('creates, updates with revision check, and deletes notes via MCP tools', async function () {
        // Verify token with only notes.read cannot call write tools
        const readOnlyVerifier = crypto.randomBytes(32).toString('base64url');
        const readOnlyConsent = await consent(app, alice, client, readOnlyVerifier, true, 'notes.read');
        const readOnlyTokenRes = await exchange(app, client, readOnlyVerifier, readOnlyConsent.redirect.searchParams.get('code'));
        const readOnlyToken = readOnlyTokenRes.body.access_token;
        const scopeDenied = toolBody(await rpc(app, readOnlyToken, 'tools/call', {
            name: 'create_note', arguments: { content: 'forbidden write' }
        }));
        assert.equal(scopeDenied.code, 'insufficient_scope');

        // 1. create_note
        const created = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'create_note', arguments: { content: 'mcp created note #newtag', color: 'sage' }
        }));
        assert(created.id);
        assert.equal(created.revision, 1);
        assert.equal(created.content, undefined);

        // Verify Bob cannot read it
        assert.equal(toolBody(await rpc(app, bobToken, 'tools/call', { name: 'get_note', arguments: { id: created.id } })).code, 'not_found');

        // Verify tags updated
        const tags = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'list_tags', arguments: {} }));
        assert(tags.tags.some(function (t: { name: string }) { return t.name === 'newtag'; }));

        // 2. update_note with revision conflict
        const conflict = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: created.id, expectedRevision: 999, content: 'conflict content' }
        }));
        assert.equal(conflict.code, 'revision_conflict');

        // 3. update_note success
        const updated = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: created.id, expectedRevision: 1, content: 'mcp updated content #updated' }
        }));
        assert.equal(updated.id, created.id);
        assert.equal(updated.revision, 2);
        assert.equal(updated.content, undefined);

        // Verify reading back shows updated content
        const readBack = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: created.id } }));
        assert.equal(readBack.content, 'mcp updated content #updated');
        assert.equal(readBack.revision, 2);

        // 4. delete_note with revision conflict
        const deleteConflict = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'delete_note', arguments: { id: created.id, expectedRevision: 1 }
        }));
        assert.equal(deleteConflict.code, 'revision_conflict');

        // 5. delete_note success
        const deleted = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'delete_note', arguments: { id: created.id, expectedRevision: 2 }
        }));
        assert.equal(deleted.id, created.id);
        assert.equal(deleted.deleted, true);

        // Verify get_note now returns not_found
        assert.equal(toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: created.id } })).code, 'not_found');

        // Reject modifying or deleting public or shared notes
        const publicId = new ObjectId();
        await db.collection('things').insertOne({
            _id: publicId, ownerId: aliceId, content: 'public note', tags: [],
            attachments: [], createdAt: 1, modifiedAt: 1, revision: 1, public: true, shared: false
        });
        const sharedId = new ObjectId();
        await db.collection('things').insertOne({
            _id: sharedId, ownerId: aliceId, content: 'shared note', tags: [],
            attachments: [], createdAt: 1, modifiedAt: 1, revision: 1, public: false, shared: true
        });

        const pubUpdate = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: publicId.toHexString(), expectedRevision: 1, content: 'tampered public' }
        }));
        assert.equal(pubUpdate.code, 'not_allowed');

        const sharedUpdate = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: sharedId.toHexString(), expectedRevision: 1, content: 'tampered shared' }
        }));
        assert.equal(sharedUpdate.code, 'not_allowed');

        const pubDelete = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'delete_note', arguments: { id: publicId.toHexString(), expectedRevision: 1 }
        }));
        assert.equal(pubDelete.code, 'not_allowed');

        const sharedDelete = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'delete_note', arguments: { id: sharedId.toHexString(), expectedRevision: 1 }
        }));
        assert.equal(sharedDelete.code, 'not_allowed');
    });

    it('marks assistant writes with changed fields until the owner writes or restores', async function () {
        const created = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'create_note', arguments: { content: 'assistant draft #provenance' }
        }));
        let stored = await db.collection('things').findOne({ _id: new ObjectId(created.id) });
        assert(stored);
        assert.equal(stored.assistant.action, 'create');
        assert.equal(stored.assistant.client, 'Synthetic Gemini');
        assert.equal(stored.assistant.previous, undefined);

        toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: created.id, expectedRevision: 1, content: 'assistant rewrite #provenance', sticky: true }
        }));
        stored = await db.collection('things').findOne({ _id: new ObjectId(created.id) });
        assert(stored);
        assert.equal(stored.assistant.action, 'update');
        assert.deepEqual(stored.assistant.previous, { content: 'assistant draft #provenance', sticky: false });
        const listed = (await alice.get('/api/things').query({ filter: 'rewrite' }).expect(200)).body.things;
        assert.deepEqual(listed[0].assistant.previous, stored.assistant.previous, 'owner REST reads expose the marker for undo');

        // Owner undo is an ordinary revision-checked PUT and clears the marker.
        const undone = (await alice.put('/api/things/' + created.id).send({
            content: stored.assistant.previous.content, sticky: false, expectedRevision: 2
        }).expect(201)).body.thing;
        assert.equal(undone.content, 'assistant draft #provenance');
        assert.equal(undone.assistant, undefined);

        toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'delete_note', arguments: { id: created.id, expectedRevision: 3 }
        }));
        stored = await db.collection('things').findOne({ _id: new ObjectId(created.id) });
        assert(stored);
        assert.equal(stored.assistant.action, 'delete');
        const restored = (await alice.post('/api/things/' + created.id + '/restore').send({ expectedRevision: 4 }).expect(200)).body.thing;
        assert.equal(restored.assistant, undefined);
    });

    it('restricts legacy grants without stored scopes to read-only access', async function () {
        const legacyGrantId = 'legacy-grant-' + Date.now();
        await db.collection<Grant>('mcp_grants').insertOne({
            _id: legacyGrantId, userId: aliceId, clientId: client.client_id, clientName: 'Legacy Client',
            createdAt: new Date(), expiresAt: new Date(Date.now() + 86400000)
        });
        const legacyToken = 'legacy-token-' + Date.now();
        await db.collection<Token>('mcp_tokens').insertOne({
            _id: hash(legacyToken), clientId: client.client_id, grantId: legacyGrantId,
            expiresAt: new Date(Date.now() + 86400000)
        });
        // Can read
        const readRes = toolBody(await rpc(app, legacyToken, 'tools/call', { name: 'get_note', arguments: { id: noteId } }));
        assert.equal(readRes.content, 'private marker #alpha #beta');
        // Cannot write
        const writeRes = toolBody(await rpc(app, legacyToken, 'tools/call', {
            name: 'create_note', arguments: { content: 'legacy write attempt' }
        }));
        assert.equal(writeRes.code, 'insufficient_scope');
    });

    it('rejects concurrent write races with the same expectedRevision to prevent overwrite conflicts', async function () {
        const created = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'create_note', arguments: { content: 'concurrency test note #race' }
        }));
        assert.equal(created.revision, 1);

        const results = await Promise.all([
            rpc(app, aliceToken, 'tools/call', {
                name: 'update_note', arguments: { id: created.id, expectedRevision: 1, content: 'race update A' }
            }),
            rpc(app, aliceToken, 'tools/call', {
                name: 'update_note', arguments: { id: created.id, expectedRevision: 1, content: 'race update B' }
            })
        ]);

        const bodies = results.map(function (res) { return toolBody(res); });
        const succeeded = bodies.filter(function (b) { return b.revision === 2; });
        const conflicts = bodies.filter(function (b) { return b.code === 'revision_conflict'; });

        assert.equal(succeeded.length, 1, 'Exactly one concurrent update must succeed');
        assert.equal(conflicts.length, 1, 'The competing concurrent update must receive a revision_conflict');

        const current = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: created.id } }));
        assert.equal(current.revision, 2);
        assert(['race update A', 'race update B'].includes(current.content));
    });

    it('derives tags from the updated body and retained attachment names via MCP', async function () {
        const attachments = [{ identifier: 'plan-attachment', fileName: 'plan#123.txt', type: 'text/plain' }];
        const note = await insertThing(things, aliceId, 'before #old', ['old'], attachments, [], 19, 19);
        const content = 'see [plan#123.txt] #real';
        const updated = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: note._id, expectedRevision: note.revision, content }
        }));
        assert.equal(updated.revision, 2);
        const stored = await things.get(aliceId, note._id);
        assert.equal(stored.content, content);
        assert.deepEqual(stored.attachments, attachments);
        assert.deepEqual(stored.tags, ['real']);
    });

    it('advertises shared note colors and rejects unsupported colors before writing', async function () {
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-colors',
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const note = toolBody(await rpc(isolated, aliceToken, 'tools/call', {
            name: 'create_note', arguments: { content: 'MCP color contract' }
        }));
        assert.equal((await things.get(aliceId, note.id)).color, 'default');
        const expectedRevision = note.revision;
        const listed = await rpc(isolated, aliceToken, 'tools/list');
        for (const name of ['create_note', 'update_note']) {
            const tool = listed.body.result.tools.find((item: { name: string }) => item.name === name);
            assert.deepEqual(tool.inputSchema.properties.color.enum, NOTE_COLORS);
        }
        const count = await db.collection('things').countDocuments();
        for (const [name, args] of [['create_note', { content: 'invalid color' }], ['update_note', { id: note.id, expectedRevision }]] as const) {
            const rejected = await rpc(isolated, aliceToken, 'tools/call', { name, arguments: { ...args, color: 'invalid' } });
            assert(rejected.body.result?.isError || rejected.body.error);
        }
        assert.equal(await db.collection('things').countDocuments(), count);
        assert.equal((await things.get(aliceId, note.id)).revision, expectedRevision);
    });

    it('preserves attachments, color, sticky, and archived properties when updating only partial fields', async function () {
        const noteWithAttachmentsId = new ObjectId();
        const sampleAttachments = [
            { id: 'att-1', name: 'diagram.png', size: 1024, mime: 'image/png' },
            { id: 'att-2', name: 'data.csv', size: 2048, mime: 'text/csv' }
        ];
        await db.collection('things').insertOne({
            _id: noteWithAttachmentsId, ownerId: aliceId, content: 'initial note #tagged',
            tags: [{ name: 'tagged' }], attachments: sampleAttachments,
            color: 'sage', sticky: true, archived: false,
            createdAt: 1000, modifiedAt: 1000, revision: 1, public: false, shared: false
        });

        // 1. Update ONLY content
        const update1 = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: noteWithAttachmentsId.toHexString(), expectedRevision: 1, content: 'updated content #preserved' }
        }));
        assert.equal(update1.revision, 2);

        const noteAfter1 = await db.collection('things').findOne({ _id: noteWithAttachmentsId });
        assert(noteAfter1);
        assert.equal(noteAfter1.content, 'updated content #preserved');
        assert.deepEqual(noteAfter1.attachments, sampleAttachments, 'Attachments must be preserved across content-only update');
        assert.equal(noteAfter1.color, 'sage', 'Color must be preserved');
        assert.equal(noteAfter1.sticky, true, 'Sticky pin must be preserved');
        assert.equal(noteAfter1.archived, false, 'Archived status must be preserved');

        // 2. Update ONLY color
        const update2 = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: noteWithAttachmentsId.toHexString(), expectedRevision: 2, color: 'coral' }
        }));
        assert.equal(update2.revision, 3);

        const noteAfter2 = await db.collection('things').findOne({ _id: noteWithAttachmentsId });
        assert(noteAfter2);
        assert.equal(noteAfter2.content, 'updated content #preserved', 'Content must be preserved across color-only update');
        assert.deepEqual(noteAfter2.attachments, sampleAttachments, 'Attachments must be preserved across color-only update');
        assert.equal(noteAfter2.color, 'coral');
        assert.equal(noteAfter2.sticky, true);

        // 3. Update ONLY sticky pin
        const update3 = toolBody(await rpc(app, aliceToken, 'tools/call', {
            name: 'update_note', arguments: { id: noteWithAttachmentsId.toHexString(), expectedRevision: 3, sticky: false }
        }));
        assert.equal(update3.revision, 4);

        const noteAfter3 = await db.collection('things').findOne({ _id: noteWithAttachmentsId });
        assert(noteAfter3);
        assert.equal(noteAfter3.sticky, false);
        assert.equal(noteAfter3.color, 'coral', 'Color must remain preserved');
        assert.deepEqual(noteAfter3.attachments, sampleAttachments, 'Attachments must remain preserved');
    });

    it('enforces strict two-way isolation between browser sessions and MCP tokens', async function () {
        // 1. Browser session cookie cannot authenticate /mcp protocol endpoint without Bearer token
        const sessionToMcp = await alice.post('/mcp').set('Host', mcpHost).set('Accept', 'application/json, text/event-stream')
            .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
        assert.equal(sessionToMcp.status, 401);
        assert.equal(sessionToMcp.body.error, 'invalid_token');

        // 2. MCP Bearer token cannot access browser REST endpoints
        await protocol(app, 'get', '/api/things').set('Authorization', 'Bearer ' + aliceToken).expect(401);
        await protocol(app, 'post', '/api/things').set('Authorization', 'Bearer ' + aliceToken)
            .send({ content: 'bypass attempt' }).expect(401);
        await protocol(app, 'put', '/api/things/' + noteId).set('Authorization', 'Bearer ' + aliceToken)
            .send({ content: 'bypass attempt' }).expect(401);
        await protocol(app, 'delete', '/api/things/' + noteId).set('Authorization', 'Bearer ' + aliceToken).expect(401);
        await protocol(app, 'get', '/api/profile').set('Authorization', 'Bearer ' + aliceToken).expect(401);

        // 3. MCP Bearer token cannot access browser MCP management endpoints (/api/mcp/connections, /api/mcp/consent)
        await protocol(app, 'get', '/api/mcp/connections').set('Authorization', 'Bearer ' + aliceToken).expect(401);
        await protocol(app, 'get', '/api/mcp/consent').set('Authorization', 'Bearer ' + aliceToken).query({ request: 'any' }).expect(401);
        await protocol(app, 'post', '/api/mcp/consent').set('Authorization', 'Bearer ' + aliceToken).send({ request: 'any', allow: true }).expect(401);
    });

    it('bounds summaries, full responses, input and page depth without silently truncating notes', async function () {
        const large = await insertThing(things, aliceId, 'large'.repeat(40000), [], [], [], 5, 5);
        const response = await rpc(app, aliceToken, 'tools/call', { name: 'get_note', arguments: { id: large._id } });
        assert.equal(response.body.result.isError, true);
        assert.equal(toolBody(response).code, 'result_too_large');
        const search = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'search_notes', arguments: { query: 'large', mode: 'regex' } }));
        assert(search.notes[0].summary.length <= 300);
        const textSearch = toolBody(await rpc(app, aliceToken, 'tools/call', { name: 'search_notes', arguments: { query: 'marker', mode: 'text' } }));
        assert.equal(textSearch.notes[0].id, noteId);
        const searchLog = logs.map(function (line) { return JSON.parse(line); }).filter(function (entry) {
            return entry.event === 'mcp_tool' && entry.tool === 'search_notes';
        }).pop();
        assert.equal(searchLog.mode, 'text');
        assert.equal(searchLog.count, textSearch.notes.length);
        const invalid = await rpc(app, aliceToken, 'tools/call', { name: 'search_notes', arguments: { skip: 1001 } });
        assert(invalid.body.result.isError || invalid.body.error);
        await protocol(app, 'post', '/mcp').set('Authorization', 'Bearer ' + aliceToken).send({ huge: 'x'.repeat(66000) }).expect(413);
        const logText = logs.join('');
        [aliceToken, bobToken, 'private marker', 'other user secret', 'SyntheticPassword123!'].forEach(function (secret) { assert(!logText.includes(secret)); });
    });

    it('does not leak concurrency slots when clients disconnect during authentication', async function () {
        let entered = Promise.withResolvers<void>();
        let closed = Promise.withResolvers<void>();
        let release = Promise.withResolvers<void>();
        let pending: http.ClientRequest | undefined;
        const users = {
            ...repos.users,
            async get(id: string) {
                const user = await repos.users.get(id);
                if (id === aliceId) {
                    entered.resolve();
                    await release.promise;
                }
                return user;
            }
        };
        const isolated = createApp({ db, repos: { ...repos, users }, sessionMemory: true, sessionSecret: 'synthetic-disconnects',
            logger: createLogger({ enabled: false }), mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const harness = express();
        harness.use((req, res, next) => { res.once('close', closed.resolve); next(); });
        harness.use(isolated);
        const server = harness.listen(0, '127.0.0.1');
        try {
            await once(server, 'listening');
            const address = server.address();
            assert(address && typeof address !== 'string');
            for (let i = 0; i < 17; i++) {
                entered = Promise.withResolvers<void>();
                closed = Promise.withResolvers<void>();
                release = Promise.withResolvers<void>();
                pending = http.request({ host: '127.0.0.1', port: address.port, path: '/mcp', method: 'POST', headers: {
                    Host: mcpHost, Authorization: 'Bearer ' + aliceToken, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'
                } });
                pending.on('error', function () {});
                pending.end(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/list' }));
                await entered.promise;
                pending.destroy();
                await closed.promise;
                release.resolve();
                await setImmediate();
            }
            assert.equal((await rpc(isolated, aliceToken, 'tools/list')).status, 200);
        } finally {
            release.resolve();
            pending?.destroy();
            await server[Symbol.asyncDispose]();
        }
    });

    it('rejects batch calls and over-budget IDs before dispatching tools', async function () {
        const beforeCount = logs.filter(function (line) { return line.includes('"event":"mcp_tool"'); }).length;
        const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_note', arguments: { id: noteId } } };
        const batch = await protocol(app, 'post', '/mcp').set('Authorization', 'Bearer ' + aliceToken).set('Accept', 'application/json, text/event-stream')
            .send([message, Object.assign({}, message, { id: 2 })]).expect(400);
        assert.equal(batch.body.error.code, -32600);
        for (const id of ['x'.repeat(8192), '"'.repeat(128), '旅'.repeat(85)]) {
            const rejected = await protocol(app, 'post', '/mcp').set('Authorization', 'Bearer ' + aliceToken).set('Accept', 'application/json, text/event-stream')
                .send(Object.assign({}, message, { id: id })).expect(400);
            assert.equal(rejected.body.id, null);
        }
        assert.equal(logs.filter(function (line) { return line.includes('"event":"mcp_tool"'); }).length, beforeCount);
        const large = await insertThing(things, aliceId, 'x'.repeat(125 * 1024), [], [], [], 6, 6);
        const accepted = await protocol(app, 'post', '/mcp').set('Authorization', 'Bearer ' + aliceToken).set('Accept', 'application/json, text/event-stream')
            .send(Object.assign({}, message, { id: '"'.repeat(127), params: { name: 'get_note', arguments: { id: large._id } } })).expect(200);
        assert.equal(accepted.body.result.isError, undefined);
        assert(Buffer.byteLength(accepted.text) <= 128 * 1024);
    });

    it('provides bounded CORS for discovery, preflight and unauthenticated/error responses', async function () {
        const clientOrigin = 'https://gemini.google.com';
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-cors', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback], allowedOrigins: [clientOrigin] } });
        for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server']) {
            const metadata = await protocol(isolated, 'get', path).set('Origin', clientOrigin).expect(200);
            assert.equal(metadata.headers['access-control-allow-origin'], clientOrigin);
            await protocol(isolated, 'options', path).set('Origin', clientOrigin).set('Access-Control-Request-Method', 'GET').expect(204);
        }
        const unauthorized = await protocol(isolated, 'post', '/mcp').set('Origin', clientOrigin).expect(401);
        assert.equal(unauthorized.headers['access-control-allow-origin'], clientOrigin);
        assert(unauthorized.headers['access-control-expose-headers'].includes('WWW-Authenticate'));
        assert.equal(unauthorized.headers['access-control-allow-credentials'], undefined);
        const preflight = await protocol(isolated, 'options', '/oauth/token').set('Origin', clientOrigin).set('Access-Control-Request-Method', 'POST').expect(204);
        assert(preflight.headers['access-control-allow-headers'].includes('Authorization'));
        const invalid = await protocol(isolated, 'post', '/mcp').set('Origin', clientOrigin).set('Authorization', 'Bearer ' + aliceToken).send([]).expect(400);
        assert.equal(invalid.headers['access-control-allow-origin'], clientOrigin);
        const denied = await protocol(isolated, 'get', '/.well-known/oauth-protected-resource/mcp').set('Origin', 'https://attacker.example').expect(403);
        assert.equal(denied.headers['access-control-allow-origin'], undefined);
    });

    it('closes a stalled body at the absolute protocol deadline', async function () {
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-deadline', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback], protocolDeadlineMs: 150 } });
        const server = isolated.listen(0, '127.0.0.1');
        try {
            await once(server, 'listening');
            const address = server.address();
            assert(address && typeof address !== 'string');
            const started = Date.now();
            const error = await new Promise<NodeJS.ErrnoException>(function (resolve, reject) {
                const pending = http.request({ host: '127.0.0.1', port: address.port, path: '/mcp', method: 'POST', headers: {
                    Host: mcpHost, Authorization: 'Bearer ' + aliceToken, 'Content-Type': 'application/json', 'Content-Length': '1000'
                } });
                pending.setTimeout(2000, function () { pending.destroy(new Error('Server deadline did not close request')); });
                pending.on('error', resolve);
                pending.on('response', function (response) { response.resume(); reject(new Error('Expected deadline socket close, not response')); });
                pending.write('{');
            });
            assert.equal(error.code, 'ECONNRESET');
            assert(Date.now() - started >= 100 && Date.now() - started < 2000);
        } finally {
            await server[Symbol.asyncDispose]();
        }
    });

    it('revokes only the signed-in user grant, including two users of the same client', async function () {
        const list = await alice.get('/api/mcp/connections').expect(200);
        const grant = list.body.connections.find(function (connection: { clientName: string }) { return connection.clientName === 'Synthetic Gemini'; });
        const record = await db.collection<Token>('mcp_tokens').findOne({ _id: hash(aliceToken) });
        assert(record);
        await bob.delete('/api/mcp/connections/' + record.grantId).set('X-CSRF-Token', (await bob.get('/api/mcp/connections')).body.csrfToken).expect(204);
        assert.equal((await rpc(app, aliceToken, 'tools/list')).status, 200);
        await alice.delete('/api/mcp/connections/' + record.grantId).expect(403);
        await alice.delete('/api/mcp/connections/' + record.grantId).set('X-CSRF-Token', list.body.csrfToken).expect(204);
        assert.equal((await rpc(app, aliceToken, 'tools/list')).status, 401);
        assert.equal((await rpc(app, bobToken, 'tools/list')).status, 200);
        assert(grant);
    });

    it('rejects refresh grants and supports token-only revocation without disabling its client', async function () {
        await protocol(app, 'post', '/oauth/token').type('form').send({ client_id: client.client_id, grant_type: 'refresh_token', refresh_token: 'synthetic' }).expect(400);
        const token = await connect(app, bob, client);
        await protocol(app, 'post', '/oauth/revoke').type('form').send({ client_id: client.client_id, token: token }).expect(200);
        assert.equal((await rpc(app, token, 'tools/list')).status, 401);
        assert.equal((await rpc(app, bobToken, 'tools/list')).status, 200);
    });

    it('limits public discovery requests independently of authentication', async function () {
        const isolated = createApp({ db, sessionMemory: true, sessionSecret: 'synthetic-limits', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        for (let i = 0; i < 120; i++) await protocol(isolated, 'get', '/.well-known/oauth-protected-resource/mcp').expect(200);
        await protocol(isolated, 'get', '/.well-known/oauth-protected-resource/mcp').expect(429);
    });

    it('rejects username-only legacy sessions instead of inferring a grant identity', async function () {
        const store = new session.MemoryStore();
        const isolated = createApp({ db, sessionStore: store, sessionSecret: 'synthetic-legacy-session', logger: createLogger({ enabled: false }),
            mcp: { enabled: true, publicUrl: origin, redirectUris: [callback] } });
        const agent = request.agent(isolated);
        const login = await agent.post('/api/login').send({ username: 'mcp_alice', password: 'SyntheticPassword123!' }).expect(200);
        const cookies = login.headers['set-cookie'];
        assert(Array.isArray(cookies));
        const match = cookies[0].match(/^connect\.sid=([^;]+)/);
        assert(match);
        const sid = decodeURIComponent(match[1]).slice(2).split('.')[0];
        const stored = await new Promise<session.SessionData>((resolve, reject) => {
            store.get(sid, (error, value) => {
                if (error || !value) reject(error || new Error('Missing login session'));
                else resolve(value);
            });
        });
        delete stored.userId;
        await new Promise<void>((resolve, reject) => {
            store.set(sid, stored, error => { if (error) reject(error); else resolve(); });
        });
        await agent.get('/api/mcp/connections').expect(401);
    });

    it('rejects expired tokens/grants and removed users before Mongo TTL cleanup', async function () {
        const token = await connect(app, bob, client);
        await db.collection<Token>('mcp_tokens').updateOne({ _id: hash(token) }, { $set: { expiresAt: new Date(0) } });
        assert.equal((await rpc(app, token, 'tools/list')).status, 401);
        const token2 = await connect(app, bob, client);
        const record = await db.collection<Token>('mcp_tokens').findOne({ _id: hash(token2) });
        assert(record);
        await db.collection<Grant>('mcp_grants').updateOne({ _id: record.grantId }, { $set: { expiresAt: new Date(0) } });
        assert.equal((await rpc(app, token2, 'tools/list')).status, 401);
        await db.collection('users').updateOne({ _id: new ObjectId(bobId) }, { $set: { status: 'disabled' } });
        assert.equal((await rpc(app, bobToken, 'tools/list')).status, 401);
        await bob.get('/api/mcp/connections').expect(401);
        await db.collection('users').updateOne({ _id: new ObjectId(bobId) }, { $set: { status: 'active' } });
        // Simulate a deleted identity without modifying the real user repository.
        const valid = await connect(app, bob, client);
        const validRecord = await db.collection<Token>('mcp_tokens').findOne({ _id: hash(valid) });
        assert(validRecord);
        await db.collection<Grant>('mcp_grants').updateOne({ _id: validRecord.grantId }, { $set: { userId: 'synthetic-removed-user' } });
        assert.equal((await rpc(app, valid, 'tools/list')).status, 401);
        // A username matching an old stable ID must not resurrect that user's token.
        await repos.users.create(bobId, 'collision@example.test', 'Synthetic collision', 'SyntheticPassword123!');
        await db.collection('users').deleteOne({ _id: new ObjectId(bobId) });
        assert.equal((await rpc(app, bobToken, 'tools/list')).status, 401);
        await bob.get('/api/mcp/connections').expect(401);
    });
});
