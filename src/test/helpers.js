'use strict';

var MongoClient = require('mongodb').MongoClient,
    config = require('../config.js'),
    things = require('../database/things.js');

async function clearDatabase() {
    var client = await MongoClient.connect(config.databaseUrl);
    try {
        await client.db().dropDatabase();
    } finally {
        await client.close();
    }
}

async function insertThing(userId, content, tags, attachments, externalContent, createdAt, modifiedAt, color) {
    var docs = await things.insertManyFull(userId, [{
        content: content,
        tags: tags,
        attachments: attachments,
        externalContent: externalContent,
        createdAt: createdAt,
        modifiedAt: modifiedAt,
        color: color === undefined ? 'default' : color
    }]);
    return docs[0];
}

module.exports = {
    clearDatabase: clearDatabase,
    insertThing: insertThing
};
