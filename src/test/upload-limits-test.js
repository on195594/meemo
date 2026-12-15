'use strict';

var helpers = require('./helpers.js');

/* global it:false */
/* global describe:false */
/* global before:false */
/* global after:false */

var expect = require('expect.js');
var fs = require('fs');
var path = require('path');
var os = require('os');
var request = require('supertest');
var config = require('../config.js');
var users = require('../users.js');
var uploads = require('../http/uploads.js');
var appModule = require('../../app.js');
var createApp = appModule.createApp;

describe('Upload Limits and Storage Key Hardening (RF-105)', function () {
    var app;
    var dbClient;
    var previousDb;
    var prevAttachmentDir = config.attachmentDir;
    var testAttachmentDir = '/tmp/meemo-upload-storage-' + process.pid;
    var authAgent;
    var uploaderUser;

    // Small limits for testing upload capping
    var prevMaxAttach = process.env.MAX_ATTACHMENT_SIZE;
    var prevMaxImport = process.env.MAX_IMPORT_SIZE;

    before(async function () {
        previousDb = config.db;
        config.attachmentDir = testAttachmentDir;
        process.env.MAX_ATTACHMENT_SIZE = '1024'; // 1 KB limit for testing
        process.env.MAX_IMPORT_SIZE = '2048';     // 2 KB limit for testing

        fs.rmSync(testAttachmentDir, { recursive: true, force: true });

        await helpers.clearDatabase();
        dbClient = await require('mongodb').MongoClient.connect(config.databaseUrl);
        config.db = dbClient.db();
        app = createApp({ sessionMemory: true });

        await users.create('uploader', 'uploader@example.com', 'Uploader', 'Password123!');
        uploaderUser = await users.resolveUser('uploader');
        authAgent = request.agent(app);
        await authAgent.post('/api/login').send({ username: 'uploader', password: 'Password123!' }).expect(200);
    });

    after(async function () {
        try {
            config.attachmentDir = prevAttachmentDir;
            if (prevMaxAttach === undefined) delete process.env.MAX_ATTACHMENT_SIZE;
            else process.env.MAX_ATTACHMENT_SIZE = prevMaxAttach;
            if (prevMaxImport === undefined) delete process.env.MAX_IMPORT_SIZE;
            else process.env.MAX_IMPORT_SIZE = prevMaxImport;

            fs.rmSync(testAttachmentDir, { recursive: true, force: true });
            await helpers.clearDatabase();
        } finally {
            config.db = previousDb;
            if (dbClient) await dbClient.close();
        }
    });

    it('removes temporary disk files when a multipart uploader disconnects', async function () {
        this.timeout(6000);
        var http = require('http');
        var owner = typeof process.geteuid === 'function' ? process.geteuid() : process.pid;
        var directory = path.join(os.tmpdir(), 'meemo-uploads-' + owner);
        var upload = uploads.createUploads().attachmentUpload;
        var server = http.createServer(function (req, res) {
            upload(req, res, function () { res.end(); });
        });
        var beforeFiles = new Set(fs.existsSync(directory) ? fs.readdirSync(directory) : []);
        var pendingRequest;

        function newTempFiles() {
            return fs.readdirSync(directory).filter(function (name) { return !beforeFiles.has(name); });
        }

        async function waitForFileCount(count) {
            for (var i = 0; i < 100; i++) {
                if (newTempFiles().length === count) return;
                await new Promise(function (resolve) { setTimeout(resolve, 20); });
            }
            expect(newTempFiles().length).to.equal(count);
        }

        try {
            await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
            pendingRequest = http.request({
                hostname: '127.0.0.1', port: server.address().port, method: 'POST',
                headers: { 'Content-Type': 'multipart/form-data; boundary=aborted-upload' }
            });
            pendingRequest.on('error', function () {});
            pendingRequest.write('--aborted-upload\r\n' +
                'Content-Disposition: form-data; name="file"; filename="partial.txt"\r\n\r\npartial data');
            await waitForFileCount(1);
            pendingRequest.destroy();
            await waitForFileCount(0);
        } finally {
            if (pendingRequest) pendingRequest.destroy();
            server.closeAllConnections();
            await new Promise(function (resolve) { server.close(resolve); });
        }
    });

    describe('Image MIME and magic bytes verification', function () {
        it('accepts valid PNG, JPEG, GIF, and WEBP magic bytes as images', async function () {
            var cases = [
                { ext: '.png', mime: 'image/png', buf: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]) },
                { ext: '.jpg', mime: 'image/jpeg', buf: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]) },
                { ext: '.gif', mime: 'image/gif', buf: Buffer.from('GIF89a123456') },
                { ext: '.webp', mime: 'image/webp', buf: Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x00]) }
            ];
            for (var c of cases) {
                var res = await authAgent.post('/api/files')
                    .attach('file', c.buf, { filename: 'sample' + c.ext, contentType: c.mime })
                    .expect(201);
                expect(res.body.type).to.equal('image');
                expect(res.body.identifier.endsWith(c.ext)).to.be(true);
            }
        });

        it('downgrades spoofed images containing script or svg to unknown .bin', async function () {
            var spoofed = [
                { filename: 'xss.png', mime: 'image/png', buf: Buffer.from('<script>alert("xss")</script>') },
                { filename: 'xss.svg', mime: 'image/svg+xml', buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') }
            ];
            for (var s of spoofed) {
                var res = await authAgent.post('/api/files')
                    .attach('file', s.buf, { filename: s.filename, contentType: s.mime })
                    .expect(201);
                expect(res.body.type).to.equal('unknown');
                expect(res.body.identifier.endsWith('.bin')).to.be(true);
            }
        });
    });

    describe('Attachment upload storage key and safe naming', function () {
        it('generates server-side opaque UUID storage key and does not use original filename in path', function (done) {
            var pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
            var maliciousFilename = '../../etc/passwd.png';

            authAgent
                .post('/api/files')
                .attach('file', pngBuf, maliciousFilename)
                .expect(201)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    expect(res.body.type).to.equal('image');
                    // Identifier must be UUID-based
                    expect(res.body.identifier).to.match(/^[0-9a-f\-]{36}\.png$/i);
                    // Original filename sanitized for display
                    expect(res.body.fileName).to.equal('passwd.png');

                    // Check physical file on disk
                    var storedPath = path.join(testAttachmentDir, uploaderUser.id, res.body.identifier);
                    expect(fs.existsSync(storedPath)).to.be(true);

                    // Ensure malicious filename does not exist
                    var badPath = path.join(testAttachmentDir, uploaderUser.id, '..', '..', 'etc', 'passwd.png');
                    expect(fs.existsSync(badPath)).to.be(false);
                    done();
                });
        });

        it('marks non-image or spoofed mime uploads as type unknown and safe extension', function (done) {
            var fakeImageBuf = Buffer.from('this is not really an image file content');

            authAgent
                .post('/api/files')
                .attach('file', fakeImageBuf, { filename: 'malicious.jpg', contentType: 'image/jpeg' })
                .expect(201)
                .end(function (err, res) {
                    expect(err).to.be(null);
                    // Magic byte mismatch: downgraded to unknown
                    expect(res.body.type).to.equal('unknown');
                    expect(res.body.identifier).to.match(/^[0-9a-f\-]{36}\.bin$/i);
                    expect(res.body.fileName).to.equal('malicious.jpg');
                    done();
                });
        });
    });

    describe('Upload limits enforcement', function () {
        var uploadRoutes = [
            { name: 'attachment', path: '/api/files' },
            { name: 'import', path: '/api/import' }
        ];

        function expectUploadError(pendingRequest, status, message, done) {
            pendingRequest
                .expect(status)
                .end(function (err, res) {
                    if (err) return done(err);
                    try {
                        expect(res.body.code).to.equal(status === 413 ? 'payload_too_large' : 'invalid_request');
                        expect(res.body.message).to.equal(message);
                        done();
                    } catch (assertionError) {
                        done(assertionError);
                    }
                });
        }

        it('returns 413 when attachment file exceeds size limit', function (done) {
            var oversizedBuffer = Buffer.alloc(2048, 'a');
            expectUploadError(
                authAgent.post('/api/files').attach('file', oversizedBuffer, 'oversized.txt'),
                413,
                'File too large',
                done
            );
        });

        it('returns 413 when import archive exceeds size limit', function (done) {
            var oversizedImport = Buffer.alloc(4096, 'x');
            expectUploadError(
                authAgent.post('/api/import').attach('file', oversizedImport, 'big-backup.tar'),
                413,
                'File too large',
                done
            );
        });

        uploadRoutes.forEach(function (route) {
            it('rejects too many files for ' + route.name + ' uploads', function (done) {
                expectUploadError(
                    authAgent.post(route.path)
                        .attach('file', Buffer.from('first'), 'first.txt')
                        .attach('file', Buffer.from('second'), 'second.txt'),
                    413,
                    'Too many files',
                    done
                );
            });

            it('rejects too many fields for ' + route.name + ' uploads', function (done) {
                var pendingRequest = authAgent.post(route.path);
                for (var i = 0; i < 11; i++) pendingRequest.field('field' + i, 'value');
                expectUploadError(pendingRequest, 400, 'Too many fields', done);
            });

            it('rejects large fields for ' + route.name + ' uploads', function (done) {
                expectUploadError(
                    authAgent.post(route.path).field('large', 'x'.repeat((1024 * 1024) + 1)),
                    400,
                    'Field value too long',
                    done
                );
            });

            it('rejects nested multipart fields for ' + route.name + ' uploads', function (done) {
                expectUploadError(
                    authAgent.post(route.path).field('metadata[nested]', 'value'),
                    400,
                    'Field name nesting too deep',
                    done
                );
            });

            it('returns a controlled error for malformed ' + route.name + ' multipart bodies', function (done) {
                var boundary = 'rf710-malformed-boundary';
                var body = '--' + boundary + '\r\n' +
                    'Content-Disposition: form-data; name="file"; filename="broken.txt"\r\n' +
                    'Content-Type: text/plain\r\n\r\n' +
                    'unterminated';
                expectUploadError(
                    authAgent.post(route.path)
                        .set('Content-Type', 'multipart/form-data; boundary=' + boundary)
                        .send(body),
                    400,
                    'Unexpected end of form',
                    done
                );
            });
        });
    });
});
