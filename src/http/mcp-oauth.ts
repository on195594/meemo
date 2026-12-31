import express from 'express';
import type { RequestHandler, Response } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod/v4';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { hash } from '../services/mcp-auth-service.ts';
import type { Provider } from '../services/mcp-auth-service.ts';
import type { Logger } from './middleware/logger.ts';

const MAX_ENCODED_STATE_BYTES = 12 * 1024;
const MAX_REDIRECT_BYTES = 16 * 1024;

const OAuthClientMetadataSchema = z.object({
    redirect_uris: z.array(z.string().refine(function (value) { return URL.canParse(value); })).min(1),
    token_endpoint_auth_method: z.string().optional(),
    grant_types: z.array(z.string()).optional(),
    response_types: z.array(z.string()).optional(),
    client_name: z.string().min(1).max(100).optional(),
    scope: z.string().optional()
}).passthrough();

function allowedMethods(methods: string[]): RequestHandler {
    return function (req, res, next) {
        if (methods.includes(req.method)) return next();
        const error = new OAuthError(OAuthErrorCode.MethodNotAllowed, 'Method not allowed');
        res.status(405).set('Allow', methods.join(', ')).json(error.toResponseObject());
    };
}

function oauthErrorStatus(error: OAuthError) {
    if (error.code === OAuthErrorCode.ServerError) return 500;
    if (error.code === OAuthErrorCode.TooManyRequests) return 429;
    return 400;
}

function sendOAuthError(res: Response, error: unknown) {
    if (error instanceof OAuthError) {
        return res.status(oauthErrorStatus(error)).json(error.toResponseObject());
    }
    return res.status(500).json(new OAuthError(OAuthErrorCode.ServerError, 'Internal Server Error').toResponseObject());
}

function timingSafeTextEqual(a: string, b: string) {
    const left = Buffer.from(String(a), 'utf8');
    const right = Buffer.from(String(b), 'utf8');
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function createErrorRedirect(redirectUri: string, error: OAuthError, state?: string) {
    const errorUrl = new URL(redirectUri);
    errorUrl.searchParams.set('error', error.code);
    errorUrl.searchParams.set('error_description', error.message);
    if (state !== undefined) errorUrl.searchParams.set('state', state);
    return errorUrl.href;
}

function sendOAuthRedirect(res: Response, redirectUrl: string) {
    if (Buffer.byteLength(redirectUrl, 'utf8') > MAX_REDIRECT_BYTES) {
        return sendOAuthError(res, new OAuthError(OAuthErrorCode.InvalidRequest, 'OAuth redirect exceeds the transport budget'));
    }
    return res.redirect(302, redirectUrl);
}

export function createRegistrationHandler(clientsStore: Provider['clientsStore'], logger: Logger) {
    const router = express.Router();
    router.use(allowedMethods(['POST']));
    router.post('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const parseResult = OAuthClientMetadataSchema.safeParse(req.body);
            if (!parseResult.success) {
                throw new OAuthError(OAuthErrorCode.InvalidClientMetadata, parseResult.error.message);
            }
            const registered = await clientsStore.registerClient(parseResult.data);
            res.status(201).json(registered);
        } catch (error) {
            const oauthErr = error instanceof OAuthError ? error : new OAuthError(OAuthErrorCode.ServerError, 'Internal Server Error');
            const status = oauthErrorStatus(oauthErr);
            const body = oauthErr.toResponseObject();
            logger.write({
                level: status >= 500 ? 'error' : 'warn',
                event: 'mcp_registration_rejected',
                requestId: req.id,
                errorCode: body.error
            });
            res.status(status).json(body);
        }
    });
    return router;
}

const ClientAuthorizationParamsSchema = z.object({
    client_id: z.string(),
    redirect_uri: z.string().optional().refine(function (value) {
        return value === undefined || URL.canParse(value);
    }, { message: 'redirect_uri must be a valid URL' })
});

const RequestAuthorizationParamsSchema = z.object({
    response_type: z.literal('code'),
    code_challenge: z.string(),
    code_challenge_method: z.literal('S256'),
    scope: z.string().optional(),
    resource: z.string().refine(function (value) { return URL.canParse(value); }).optional()
});

export function createAuthorizationHandler(provider: Provider) {
    const router = express.Router();
    router.use(allowedMethods(['GET', 'POST']));
    router.all('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        const input = req.method === 'POST' ? req.body : req.query;
        let redirectUri, client;
        try {
            const clientParse = ClientAuthorizationParamsSchema.safeParse(input);
            if (!clientParse.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, clientParse.error.message);
            client = await provider.clientsStore.getClient(clientParse.data.client_id);
            if (!client) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Invalid client_id');
            if (clientParse.data.redirect_uri !== undefined) {
                const requested = clientParse.data.redirect_uri;
                if (!client.redirect_uris.includes(requested)) {
                    throw new OAuthError(OAuthErrorCode.InvalidRequest, 'Unregistered redirect_uri');
                }
                redirectUri = requested;
            } else if (client.redirect_uris.length === 1) {
                redirectUri = client.redirect_uris[0];
            } else {
                throw new OAuthError(OAuthErrorCode.InvalidRequest, 'redirect_uri must be specified when client has multiple registered URIs');
            }
        } catch (error) {
            return sendOAuthError(res, error);
        }

        const rawState = input && typeof input.state === 'string' ? input.state : undefined;
        if (rawState !== undefined && Buffer.from(rawState, 'utf8').toString('utf8') !== rawState) {
            return sendOAuthRedirect(res, createErrorRedirect(
                redirectUri,
                new OAuthError(OAuthErrorCode.InvalidRequest, 'Invalid OAuth state encoding'),
                undefined
            ));
        }
        if (rawState !== undefined && new URLSearchParams({ state: rawState }).toString().length - 6 > MAX_ENCODED_STATE_BYTES) {
            return sendOAuthError(res, new OAuthError(OAuthErrorCode.InvalidRequest, 'OAuth state exceeds the transport budget'));
        }

        try {
            if (input && typeof input.response_type === 'string' && input.response_type !== 'code') {
                throw new OAuthError(OAuthErrorCode.UnsupportedResponseType, 'Only code responses are supported');
            }
            const reqParse = RequestAuthorizationParamsSchema.safeParse(input);
            if (!reqParse.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, reqParse.error.message);
            const url = await provider.authorize(client, {
                state: rawState,
                scopes: reqParse.data.scope !== undefined ? reqParse.data.scope.split(' ') : [],
                redirectUri,
                codeChallenge: reqParse.data.code_challenge,
                resource: reqParse.data.resource ? new URL(reqParse.data.resource) : undefined
            });
            res.redirect(url);
        } catch (error) {
            const oauthErr = error instanceof OAuthError ? error : new OAuthError(OAuthErrorCode.ServerError, 'Internal Server Error');
            return sendOAuthRedirect(res, createErrorRedirect(redirectUri, oauthErr, rawState));
        }
    });
    return router;
}

const ClientAuthSchema = z.object({
    client_id: z.string(),
    client_secret: z.string().optional()
});

async function authenticateClient(clientsStore: Provider['clientsStore'], body: unknown) {
    const parsed = ClientAuthSchema.safeParse(body);
    if (!parsed.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, String(parsed.error));
    const client = await clientsStore.getClient(parsed.data.client_id);
    if (!client) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Invalid client_id');
    if (client.client_secret) {
        if (!parsed.data.client_secret) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Client secret is required');
        if (!timingSafeTextEqual(client.client_secret, hash(parsed.data.client_secret))) {
            throw new OAuthError(OAuthErrorCode.InvalidClient, 'Invalid client_secret');
        }
        if (client.client_secret_expires_at && client.client_secret_expires_at < Math.floor(Date.now() / 1000)) {
            throw new OAuthError(OAuthErrorCode.InvalidClient, 'Client secret has expired');
        }
    }
    return client;
}

const TokenRequestSchema = z.object({ grant_type: z.string() });
const AuthCodeGrantSchema = z.object({
    code: z.string(),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/, 'Invalid PKCE code_verifier'),
    redirect_uri: z.string().optional(),
    resource: z.string().refine(function (value) { return URL.canParse(value); }).optional()
});

export function createTokenHandler(provider: Provider) {
    const router = express.Router();
    router.use(allowedMethods(['POST']));
    router.post('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const client = await authenticateClient(provider.clientsStore, req.body);
            const base = TokenRequestSchema.safeParse(req.body);
            if (!base.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, base.error.message);

            if (base.data.grant_type === 'authorization_code') {
                const authGrant = AuthCodeGrantSchema.safeParse(req.body);
                if (!authGrant.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, authGrant.error.message);
                const data = authGrant.data;
                const expectedChallenge = await provider.challengeForAuthorizationCode(client, data.code);
                const actualChallenge = crypto.createHash('sha256').update(data.code_verifier).digest('base64url');
                if (!timingSafeTextEqual(actualChallenge, expectedChallenge)) {
                    throw new OAuthError(OAuthErrorCode.InvalidGrant, 'code_verifier does not match the challenge');
                }
                const tokens = await provider.exchangeAuthorizationCode(
                    client, data.code, data.redirect_uri,
                    data.resource ? new URL(data.resource) : undefined
                );
                return res.status(200).json(tokens);
            }
            throw new OAuthError(OAuthErrorCode.UnsupportedGrantType, 'The grant type is not supported by this authorization server.');
        } catch (error) {
            sendOAuthError(res, error);
        }
    });
    return router;
}

const RevocationRequestSchema = z.object({
    token: z.string(),
    token_type_hint: z.string().optional()
});

export function createRevocationHandler(provider: Provider) {
    const router = express.Router();
    router.use(allowedMethods(['POST']));
    router.post('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const client = await authenticateClient(provider.clientsStore, req.body);
            const parsed = RevocationRequestSchema.safeParse(req.body);
            if (!parsed.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, parsed.error.message);
            await provider.revokeToken(client, parsed.data);
            res.status(200).json({});
        } catch (error) {
            sendOAuthError(res, error);
        }
    });
    return router;
}
