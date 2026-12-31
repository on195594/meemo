import type { NextFunction, Request, RequestHandler, Response } from 'express';

export default function asyncHandler<R extends Request = Request>(
    handler: (req: R, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
    return (req, res, next) => {
        handler(req as R, res, next).catch(next);
    };
}
