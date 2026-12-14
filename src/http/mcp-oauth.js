'use strict';

var express = require('express'),
    crypto = require('crypto'),
    z = require('zod/v4'),
    sdk = require('@modelcontextprotocol/server'),
    OAuthError = sdk.OAuthError,
    OAuthErrorCode = sdk.OAuthErrorCode;

var MAX_ENCODED_STATE_BYTES = 12 * 1024;
var MAX_REDIRECT_BYTES = 16 * 1024;

var OAuthClientMetadataSchema = z.object({
    redirect_uris: z.array(z.string().refine(function (value) { return URL.canParse(value); })).min(1),
    token_endpoint_auth_method: z.string().optional(),
    grant_types: z.array(z.string()).optional(),
    response_types: z.array(z.string()).optional(),
    client_name: z.string().min(1).max(100).optional(),
    scope: z.string().optional()
}).passthrough();

function allowedMethods(methods) {
    return function (req, res, next) {
        if (methods.includes(req.method)) return next();
        var error = new OAuthError(OAuthErrorCode.MethodNotAllowed, 'Method not allowed');
        res.status(405).set('Allow', methods.join(', ')).json(error.toResponseObject());
    };
}

function oauthErrorStatus(error) {
    if (error.code === OAuthErrorCode.ServerError) return 500;
    if (error.code === OAuthErrorCode.TooManyRequests) return 429;
    return 400;
}

function sendOAuthError(res, error) {
    if (error instanceof OAuthError) {
        return res.status(oauthErrorStatus(error)).json(error.toResponseObject());
    }
    return res.status(500).json(new OAuthError(OAuthErrorCode.ServerError, 'Internal Server Error').toResponseObject());
}

function timingSafeTextEqual(a, b) {
    var left = Buffer.from(String(a), 'utf8');
    var right = Buffer.from(String(b), 'utf8');
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function createErrorRedirect(redirectUri, error, state) {
    var errorUrl = new URL(redirectUri);
    errorUrl.searchParams.set('error', error.code);
    errorUrl.searchParams.set('error_description', error.message);
    if (state !== undefined) errorUrl.searchParams.set('state', state);
    return errorUrl.href;
}

function sendOAuthRedirect(res, redirectUrl) {
    if (Buffer.byteLength(redirectUrl, 'utf8') > MAX_REDIRECT_BYTES) {
        return sendOAuthError(res, new OAuthError(OAuthErrorCode.InvalidRequest, 'OAuth redirect exceeds the transport budget'));
    }
    return res.redirect(302, redirectUrl);
}

function createRegistrationHandler(options) {
    var clientsStore = options.clientsStore,
        logger = options.logger;

    var router = express.Router();
    router.use(allowedMethods(['POST']));
    router.post('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        try {
            var parseResult = OAuthClientMetadataSchema.safeParse(req.body);
            if (!parseResult.success) {
                throw new OAuthError(OAuthErrorCode.InvalidClientMetadata, parseResult.error.message);
            }
            var registered = await clientsStore.registerClient(parseResult.data);
            res.status(201).json(registered);
        } catch (error) {
            var oauthErr = error instanceof OAuthError ? error : new OAuthError(OAuthErrorCode.ServerError, 'Internal Server Error');
            var status = oauthErrorStatus(oauthErr);
            var body = oauthErr.toResponseObject();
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

var ClientAuthorizationParamsSchema = z.object({
    client_id: z.string(),
    redirect_uri: z.string().optional().refine(function (value) {
        return value === undefined || URL.canParse(value);
    }, { message: 'redirect_uri must be a valid URL' })
});

var RequestAuthorizationParamsSchema = z.object({
    response_type: z.literal('code'),
    code_challenge: z.string(),
    code_challenge_method: z.literal('S256'),
    scope: z.string().optional(),
    resource: z.string().refine(function (value) { return URL.canParse(value); }).optional()
});

function createAuthorizationHandler(options) {
    var provider = options.provider;
    var router = express.Router();
    router.use(allowedMethods(['GET', 'POST']));
    router.all('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        var input = req.method === 'POST' ? req.body : req.query;
        var redirectUri, client;
        try {
            var clientParse = ClientAuthorizationParamsSchema.safeParse(input);
            if (!clientParse.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, clientParse.error.message);
            client = await provider.clientsStore.getClient(clientParse.data.client_id);
            if (!client) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Invalid client_id');
            if (clientParse.data.redirect_uri !== undefined) {
                var requested = clientParse.data.redirect_uri;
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

        var rawState = input && typeof input.state === 'string' ? input.state : undefined;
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
            var reqParse = RequestAuthorizationParamsSchema.safeParse(input);
            if (!reqParse.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, reqParse.error.message);
            await provider.authorize(client, {
                state: rawState,
                scopes: reqParse.data.scope !== undefined ? reqParse.data.scope.split(' ') : [],
                redirectUri: redirectUri,
                codeChallenge: reqParse.data.code_challenge,
                resource: reqParse.data.resource ? new URL(reqParse.data.resource) : undefined
            }, res);
        } catch (error) {
            var oauthErr = error instanceof OAuthError ? error : new OAuthError(OAuthErrorCode.ServerError, 'Internal Server Error');
            return sendOAuthRedirect(res, createErrorRedirect(redirectUri, oauthErr, rawState));
        }
    });
    return router;
}

var ClientAuthSchema = z.object({
    client_id: z.string(),
    client_secret: z.string().optional()
});

function authenticateClient(clientsStore, hashFn) {
    return async function (req, res, next) {
        try {
            var parsed = ClientAuthSchema.safeParse(req.body);
            if (!parsed.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, String(parsed.error));
            var client = await clientsStore.getClient(parsed.data.client_id);
            if (!client) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Invalid client_id');
            if (client.client_secret) {
                if (!parsed.data.client_secret) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Client secret is required');
                if (!timingSafeTextEqual(client.client_secret, hashFn(parsed.data.client_secret))) {
                    throw new OAuthError(OAuthErrorCode.InvalidClient, 'Invalid client_secret');
                }
                if (client.client_secret_expires_at && client.client_secret_expires_at < Math.floor(Date.now() / 1000)) {
                    throw new OAuthError(OAuthErrorCode.InvalidClient, 'Client secret has expired');
                }
            }
            req.client = client;
            next();
        } catch (error) {
            sendOAuthError(res, error);
        }
    };
}

var TokenRequestSchema = z.object({ grant_type: z.string() });
var AuthCodeGrantSchema = z.object({
    code: z.string(),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/, 'Invalid PKCE code_verifier'),
    redirect_uri: z.string().optional(),
    resource: z.string().refine(function (value) { return URL.canParse(value); }).optional()
});

function createTokenHandler(options) {
    var provider = options.provider,
        hashFn = options.hash;
    var router = express.Router();
    router.use(allowedMethods(['POST']));
    router.use(authenticateClient(provider.clientsStore, hashFn));
    router.post('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        try {
            var base = TokenRequestSchema.safeParse(req.body);
            if (!base.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, base.error.message);

            if (base.data.grant_type === 'authorization_code') {
                var authGrant = AuthCodeGrantSchema.safeParse(req.body);
                if (!authGrant.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, authGrant.error.message);
                var data = authGrant.data;
                var expectedChallenge = await provider.challengeForAuthorizationCode(req.client, data.code);
                var actualChallenge = crypto.createHash('sha256').update(data.code_verifier).digest('base64url');
                if (!timingSafeTextEqual(actualChallenge, expectedChallenge)) {
                    throw new OAuthError(OAuthErrorCode.InvalidGrant, 'code_verifier does not match the challenge');
                }
                var tokens = await provider.exchangeAuthorizationCode(
                    req.client, data.code, undefined, data.redirect_uri,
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

var RevocationRequestSchema = z.object({
    token: z.string(),
    token_type_hint: z.string().optional()
});

function createRevocationHandler(options) {
    var provider = options.provider,
        hashFn = options.hash;
    var router = express.Router();
    router.use(allowedMethods(['POST']));
    router.use(authenticateClient(provider.clientsStore, hashFn));
    router.post('/', async function (req, res) {
        res.setHeader('Cache-Control', 'no-store');
        try {
            var parsed = RevocationRequestSchema.safeParse(req.body);
            if (!parsed.success) throw new OAuthError(OAuthErrorCode.InvalidRequest, parsed.error.message);
            await provider.revokeToken(req.client, parsed.data);
            res.status(200).json({});
        } catch (error) {
            sendOAuthError(res, error);
        }
    });
    return router;
}

module.exports = {
    createRegistrationHandler: createRegistrationHandler,
    createAuthorizationHandler: createAuthorizationHandler,
    createTokenHandler: createTokenHandler,
    createRevocationHandler: createRevocationHandler
};
