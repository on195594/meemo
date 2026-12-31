import expect from 'expect.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import request from 'supertest';
import type { MongoClient } from 'mongodb';
import { createUsers } from '../users.ts';
import { createApp } from '../../app.ts';
import { connectTestDb, clearDatabase } from './helpers.ts';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createUploads } from '../http/uploads.ts';

describe('Upload Limits and Storage Key Hardening (RF-105)', function () {
    let app: ReturnType<typeof createApp>;
    let dbClient: MongoClient;
    let testAttachmentDir: string;
    let authAgent: ReturnType<typeof request.agent>;
    let uploaderUser: { id: string };

    // Small limits for testing upload capping
    const prevMaxAttach = process.env.MAX_ATTACHMENT_SIZE;
    const prevMaxImport = process.env.MAX_IMPORT_SIZE;

    before(async function () {
        process.env.MAX_ATTACHMENT_SIZE = '1024'; // 1 KB limit for testing
        process.env.MAX_IMPORT_SIZE = '2048';     // 2 KB limit for testing

        await clearDatabase();
        dbClient = await connectTestDb();
        const db = dbClient.db();
        const users = createUsers(db);
        testAttachmentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-attachment-'));
        app = createApp({ db, attachmentDir: testAttachmentDir, sessionMemory: true, sessionSecret: 'test' });

        await users.create('uploader', 'uploader@example.com', 'Uploader', 'Password123!');
        uploaderUser = await users.resolveUser('uploader');
        authAgent = request.agent(app);
        await authAgent.post('/api/login').send({ username: 'uploader', password: 'Password123!' }).expect(200);
    });

    after(async function () {
        try {
            if (prevMaxAttach === undefined) delete process.env.MAX_ATTACHMENT_SIZE;
            else process.env.MAX_ATTACHMENT_SIZE = prevMaxAttach;
            if (prevMaxImport === undefined) delete process.env.MAX_IMPORT_SIZE;
            else process.env.MAX_IMPORT_SIZE = prevMaxImport;

            if (testAttachmentDir) fs.rmSync(testAttachmentDir, { recursive: true, force: true });
            if (dbClient) await clearDatabase();
        } finally {
            if (dbClient) await dbClient.close();
        }
    });

    it('removes temporary disk files when a multipart uploader disconnects', async function () {
        this.timeout(6000);
        const owner = typeof process.geteuid === 'function' ? process.geteuid() : process.pid;
        const directory = path.join(os.tmpdir(), 'meemo-uploads-' + owner);
        const receiver = express();
        receiver.use(createUploads().attachmentUpload, (req, res) => res.end());
        const server = http.createServer(receiver);
        const beforeFiles = new Set(fs.existsSync(directory) ? fs.readdirSync(directory) : []);
        let pendingRequest: http.ClientRequest | undefined;

        function newTempFiles() {
            return fs.readdirSync(directory).filter(function (name) { return !beforeFiles.has(name); });
        }

        async function waitForFileCount(count: number) {
            for (let i = 0; i < 100; i++) {
                if (newTempFiles().length === count) return;
                await new Promise(function (resolve) { setTimeout(resolve, 20); });
            }
            expect(newTempFiles().length).to.equal(count);
        }

        try {
            await new Promise<void>(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
            const address = server.address();
            assert(address && typeof address !== 'string');
            pendingRequest = http.request({
                hostname: '127.0.0.1', port: address.port, method: 'POST',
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
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    describe('Image MIME and magic bytes verification', function () {
        it('accepts valid PNG, JPEG, GIF, and WEBP magic bytes as images', async function () {
            const cases = [
                { ext: '.png', mime: 'image/png', buf: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]) },
                { ext: '.jpg', mime: 'image/jpeg', buf: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]) },
                { ext: '.gif', mime: 'image/gif', buf: Buffer.from('GIF89a123456') },
                { ext: '.webp', mime: 'image/webp', buf: Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x00]) }
            ];
            for (const c of cases) {
                const res = await authAgent.post('/api/files')
                    .attach('file', c.buf, { filename: 'sample' + c.ext, contentType: c.mime })
                    .expect(201);
                expect(res.body.type).to.equal('image');
                expect(res.body.identifier.endsWith(c.ext)).to.be(true);
            }
        });

        it('downgrades spoofed images containing script or svg to unknown .bin', async function () {
            const spoofed = [
                { filename: 'xss.png', mime: 'image/png', buf: Buffer.from('<script>alert("xss")</script>') },
                { filename: 'xss.svg', mime: 'image/svg+xml', buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') }
            ];
            for (const s of spoofed) {
                const res = await authAgent.post('/api/files')
                    .attach('file', s.buf, { filename: s.filename, contentType: s.mime })
                    .expect(201);
                expect(res.body.type).to.equal('unknown');
                expect(res.body.identifier.endsWith('.bin')).to.be(true);
            }
        });
    });

    describe('Attachment upload storage key and safe naming', function () {
        it('generates server-side opaque UUID storage key and does not use original filename in path', function (done) {
            const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
            const maliciousFilename = '../../etc/passwd.png';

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
                    const storedPath = path.join(testAttachmentDir, uploaderUser.id, res.body.identifier);
                    expect(fs.existsSync(storedPath)).to.be(true);

                    // Ensure malicious filename does not exist
                    const badPath = path.join(testAttachmentDir, uploaderUser.id, '..', '..', 'etc', 'passwd.png');
                    expect(fs.existsSync(badPath)).to.be(false);
                    done();
                });
        });
    });

    describe('Upload limits enforcement', function () {
        const uploadRoutes = [
            { name: 'attachment', path: '/api/files' },
            { name: 'import', path: '/api/import' }
        ];

        async function expectUploadError(pending: request.Test, status: number, message: string) {
            const { body } = await pending.expect(status);
            expect(body.code).to.equal(status === 413 ? 'payload_too_large' : 'invalid_request');
            expect(body.message).to.equal(message);
        }

        it('returns 413 when attachment file exceeds size limit', async function () {
            const oversizedBuffer = Buffer.alloc(2048, 'a');
            await expectUploadError(
                authAgent.post('/api/files').attach('file', oversizedBuffer, 'oversized.txt'),
                413,
                'File too large'
            );
        });

        it('returns 413 when import archive exceeds size limit', async function () {
            const oversizedImport = Buffer.alloc(4096, 'x');
            await expectUploadError(
                authAgent.post('/api/import').attach('file', oversizedImport, 'big-backup.tar'),
                413,
                'File too large'
            );
        });

        uploadRoutes.forEach(function (route) {
            it('rejects too many files for ' + route.name + ' uploads', async function () {
                await expectUploadError(
                    authAgent.post(route.path)
                        .attach('file', Buffer.from('first'), 'first.txt')
                        .attach('file', Buffer.from('second'), 'second.txt'),
                    413,
                    'Too many files'
                );
            });

            it('rejects too many fields for ' + route.name + ' uploads', async function () {
                const pendingRequest = authAgent.post(route.path);
                for (let i = 0; i < 11; i++) pendingRequest.field('field' + i, 'value');
                await expectUploadError(pendingRequest, 400, 'Too many fields');
            });

            it('rejects large fields for ' + route.name + ' uploads', async function () {
                await expectUploadError(
                    authAgent.post(route.path).field('large', 'x'.repeat((1024 * 1024) + 1)),
                    400,
                    'Field value too long'
                );
            });

            it('rejects nested multipart fields for ' + route.name + ' uploads', async function () {
                await expectUploadError(
                    authAgent.post(route.path).field('metadata[nested]', 'value'),
                    400,
                    'Field name nesting too deep'
                );
            });

            it('returns a controlled error for malformed ' + route.name + ' multipart bodies', async function () {
                const boundary = 'rf710-malformed-boundary';
                const body = '--' + boundary + '\r\n' +
                    'Content-Disposition: form-data; name="file"; filename="broken.txt"\r\n' +
                    'Content-Type: text/plain\r\n\r\n' +
                    'unterminated';
                await expectUploadError(
                    authAgent.post(route.path)
                        .set('Content-Type', 'multipart/form-data; boundary=' + boundary)
                        .send(body),
                    400,
                    'Unexpected end of form'
                );
            });
        });
    });
});
