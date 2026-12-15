'use strict';

var config = require('../config.js'),
    session = require('express-session'),
    MongoStore = require('connect-mongo').MongoStore;

var DEFAULT_SESSION_MAX_AGE_DAYS = 30;
var MAX_SESSION_MAX_AGE_DAYS = 365;
var DAY_SECONDS = 24 * 3600;
var DAY_MS = DAY_SECONDS * 1000;

function resolveSessionMaxAgeMs(options) {
    options = options || {};
    if (typeof options.sessionMaxAgeMs === 'number' && Number.isFinite(options.sessionMaxAgeMs) && options.sessionMaxAgeMs > 0) {
        return Math.floor(options.sessionMaxAgeMs);
    }

    var rawDays = process.env.SESSION_MAX_AGE_DAYS;
    if (typeof rawDays === 'string' && rawDays.trim() !== '') {
        var days = Number(rawDays.trim());
        if (Number.isInteger(days) && days >= 1 && days <= MAX_SESSION_MAX_AGE_DAYS) {
            return days * DAY_MS;
        }
    }

    return DEFAULT_SESSION_MAX_AGE_DAYS * DAY_MS;
}

function resolveSessionSecret(options) {
    options = options || {};
    var isProduction = options.isProduction !== undefined ? options.isProduction : (process.env.NODE_ENV === 'production');
    var sessionSecret = options.sessionSecret || process.env.SESSION_SECRET;

    if (!sessionSecret) {
        if (isProduction) {
            throw new Error('FATAL: SESSION_SECRET is required when NODE_ENV=production');
        }
        sessionSecret = require('crypto').randomBytes(32).toString('hex');
        console.warn('SESSION_SECRET is not set. A random secret was generated for this process; existing sessions will be invalidated after restart.');
    }

    return { sessionSecret: sessionSecret, isProduction: isProduction };
}

function createSession(options) {
    options = options || {};
    var resolved = resolveSessionSecret(options);
    var sessionMaxAgeMs = resolveSessionMaxAgeMs(options);
    var sessionTtlSeconds = Math.max(1, Math.ceil(sessionMaxAgeMs / 1000));
    var touchAfterSeconds = options.touchAfter !== undefined
        ? options.touchAfter
        : Math.min(DAY_SECONDS, Math.floor(sessionTtlSeconds / 2));

    var sessionStore;
    if (options.sessionStore) {
        sessionStore = options.sessionStore;
    } else if (options.sessionMemory) {
        sessionStore = undefined;
    } else if (options.client) {
        sessionStore = MongoStore.create({ client: options.client, ttl: sessionTtlSeconds, touchAfter: touchAfterSeconds });
    } else {
        sessionStore = MongoStore.create({ mongoUrl: options.databaseUrl || config.databaseUrl, ttl: sessionTtlSeconds, touchAfter: touchAfterSeconds });
    }

    var secureCookie = resolved.isProduction && Boolean(process.env.APP_ORIGIN && process.env.APP_ORIGIN.indexOf('https://') === 0);
    var sessionMiddleware = session({
        secret: resolved.sessionSecret,
        saveUninitialized: false,
        resave: false,
        rolling: true,
        cookie: {
            sameSite: 'strict',
            httpOnly: true,
            secure: secureCookie,
            maxAge: sessionMaxAgeMs
        },
        store: sessionStore
    });

    return function (req, res, next) {
        sessionMiddleware(req, res, function (err) {
            if (err) return next(err);
            if (req.session && req.session.userId && req.session.cookie) {
                var originalMaxAge = req.session.cookie.originalMaxAge;
                var policyChanged = req.session._sessionMaxAgeMs !== undefined
                    ? req.session._sessionMaxAgeMs !== sessionMaxAgeMs
                    : (originalMaxAge == null || Math.abs(originalMaxAge - sessionMaxAgeMs) > 1000);
                if (policyChanged) {
                    // Set maxAge before originalMaxAge because cookie.expires setter recalculates originalMaxAge.
                    req.session.cookie.maxAge = sessionMaxAgeMs;
                    req.session.cookie.originalMaxAge = sessionMaxAgeMs;
                    // Mutate a non-cookie session field so express-session saves updated originalMaxAge and MongoDB expires immediately.
                    req.session._sessionMaxAgeMs = sessionMaxAgeMs;
                }
            }
            next();
        });
    };
}

createSession.resolveSessionSecret = resolveSessionSecret;
createSession.resolveSessionMaxAgeMs = resolveSessionMaxAgeMs;
createSession.DEFAULT_SESSION_MAX_AGE_DAYS = DEFAULT_SESSION_MAX_AGE_DAYS;

module.exports = createSession;
