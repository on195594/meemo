/* jslint node:true */

'use strict';

module.exports = {
    db: null,
    databaseUrl: process.env.MONGODB_URL || 'mongodb://127.0.0.1:27017/meemo',
    attachmentDir: process.env.ATTACHMENT_DIR || (__dirname + '/../storage')
};
