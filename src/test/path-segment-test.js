'use strict';

/* global describe:false, it:false */

var assert = require('assert'),
    validation = require('../http/middleware/validate.js'),
    thingSchemas = require('../http/routes/things.js').schemas,
    validateImport = require('../services/import-export-service.js').validateThingsData;

describe('Attachment path segment boundaries', function () {
    ['', '.', '..', '../file', 'dir/file', '/file', 'bad\0key'].forEach(function (segment) {
        it('rejects unsafe HTTP and imported attachment identifiers: ' + JSON.stringify(segment), function () {
            assert.strictEqual(validation.safePathSegment.safeParse(segment).success, false);
            [segment, { identifier: segment }].forEach(function (attachment) {
                var body = { content: 'note', attachments: [attachment] };
                assert.strictEqual(thingSchemas.create.safeParse(body).success, false);
                assert.strictEqual(thingSchemas.update.safeParse(body).success, false);
                assert.strictEqual(typeof validateImport({ things: [body] }), 'string');
            });
        });
    });

    ['file.bin', 'uuid-key.png', '报告.pdf'].forEach(function (segment) {
        it('accepts safe object identifiers in HTTP and import and rejects bare strings: ' + segment, function () {
            assert.strictEqual(validation.safePathSegment.safeParse(segment).success, true);
            var objectBody = { content: 'note', attachments: [{ identifier: segment }] };
            assert.strictEqual(thingSchemas.create.safeParse(objectBody).success, true);
            assert.strictEqual(thingSchemas.update.safeParse({ ...objectBody, expectedRevision: 1 }).success, true);
            assert.strictEqual(validateImport({ things: [objectBody] }), null);

            var stringBody = { content: 'note', attachments: [segment] };
            assert.strictEqual(thingSchemas.create.safeParse(stringBody).success, false);
            assert.strictEqual(thingSchemas.update.safeParse({ ...stringBody, expectedRevision: 1 }).success, false);
            assert.strictEqual(typeof validateImport({ things: [stringBody] }), 'string');
        });
    });
});
