'use strict';

var rateLimit = require('express-rate-limit').rateLimit,
    authService = require('../../services/auth-service.js'),
    UserError = authService.UserError,
    asyncHandler = require('../middleware/async-handler.js'),
    HttpError = require('../responses.js').HttpError,
    validation = require('../middleware/validate.js'),
    validate = validation.validate,
    z = validation.z;

function positiveInt(value, fallback) {
    var parsed = parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

var registerRateLimit = rateLimit({
    windowMs: 60000,
    limit: function () { return positiveInt(process.env.REGISTER_RATE_LIMIT_MAX, 60); },
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: function (req, res, next) {
        next(new HttpError(429, 'Too many requests. Please try again later.'));
    }
});

var missingRegistrationField = 'missing username, password, email or displayName';
var registerBody = z.object({
    username: z.string({ error: missingRegistrationField })
        .trim().toLowerCase().regex(/^[a-z0-9_\-]{3,32}$/, 'username must be 3-32 characters and contain only letters, numbers, underscores, and hyphens'),
    password: z.string({ error: missingRegistrationField })
        .min(8, 'password must be between 8 and 128 characters')
        .max(128, 'password must be between 8 and 128 characters'),
    email: z.string({ error: missingRegistrationField })
        .trim().max(128, 'invalid email address').email('invalid email address'),
    displayName: z.string({ error: missingRegistrationField })
        .trim().min(1, 'displayName must be between 1 and 64 characters')
        .max(64, 'displayName must be between 1 and 64 characters')
});

var loginBody = z.object({
    username: z.string({ error: 'missing username or password' })
        .trim().min(1, 'missing username or password').toLowerCase(),
    password: z.string({ error: 'missing username or password' })
});

async function login(req, res) {
    var user;
    try {
        user = await authService.authenticate(req.body.username, req.body.password);
    } catch (error) {
        if (error.code === UserError.NOT_FOUND || error.code === UserError.NOT_AUTHORIZED) {
            throw new HttpError(401, 'Invalid username or password', 'invalid_credentials');
        }
        throw error;
    }

    await new Promise(function (resolve, reject) {
        req.session.regenerate(function (error) { if (error) reject(error); else resolve(); });
    });
    req.session.userId = user.id;
    req.session.username = user.username;
    res.status(200).json({ user: user });
}

async function logout(req, res) {
    if (!req.session) return res.status(200).json({});
    await new Promise(function (resolve, reject) {
        req.session.destroy(function (error) { if (error) reject(error); else resolve(); });
    });
    res.clearCookie('connect.sid');
    res.status(200).json({});
}

async function register(req, res) {
    try {
        await authService.register(req.body);
    } catch (error) {
        if (error.code === 'registration_disabled' || error.code === 'registration_closed') throw new HttpError(403, error.message);
        if (error.code === 'user exists') throw new HttpError(409, error.message);
        throw error;
    }
    res.status(201).json({});
}

async function profile(req, res) {
    try {
        res.status(200).json({ user: await authService.profile(req.user.id) });
    } catch (error) {
        if (error.code === UserError.NOT_FOUND) throw new HttpError(404, error.message);
        throw error;
    }
}

function registerRoutes(router, auth) {
    var loginRateLimit = rateLimit({
        windowMs: positiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, 60000),
        limit: positiveInt(process.env.LOGIN_RATE_LIMIT_MAX, 10),
        skipSuccessfulRequests: true,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: function (req, res, next) {
            next(new HttpError(429, 'Too many login attempts. Please try again later.'));
        }
    });

    router.post('/api/register', registerRateLimit, validate({ body: registerBody }), asyncHandler(register));
    router.post('/api/login', loginRateLimit, validate({ body: loginBody }), asyncHandler(login));
    router.post('/api/logout', asyncHandler(logout));
    router.get('/api/profile', auth, asyncHandler(profile));
}

module.exports = {
    registerRoutes: registerRoutes
};
