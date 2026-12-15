/* jslint node:true */

'use strict';

var bcrypt = require('bcrypt'),
    usersDb = require('./database/users.js');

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
    return mapUser(await usersDb.findByIdentifier(identifier));
}

function ensureIndexes() {
    return usersDb.ensureIndexes();
}

function claimFirstUserRegistration() {
    return usersDb.claimFirstUserRegistration();
}

function releaseFirstUserRegistration() {
    return usersDb.releaseFirstUserRegistration();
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
        await usersDb.ensureIndexedForCurrentDb();
        var usernameNorm = username.toLowerCase();
        if (await usersDb.findByUsernameNorm(usernameNorm, { projection: { _id: 1 } })) {
            throw new UserError('user exists');
        }
        try {
            await usersDb.insertUser({
                username: username,
                usernameNorm: usernameNorm,
                displayName: displayName,
                email: email,
                passwordHash: await bcrypt.hash(password, 10),
                createdAt: Date.now(),
                status: 'active'
            });
        } catch (error) {
            if (usersDb.isDuplicateKey(error)) throw new UserError('user exists');
            throw error;
        }
    });
}

async function verify(username, password) {
    return internal(async function () {
        var doc = await usersDb.findByUsernameNorm(username.toLowerCase());
        if (!doc) throw new UserError(UserError.NOT_FOUND);
        if (!await bcrypt.compare(password, doc.passwordHash)) throw new UserError(UserError.NOT_AUTHORIZED);
        return mapUser(doc);
    });
}

async function list() {
    return internal(function () {
        return usersDb.findActiveUsers();
    });
}

async function count() {
    return internal(function () {
        return usersDb.countActiveUsers();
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
