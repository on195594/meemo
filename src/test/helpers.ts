import { MongoClient } from 'mongodb';
import type { MongoClientOptions } from 'mongodb';
import type { Things } from '../database/things.ts';
import { testDatabaseUrl } from './target.ts';

// The same malformed descriptors must fail at both the REST and archive boundaries.
export const invalidAttachments = [
    ['bare.txt'],
    ...['', '.', '..', '../file', 'dir/file', '/file', 'bad\0key'].map(identifier => [{ identifier }])
];

export function connectTestDb(options?: Pick<MongoClientOptions, 'monitorCommands'>) {
    return MongoClient.connect(testDatabaseUrl(), { monitorCommands: options?.monitorCommands });
}

export async function clearDatabase() {
    const client = await connectTestDb();
    try {
        await client.db().dropDatabase();
    } finally {
        await client.close();
    }
}

type Imported = Parameters<Things['insertManyFull']>[1][number];

export async function insertThing(
    things: Things, userId: string, content: string, tags: string[],
    attachments: Imported['attachments'], externalContent: Imported['externalContent'],
    createdAt: number, modifiedAt: number, color: string = 'default'
) {
    const docs = await things.insertManyFull(userId, [{
        content, tags, attachments, externalContent, createdAt, modifiedAt, color
    }]);
    return docs[0];
}
