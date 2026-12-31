import { APP_NAME } from '../../shared/brand.ts';
import express from 'express';
import type { ErrorRequestHandler, Request } from 'express';
import crypto from 'node:crypto';
import cors from 'cors';
import { z } from 'zod/v4';
import { rateLimit } from 'express-rate-limit';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { OAuthError } from '@modelcontextprotocol/server';
import { requireBearerAuth } from '@modelcontextprotocol/express';
import type { Repos } from '../database/index.ts';
import * as authService from '../services/mcp-auth-service.ts';
import createCaptureStore from '../storage/mcp-bootstrap.ts';
import * as mcpOAuth from './mcp-oauth.ts';
import createServer from './mcp-tools.ts';
import asyncHandler from './middleware/async-handler.ts';
import auth from './middleware/auth.ts';
import type { Logger } from './middleware/logger.ts';

declare module 'express-session' {
    interface SessionData { mcpCsrf?: string }
}

export interface McpOptions {
    enabled?: boolean;
    bootstrapUntil?: string;
    publicUrl?: string;
    redirectUris?: string[];
    allowedOrigins?: string[];
    protocolDeadlineMs?: number;
}

type Options = { mcp?: McpOptions; isProduction?: boolean };

function settingsFromOptions(options: Options) {
    const supplied = options.mcp || {};
    const enabled = supplied.enabled !== undefined ? supplied.enabled : process.env.MCP_ENABLED === 'true';
    const bootstrap = supplied.bootstrapUntil !== undefined ? supplied.bootstrapUntil : process.env.MCP_BOOTSTRAP_UNTIL;
    const until = bootstrap ? Date.parse(bootstrap) : 0;
    if (bootstrap && (enabled || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(bootstrap) ||
        !Number.isFinite(until) || until > Date.now() + 30 * 60000)) throw new Error('MCP bootstrap requires MCP_ENABLED=false and a UTC deadline within 30 minutes');
    if (!enabled && (!until || until <= Date.now())) return undefined;
    const url = new URL(supplied.publicUrl || process.env.MCP_PUBLIC_URL || '');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && !options.isProduction && process.env.NODE_ENV !== 'production')) {
        throw new Error('MCP_PUBLIC_URL must be HTTPS (HTTP loopback only in development)');
    }
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('MCP_PUBLIC_URL must be a bare origin');
    const redirectUris = supplied.redirectUris || (process.env.MCP_REDIRECT_URIS || '').split(',').filter(Boolean);
    if ((!until && !redirectUris.length) || redirectUris.length > 10) throw new Error('MCP_REDIRECT_URIS must specify exact approved HTTPS callbacks');
    redirectUris.forEach(function (uri) {
        const callback = new URL(uri);
        if (callback.protocol !== 'https:' || callback.username || callback.password || callback.hash || uri.includes('*')) throw new Error('Invalid MCP redirect URI');
    });
    const origins = supplied.allowedOrigins || (process.env.MCP_ALLOWED_ORIGINS || '').split(',').filter(Boolean);
    origins.forEach(function (origin) {
        if (new URL(origin).origin !== origin || !origin.startsWith('https://')) throw new Error('Invalid MCP allowed origin');
    });
    const deadlineMs = Number(supplied.protocolDeadlineMs) || Number(process.env.MCP_PROTOCOL_DEADLINE_MS) || 15000;
    return { bootstrapUntil: until, publicUrl: url.origin, host: url.host, redirectUris, allowedOrigins: [url.origin].concat(origins), protocolDeadlineMs: deadlineMs };
}

// shortcut: rate limits are per process; coordinate them before running multiple replicas.
function limit(max: number, keyGenerator?: (req: Request) => string) {
    return rateLimit({ windowMs: 60000, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
        ...(keyGenerator ? { keyGenerator } : {}),
        message: { error: 'rate_limited', message: 'Too many requests; retry later.' } });
}

const protocolError: ErrorRequestHandler = (error: unknown, req, res, next) => {
    if (res.destroyed) return;
    if (res.headersSent) return next(error);
    const tooLarge = error instanceof Error && 'type' in error && error.type === 'entity.too.large';
    res.status(tooLarge ? 413 : 400).json({ error: 'invalid_request' });
};

export function createMcp(options: Options, logger: Logger, repos: Pick<Repos, 'things' | 'users' | 'mcp'>) {
    const settings = settingsFromOptions(options);
    const protocol = express.Router();
    const browser = express.Router();
    const protocolPaths = ['/mcp', '/oauth', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource'];
    if (!settings) {
        protocol.use(protocolPaths.concat(['/api/mcp']), function (req, res) { res.status(404).json({ error: 'mcp_disabled' }); });
        return { protocol, browser };
    }
    const metadataUrl = settings.publicUrl + '/.well-known/oauth-protected-resource/mcp';

    protocol.use(protocolPaths, function (req, res, next) {
        if (settings.bootstrapUntil && Date.now() >= settings.bootstrapUntil) return res.status(404).json({ error: 'mcp_bootstrap_expired' });
        const origin = req.get('origin');
        if (req.get('host') !== settings.host || (origin && !settings.allowedOrigins.includes(origin))) {
            return res.status(403).json({ error: 'invalid_origin_or_host' });
        }
        res.set('Cache-Control', 'no-store');
        res.set('Referrer-Policy', 'no-referrer');
        const deadline = setTimeout(function () { res.destroy(); }, settings.protocolDeadlineMs);
        deadline.unref();
        res.once('close', function () { clearTimeout(deadline); });
        next();
    }, cors({ origin: settings.allowedOrigins, methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['Authorization', 'Content-Type', 'MCP-Protocol-Version'], exposedHeaders: ['WWW-Authenticate'], preflightContinue: true }), limit(120), function (req, res, next) {
        if (req.method === 'OPTIONS') return res.sendStatus(204);
        next();
    });
    protocol.use('/oauth', function (req, res, next) {
        if (Buffer.byteLength(req.originalUrl, 'utf8') > authService.OAUTH_REQUEST_BYTES) {
            return res.status(414).json({ error: 'invalid_request', error_description: 'OAuth request URL exceeds the transport budget' });
        }
        next();
    }, express.urlencoded({ extended: false, limit: authService.OAUTH_REQUEST_BYTES }), express.json({ limit: authService.OAUTH_REQUEST_BYTES }));
    protocol.get('/.well-known/oauth-protected-resource/mcp', function (req, res) {
        res.json({ resource: settings.publicUrl + '/mcp', authorization_servers: [settings.publicUrl], scopes_supported: authService.ALLOWED_SCOPES, resource_name: `${APP_NAME} private notes` });
    });
    protocol.get('/.well-known/oauth-authorization-server', function (req, res) {
        res.json({ issuer: settings.publicUrl, authorization_endpoint: settings.publicUrl + '/oauth/authorize',
            token_endpoint: settings.publicUrl + '/oauth/token', registration_endpoint: settings.publicUrl + '/oauth/register',
            revocation_endpoint: settings.publicUrl + '/oauth/revoke', response_types_supported: ['code'],
            grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none', 'client_secret_post'], scopes_supported: authService.ALLOWED_SCOPES });
    });
    if (settings.bootstrapUntil) {
        const capture = createCaptureStore(settings.bootstrapUntil);
        protocol.post('/oauth/register', asyncHandler(async function (req, res) {
            const uris = req.body && req.body.redirect_uris;
            const hosts = ['oauth-redirect.googleusercontent.com', 'oauth-redirect-test.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'];
            if (Array.isArray(uris) && uris.length > 0 && uris.length <= 10 && uris.every(function (uri) {
                if (typeof uri !== 'string' || uri.length > 512) return false;
                try {
                    const url = new URL(uri);
                    return url.href === uri && url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
                        hosts.includes(url.hostname) && /^\/[ra]\/user_bound_custom-mcp-[A-Za-z0-9_-]+$/.test(url.pathname);
                } catch (_) { return false; }
            })) await capture(uris);
            res.status(400).json({ error: 'invalid_client_metadata', error_description: 'Setup only: registration is denied pending operator review. No credentials issued.' });
        }));
        protocol.all('/mcp', function (req, res) {
            res.set('WWW-Authenticate', 'Bearer resource_metadata="' + metadataUrl + '", scope="notes.read"')
                .status(401).json({ error: 'bootstrap_only' });
        });
        protocol.use('/oauth', function (req, res) { res.status(403).json({ error: 'bootstrap_only' }); });
        protocol.use('/api/mcp', function (req, res) { res.status(404).json({ error: 'bootstrap_only' }); });
        protocol.use(protocolPaths, function (req, res) { res.status(404).json({ error: 'not_found' }); });
        protocol.use(protocolError);
        return { protocol, browser };
    }
    const provider = authService.createProvider(settings, repos.mcp, repos.users);
    protocol.use('/oauth/register', mcpOAuth.createRegistrationHandler(provider.clientsStore, logger));
    protocol.use('/oauth/authorize', mcpOAuth.createAuthorizationHandler(provider));
    protocol.use('/oauth/token', mcpOAuth.createTokenHandler(provider));
    protocol.use('/oauth/revoke', mcpOAuth.createRevocationHandler(provider));

    const bearer = requireBearerAuth({
        verifier: provider, requiredScopes: [], resourceMetadataUrl: metadataUrl,
        expectedResource: new URL(settings.publicUrl + '/mcp')
    });
    let inFlight = 0;
    protocol.use('/mcp', bearer, limit(60, req => {
        if (!req.auth) throw new Error('Missing verified client');
        return req.auth.clientId;
    }), limit(60, req => {
        const userId = req.auth?.extra?.userId;
        if (typeof userId !== 'string') throw new Error('Missing verified user');
        return userId;
    }), function (req, res, next) {
        if (res.destroyed) return;
        if (inFlight >= 16) return res.status(429).json({ error: 'concurrency_limit' });
        inFlight++;
        res.once('close', function () { inFlight--; });
        next();
    });
    protocol.post('/mcp', express.json({ limit: '64kb' }), asyncHandler(async function (req, res) {
        if (res.destroyed) return;
        if (Array.isArray(req.body) || (req.body && req.body.id !== undefined && Buffer.byteLength(JSON.stringify(req.body.id)) > 256)) {
            return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Use a single request with an ID of at most 256 serialized bytes' } });
        }
        const server = createServer(repos.things, logger, req.id);
        const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', function () { server.close().catch(function () {}); });
        await server.connect(transport);
        if (res.destroyed) { await server.close(); return; }
        await transport.handleRequest(req, res, req.body);
    }));
    protocol.all('/mcp', function (req, res) { res.set('Allow', 'POST, OPTIONS').status(405).json({ error: 'stateless_transport' }); });
    protocol.use(protocolPaths, function (req, res) { res.status(404).json({ error: 'not_found' }); });
    protocol.use(protocolError);

    browser.use('/api/mcp', function (req, res, next) {
        res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
        if (req.get('origin') && req.get('origin') !== settings.publicUrl) return res.status(403).json({ error: 'invalid_origin' });
        next();
    }, auth, limit(60));
    browser.use('/api/mcp', function (req, res, next) {
        if (!req.session.userId) return res.status(401).json({ error: 'login_required', message: 'Log in again with a stable user identity.' });
        authService.getActiveUser(repos.users, req.session.userId).then(function (user) {
            req.user = user;
            if (!req.session.mcpCsrf) req.session.mcpCsrf = authService.random();
            next();
        }).catch(function () { res.status(401).json({ error: 'user_unavailable' }); });
    });
    browser.use('/api/mcp', limit(60, function (req) { return req.user.id; }), function (req, res, next) {
        if (req.method !== 'GET') {
            const value = req.get('x-csrf-token') || '';
            const expected = req.session.mcpCsrf;
            if (!expected || !/^[A-Za-z0-9_-]{43}$/.test(value) || !crypto.timingSafeEqual(Buffer.from(value), Buffer.from(expected))) {
                return res.status(403).json({ error: 'csrf_failed' });
            }
        }
        next();
    });
    browser.get('/api/mcp/connections', asyncHandler(async function (req, res) {
        res.json({ enabled: true, resource: settings.publicUrl + '/mcp', csrfToken: req.session.mcpCsrf, connections: await provider.listConnections(req.user.id) });
    }));
    browser.delete('/api/mcp/connections/:id', asyncHandler(async function (req, res) {
        if (!/^[A-Za-z0-9_-]{43}$/.test(req.params.id)) return res.status(400).json({ error: 'invalid_connection' });
        await provider.revokeConnection(req.user.id, req.params.id);
        res.sendStatus(204);
    }));
    browser.get('/api/mcp/consent', asyncHandler(async function (req, res) {
        const request = z.string().regex(/^[A-Za-z0-9_-]{43}$/).parse(req.query.request);
        res.json(Object.assign({ csrfToken: req.session.mcpCsrf, username: req.user.username }, await provider.consentInfo(request, req.user.id)));
    }));
    browser.post('/api/mcp/consent', asyncHandler(async function (req, res) {
        const body = z.object({ request: z.string().regex(/^[A-Za-z0-9_-]{43}$/), allow: z.boolean() }).strict().parse(req.body);
        res.json({ redirectUrl: await provider.decide(body.request, req.user.id, body.allow) });
    }));
    const browserError: ErrorRequestHandler = (error: unknown, req, res, next) => {
        if (res.headersSent || (error instanceof Error && 'status' in error && error.status && !(error instanceof OAuthError))) return next(error);
        const errorCode = error instanceof OAuthError ? error.code : undefined;
        res.status(errorCode === 'too_many_requests' ? 429 : error instanceof z.ZodError || errorCode ? 400 : 500)
            .json({ error: errorCode || 'request_failed', message: 'Request unavailable; reconnect or retry.' });
    };
    browser.use('/api/mcp', browserError);
    return { protocol, browser };
}
