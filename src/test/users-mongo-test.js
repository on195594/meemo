'use strict';

/* global it:false */
/* global describe:false */
/* global before:false */
/* global after:false */
/* global beforeEach:false */

var assert = require('assert');
var expect = require('expect.js');
var MongoClient = require('mongodb').MongoClient;
var config = require('../config.js');
var users = require('../users.js');

describe('MongoDB User Repository (RF-202)', function () {
    var dbClient;
    var previousDb;

    before(async function () {
        previousDb = config.db;
        dbClient = await MongoClient.connect(config.databaseUrl);
        config.db = dbClient.db();
        await users.ensureIndexes();
    });

    after(async function () {
        try {
            if (dbClient) {
                await config.db.collection('users').drop();
                await dbClient.close();
            }
        } finally {
            config.db = previousDb;
        }
    });

    beforeEach(async function () {
        await config.db.collection('users').deleteMany({});
    });

    describe('users CRUD & constraints', function () {
        it('creates user, enforces usernameNorm unique index, and omits passwordHash on reads', async function () {
            await users.create('MongoUser', 'mongo@example.com', 'Mongo Display', 'password123');

            // Retrieve by username (case-insensitive)
            var found = await users.get('mongouser');
            expect(found).to.be.ok();
            expect(found.username).to.equal('MongoUser');
            expect(found.email).to.equal('mongo@example.com');
            expect(found).not.to.have.property('passwordHash');

            // Retrieve by id
            var byId = await users.get(found.id);
            expect(byId).to.be.ok();
            expect(byId.username).to.equal('MongoUser');
            expect(byId).not.to.have.property('passwordHash');

            // Verify duplicate username rejection (different case, same normalization)
            await assert.rejects(
                users.create('mongouser', 'another@example.com', 'Another', 'password123'),
                { message: 'user exists' }
            );
        });

        it('rejects conflicting non-unique usernameNorm index instead of allowing duplicate accounts', async function () {
            var col = config.db.collection('users');
            await col.dropIndexes();
            await col.createIndex({ usernameNorm: 1 });
            try {
                await assert.rejects(users.ensureIndexes());
                await assert.rejects(users.create('conflict_user', 'c@example.com', 'Conflict', 'password123'));
            } finally {
                await col.dropIndex('usernameNorm_1').catch(function () {});
                await users.ensureIndexes();
            }
        });

        it('accepts an equivalent custom-named unique usernameNorm index', async function () {
            var col = config.db.collection('users');
            await col.dropIndexes();
            await col.createIndex({ usernameNorm: 1 }, { unique: true, name: 'custom_username_norm_uniq' });
            try {
                await users.ensureIndexes();
                await users.create('custom_idx_user', 'ci@example.com', 'Custom Index', 'password123');
                var created = await users.get('custom_idx_user');
                expect(created).to.be.ok();
                expect(created.username).to.equal('custom_idx_user');
            } finally {
                await col.dropIndex('custom_username_norm_uniq').catch(function () {});
                await users.ensureIndexes();
            }
        });

        it('lists active users without passwordHash and counts correctly', async function () {
            await users.create('user1', 'u1@example.com', 'User 1', 'password123');
            await users.create('user2', 'u2@example.com', 'User 2', 'password123');
            var count = await users.count();
            expect(count).to.equal(2);
            var list = await users.list();
            expect(list.length).to.equal(2);
            list.forEach(function (u) {
                expect(u).not.to.have.property('passwordHash');
            });
            var names = list.map(function (u) { return u.username; });
            expect(names).to.contain('user1');
            expect(names).to.contain('user2');
        });
    });

    describe('verify', function () {
        it('succeeds with a valid password', async function () {
            await users.create('test', 'test@test.com', 'Test User', 'password');
            await users.verify('test', 'password');
        });

        it('fails with an invalid password', async function () {
            await users.create('test', 'test@test.com', 'Test User', 'password');
            await assert.rejects(users.verify('test', 'wrongpassword'), { code: 'not authorized' });
        });

        it('fails with a non-existent user', async function () {
            await assert.rejects(users.verify('idontexist', 'wrongpassword'), { code: 'not found' });
        });
    });
});
