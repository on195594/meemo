import crypto from 'node:crypto';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import type { ClientInfo, Grant, McpRepository } from '../database/mcp.ts';
import type { Users } from '../users.ts';

type Registration = Pick<ClientInfo, 'redirect_uris'> & Partial<Pick<ClientInfo,
    'grant_types' | 'response_types' | 'scope' | 'token_endpoint_auth_method' | 'client_name'>>;
type Authorization = {
    resource?: URL; scopes: string[]; codeChallenge: string; redirectUri: string; state?: string;
};

export const OAUTH_REQUEST_BYTES = 16 * 1024;
const ACCESS_SECONDS = 100 * 365 * 24 * 60 * 60;
const CLIENT_REGISTRATION_SECONDS = 30 * 24 * 60 * 60;
export const ALLOWED_SCOPES: readonly string[] = ['notes.read', 'notes.write'];

function grantScopes(grant: Grant) {
    if (!Array.isArray(grant.scopes)) return ['notes.read'];
    return grant.scopes;
}

function includeReadScope(scopes: string[]) {
    if (scopes.includes('notes.write') && !scopes.includes('notes.read')) scopes.push('notes.read');
    return scopes;
}

export function random() { return crypto.randomBytes(32).toString('base64url'); }
export function hash(value: string) { return crypto.createHash('sha256').update(value).digest('hex'); }
function expiry(seconds: number) { return new Date(Date.now() + seconds * 1000); }

export async function getActiveUser(users: Pick<Users, 'get'>, userId: string) {
    const user = await users.get(userId);
    if (!user || user.status === 'disabled' || user.id !== userId) throw new Error('User unavailable');
    return { id: user.id, username: user.username };
}

export function createProvider(
    settings: { publicUrl: string; redirectUris: string[] }, repository: McpRepository, users: Pick<Users, 'get'>
) {
    const resource = settings.publicUrl + '/mcp';

    function requireResource(value?: URL) {
        if (!value || value.href !== resource) throw new OAuthError(OAuthErrorCode.InvalidTarget, 'Invalid resource');
    }

    async function activeGrant(id: string) {
        const grant = await repository.getGrant(id);
        if (!grant || grant.revoked) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Authorization expired or revoked');
        try { await getActiveUser(users, grant.userId); } catch (error) { throw new OAuthError(OAuthErrorCode.InvalidToken, 'User unavailable'); }
        return grant;
    }

    return {
        clientsStore: {
            getClient: repository.getClient,
            async registerClient(metadata: Registration) {
                if (!metadata.redirect_uris || metadata.redirect_uris.length > 10 ||
                    metadata.redirect_uris.some(function (uri) { return !settings.redirectUris.includes(uri); })) {
                    throw new OAuthError(OAuthErrorCode.InvalidClientMetadata, 'Redirect URI is not allowed');
                }
                if (metadata.grant_types && (metadata.grant_types.length !== 1 || metadata.grant_types[0] !== 'authorization_code')) {
                    throw new OAuthError(OAuthErrorCode.InvalidClientMetadata, 'Only authorization_code is supported');
                }
                if (metadata.response_types && (metadata.response_types.length !== 1 || metadata.response_types[0] !== 'code')) {
                    throw new OAuthError(OAuthErrorCode.InvalidClientMetadata, 'Only code responses are supported');
                }
                let clientScope = ALLOWED_SCOPES.join(' ');
                if (metadata.scope) {
                    const reqScopes = metadata.scope.split(' ').filter(Boolean);
                    if (!reqScopes.length || reqScopes.some(function (s) { return !ALLOWED_SCOPES.includes(s); })) {
                        throw new OAuthError(OAuthErrorCode.InvalidScope, 'Unsupported scope: ' + metadata.scope);
                    }
                    clientScope = metadata.scope;
                }
                const method = metadata.token_endpoint_auth_method === undefined ? 'client_secret_post' : metadata.token_endpoint_auth_method;
                if (!['none', 'client_secret_post'].includes(method)) throw new OAuthError(OAuthErrorCode.InvalidClientMetadata, 'Unsupported client authentication');
                if (await repository.countClients() >= 500) throw new OAuthError(OAuthErrorCode.TooManyRequests, 'Client capacity reached');
                const info: ClientInfo = {
                    client_id: random(), client_id_issued_at: Math.floor(Date.now() / 1000),
                    redirect_uris: metadata.redirect_uris, client_name: (metadata.client_name || 'Gemini').slice(0, 100),
                    token_endpoint_auth_method: method, grant_types: ['authorization_code'], response_types: ['code'], scope: clientScope
                };
                if (method !== 'none') {
                    info.client_secret = random();
                    info.client_secret_expires_at = Math.floor(Date.now() / 1000) + CLIENT_REGISTRATION_SECONDS;
                }
                const stored = { ...info };
                if (stored.client_secret) stored.client_secret = hash(stored.client_secret);
                await repository.insertClient({ _id: info.client_id, info: stored, expiresAt: expiry(CLIENT_REGISTRATION_SECONDS) });
                return info;
            }
        },
        async authorize(client: ClientInfo, params: Authorization) {
            requireResource(params.resource);
            if (params.scopes.some(scope => !ALLOWED_SCOPES.includes(scope))) {
                throw new OAuthError(OAuthErrorCode.InvalidScope, 'Unsupported scope');
            }
            if (!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)) throw new OAuthError(OAuthErrorCode.InvalidRequest, 'Invalid S256 challenge');
            if (!settings.redirectUris.includes(params.redirectUri)) throw new OAuthError(OAuthErrorCode.InvalidRequest, 'Redirect URI is not allowed');
            if (await repository.countRequests(client.client_id) >= 20) throw new OAuthError(OAuthErrorCode.TooManyRequests, 'Too many pending authorizations');
            const request = random();
            const grantedScopes = params.scopes.length
                ? params.scopes
                : (client.scope ? client.scope.split(' ').filter(Boolean) : [...ALLOWED_SCOPES]);
            await repository.insertRequest({
                _id: hash(request), clientId: client.client_id, redirectUri: params.redirectUri,
                state: params.state, challenge: params.codeChallenge, scopes: includeReadScope(grantedScopes), expiresAt: expiry(600)
            });
            return settings.publicUrl + '/assistant/authorize?request=' + request;
        },
        async challengeForAuthorizationCode(client: ClientInfo, code: string) {
            const record = await repository.getCode(hash(code));
            if (!record || record.clientId !== client.client_id) throw new OAuthError(OAuthErrorCode.InvalidGrant, 'Invalid authorization code');
            return record.challenge;
        },
        async exchangeAuthorizationCode(client: ClientInfo, code: string, redirectUri?: string, requestedResource?: URL) {
            requireResource(requestedResource);
            const record = redirectUri && await repository.consumeCode(hash(code), client.client_id, redirectUri);
            if (!record) throw new OAuthError(OAuthErrorCode.InvalidGrant, 'Invalid authorization code');
            const grant = await activeGrant(record.grantId);
            await repository.extendClient(client.client_id, grant.expiresAt);
            const token = random();
            await repository.insertToken({
                _id: hash(token), clientId: client.client_id, grantId: grant._id, expiresAt: grant.expiresAt
            });
            const grantedScope = grantScopes(grant).join(' ');
            return { access_token: token, token_type: 'Bearer', expires_in: Math.max(0, Math.floor((grant.expiresAt.getTime() - Date.now()) / 1000)), scope: grantedScope };
        },
        async verifyAccessToken(token: string) {
            if (typeof token !== 'string' || token.length > 256) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid token');
            const record = await repository.getToken(hash(token));
            if (!record) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid token');
            const [client, grant] = await Promise.all([repository.getClient(record.clientId), activeGrant(record.grantId)]);
            if (!client) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid token');
            return {
                token, clientId: record.clientId, scopes: grantScopes(grant), resource: new URL(resource),
                expiresAt: Math.floor(record.expiresAt.getTime() / 1000), extra: { userId: grant.userId, grantId: grant._id, clientName: grant.clientName }
            };
        },
        async revokeToken(client: ClientInfo, request: { token: string }) {
            await repository.revokeToken(client.client_id, hash(request.token));
        },
        async consentInfo(request: string, userId: string) {
            const record = await repository.claimRequest(hash(request), userId);
            if (!record) throw new OAuthError(OAuthErrorCode.InvalidRequest, 'Authorization request expired or unavailable');
            const client = await repository.getClient(record.clientId);
            if (!client) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Client expired');
            const scopeStr = (record.scopes || ['notes.read']).join(' ');
            return { clientName: client.client_name, scope: scopeStr, expiresIn: ACCESS_SECONDS };
        },
        async decide(request: string, userId: string, allow: boolean) {
            const record = await repository.consumeRequest(hash(request), userId);
            if (!record) throw new OAuthError(OAuthErrorCode.InvalidRequest, 'Authorization request expired or unavailable');
            const url = new URL(record.redirectUri);
            if (record.state !== undefined && record.state !== null) url.searchParams.set('state', record.state);
            const code = allow ? random() : undefined;
            if (code) url.searchParams.set('code', code);
            else url.searchParams.set('error', 'access_denied');
            if (Buffer.byteLength(url.href, 'utf8') > OAUTH_REQUEST_BYTES) {
                throw new OAuthError('oauth_callback_too_large', 'OAuth callback exceeds the transport budget');
            }
            if (!code) return url.href;
            const client = await repository.getClient(record.clientId);
            if (!client || !settings.redirectUris.includes(record.redirectUri)) throw new OAuthError(OAuthErrorCode.InvalidClient, 'Client unavailable');
            if (await repository.countGrants(userId) >= 50) throw new OAuthError(OAuthErrorCode.TooManyRequests, 'Connection capacity reached');
            const scopesToGrant = record.scopes || ['notes.read'];
            const grant = {
                _id: random(), userId, clientId: record.clientId, clientName: client.client_name,
                scopes: includeReadScope(scopesToGrant),
                createdAt: new Date(), expiresAt: expiry(ACCESS_SECONDS)
            };
            await repository.insertGrant(grant);
            await repository.extendClient(record.clientId, grant.expiresAt);
            await repository.insertCode({
                _id: hash(code), clientId: record.clientId, grantId: grant._id,
                redirectUri: record.redirectUri, challenge: record.challenge, expiresAt: expiry(180)
            });
            return url.href;
        },
        async listConnections(userId: string) {
            const grants = await repository.listGrants(userId);
            return grants.map(function (grant) {
                const scopeStr = grantScopes(grant).join(' ');
                return { id: grant._id, clientName: grant.clientName, scope: scopeStr, createdAt: grant.createdAt, expiresAt: grant.expiresAt };
            });
        },
        revokeConnection: repository.revokeGrant
    };
}

export type Provider = ReturnType<typeof createProvider>;
