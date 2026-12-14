/* jslint node:true */

'use strict';

var bcrypt = require('bcrypt'),
    MongoUserRepository = require('./database/users-mongo.js');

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

var repository = null;

function getRepository() {
    if (!repository) {
        repository = new MongoUserRepository();
    }
    return repository;
}

function setRepository(value) {
    repository = value;
}

async function profile(userId, full) {
    try {
        var user = await getRepository().get(userId);
        if (!user) throw new UserError(UserError.NOT_FOUND);
        return {
            id: user.id,
            username: user.username,
            displayName: user.displayName,
            email: user.email,
            passwordHash: full ? user.passwordHash : undefined
        };
    } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

async function resolveUser(identifier) {
    try {
        var user = await getRepository().get(identifier);
        if (!user) throw new UserError(UserError.NOT_FOUND);
        return {
            id: user.id,
            username: user.username || identifier,
            displayName: user.displayName || user.username,
            email: user.email
        };
    } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

async function create(username, email, displayName, password) {
    var repo = getRepository();
    try {
        var existing = await repo.getByUsername(username);
        if (existing) throw new UserError('user exists');
        var passwordHash = await bcrypt.hash(password, 10);
        await repo.create({
            username: username,
            displayName: displayName,
            email: email,
            passwordHash: passwordHash
        });
    } catch (error) {
        if (error instanceof UserError) throw error;
        if (error.message === 'user exists') throw new UserError('user exists');
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

async function verify(username, password) {
    try {
        var user = await getRepository().getByUsername(username);
        if (!user) throw new UserError(UserError.NOT_FOUND);
        var valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) throw new UserError(UserError.NOT_AUTHORIZED);
        return user;
    } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

async function list() {
    try {
        var users = await getRepository().list();
        return (users || []).map(function (user) {
            return { username: user.username, displayName: user.displayName };
        });
    } catch (error) {
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

async function count() {
    try {
        return await getRepository().count();
    } catch (error) {
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

module.exports = {
    UserError: UserError,
    profile: profile,
    list: list,
    count: count,
    create: create,
    verify: verify,
    resolveUser: resolveUser,
    MongoUserRepository: MongoUserRepository,
    getRepository: getRepository,
    setRepository: setRepository
};
