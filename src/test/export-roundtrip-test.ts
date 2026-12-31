import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MongoClient } from 'mongodb';
import request from 'supertest';
import type { Thing } from '../database/things.ts';
import createApp from '../http/app.ts';
import { createUsers } from '../users.ts';
import { clearDatabase, connectTestDb } from './helpers.ts';

function binaryParser(res: request.Response, callback: (error: Error | null, body: Buffer) => void) {
    const chunks: Buffer[] = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => callback(null, Buffer.concat(chunks)));
    res.on('error', callback);
}

describe('Export and Import Round-Trip Safety Net (RF-107)', function () {
    let client: MongoClient;
    let testAttachmentDir: string;
    let exporterAgent: ReturnType<typeof request.agent>;
    let importerAgent: ReturnType<typeof request.agent>;
    let importerId: string;
    let exportedTarBuffer: Buffer;
    let uploadedAttachmentIdentifier: string;
    const sampleImage = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

    before(async () => {
        await clearDatabase();
        client = await connectTestDb();
        const db = client.db();
        const users = createUsers(db);
        testAttachmentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-roundtrip-storage-'));
        const app = createApp({ db, attachmentDir: testAttachmentDir, sessionMemory: true, sessionSecret: 'test' });
        await users.create('exporter', 'exporter@example.com', 'Exporter User', 'Password123!');
        await users.create('importer', 'importer@example.com', 'Importer User', 'Password123!');
        importerId = (await users.resolveUser('importer')).id;
        exporterAgent = request.agent(app);
        await exporterAgent.post('/api/login').send({ username: 'exporter', password: 'Password123!' }).expect(200);
        importerAgent = request.agent(app);
        await importerAgent.post('/api/login').send({ username: 'importer', password: 'Password123!' }).expect(200);
    });

    after(async () => {
        try {
            if (testAttachmentDir) fs.rmSync(testAttachmentDir, { recursive: true, force: true });
            await clearDatabase();
        } finally {
            await client?.close();
        }
    });

    it('step 1: populates source account with notes, tags, and attachment', async () => {
        const upload = await exporterAgent.post('/api/files').attach('file', sampleImage, 'screenshot.png').expect(201);
        assert(upload.body.identifier);
        uploadedAttachmentIdentifier = upload.body.identifier;
        await exporterAgent.post('/api/things').send({
            content: '# Project Roadmap\n\nSprint planning for Q3. #roadmap #planning',
            attachments: [{ identifier: uploadedAttachmentIdentifier, fileName: 'screenshot.png', type: 'image/png' }],
            color: 'mint'
        }).expect(201);
        await exporterAgent.post('/api/things').send({
            content: 'Reference documentation: https://example.com/docs #docs #planning'
        }).expect(201);
        await exporterAgent.post('/api/things').send({
            content: 'Unicode test: 🚀 计划与架构\n```js\nconsole.log(42);\n```\n#unicode'
        }).expect(201);
    });

    it('step 2: exports source account data into a valid tarball archive', async () => {
        const res = await exporterAgent.get('/api/export').buffer(true).parse(binaryParser).expect(200);
        assert(res.header['content-disposition'].includes('meemo-export.tar'));
        assert(Buffer.isBuffer(res.body));
        assert(res.body.length > 512);
        exportedTarBuffer = res.body;
    });

    it('step 3: imports the tarball archive into empty destination account', async () => {
        assert(exportedTarBuffer);
        const res = await importerAgent.post('/api/import').attach('file', exportedTarBuffer, 'exported-archive.tar').expect(200);
        assert.equal(res.body.total, 3);
        assert.equal(res.body.imported, 3);
        assert.equal(res.body.failed, 0);
    });

    it('step 4: verifies destination account notes and tags match source', async () => {
        const res = await importerAgent.get('/api/things').expect(200);
        const notes: Thing[] = res.body.things;
        assert(Array.isArray(notes));
        assert.equal(notes.length, 3);
        const roadmap = notes.find(note => note.content.includes('# Project Roadmap'));
        assert(roadmap);
        assert.equal(roadmap.color, 'mint');
        const reference = notes.find(note => note.content.includes('Reference documentation:'));
        assert(reference);
        assert.deepEqual(reference.externalContent, [{ url: 'https://example.com/docs', type: 'unknown' }]);
        assert(notes.some(note => note.content.includes('Unicode test: 🚀')));

        const tagResponse = await importerAgent.get('/api/tags').expect(200);
        const tags: { name: string }[] = tagResponse.body.tags;
        assert(Array.isArray(tags));
        const tagNames = tags.map(tag => tag.name);
        for (const name of ['roadmap', 'planning', 'docs', 'unicode']) assert(tagNames.includes(name));
    });

    it('step 5: verifies imported attachment is accessible and bit-for-bit intact', async () => {
        const targetFile = path.join(testAttachmentDir, importerId, uploadedAttachmentIdentifier);
        assert(fs.existsSync(targetFile));
        assert.deepEqual(fs.readFileSync(targetFile), sampleImage);
        const res = await importerAgent.get('/api/things').expect(200);
        const notes: Thing[] = res.body.things;
        const attached = notes.find(note => note.attachments?.length);
        assert(attached);
        const file = await importerAgent.get(`/api/files/importer/${attached._id}/${uploadedAttachmentIdentifier}`)
            .buffer(true).parse(binaryParser).expect(200);
        assert.deepEqual(file.body, sampleImage);
    });
});
