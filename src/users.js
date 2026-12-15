/* jslint node:true */

'use strict';

var bcrypt = require('bcrypt'),
    ObjectId = require('mongodb').ObjectId,
    config = require('./config.js');

class UserError extends Error {
    constructor(code, messageOrError) {
        super(messageOrError || code);
        this.name = 'UserError';
        this.code = code;
    }
}

UserError.NOT_FOUND = 'not found';
UserError.NOT_AUTHORIZED = 'not authorized';
UserError.INTERNAL_ERROR = 'internal error';

var WITHOUT_PASSWORD = { projection: { passwordHash: 0 } };
var indexedDb = null;
var indexPromise = null;

function getDb() {
    if (!config.db) throw new Error('MongoDB database is not connected');
    return config.db;
}

function collection() {
    return getDb().collection('users');
}

function isDuplicateKey(error) {
    return error.code === 11000 || (error.message && error.message.indexOf('E11000') !== -1);
}

async function internal(operation) {
    try {
        return await operation();
    } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

function mapUser(doc) {
    if (!doc) return null;
    return {
        id: String(doc._id),
        username: doc.username,
        displayName: doc.displayName,
        email: doc.email,
        createdAt: doc.createdAt,
        status: doc.status || 'active'
    };
}

/** Finds a user by canonical ObjectId string or case-insensitive username, without the password hash. */
async function get(identifier) {
    if (ObjectId.isValid(identifier) && String(new ObjectId(identifier)) === identifier) {
        var byId = await collection().findOne({ _id: new ObjectId(identifier) }, WITHOUT_PASSWORD);
        if (byId) return mapUser(byId);
    }
    return mapUser(await collection().findOne({ usernameNorm: identifier.toLowerCase() }, WITHOUT_PASSWORD));
}

async function ensureIndexes() {
    var db = getDb();
    if (!indexPromise) {
        indexPromise = db.collection('users').createIndex({ usernameNorm: 1 }, { unique: true }).then(function () {
            indexedDb = db;
            indexPromise = null;
        }, function (error) {
            if (indexedDb === db) indexedDb = null;
            indexPromise = null;
            throw error;
        });
    }
    return indexPromise;
}

async function claimFirstUserRegistration() {
    try {
        await getDb().collection('system_config').insertOne({ _id: 'registration-initialized' });
        return true;
    } catch (error) {
        if (isDuplicateKey(error)) return false;
        throw error;
    }
}

async function releaseFirstUserRegistration() {
    return getDb().collection('system_config').deleteOne({ _id: 'registration-initialized' });
}

async function profile(userId) {
    return internal(async function () {
        var user = await get(userId);
        if (!user) throw new UserError(UserError.NOT_FOUND);
        return { id: user.id, username: user.username, displayName: user.displayName, email: user.email };
    });
}

async function resolveUser(identifier) {
    return internal(async function () {
        var user = await get(identifier);
        if (!user) throw new UserError(UserError.NOT_FOUND);
        return {
            id: user.id,
            username: user.username,
            displayName: user.displayName || user.username,
            email: user.email
        };
    });
}

async function create(username, email, displayName, password) {
    return internal(async function () {
        if (indexedDb !== getDb()) await ensureIndexes();
        var usernameNorm = username.toLowerCase();
        if (await collection().findOne({ usernameNorm: usernameNorm }, { projection: { _id: 1 } })) {
            throw new UserError('user exists');
        }
        try {
            await collection().insertOne({
                username: username,
                usernameNorm: usernameNorm,
                displayName: displayName,
                email: email,
                passwordHash: await bcrypt.hash(password, 10),
                createdAt: Date.now(),
                status: 'active'
            });
        } catch (error) {
            if (isDuplicateKey(error)) throw new UserError('user exists');
            throw error;
        }
    });
}

async function verify(username, password) {
    return internal(async function () {
        var doc = await collection().findOne({ usernameNorm: username.toLowerCase() });
        if (!doc) throw new UserError(UserError.NOT_FOUND);
        if (!await bcrypt.compare(password, doc.passwordHash)) throw new UserError(UserError.NOT_AUTHORIZED);
        return mapUser(doc);
    });
}

async function list() {
    return internal(async function () {
        return collection().find({ status: { $ne: 'disabled' } }, { projection: { _id: 0, username: 1, displayName: 1 } })
            .sort({ username: 1 }).toArray();
    });
}

async function count() {
    return internal(function () {
        return collection().countDocuments({ status: { $ne: 'disabled' } });
    });
}

module.exports = {
    UserError: UserError,
    get: get,
    profile: profile,
    list: list,
    count: count,
    create: create,
    verify: verify,
    resolveUser: resolveUser,
    ensureIndexes: ensureIndexes,
    claimFirstUserRegistration: claimFirstUserRegistration,
    releaseFirstUserRegistration: releaseFirstUserRegistration
};
