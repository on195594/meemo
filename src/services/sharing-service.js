'use strict';

var settings = require('./settings-service.js'),
    things = require('./thing-service.js'),
    users = require('../users.js'),
    UserError = users.UserError;

function notFound() {
    var error = new Error('not found');
    error.code = 'not_found';
    return error;
}

async function resolve(rawUserId) {
    try {
        return await users.resolveUser(rawUserId);
    } catch (error) {
        if (error.code === UserError.NOT_FOUND) throw notFound();
        throw error;
    }
}

async function getThing(rawUserId, thingId) {
    if (rawUserId === 'shared') {
        return await things.getPublicShared(thingId);
    }
    var user = await resolve(rawUserId);
    return things.getPublic(user.id, thingId);
}

async function getAll(rawUserId, query, skip, limit) {
    var user = await resolve(rawUserId);
    return things.getAllPublic(user.id, query, skip, limit);
}

async function listUsers() {
    return users.list();
}

async function profile(rawUserId) {
    var user = await resolve(rawUserId);
    return { id: user.id, username: user.username, displayName: user.displayName };
}

async function feed(rawUserId) {
    var user = await resolve(rawUserId);
    var config = await settings.get(user.id);
    var result = await things.getAllPublic(user.id, {}, 0, 50);
    return { user: user, settings: config, things: result };
}

module.exports = {
    getThing: getThing,
    getAll: getAll,
    listUsers: listUsers,
    profile: profile,
    feed: feed
};
