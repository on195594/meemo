import { randomBytes } from 'node:crypto';
import { MongoStore } from 'connect-mongo';
import session from 'express-session';
import type { RequestHandler } from 'express';
import type { Db } from 'mongodb';

declare module 'express-session' {
    interface SessionData {
        userId?: string;
        username?: string;
        _sessionMaxAgeMs?: number;
    }
}

const DAY_SECONDS = 24 * 3600;
const DAY_MS = DAY_SECONDS * 1000;

export interface SessionOptions {
    isProduction?: boolean;
    sessionSecret?: string;
    sessionMaxAgeMs?: number;
    sessionStore?: session.Store;
    sessionMemory?: boolean;
    touchAfter?: number;
}

export function resolveSessionMaxAgeMs(options: SessionOptions = {}) {
    const ms = options.sessionMaxAgeMs;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) return Math.floor(ms);
    const days = Number(process.env.SESSION_MAX_AGE_DAYS);
    return Number.isInteger(days) && days >= 1 && days <= 365 ? days * DAY_MS : 30 * DAY_MS;
}

export function resolveSessionSecret(options: SessionOptions) {
    const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
    let sessionSecret = options.sessionSecret || process.env.SESSION_SECRET;
    if (!sessionSecret) {
        if (isProduction) throw new Error('FATAL: SESSION_SECRET is required when NODE_ENV=production');
        sessionSecret = randomBytes(32).toString('hex');
        console.warn('SESSION_SECRET is not set. A random secret was generated for this process; existing sessions will be invalidated after restart.');
    }
    return { sessionSecret, isProduction };
}

export function storeOptions(db: Db, maxAgeMs: number, touchAfter?: number) {
    const ttl = Math.max(1, Math.ceil(maxAgeMs / 1000));
    return {
        client: db.client, dbName: db.databaseName, ttl,
        touchAfter: touchAfter ?? Math.min(DAY_SECONDS, Math.floor(ttl / 2))
    };
}

// The store borrows the instance's pool; store.close() would close the caller's client.
export function sessionStore(options: SessionOptions & { db: Db }) {
    if (options.sessionStore || options.sessionMemory) return options.sessionStore;
    return MongoStore.create(storeOptions(options.db, resolveSessionMaxAgeMs(options), options.touchAfter));
}

export default function createSession(options: SessionOptions & { db: Db }): RequestHandler {
    const { sessionSecret, isProduction } = resolveSessionSecret(options);
    const maxAge = resolveSessionMaxAgeMs(options);
    const store = sessionStore(options);
    const sessionMiddleware = session({
        secret: sessionSecret,
        saveUninitialized: false,
        resave: false,
        rolling: true,
        cookie: {
            sameSite: 'strict',
            httpOnly: true,
            secure: isProduction && Boolean(process.env.APP_ORIGIN?.startsWith('https://')),
            maxAge
        },
        store
    });

    return (req, res, next) => {
        sessionMiddleware(req, res, err => {
            if (err) return next(err);
            if (req.session?.userId && req.session.cookie) {
                const { originalMaxAge } = req.session.cookie;
                const policyChanged = req.session._sessionMaxAgeMs !== undefined
                    ? req.session._sessionMaxAgeMs !== maxAge
                    : originalMaxAge == null || Math.abs(originalMaxAge - maxAge) > 1000;
                if (policyChanged) {
                    // expires recalculates originalMaxAge. A non-cookie change forces immediate persistence.
                    req.session.cookie.maxAge = maxAge;
                    req.session.cookie.originalMaxAge = maxAge;
                    req.session._sessionMaxAgeMs = maxAge;
                }
            }
            next();
        });
    };
}
