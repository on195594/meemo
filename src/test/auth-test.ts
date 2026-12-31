import assert from 'node:assert/strict';
import expect from 'expect.js';
import { createUsers } from '../users.ts';
import type { Users } from '../users.ts';
import request from 'supertest';
import session from 'express-session';
import type { Collection, Db, MongoClient } from 'mongodb';
import { createApp } from '../http/app.ts';
import { resolveSessionMaxAgeMs, storeOptions } from '../http/session.ts';
import type { SessionOptions } from '../http/session.ts';
import * as helpers from './helpers.ts';

function sessionCookie(response: request.Response): string {
    const cookies = response.headers['set-cookie'];
    assert(Array.isArray(cookies));
    const cookie = cookies.find(value => value.startsWith('connect.sid='));
    assert(cookie);
    return cookie;
}

describe('Authentication & Registration Policy', function () {
    let app: ReturnType<typeof createApp>;
    let dbClient: MongoClient;
    let db: Db;
    let users: Users;
    let sessions: Collection<{ _id: string; session: string; expires: Date; lastModified: Date }>;

    async function readSession(sid: string) {
        const doc = await sessions.findOne({ _id: sid });
        assert(doc);
        return doc;
    }

    async function resetUsers() {
        await db.collection('users').deleteMany({});
    }

    before(async function () {
        process.env.REGISTRATION_MODE = 'open';

        await helpers.clearDatabase();
        dbClient = await helpers.connectTestDb();
        db = dbClient.db();
        users = createUsers(db);
        sessions = db.collection('sessions');
        app = createApp({ db, sessionMemory: true, sessionSecret: 'test' });
    });

    after(async function () {
        try {
            delete process.env.REGISTRATION_MODE;
            await helpers.clearDatabase();
        } finally {
            if (dbClient) await dbClient.close();
        }
    });

    describe('POST /api/register', () => {
        const account = {
            username: 'Alice_User-1', password: 'password123', email: 'alice@example.com', displayName: 'Alice'
        };
        const register = (body: object) => request(app).post('/api/register').send(body);

        beforeEach(async () => {
            process.env.REGISTRATION_MODE = 'open';
            await resetUsers();
        });

        for (const [name, body, message] of [
            ['missing fields', { username: 'validuser' }, /missing username, password, email or displayName/],
            ['invalid username', { ...account, username: 'user/name..invalid' }, /username must be 3-32 characters/],
            ['short username', { ...account, username: 'ab' }, /username must be 3-32 characters/],
            ['short password', { ...account, password: 'short' }, /password must be between 8 and 128 characters/],
            ['invalid email', { ...account, email: 'notanemail' }, /invalid email address/],
            ['blank display name', { ...account, displayName: '   ' }, /displayName must be between 1 and 64 characters/]
        ] as const) {
            it('rejects ' + name, async () => {
                const res = await register(body).expect(400);
                assert.match(res.body.message, message);
            });
        }

        it('normalizes usernames and rejects a duplicate even with a different email', async () => {
            await register(account).expect(201);
            const username = account.username.toLowerCase();
            assert.equal((await users.resolveUser(username)).username, username);
            await register({ ...account, username, email: 'another@example.com' }).expect(409);
        });

        it('blocks registration when disabled', async () => {
            process.env.REGISTRATION_MODE = 'disabled';
            const res = await register(account).expect(403);
            assert.match(res.body.message, /Registration is disabled/);
        });

        describe('atomic first-user registration', function () {
            beforeEach(async function () {
                process.env.REGISTRATION_MODE = 'first-user';
                await db.collection('system_config').deleteMany({});
            });

            afterEach(async function () {
                await Promise.all([resetUsers(), db.collection('system_config').deleteMany({})]);
                process.env.REGISTRATION_MODE = 'open';
            });

            it('closes registration after the first account', async () => {
                await register(account).expect(201);
                const res = await register({ ...account, username: 'seconduser', email: 'second@example.com' }).expect(403);
                assert.match(res.body.message, /Registration is closed/);
            });

            it('allows exactly one of 20 concurrent first-user registrations', async function () {
                const responses = await Promise.all(Array.from({ length: 20 }, function (_, index) {
                    return request(app)
                        .post('/api/register')
                        .send({
                            username: 'concurrent' + index,
                            password: 'password123',
                            email: 'concurrent' + index + '@example.com',
                            displayName: 'Concurrent User ' + index
                        });
                }));
                const statuses = responses.map(function (response) { return response.status; });

                expect(statuses.filter(function (status) { return status === 201; }).length).to.equal(1);
                expect(statuses.filter(function (status) { return status === 403; }).length).to.equal(19);
                expect(await users.count()).to.equal(1);
            });

            it('closes registration when an existing database has no claim record', async function () {
                await db.collection('users').insertOne({
                    username: 'existinguser',
                    usernameNorm: 'existinguser',
                    displayName: 'Existing User',
                    email: 'existing@example.com',
                    passwordHash: 'unused',
                    createdAt: Date.now(),
                    status: 'active'
                });

                await request(app)
                    .post('/api/register')
                    .send({
                        username: 'newuser',
                        password: 'password123',
                        email: 'new@example.com',
                        displayName: 'New User'
                    })
                    .expect(403);

                expect(await users.count()).to.equal(1);
                expect(await db.collection<{ _id: string }>('system_config').countDocuments({
                    _id: 'registration-initialized'
                })).to.equal(1);
            });

            it('releases the claim when user creation fails', async function () {
                await db.collection('users').insertOne({
                    username: 'disableduser',
                    usernameNorm: 'disableduser',
                    displayName: 'Disabled User',
                    email: 'disabled@example.com',
                    passwordHash: 'unused',
                    createdAt: Date.now(),
                    status: 'disabled'
                });

                await request(app)
                    .post('/api/register')
                    .send({
                        username: 'disableduser',
                        password: 'password123',
                        email: 'replacement@example.com',
                        displayName: 'Replacement User'
                    })
                    .expect(409);

                expect(await db.collection<{ _id: string }>('system_config').countDocuments({
                    _id: 'registration-initialized'
                })).to.equal(0);

                await request(app)
                    .post('/api/register')
                    .send({
                        username: 'recoveryuser',
                        password: 'password123',
                        email: 'recovery@example.com',
                        displayName: 'Recovery User'
                    })
                    .expect(201);
                expect(await users.count()).to.equal(1);
            });
        });
    });

    describe('MongoDB sessions and production cookies', function () {
        function createMongoApp(options: SessionOptions) {
            return createApp({ db, sessionSecret: 'mongo-session-test-secret', ...options });
        }

        it('persists a login across independent application instances', async function () {
            const previousMode = process.env.REGISTRATION_MODE;
            try {
                process.env.REGISTRATION_MODE = 'open';
                const app1 = createMongoApp({ isProduction: false });
                await request(app1).post('/api/register').send({
                    username: 'persistentuser', password: 'password123',
                    email: 'persistent@example.com', displayName: 'Persistent User'
                }).expect(201);
                const login = await request(app1).post('/api/login')
                    .send({ username: 'persistentuser', password: 'password123' }).expect(200);
                const cookie = sessionCookie(login);
                expect(cookie).to.be.ok();

                const app2 = createMongoApp({ isProduction: false });
                const profile = await request(app2).get('/api/profile')
                    .set('Cookie', cookie.split(';')[0]).expect(200);
                expect(profile.body.user.username).to.equal('persistentuser');
                expect(profile.body.user.email).to.equal('persistent@example.com');
            } finally {
                if (previousMode === undefined) delete process.env.REGISTRATION_MODE;
                else process.env.REGISTRATION_MODE = previousMode;
            }
        });

        it('sets Secure only for an HTTPS production origin', async function () {
            const previousOrigin = process.env.APP_ORIGIN;
            try {
                await users.create('cookieuser', 'cookie@example.com', 'Cookie User', 'password123');
                process.env.APP_ORIGIN = 'https://notes.example.com';
                const httpsApp = createMongoApp({ isProduction: true });
                httpsApp.set('trust proxy', 'loopback');
                const secure = await request(httpsApp).post('/api/login')
                    .set('X-Forwarded-Proto', 'https')
                    .send({ username: 'cookieuser', password: 'password123' }).expect(200);
                const secureCookie = sessionCookie(secure);
                expect(secureCookie).to.be.ok();
                expect(/; Secure(?:;|$)/.test(secureCookie)).to.be(true);

                process.env.APP_ORIGIN = 'http://notes.example.com';
                const httpApp = createMongoApp({ isProduction: true });
                const insecure = await request(httpApp).post('/api/login')
                    .send({ username: 'cookieuser', password: 'password123' }).expect(200);
                const insecureCookie = sessionCookie(insecure);
                expect(insecureCookie).to.be.ok();
                expect(/; Secure(?:;|$)/.test(insecureCookie)).to.be(false);
            } finally {
                if (previousOrigin === undefined) delete process.env.APP_ORIGIN;
                else process.env.APP_ORIGIN = previousOrigin;
            }
        });

        it('resolves SESSION_MAX_AGE_DAYS with 30-day default and bounded fallback', function () {
            const previousDays = process.env.SESSION_MAX_AGE_DAYS;
            const dayMs = 24 * 3600 * 1000;
            try {
                delete process.env.SESSION_MAX_AGE_DAYS;
                expect(resolveSessionMaxAgeMs()).to.equal(30 * dayMs);

                process.env.SESSION_MAX_AGE_DAYS = '90';
                expect(resolveSessionMaxAgeMs()).to.equal(90 * dayMs);

                ['0', '-5', 'abc', '1.5', '400'].forEach(function (invalid) {
                    process.env.SESSION_MAX_AGE_DAYS = invalid;
                    expect(resolveSessionMaxAgeMs()).to.equal(30 * dayMs);
                });
            } finally {
                if (previousDays === undefined) delete process.env.SESSION_MAX_AGE_DAYS;
                else process.env.SESSION_MAX_AGE_DAYS = previousDays;
            }
        });

        it('issues a persistent 30-day rolling cookie and refreshes MongoDB expiration after touchAfter', async function () {
            const previousDays = process.env.SESSION_MAX_AGE_DAYS;
            const dayMs = 24 * 3600 * 1000;
            const thirtyDaysMs = 30 * dayMs;
            try {
                delete process.env.SESSION_MAX_AGE_DAYS;
                await users.create('slidinguser', 'sliding@example.com', 'Sliding User', 'password123');
                const slidingApp = createMongoApp({ isProduction: false });

                const anonRes = await request(slidingApp).get('/api/users').expect(200);
                expect(anonRes.headers['set-cookie']).to.be(undefined);

                const loginTime = Date.now();
                const loginRes = await request(slidingApp).post('/api/login')
                    .send({ username: 'slidinguser', password: 'password123' }).expect(200);
                const cookie = sessionCookie(loginRes);
                expect(cookie).to.be.ok();
                expect(cookie).to.contain('HttpOnly');
                expect(cookie).to.contain('SameSite=Strict');

                const expiresMatch = cookie.match(/;\s*Expires=([^;]+)/i);
                assert(expiresMatch);
                const cookieExpiresMs = Date.parse(expiresMatch[1]);
                expect(Math.abs(cookieExpiresMs - (loginTime + thirtyDaysMs))).to.be.below(60000);

                const cookiePair = cookie.split(';')[0];
                const rawSid = decodeURIComponent(cookiePair.slice('connect.sid='.length));
                const sid = rawSid.slice(2).split('.')[0];
                const sessionDoc = await readSession(sid);
                expect(sessionDoc).to.be.ok();
                expect(Math.abs(sessionDoc.expires.getTime() - (loginTime + thirtyDaysMs))).to.be.below(60000);

                // Backdate expires to +25 days while keeping lastModified recent (< 24h):
                // rolling cookie should refresh, while touchAfter skips the MongoDB write.
                const twentyFiveDaysFromNow = new Date(Date.now() + 25 * dayMs);
                await sessions.updateOne(
                    { _id: sid },
                    { $set: { expires: twentyFiveDaysFromNow } }
                );
                const recentReqTime = Date.now();
                const recentRes = await request(slidingApp).get('/api/profile')
                    .set('Cookie', cookiePair).expect(200);
                const recentCookie = sessionCookie(recentRes);
                expect(recentCookie).to.be.ok();
                const recentExpiresMatch = recentCookie.match(/;\s*Expires=([^;]+)/i);
                assert(recentExpiresMatch);
                expect(Math.abs(Date.parse(recentExpiresMatch[1]) - (recentReqTime + thirtyDaysMs))).to.be.below(60000);

                const afterRecentDoc = await readSession(sid);
                expect(Math.abs(afterRecentDoc.expires.getTime() - twentyFiveDaysFromNow.getTime())).to.be.below(1000);

                // Backdate lastModified beyond 24h: next request refreshes both cookie and MongoDB expiration.
                await sessions.updateOne(
                    { _id: sid },
                    { $set: { lastModified: new Date(Date.now() - 25 * 3600 * 1000) } }
                );
                const staleReqTime = Date.now();
                const staleRes = await request(slidingApp).get('/api/profile')
                    .set('Cookie', cookiePair).expect(200);
                const staleCookie = sessionCookie(staleRes);
                expect(staleCookie).to.be.ok();
                const staleExpiresMatch = staleCookie.match(/;\s*Expires=([^;]+)/i);
                assert(staleExpiresMatch);
                expect(Math.abs(Date.parse(staleExpiresMatch[1]) - (staleReqTime + thirtyDaysMs))).to.be.below(60000);

                const afterStaleDoc = await readSession(sid);
                expect(Math.abs(afterStaleDoc.expires.getTime() - (staleReqTime + thirtyDaysMs))).to.be.below(60000);
            } finally {
                if (previousDays === undefined) delete process.env.SESSION_MAX_AGE_DAYS;
                else process.env.SESSION_MAX_AGE_DAYS = previousDays;
            }
        });

        it('caps touchAfter below TTL when SESSION_MAX_AGE_DAYS=1', async function () {
            const previousDays = process.env.SESSION_MAX_AGE_DAYS;
            const dayMs = 24 * 3600 * 1000;
            try {
                process.env.SESSION_MAX_AGE_DAYS = '1';
                await users.create('shortttluser', 'shortttl@example.com', 'Short TTL User', 'password123');
                const shortApp = createMongoApp({ isProduction: false });

                const policy = storeOptions(db, resolveSessionMaxAgeMs());
                expect(policy.ttl).to.equal(86400);
                expect(policy.touchAfter).to.equal(43200);

                const loginTime = Date.now();
                const loginRes = await request(shortApp).post('/api/login')
                    .send({ username: 'shortttluser', password: 'password123' }).expect(200);
                const cookie = sessionCookie(loginRes);
                expect(cookie).to.be.ok();
                const expiresMatch = cookie.match(/;\s*Expires=([^;]+)/i);
                assert(expiresMatch);
                expect(Math.abs(Date.parse(expiresMatch[1]) - (loginTime + dayMs))).to.be.below(60000);
            } finally {
                if (previousDays === undefined) delete process.env.SESSION_MAX_AGE_DAYS;
                else process.env.SESSION_MAX_AGE_DAYS = previousDays;
            }
        });

        it('applies shortened SESSION_MAX_AGE_DAYS to existing MongoDB and MemoryStore sessions', async function () {
            const previousDays = process.env.SESSION_MAX_AGE_DAYS;
            const dayMs = 24 * 3600 * 1000;
            try {
                await users.create('shorteneduser', 'shortened@example.com', 'Shortened User', 'password123');
                process.env.SESSION_MAX_AGE_DAYS = '30';
                const thirtyDayApp = createMongoApp({ isProduction: false });
                const loginTime = Date.now();
                const loginRes = await request(thirtyDayApp).post('/api/login')
                    .send({ username: 'shorteneduser', password: 'password123' }).expect(200);
                const cookiePair = sessionCookie(loginRes).split(';')[0];
                const sid = decodeURIComponent(cookiePair.slice('connect.sid='.length)).slice(2).split('.')[0];
                const initialDoc = await readSession(sid);
                expect(Math.abs(initialDoc.expires.getTime() - (loginTime + 30 * dayMs))).to.be.below(60000);

                // Restart with shortened policy (1 day): existing session must shrink immediately.
                process.env.SESSION_MAX_AGE_DAYS = '1';
                const oneDayApp = createMongoApp({ isProduction: false });
                const reqTime = Date.now();
                const profileRes = await request(oneDayApp).get('/api/profile')
                    .set('Cookie', cookiePair).expect(200);
                const refreshedCookie = sessionCookie(profileRes);
                expect(refreshedCookie).to.be.ok();
                const refreshedExpires = Date.parse(refreshedCookie.match(/;\s*Expires=([^;]+)/i)![1]);
                expect(Math.abs(refreshedExpires - (reqTime + dayMs))).to.be.below(60000);

                const syncedDoc = await readSession(sid);
                expect(Math.abs(syncedDoc.expires.getTime() - (reqTime + dayMs))).to.be.below(60000);
                expect(JSON.parse(syncedDoc.session)._sessionMaxAgeMs).to.equal(dayMs);

                // Subsequent request with matching policy uses normal touchAfter throttling without re-saving.
                const twelveHoursFromNow = new Date(Date.now() + 12 * 3600 * 1000);
                await sessions.updateOne(
                    { _id: sid },
                    { $set: { expires: twelveHoursFromNow } }
                );
                const followReqTime = Date.now();
                const followRes = await request(oneDayApp).get('/api/profile')
                    .set('Cookie', cookiePair).expect(200);
                const followCookie = sessionCookie(followRes);
                expect(Math.abs(Date.parse(followCookie.match(/;\s*Expires=([^;]+)/i)![1]) - (followReqTime + dayMs))).to.be.below(60000);
                const afterFollowDoc = await readSession(sid);
                expect(Math.abs(afterFollowDoc.expires.getTime() - twelveHoursFromNow.getTime())).to.be.below(1000);

                // Also verify shared MemoryStore syncs shortened lifetime.
                const memoryStore = new session.MemoryStore();
                const memThirtyApp = createApp({
                    db,
                    sessionStore: memoryStore,
                    sessionSecret: 'shared-mem-secret',
                    sessionMaxAgeMs: 30 * dayMs
                });
                const memLoginRes = await request(memThirtyApp).post('/api/login')
                    .send({ username: 'shorteneduser', password: 'password123' }).expect(200);
                const memCookiePair = sessionCookie(memLoginRes).split(';')[0];

                const memOneDayApp = createApp({
                    db,
                    sessionStore: memoryStore,
                    sessionSecret: 'shared-mem-secret',
                    sessionMaxAgeMs: dayMs
                });
                const memReqTime = Date.now();
                const memProfileRes = await request(memOneDayApp).get('/api/profile')
                    .set('Cookie', memCookiePair).expect(200);
                const memCookie = sessionCookie(memProfileRes);
                expect(Math.abs(Date.parse(memCookie.match(/;\s*Expires=([^;]+)/i)![1]) - (memReqTime + dayMs))).to.be.below(60000);
            } finally {
                if (previousDays === undefined) delete process.env.SESSION_MAX_AGE_DAYS;
                else process.env.SESSION_MAX_AGE_DAYS = previousDays;
            }
        });

        it('upgrades legacy session cookies without maxAge to the configured 30-day persistent cookie', async function () {
            const previousDays = process.env.SESSION_MAX_AGE_DAYS;
            const dayMs = 24 * 3600 * 1000;
            const thirtyDaysMs = 30 * dayMs;
            try {
                delete process.env.SESSION_MAX_AGE_DAYS;
                await users.create('legacycookieuser', 'legacycookie@example.com', 'Legacy Cookie User', 'password123');
                const legacyApp = createMongoApp({ isProduction: false });
                const loginRes = await request(legacyApp).post('/api/login')
                    .send({ username: 'legacycookieuser', password: 'password123' }).expect(200);
                const cookiePair = sessionCookie(loginRes).split(';')[0];
                const sid = decodeURIComponent(cookiePair.slice('connect.sid='.length)).slice(2).split('.')[0];

                const doc = await readSession(sid);
                const parsed = JSON.parse(doc.session);
                parsed.cookie.originalMaxAge = null;
                parsed.cookie.expires = null;
                delete parsed._sessionMaxAgeMs;
                await sessions.updateOne(
                    { _id: sid },
                    { $set: { session: JSON.stringify(parsed), expires: new Date(Date.now() + 14 * dayMs) } }
                );

                const reqTime = Date.now();
                const profileRes = await request(legacyApp).get('/api/profile')
                    .set('Cookie', cookiePair).expect(200);
                const upgradedCookie = sessionCookie(profileRes);
                expect(upgradedCookie).to.be.ok();
                const expiresMatch = upgradedCookie.match(/;\s*Expires=([^;]+)/i);
                assert(expiresMatch);
                expect(Math.abs(Date.parse(expiresMatch[1]) - (reqTime + thirtyDaysMs))).to.be.below(60000);

                const upgradedDoc = await readSession(sid);
                expect(Math.abs(upgradedDoc.expires.getTime() - (reqTime + thirtyDaysMs))).to.be.below(60000);
            } finally {
                if (previousDays === undefined) delete process.env.SESSION_MAX_AGE_DAYS;
                else process.env.SESSION_MAX_AGE_DAYS = previousDays;
            }
        });
    });

    describe('POST /api/login & session hardening', function () {
        beforeEach(async function () {
            delete process.env.LOGIN_RATE_LIMIT_MAX;
            delete process.env.LOGIN_RATE_LIMIT_WINDOW_MS;
            await resetUsers();
            await request(app)
                .post('/api/register')
                .send({
                    username: 'validuser',
                    password: 'password123',
                    email: 'user@example.com',
                    displayName: 'Valid User'
                })
                .expect(201);
        });

        it('does not distinguish missing accounts from incorrect passwords', async () => {
            const login = (username: string, password: string) =>
                request(app).post('/api/login').send({ username, password }).expect(401);
            const unknown = await login('nonexistent', 'password123');
            const wrong = await login('validuser', 'wrongpassword');
            assert.equal(unknown.body.message, 'Invalid username or password');
            assert.deepEqual(wrong.body, unknown.body);
        });

        it('regenerates session and sets cookie on successful login', async function () {
            const agent = request.agent(app);
            const first = await agent.post('/api/login')
                .send({ username: 'validuser', password: 'password123' })
                .expect(200);
            expect(first.body.user).to.be.an('object');
            expect(first.body.user.username).to.equal('validuser');
            const firstCookie = sessionCookie(first);
            expect(firstCookie).to.be.ok();

            const second = await agent.post('/api/login')
                .send({ username: 'validuser', password: 'password123' })
                .expect(200);
            const secondCookie = sessionCookie(second);
            expect(secondCookie).to.be.ok();
            expect(secondCookie.split(';')[0]).not.to.equal(firstCookie.split(';')[0]);

            const profile = await agent.get('/api/profile').expect(200);
            assert.deepEqual(profile.body.user, first.body.user);
            assert.match(first.body.user.id, /^[a-f0-9]{24}$/);
        });

        it('limits repeated failed login attempts with 429 and falls back safely on invalid env limits', async function () {
            process.env.LOGIN_RATE_LIMIT_MAX = '-1';
            process.env.LOGIN_RATE_LIMIT_WINDOW_MS = '-1';
            const fallbackApp = createApp({ db, sessionMemory: true, sessionSecret: 'test' });
            await request(fallbackApp).post('/api/login').send({ username: 'validuser', password: 'password123' }).expect(200);

            process.env.LOGIN_RATE_LIMIT_MAX = '3';
            process.env.LOGIN_RATE_LIMIT_WINDOW_MS = '5000';
            const limitedApp = createApp({ db, sessionMemory: true, sessionSecret: 'test' });
            try {
                // Attempt 1, 2, 3 -> 401
                await request(limitedApp).post('/api/login').send({ username: 'validuser', password: 'bad' }).expect(401);
                await request(limitedApp).post('/api/login').send({ username: 'validuser', password: 'bad' }).expect(401);
                await request(limitedApp).post('/api/login').send({ username: 'validuser', password: 'bad' }).expect(401);
                // Attempt 4 -> 429
                const res = await request(limitedApp).post('/api/login').send({ username: 'validuser', password: 'bad' }).expect(429);
                expect(res.body.message).to.contain('Too many login attempts');
            } finally {
                delete process.env.LOGIN_RATE_LIMIT_MAX;
                delete process.env.LOGIN_RATE_LIMIT_WINDOW_MS;
            }
        });

        it('destroys the active session on logout', async () => {
            const agent = request.agent(app);
            await agent.post('/api/login').send({ username: 'validuser', password: 'password123' }).expect(200);
            await agent.get('/api/profile').expect(200);
            await agent.post('/api/logout').expect(200);
            await agent.get('/api/profile').expect(401);
        });
    });
});
