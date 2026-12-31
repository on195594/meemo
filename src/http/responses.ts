import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler } from 'express';
import type { Logger } from './middleware/logger.ts';

const ERROR_CODES: Record<number, string> = {
    400: 'invalid_request',
    401: 'authentication_required',
    403: 'forbidden',
    404: 'not_found',
    409: 'conflict',
    413: 'payload_too_large',
    428: 'precondition_required',
    429: 'too_many_requests',
    500: 'internal_error',
    503: 'service_unavailable'
};

export class HttpError extends Error {
    readonly status: number;
    readonly details: { code: string };

    constructor(status: number, errorOrMessage?: string | Error, code?: string) {
        const message = errorOrMessage instanceof Error ? errorOrMessage.message : errorOrMessage;
        super(message || STATUS_CODES[status] || 'Error');
        this.name = 'HttpError';
        this.status = status;
        this.details = { code: code || ERROR_CODES[status] || 'request_failed' };
    }
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
    return (error: unknown, req, res, next) => {
        if (res.headersSent) return next(error);
        let status = 500;
        let code = ERROR_CODES[500];
        let message = 'Internal server error';

        if (error instanceof HttpError) {
            status = error.status;
            code = error.details.code;
            if (status !== 500) message = error.message;
        } else if (error && typeof error === 'object' && 'type' in error) {
            if (error.type === 'entity.parse.failed') {
                status = 400;
                code = ERROR_CODES[400];
                message = 'Failed to parse body';
            } else if (error.type === 'entity.too.large') {
                status = 413;
                code = ERROR_CODES[413];
                message = 'Request body limit exceeded';
            }
        }
        res.locals.errorCode = code;
        if (status === 500) logger.logError(error, req);
        res.status(status).send({ status: STATUS_CODES[status] || 'Error', code, message });
    };
}
