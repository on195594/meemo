/* jslint node:true */

'use strict';

var ObjectId = require('mongodb').ObjectId,
    config = require('../config.js');

var WITHOUT_PASSWORD = { projection: { passwordHash: 0 } };
var indexedDb = null;
var indexPromise = null;
var indexPromiseDb = null;

function getDb() {
    if (!config.db) throw new Error('MongoDB database is not connected');
    return config.db;
}

function getCollection() {
    return getDb().collection('users');
}

function isDuplicateKey(error) {
    return error && (error.code === 11000 || (error.message && error.message.indexOf('E11000') !== -1));
}

async function hasUniqueUsernameIndex(col) {
    var indexes = await col.indexes().catch(function () { return []; });
    return indexes.some(function (idx) {
        return idx && idx.unique === true && idx.key &&
            idx.key.usernameNorm === 1 && Object.keys(idx.key).length === 1 &&
            !idx.partialFilterExpression && !idx.sparse;
    });
}

async function ensureIndexes() {
    var db = getDb();
    if (indexPromise && indexPromiseDb === db) return indexPromise;
    var col = db.collection('users');
    var pending = col.createIndex({ usernameNorm: 1 }, { unique: true }).then(function () {
        indexedDb = db;
    }).catch(async function (error) {
        var isConflict = error && (
            error.codeName === 'IndexOptionsConflict' ||
            error.codeName === 'IndexKeySpecsConflict' ||
            error.code === 85 ||
            error.code === 86
        );
        if (isConflict && await hasUniqueUsernameIndex(col)) {
            indexedDb = db;
            return;
        }
        if (indexedDb === db) indexedDb = null;
        throw error;
    }).finally(function () {
        if (indexPromise === pending) {
            indexPromise = null;
            indexPromiseDb = null;
        }
    });
    indexPromise = pending;
    indexPromiseDb = db;
    return pending;
}

async function ensureIndexedForCurrentDb() {
    if (indexedDb !== getDb()) await ensureIndexes();
}

async function findByIdentifier(identifier) {
    var col = getCollection();
    if (ObjectId.isValid(identifier) && String(new ObjectId(identifier)) === identifier) {
        var byId = await col.findOne({ _id: new ObjectId(identifier) }, WITHOUT_PASSWORD);
        if (byId) return byId;
    }
    return col.findOne({ usernameNorm: identifier.toLowerCase() }, WITHOUT_PASSWORD);
}

function findByUsernameNorm(usernameNorm, options) {
    return getCollection().findOne({ usernameNorm: usernameNorm }, options);
}

function insertUser(doc) {
    return getCollection().insertOne(doc);
}

function findActiveUsers() {
    return getCollection().find({ status: { $ne: 'disabled' } }, { projection: { _id: 0, username: 1, displayName: 1 } })
        .sort({ username: 1 }).toArray();
}

function countActiveUsers() {
    return getCollection().countDocuments({ status: { $ne: 'disabled' } });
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

function releaseFirstUserRegistration() {
    return getDb().collection('system_config').deleteOne({ _id: 'registration-initialized' });
}

module.exports = {
    isDuplicateKey: isDuplicateKey,
    ensureIndexes: ensureIndexes,
    ensureIndexedForCurrentDb: ensureIndexedForCurrentDb,
    findByIdentifier: findByIdentifier,
    findByUsernameNorm: findByUsernameNorm,
    insertUser: insertUser,
    findActiveUsers: findActiveUsers,
    countActiveUsers: countActiveUsers,
    claimFirstUserRegistration: claimFirstUserRegistration,
    releaseFirstUserRegistration: releaseFirstUserRegistration
};
