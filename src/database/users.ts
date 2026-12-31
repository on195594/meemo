import { MongoServerError, ObjectId } from 'mongodb';
import type { Db } from 'mongodb';

export interface UserRecord {
    username: string;
    usernameNorm: string;
    displayName: string;
    email: string;
    passwordHash: string;
    createdAt: number;
    status: string;
}

export function isDuplicateKey(error: unknown) {
    return error instanceof MongoServerError && (error.code === 11000 || error.message.includes('E11000'));
}

export function createUserRepository(db: Db) {
    const users = db.collection<UserRecord>('users');
    const system = db.collection<{ _id: string }>('system_config');
    const registration = { _id: 'registration-initialized' };
    const active = { status: { $ne: 'disabled' } };
    let indexed = false;
    let pending: Promise<void> | undefined;

    async function indexUsers() {
        indexed = false;
        try {
            await users.createIndex({ usernameNorm: 1 }, { unique: true });
        } catch (error) {
            if (!(error instanceof MongoServerError) ||
                !(error.code === 85 || error.code === 86 || error.codeName === 'IndexOptionsConflict' ||
                    error.codeName === 'IndexKeySpecsConflict')) throw error;

            // A pre-existing custom index is acceptable only if it enforces the same constraint.
            const indexes = await users.indexes();
            if (!indexes.some(index => index.unique === true && index.key.usernameNorm === 1 &&
                Object.keys(index.key).length === 1 && !index.partialFilterExpression && !index.sparse)) throw error;
        }
        indexed = true;
    }

    function ensureIndexes() {
        return pending ??= indexUsers().finally(() => { pending = undefined; });
    }

    async function findByIdentifier(identifier: string) {
        const options = { projection: { passwordHash: 0 } };
        if (ObjectId.isValid(identifier) && String(new ObjectId(identifier)) === identifier) {
            const byId = await users.findOne({ _id: new ObjectId(identifier) }, options);
            if (byId) return byId;
        }
        return users.findOne({ usernameNorm: identifier.toLowerCase() }, options);
    }

    async function claimFirstUserRegistration() {
        try {
            await system.insertOne({ ...registration });
            return true;
        } catch (error) {
            if (isDuplicateKey(error)) return false;
            throw error;
        }
    }

    return {
        ensureIndexes,
        async ensureIndexed() { if (!indexed) await ensureIndexes(); },
        findByIdentifier,
        findByUsernameNorm: (usernameNorm: string) => users.findOne({ usernameNorm }),
        hasUsername: (usernameNorm: string) => users.findOne({ usernameNorm }, { projection: { _id: 1 } }),
        insert: (doc: UserRecord) => users.insertOne(doc),
        findActive: () => users.find(active)
            .project<Pick<UserRecord, 'username' | 'displayName'>>({ _id: 0, username: 1, displayName: 1 })
            .sort({ username: 1 }).toArray(),
        countActive: () => users.countDocuments(active),
        claimFirstUserRegistration,
        releaseFirstUserRegistration: () => system.deleteOne(registration)
    };
}
