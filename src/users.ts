import bcrypt from 'bcrypt';
import type { Db, WithId } from 'mongodb';
import { createUserRepository, isDuplicateKey } from './database/users.ts';
import type { UserRecord } from './database/users.ts';

export class UserError extends Error {
    static readonly NOT_FOUND = 'not found';
    static readonly NOT_AUTHORIZED = 'not authorized';
    static readonly INTERNAL_ERROR = 'internal error';
    readonly code: string;

    constructor(code: string, cause?: unknown) {
        super(cause ? String(cause) : code, { cause });
        this.name = 'UserError';
        this.code = code;
    }
}

async function internal<T>(operation: () => Promise<T>) {
    try {
        return await operation();
    } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(UserError.INTERNAL_ERROR, error);
    }
}

function mapUser(doc: WithId<Omit<UserRecord, 'passwordHash'>>) {
    return {
        id: String(doc._id),
        username: doc.username,
        displayName: doc.displayName,
        email: doc.email,
        createdAt: doc.createdAt,
        status: doc.status || 'active'
    };
}

export function createUsers(db: Db) {
    const users = createUserRepository(db);

    async function get(identifier: string) {
        const user = await users.findByIdentifier(identifier);
        return user ? mapUser(user) : null;
    }

    function profile(identifier: string) {
        return internal(async () => {
            const user = await get(identifier);
            if (!user) throw new UserError(UserError.NOT_FOUND);
            const { id, username, displayName, email } = user;
            return { id, username, displayName, email };
        });
    }

    async function resolveUser(identifier: string) {
        const user = await profile(identifier);
        return { ...user, displayName: user.displayName || user.username };
    }

    function create(username: string, email: string, displayName: string, password: string) {
        return internal(async () => {
            await users.ensureIndexed();
            const usernameNorm = username.toLowerCase();
            if (await users.hasUsername(usernameNorm)) throw new UserError('user exists');
            try {
                await users.insert({
                    username, usernameNorm, displayName, email,
                    passwordHash: await bcrypt.hash(password, 10),
                    createdAt: Date.now(),
                    status: 'active'
                });
            } catch (error) {
                if (isDuplicateKey(error)) throw new UserError('user exists');
                throw error;
            }
        });
    }

    function verify(username: string, password: string) {
        return internal(async () => {
            const doc = await users.findByUsernameNorm(username.toLowerCase());
            if (!doc) throw new UserError(UserError.NOT_FOUND);
            if (!await bcrypt.compare(password, doc.passwordHash)) throw new UserError(UserError.NOT_AUTHORIZED);
            return mapUser(doc);
        });
    }

    return {
        get, profile, resolveUser, create, verify,
        list: () => internal(users.findActive),
        count: () => internal(users.countActive),
        ensureIndexes: users.ensureIndexes,
        claimFirstUserRegistration: users.claimFirstUserRegistration,
        releaseFirstUserRegistration: users.releaseFirstUserRegistration
    };
}

export type Users = ReturnType<typeof createUsers>;
