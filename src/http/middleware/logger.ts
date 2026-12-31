import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

declare global {
    namespace Express {
        interface Request { id: string }
    }
}

export type LogEntry = Record<string, unknown> & { timestamp: string };

interface LoggerOptions {
    stream?: Pick<NodeJS.WritableStream, 'write'> | ((entry: LogEntry) => void);
    enabled?: boolean;
    forceEnable?: boolean;
}

export function createLogger(options: LoggerOptions = {}) {
    const stream = options.stream || process.stdout;
    const enabled = options.enabled ?? (process.env.NODE_ENV !== 'test' || Boolean(options.forceEnable));

    function write(record: Record<string, unknown>) {
        if (!enabled) return;
        const entry = { timestamp: new Date().toISOString(), ...record };
        try {
            if (typeof stream === 'function') stream(entry);
            else stream.write(JSON.stringify(entry) + '\n');
        } catch {
            // Logging failures must not terminate a request.
        }
    }

    function logError(error: unknown, req?: { id?: string }) {
        if (!enabled) return;
        const err = error instanceof Error ? error : new Error(String(error));
        const details = 'details' in err ? err.details : null;
        const code = 'code' in err ? err.code :
            details && typeof details === 'object' && 'code' in details ? details.code : undefined;
        write({
            level: 'error', requestId: req?.id,
            error: { name: err.name, message: err.message, code: code || 'internal_error', stack: err.stack }
        });
    }

    const middleware: RequestHandler = (req, res, next) => {
        if (req.id) return next();
        const incomingId = req.headers['x-request-id'];
        req.id = typeof incomingId === 'string' && incomingId.trim() && incomingId.length <= 128
            ? incomingId.trim() : randomUUID();
        res.setHeader('X-Request-Id', req.id);
        const startTime = performance.now();
        res.on('finish', () => {
            const status = res.statusCode;
            const userId = req.session?.userId || req.user?.id;
            const errorCode = res.locals.errorCode;
            write({
                level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
                event: 'http_request', requestId: req.id, method: req.method,
                path: req.baseUrl + req.path, status,
                durationMs: Math.round((performance.now() - startTime) * 100) / 100,
                ...(userId && { userId }),
                ...(errorCode && { errorCode })
            });
        });
        next();
    };

    return { middleware, logError, write };
}

export type Logger = ReturnType<typeof createLogger>;
export const defaultLogger = createLogger();
