import type { RequestHandler } from 'express';
import { HttpError } from '../responses.ts';

declare global {
    namespace Express {
        interface Request {
            user: { id: string; username: string };
        }
    }
}

const auth: RequestHandler = (req, res, next) => {
    if (!req.session?.userId) {
        return next(new HttpError(401, 'Unauthorized', 'authentication_required'));
    }
    const id = String(req.session.userId);
    req.user = { id, username: String(req.session.username || id) };
    next();
};

export default auth;
