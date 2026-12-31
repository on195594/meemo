import assert from 'node:assert/strict';
import * as validation from '../http/middleware/validate.ts';
import { schemas as thingSchemas } from '../http/routes/things.ts';
import { validateThingsData as validateImport } from '../services/import-export-service.ts';

describe('Attachment path segment boundaries', function () {
    ['', '.', '..', '../file', 'dir/file', '/file', 'bad\0key'].forEach(function (segment) {
        it('rejects unsafe HTTP and imported attachment identifiers: ' + JSON.stringify(segment), function () {
            assert.strictEqual(validation.safePathSegment.safeParse(segment).success, false);
            [segment, { identifier: segment }].forEach(function (attachment) {
                const body = { content: 'note', attachments: [attachment] };
                assert.strictEqual(thingSchemas.create.safeParse(body).success, false);
                assert.strictEqual(thingSchemas.update.safeParse(body).success, false);
                assert.strictEqual(typeof validateImport({ things: [body] }), 'string');
            });
        });
    });

    ['file.bin', 'uuid-key.png', '报告.pdf'].forEach(function (segment) {
        it('accepts safe object identifiers in HTTP and import and rejects bare strings: ' + segment, function () {
            assert.strictEqual(validation.safePathSegment.safeParse(segment).success, true);
            const objectBody = { content: 'note', attachments: [{ identifier: segment }] };
            assert.strictEqual(thingSchemas.create.safeParse(objectBody).success, true);
            assert.strictEqual(thingSchemas.update.safeParse({ ...objectBody, expectedRevision: 1 }).success, true);
            assert.strictEqual(validateImport({ things: [objectBody] }), null);

            const stringBody = { content: 'note', attachments: [segment] };
            assert.strictEqual(thingSchemas.create.safeParse(stringBody).success, false);
            assert.strictEqual(thingSchemas.update.safeParse({ ...stringBody, expectedRevision: 1 }).success, false);
            assert.strictEqual(typeof validateImport({ things: [stringBody] }), 'string');
        });
    });
});
