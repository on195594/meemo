import type { RequestHandler, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Users } from '../../users.ts';
import { UserError } from '../../users.ts';
import { authenticate, register } from '../../services/auth-service.ts';
import asyncHandler from '../middleware/async-handler.ts';
import { validate, z } from '../middleware/validate.ts';
import { HttpError } from '../responses.ts';

function positiveInt(value: string | undefined, fallback: number) {
    const parsed = parseInt(value || '', 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const missingRegistrationField = 'missing username, password, email or displayName';
const registerBody = z.object({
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

const loginBody = z.object({
    username: z.string({ error: 'missing username or password' })
        .trim().min(1, 'missing username or password').toLowerCase(),
    password: z.string({ error: 'missing username or password' })
});

export function registerRoutes(router: Router, auth: RequestHandler, users: Users) {
    const registerRateLimit = rateLimit({
        windowMs: 60000,
        limit: () => positiveInt(process.env.REGISTER_RATE_LIMIT_MAX, 60),
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (req, res, next) => next(new HttpError(429, 'Too many requests. Please try again later.'))
    });
    const loginRateLimit = rateLimit({
        windowMs: positiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, 60000),
        limit: positiveInt(process.env.LOGIN_RATE_LIMIT_MAX, 10),
        skipSuccessfulRequests: true,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (req, res, next) => next(new HttpError(429, 'Too many login attempts. Please try again later.'))
    });

    router.post('/api/register', registerRateLimit, validate({ body: registerBody }), asyncHandler(async (req, res) => {
        try {
            await register(users, req.body);
        } catch (error) {
            if (error instanceof UserError) {
                if (error.code === 'registration_disabled' || error.code === 'registration_closed') throw new HttpError(403, error);
                if (error.code === 'user exists') throw new HttpError(409, error);
            }
            throw error;
        }
        res.status(201).json({});
    }));

    router.post('/api/login', loginRateLimit, validate({ body: loginBody }), asyncHandler(async (req, res) => {
        let user;
        try {
            user = await authenticate(users, req.body.username, req.body.password);
        } catch (error) {
            if (error instanceof UserError && (error.code === UserError.NOT_FOUND || error.code === UserError.NOT_AUTHORIZED)) {
                throw new HttpError(401, 'Invalid username or password', 'invalid_credentials');
            }
            throw error;
        }
        await new Promise<void>((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
        req.session.userId = user.id;
        req.session.username = user.username;
        res.status(200).json({ user });
    }));

    router.post('/api/logout', asyncHandler(async (req, res) => {
        if (req.session) {
            await new Promise<void>((resolve, reject) => req.session.destroy(err => err ? reject(err) : resolve()));
            res.clearCookie('connect.sid');
        }
        res.status(200).json({});
    }));

    router.get('/api/profile', auth, asyncHandler(async (req, res) => {
        try {
            res.status(200).json({ user: await users.profile(req.user.id) });
        } catch (error) {
            if (error instanceof UserError && error.code === UserError.NOT_FOUND) throw new HttpError(404, error);
            throw error;
        }
    }));
}
