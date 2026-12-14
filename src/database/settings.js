/* jslint node:true */

'use strict';

var config = require('../config.js');

function getUnifiedCollection() {
    if (!config.db) throw new Error('MongoDB database is not connected');
    return config.db.collection('settings');
}

async function ensureIndexes() {
    try {
        await getUnifiedCollection().createIndex({ ownerId: 1 }, { unique: true });
    } catch (error) {
        if (error.codeName === 'IndexOptionsConflict') return;
        throw error;
    }
}

async function put(userId, value) {
    await getUnifiedCollection().updateOne({ ownerId: userId }, {
        $set: {
            ownerId: userId,
            type: 'frontend',
            value: value,
            modifiedAt: Date.now()
        }
    }, { upsert: true });
}

async function get(userId) {
    var doc = await getUnifiedCollection().findOne({ ownerId: userId });
    if (doc && typeof doc.value === 'object') return doc.value;
    return { title: 'Meemo' };
}

module.exports = {
    get: get,
    put: put,
    ensureIndexes: ensureIndexes,
    getUnifiedCollection: getUnifiedCollection
};
