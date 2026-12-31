import { APP_NAME } from '../../shared/brand.ts';
import { MongoServerError } from 'mongodb';
import type { Db } from 'mongodb';

type SettingsValue = Record<string, unknown>;

export function createSettings(db: Db) {
    const settings = db.collection<{
        ownerId: string; type: 'frontend'; value: SettingsValue; modifiedAt: number;
    }>('settings');

    async function ensureIndexes() {
        try {
            await settings.createIndex({ ownerId: 1 }, { unique: true });
        } catch (error) {
            if (!(error instanceof MongoServerError && error.codeName === 'IndexOptionsConflict')) throw error;
        }
    }

    async function put(ownerId: string, value: SettingsValue) {
        await settings.updateOne({ ownerId }, {
            $set: { ownerId, type: 'frontend', value, modifiedAt: Date.now() }
        }, { upsert: true });
    }

    async function get(ownerId: string): Promise<SettingsValue> {
        const doc = await settings.findOne({ ownerId });
        if (doc && typeof doc.value === 'object') return doc.value;
        return { title: APP_NAME };
    }

    return { get, put, ensureIndexes };
}
